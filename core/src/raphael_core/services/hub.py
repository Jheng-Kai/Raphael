import asyncio
import logging
import sqlite3
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

import httpx

from .. import keychain
from ..agent.ledger import Ledger
from ..brain.catalog import FILE_INPUT, IMAGE_INPUT, LLM, VIDEO_INPUT, CatalogEntry, find
from ..brain.clis import CLI
from ..brain.providers.base import ModelProvider
from ..brain.settings import DEFAULTS, SettingsStore
from ..protocol import INTERNAL_ERROR, INVALID_PARAMS, RpcError, invalid_params
from ..router import Router
from . import pdf, web
from . import backends
from .attachments import Attachment
from .file_reader import read_file, Transcribe
from .common import ServiceError
from .fetch import PageFetcher, Resolver, system_resolver
from .offer_client import OfferClient
from .links import LinkPreviews, THUMBNAIL_BYTES
from .keys import KEYED_SERVICES, KeyRefused, ServiceKeys
from .video import VideoError, clock, extract_frames, is_video, native_url
from .vision import Vision

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Option:
    id: str
    needs_key: bool = False
    key_optional: bool = False


SEARCH_OPTIONS = (
    Option("openrouter"),
    Option("brave", needs_key=True),
    Option("tavily", needs_key=True),
    Option("exa", needs_key=True),
    Option("searxng"),
    *(Option(row.id, bool(row.key_service), row.key_optional) for row in backends.SEARCH),
)
READ_OPTIONS = (
    Option("builtin"),
    Option("jina", key_optional=True),
    Option("firecrawl", needs_key=True),
    Option("tavily", needs_key=True),
    *(Option(row.id, bool(row.key_service), row.key_optional) for row in backends.READ if row.id != "firecrawl"),
)
PDF_OPTIONS = (Option("builtin"), Option("openrouter"))
FREE_SEARCH = ("exa-free", "parallel-free")
FREE_READ = "exa-free"
SEARCH_TRY_S = 40.0
SEARCH_REDIRECT = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/"
LANDING_S = 5.0

CAPABILITIES = {
    "search": "web_search_enabled",
    "read": "web_read_enabled",
    "vision": "vision_enabled",
    "pdf": "pdf_enabled",
}


def _setting(settings: SettingsStore, key: str, choices: Sequence[Option]) -> str:
    try:
        value = settings.get(key)
    except sqlite3.Error as exc:
        logger.warning("Could not read the setting %s: %s", key, type(exc).__name__)
        value = None
    return value if any(option.id == value for option in choices) else DEFAULTS[key]


class ServiceHub:
    def __init__(
        self,
        conn: sqlite3.Connection,
        client: ModelProvider,
        keys: ServiceKeys,
        *,
        models: Callable[[], Sequence[CatalogEntry] | None] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        resolver: Resolver = system_resolver,
        transcribe: Transcribe | None = None,
        openrouter_ready: Callable[[], bool] | None = None,
        speech_output=None,
    ) -> None:
        self._transcribe = transcribe
        self._speech_output = speech_output
        self._openrouter_ready = openrouter_ready or (lambda: False)
        self._settings = SettingsStore(conn)
        self._keys = keys
        self._models = models
        self._transport = transport
        self._http: httpx.AsyncClient | None = None
        self.offers = OfferClient(resolver=resolver, transport=transport)
        self.fetcher = PageFetcher(resolver=resolver, transport=transport)
        self.media_fetcher = PageFetcher(resolver=resolver, transport=transport, media=True)
        self.links = LinkPreviews(self.media_fetcher, PageFetcher(
            resolver=resolver, transport=transport, media=True, max_bytes=THUMBNAIL_BYTES,
        ), enabled=lambda: self.enabled("read"))
        self.vision = Vision(client, self.vision_model)

    def register(self, router: Router) -> None:
        for method, handler in {
            "services.status": self._status,
            "services.set_key": self._set_key,
            "services.clear_key": self._clear_key,
            "links.preview": self.links.handle,
        }.items():
            router.register(method, handler)

    async def aclose(self) -> None:
        await self.links.aclose()
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(transport=self._transport, trust_env=False)
        return self._http

    def search_choice(self) -> str:
        return _setting(self._settings, "web_search_service", (Option("auto"), *SEARCH_OPTIONS))

    def search_service(self) -> str:
        return self.search_order()[0]

    def search_order(self, *, api: bool = True) -> tuple[str, ...]:
        chosen = self.search_choice()
        if chosen == "searxng":
            return (chosen,)
        ready = [service for service in ("brave", "tavily", "exa") if self._keys.has(service)]
        if self._text("searxng_url"):
            ready.append("searxng")
        if api and chosen == "auto" and not ready and self._has_openrouter():
            ready.append("openrouter")
        first = () if chosen == "auto" else (chosen,)
        return tuple(dict.fromkeys((*first, *ready, *FREE_SEARCH)))

    def _has_openrouter(self) -> bool:
        try:
            return bool(self._openrouter_ready())
        except Exception as exc:
            logger.warning("Could not tell whether an OpenRouter key is stored: %s", type(exc).__name__)
            return False

    def read_service(self) -> str:
        return _setting(self._settings, "web_read_service", READ_OPTIONS)

    def pdf_service(self) -> str:
        return _setting(self._settings, "pdf_service", PDF_OPTIONS)

    def setup_key_gaps(self) -> list[dict[str, str]]:
        where = "Settings > Tools > Services"
        gaps: list[dict[str, str]] = []
        if self.enabled("search"):
            service = self.search_service()
            if self._lacks_key(SEARCH_OPTIONS, service):
                gaps.append({"tool": "search", "missing": "key", "where": f"{where} > Web search"})
        for tool, options, service, label in (("read", READ_OPTIONS, self.read_service(), "Read web pages"),
                                              ("pdf", PDF_OPTIONS, self.pdf_service(), "PDFs")):
            if self.enabled(tool) and self._lacks_key(options, service):
                gaps.append({"tool": tool, "missing": "key", "where": f"{where} > {label}"})
        return gaps

    def _lacks_key(self, options: tuple[Option, ...], service: str) -> bool:
        if service == "openrouter":
            return not self._has_openrouter()
        option = next((entry for entry in options if entry.id == service), None)
        return (option is not None and option.needs_key and not option.key_optional
                and service in KEYED_SERVICES and not self._keys.has(service))

    def enabled(self, capability: str) -> bool:
        key = CAPABILITIES[capability]
        try:
            value = self._settings.get(key)
        except sqlite3.Error as exc:
            logger.warning("Could not read the setting %s: %s", key, type(exc).__name__)
            value = DEFAULTS[key]
        return value is True

    def vision_model(self) -> tuple[str, bool | None]:
        chosen = self._text("vision_model")
        answer = self._text("agent_model")
        model = chosen or ("" if answer.startswith("cli:") else answer)
        return model, self._sees(model)

    def _text(self, key: str) -> str:
        try:
            value = self._settings.get(key)
        except sqlite3.Error as exc:
            logger.warning("Could not read the setting %s: %s", key, type(exc).__name__)
            return ""
        return value.strip() if isinstance(value, str) else ""

    def _optional_text(self, key: str) -> str:
        return self._text(key) if key in DEFAULTS else ""

    def reads_images(self, model: str) -> bool | None:
        return self._sees(model)

    def reads_video(self, model: str) -> bool:
        return not model.startswith("@") and self._reads(model, VIDEO_INPUT) is True

    def _sees(self, model: str) -> bool | None:
        return self._reads(model, IMAGE_INPUT)

    def _reads(self, model: str, capability: str) -> bool | None:
        try:
            entries = None if self._models is None else self._models()
        except Exception as exc:
            logger.warning("Could not read the catalog of models: %s", type(exc).__name__)
            entries = None
        entry = None if not entries else find(entries, LLM, model)
        return None if entry is None else capability in entry.capabilities

    async def search(self, query: str, service: str | None = None) -> tuple[str, dict]:
        service = service or self.search_service()
        key = self._keys.get(service) if service in KEYED_SERVICES else None
        try:
            async with asyncio.timeout(SEARCH_TRY_S):
                found = await web.search(
                    service, query, http=self._client(), key=key, searxng_url=self._text("searxng_url"),
                    firecrawl_url=self._optional_text("firecrawl_url"),
                )
        except TimeoutError:
            raise ServiceError("timeout", service=service) from None
        return service, found

    async def landings(self, pages: Sequence[dict]) -> list[dict]:
        async def landing(page: dict) -> dict:
            if not page["url"].startswith(SEARCH_REDIRECT):
                return page
            try:
                async with asyncio.timeout(LANDING_S):
                    return {**page, "url": await self.fetcher.public_url(await self.fetcher.destination(page["url"]))}
            except (TimeoutError, ServiceError):
                return page

        return list(await asyncio.gather(*(landing(page) for page in pages)))

    async def read(self, url: str, service: str | None = None) -> tuple[str, dict]:
        service = service or self.read_service()
        key = self._keys.get(service) if service in KEYED_SERVICES else None
        page = await web.read(
            service, url, http=self._client(), fetcher=self.fetcher, read_pdf=pdf.read_pdf, key=key,
            firecrawl_url=self._optional_text("firecrawl_url"),
        )
        if web.is_search_challenge(url, page["text"]):
            raise ServiceError("rate_limit", service=service)
        return service, page

    async def read_attachment(
        self, attachment: Attachment, question: str, ledger: Ledger, *,
        start: float | None = None, end: float | None = None, model: str = "", language: str = "en",
    ) -> tuple[str, dict]:
        if is_video(attachment):
            return await self._read_video(attachment, question, ledger, start, end, language, model)
        if attachment.is_pdf:
            service = self.pdf_service()
            sees = self.enabled("vision")
            api = bool(model and not model.startswith("cli:"))
            file_model = model if api and self._reads(model, FILE_INPUT) is True else ""
            found = await pdf.read_pdf(
                attachment,
                service=service,
                vision=self.vision,
                question=question,
                ledger=ledger,
                file_model=file_model,
                image_model=self._reader(model) if sees else "",
                scan_images=sees,
                pictures=model.startswith("cli:"),
            )
            return "pdf", found
        if attachment.is_image:
            return "image", await self.look([attachment], question, ledger, model=model)
        return await read_file(attachment, self._attachment_transcriber(), language=language)

    def _reader(self, model: str) -> str:
        return model if model and not model.startswith("cli:") and self._sees(model) is not False else ""

    async def _read_video(
        self, video: Attachment, question: str, ledger: Ledger, start: float | None, end: float | None, language: str,
        model: str = "",
    ) -> tuple[str, dict]:
        heard = asyncio.create_task(read_file(video, self._attachment_transcriber(), start=start, end=end, language=language))
        try:
            found = await self._watch_video(video, question, ledger, start, end, model)
            _, said = await heard
        finally:
            heard.cancel()
        return "video", {**said, **found}

    async def _watch_video(
        self, video: Attachment, question: str, ledger: Ledger, start: float | None, end: float | None, model: str
    ) -> dict:
        cli = model.startswith("cli:")
        if cli and start is None and end is None and CLI[model.split(":")[1]].images:
            return {"visual": "The video's frames are already in the owner's message.", "visual_source": "message"}
        if not cli and not self.enabled("vision"):
            return {"visual_limitation": "Reading images is turned off, so the video's pictures were not read."}
        reader = self._reader(model)
        shown: dict = {}
        try:
            if (not cli and start is None and end is None and self.reads_video(reader or self.vision.model()[0])
                    and (url := native_url(video)) is not None):
                seen = await self.vision.watch_raw(url, question, ledger, model=reader)
                return {"visual": seen["text"], "visual_source": "video"}
            sampled = await asyncio.to_thread(extract_frames, video, start=start, end=end)
            shown = {"duration": round(sampled.duration, 1), "range": {"start": sampled.start, "end": sampled.end},
                     "frame_times": [clock(frame.at) for frame in sampled.frames]}
            if cli:
                return {**shown, "visual_source": "frames", "pictures": [(frame.label, frame) for frame in sampled.frames]}
            seen = await self.vision.watch(sampled.frames, [frame.label for frame in sampled.frames], question, ledger,
                                           model=reader)
        except FileNotFoundError:
            return {"visual_limitation": "The ffmpeg decoding component is missing, so frames could not be taken from the video."}
        except VideoError as error:
            return {"visual_limitation": "That part of the video does not exist." if error.kind == "range"
                    else "The video could not be decoded into frames."}
        except (OSError, subprocess.SubprocessError):
            return {"visual_limitation": "The video could not be decoded into frames."}
        except ServiceError as error:
            why = ("The model that reads images cannot see." if error.kind == "vision_unsupported"
                   else f"The model that reads images failed ({error.kind}).")
            return {**shown, "visual_limitation": why}
        return {**shown, "visual": seen["text"], "visual_source": "frames"}

    def _attachment_transcriber(self) -> Transcribe | None:
        return self.transcribe if self._text("stt_service") else self._transcribe

    async def transcribe(self, audio: bytes, language: str = "auto") -> str:
        from .speech_backends import transcribe
        service = self._text("stt_service")
        if service:
            key = self._keys.get(service) if service in KEYED_SERVICES else None
            try:
                text = await transcribe(service, audio, language, http=self._client(), key=key,
                                        model=self._text("stt_model"))
            except (ServiceError, TimeoutError):
                pass
            else:
                if text.strip():
                    return text
        if self._transcribe is None:
            raise ServiceError("not_configured")
        return await self._transcribe(audio, language)

    async def x_search(self, query: str) -> dict:
        from .web_backends import x_search
        async def call(method, url, **kwargs):
            return await web._call(self._client(), method, url, **kwargs)
        try:
            return await x_search(query, key=self._keys.get("xai"), call=call)
        except ServiceError as error:
            error.service = "xai"
            raise
        except (ValueError, TypeError, KeyError, AttributeError, IndexError):
            raise ServiceError("bad_response", service="xai") from None

    async def look(self, images: Sequence[Attachment], question: str, ledger: Ledger, *, model: str = "") -> dict:
        return await self.vision.look(images, question, ledger, model=self._reader(model))

    def _options(self, options: Sequence[Option]) -> list[dict[str, Any]]:
        views = []
        for option in options:
            keyed = option.id in KEYED_SERVICES
            view: dict[str, Any] = {
                "id": option.id,
                "needs_key": option.needs_key and not option.key_optional,
                "has_key": keyed and self._keys.has(option.id),
                "key_optional": option.key_optional,
            }
            if option.id == "searxng":
                view["url_set"] = bool(self._text("searxng_url"))
            views.append(view)
        return views

    def status(self, *, include_backends: bool = False) -> dict[str, Any]:
        model, sees = self.vision_model()
        result = {
            "search": {
                "enabled": self.enabled("search"),
                "service": self.search_service(),
                "choice": self.search_choice(),
                "options": self._options(SEARCH_OPTIONS if include_backends else SEARCH_OPTIONS[:5]),
            },
            "read": {
                "enabled": self.enabled("read"),
                "service": self.read_service(),
                "options": self._options(READ_OPTIONS if include_backends else READ_OPTIONS[:4]),
            },
            "pdf": {
                "enabled": self.enabled("pdf"),
                "service": self.pdf_service(),
                "options": self._options(PDF_OPTIONS),
            },
            "vision": {
                "enabled": self.enabled("vision"),
                "model": self._text("vision_model"),
                "resolved_model": model,
                "supports_images": sees,
            },
        }
        if include_backends:
            from ..brain.settings import WEB_SEARCH_SERVICES, WEB_READ_SERVICES
            choices = {"search": WEB_SEARCH_SERVICES, "read": WEB_READ_SERVICES}
            result["backend_schema"] = 1
            for category, rows in backends.GROUPS.items():
                group = result.setdefault(category, {"enabled": False, "service": "", "options": []})
                options = group["options"]
                for row in rows:
                    view = next((option for option in options if option["id"] == row.id), None)
                    if view is None:
                        view = {"id": row.id, "needs_key": bool(row.key_service) and not row.key_optional,
                                "has_key": bool(row.key_service and self._keys.has(row.key_service)), "key_optional": row.key_optional}
                        options.append(view)
                    view.update({"name": row.name, "description_id": f"tool_backend.{category}.{row.id}",
                        "billing": row.billing, "key_service": row.key_service or None,
                        "integration": row.integration,
                        "selection_supported": row.id in choices.get(category, ()) if category in choices else row.integration == "ready"})
                    view["implementation"] = "missing" if row.integration == "oauth_required" or category == "execution" or category == "browser" and row.id in ("local", "lightpanda") else "adapter"
                    if view["selection_supported"] and row.integration == "settings_required":
                        view["integration"] = "ready"
                    if category in ("image", "video"):
                        view["model_reference_prefix"] = f"@service:{row.id}/" if row.integration == "ready" else None
                        view["model_required"] = True
                        view["configuration_fields"] = [category + "_model"]
                    elif category == "transcription":
                        view["configuration_fields"] = ["stt_service", "stt_model"]
                    if row.id == "firecrawl-selfhosted":
                        view["configuration_fields"] = ["firecrawl_url"]
                        view["url_set"] = bool(self._optional_text("firecrawl_url"))
                    package = {"whisper": "faster_whisper"}.get(row.id)
                    if package and category == "transcription":
                        from importlib.util import find_spec
                        view["runtime_dependency"] = package
                        view["runtime_available"] = find_spec(package) is not None
                    if row.id == "browserbase":
                        view["credential_services"] = ["browserbase", "browserbase-project"]
                    elif row.id == "modal":
                        view["credential_services"] = ["modal-token-id", "modal-token-secret"]
                for view in options:
                    view.setdefault("name", {"openrouter": "OpenRouter", "brave": "Brave Search", "tavily": "Tavily", "exa": "Exa", "searxng": "SearXNG", "builtin": "Built-in Reader", "jina": "Jina Reader"}.get(view["id"], view["id"]))
                    view.setdefault("description_id", f"tool_backend.{category}.{view['id']}")
                    view.setdefault("integration", "ready")
                    view.setdefault("selection_supported", True)
                    view.setdefault("billing", {"openrouter": "model", "brave": "free_tier", "tavily": "metered", "exa": "metered", "searxng": "self_hosted", "builtin": "local", "jina": "free_tier"}.get(view["id"], "unknown"))
            result["transcription"]["service"] = self._text("stt_service")
            result["transcription"]["enabled"] = bool(result["transcription"]["service"])
            for kind in ("image", "video"):
                result[kind]["model"] = self._text(kind + "_model")
                result[kind]["enabled"] = bool(result[kind]["model"])
            result["toolsets"] = [{"id": id, "name": name, "description_id": f"tool_backend.toolsets.{id}",
                                   "integration": integration} for id, name, integration in backends.TOOLSETS]
        return result

    async def _status(self, params: dict) -> dict:
        if "include_backends" in params and type(params["include_backends"]) is not bool:
            raise invalid_params("include_backends must be a boolean")
        result = self.status(include_backends=params.get("include_backends", False))
        if self._speech_output is not None:
            result["speech"] = self._speech_output.status()
        return result

    @staticmethod
    def _service(params: dict) -> str:
        service = params.get("service")
        if not isinstance(service, str) or service not in KEYED_SERVICES:
            raise invalid_params(f"service must be one of {', '.join(KEYED_SERVICES)}")
        return service

    async def _set_key(self, params: dict) -> dict:
        service = self._service(params)
        key = params.get("key")
        if not isinstance(key, str):
            raise invalid_params("key must be a string")
        try:
            self._keys.set(service, key)
        except KeyRefused as refused:
            message = f"Invalid params: key must be a key ({refused.kind})"
            raise RpcError(INVALID_PARAMS, message, {"kind": refused.kind}) from None
        except keychain.Refused:
            raise RpcError(INTERNAL_ERROR, "The key could not be stored: keychain_refused", {"kind": "keychain"}) from None
        except Exception as exc:
            logger.warning("Could not store the key of %s: %s", service, type(exc).__name__)
            raise RpcError(INTERNAL_ERROR, "The key could not be stored", {"kind": "vault"}) from None
        logger.info("The key of %s was stored", service)
        return {"ok": True}

    async def _clear_key(self, params: dict) -> dict:
        service = self._service(params)
        try:
            self._keys.clear(service)
        except keychain.Refused:
            raise RpcError(INTERNAL_ERROR, "The key could not be removed: keychain_refused", {"kind": "keychain"}) from None
        except Exception as exc:
            logger.warning("Could not remove the key of %s: %s", service, type(exc).__name__)
            raise RpcError(INTERNAL_ERROR, "The key could not be removed", {"kind": "vault"}) from None
        logger.info("The key of %s was removed", service)
        return {"ok": True}


def offline_transport() -> httpx.MockTransport:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    return httpx.MockTransport(refuse)


__all__ = ["ServiceError", "ServiceHub", "offline_transport"]
