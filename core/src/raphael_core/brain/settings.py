"""Settings shared by the whole brain, kept in the database as JSON text.

Only keys in DEFAULTS exist. A key nobody has set reads as its default. Most keys are only
type-checked; the speech-to-text engine and the local model must also be one of their listed
values, `languages` a valid selection (see raphael_core.languages), `model_favorites` the starred
model ids of each role (at most 50 each), and the models and the assistant's city a text of some
substance (saved without the spaces around it; a model id has none inside). The services of the
tools (`web_search_service`, `web_read_service`, `pdf_service`) must be one of their listed values,
`vision_model` a model id or "" (the answer model), and `searxng_url` an http(s) address or "".

Each capability of the tools has a switch of its own: `web_search_enabled`, `web_read_enabled`,
`vision_enabled` and `pdf_enabled` (all on until the owner turns one off). A capability that is off
is not used at all, whichever service is chosen for it.
Which models may be
chosen is for the brain to say, which knows OpenRouter's list of them (brain/catalog.py): here a
model is only an id.

A key that an older version saved but that is no longer a setting stays in the table and is never
read: `all` lists only the keys of DEFAULTS, and `get` and `set` refuse the others, so nothing has
to be rewritten at start-up. Such keys are `agent_router` (whether Jev or the language model
routed the assistant's requests; Jev always does now, so a saved "luna" changes nothing),
`learn_corrections` (whether the words corrected after a paste were learned; that is the app's
device setting `auto_learn` now, so a saved false here changes nothing) and `language`, the single language that `languages` replaced
before the first release.
"""

import copy
import json
import re
import sqlite3
from contextlib import nullcontext
from typing import Any
from urllib.parse import urlsplit

from ..device.models import LOCAL_STT_MODELS
from ..services.tts_providers import PROVIDERS as SPEECH_PROVIDERS, valid_model, valid_voice
from ..languages import DEFAULT_LANGUAGES, checked_languages

DEFAULTS: dict[str, Any] = {
    # Internal listener state, not an owner preference.
    "routine_webhook_port": 0,
    "chatgpt.registrations.v1": {},
    "first_bot_profile": {},
    "raphael_draft_first": True,
    "raphael_computer_mode": "host",
    "raphael_tools": None,
    "raphael_notify": False,
    "owner_name": "",
    "owner_about": "",
    "project_folders": [],
    "member_work_folder": {},
    "routine_timezone": "",
    "routine_detected_timezone": "",
    "routine_owner_seen_ms": 0,
    "routine_run_window": [],
    "owner_photo": "",
    # What the app may spend in a month on paid calls, or None for no limit: a new install has none until the owner sets
    # one in Settings › 用量. A limit saved before stays.
    "monthly_limit_usd": None,
    "memory_threshold_tokens_cap": 24000,
    "memory_max_unused_days": 90,
    "cleanup_model": "",
    # The dictation languages, in the user's order of priority (raphael_core.languages).
    "languages": list(DEFAULT_LANGUAGES),
    "history_retention_days": 30,
    # Speech-to-text: "cloud" (OpenRouter, with the local engine as the fallback when there is one)
    # or "local" (the engine on this computer only; no audio leaves it). Read at the start of each
    # dictation.
    "stt_engine": "cloud",
    "speech_enabled": True,
    "speech_provider": "edge",
    "speech_edge_voice": "",
    "speech_openai_voice": "alloy",
    "speech_openai_model": "gpt-4o-mini-tts",
    # The free Fish Audio model first: a request without a model is billed as the paid s2.1-pro.
    "speech_elevenlabs_model": "eleven_flash_v2_5",
    "speech_fish_audio_model": "s2.1-pro-free",
    "speech_gemini_model": "gemini-3.8-flash-lite-tts",
    "speech_elevenlabs_voice": "",
    "speech_fish_audio_voice": "",
    "speech_gemini_voice": "",
    # Which of the catalogue's models (device/models.py) the local engine is. The one Raphael has
    # always used, so that nobody who runs locally needs a new download.
    "stt_local_model": "qwen3-asr",
    "stt_cloud_model": "",
    # The voice assistant (raphael_core.agent). The model that words its answers, and that decides
    # what a request is when Jev (agent/routing.py, not a setting) fails or is unsure.
    "agent_model": "",
    "quick_model": "",
    # Separate paid media calls require an explicit owner choice; empty never inherits a brain.
    "image_model": "",
    "video_model": "",
    "quick_effort": "low",
    # API-only work when the conversational brain is a subscription CLI or local model.
    "assistant_model": "",
    # Empty purpose-specific primaries inherit the answer/vision model, as before.
    "router_model": "",
    "memory_model": "",
    "pdf_model": "",
    "agent_fallbacks": [],
    "cleanup_fallbacks": [],
    "router_fallbacks": [],
    "vision_fallbacks": [],
    "pdf_fallbacks": [],
    "stt_fallbacks": [],
    "memory_fallbacks": [],
    # Where the weather is looked up when the user does not say. Nobody's city is a default: with none set the
    # weather tool asks which city (agent/tools.py), and a city the user names is looked up and not kept.
    "agent_city": "",
    # Shared by every member and the worker; read at each action, never cached per conversation.
    "action_mode": "direct",
    # One computer for every member, a screen each, signed in once. "per-bot"
    # stays a stored choice: nothing in the app sets it. On a remote host see LocalVm.mode.
    "computer_vm_mode": "shared",
    "computer_ssh_alias": "",
    "local_commands_mode": "ask",
    "local_commands_seen": False,
    "computer_vm_idle_minutes": 15,
    # The most one background task may spend, in US$.
    "worker_cost_cap_usd": 0.20,
    # How many places the sub-workers a member starts (`delegate_task`) may fill at once: a worker on an API model takes one,
    # one on a subscription CLI two, since that is a program of its own of a few hundred megabytes (agent/delegate.py).
    "delegate_parallel": 4,
    # The models the user starred in the pickers, per role (the page's names for them), in the order
    # they were added. The page shows the ones the catalog still has at the top of its list; the
    # others stay here, in case the catalog gets them back.
    "model_favorites": {"cleanup": [], "answer": [], "stt": []},
    "disconnected_clis": [],
    # The services Raphael's tools stand on (raphael_core.services), each chosen by the owner. The
    # web search: "auto" is the first one that is set up (services/hub.py `auto_search`: an engine with its key, the
    # user's SearXNG, then OpenRouter when its key is stored), so nobody starts on a service that needs a key they
    # have not got; "openrouter" is the answer model with OpenRouter's `web` plugin; the others are search engines
    # that return results for the answer model to word.
    "web_search_service": "auto",
    # Reading a page: "builtin" fetches it from this computer and turns its HTML into text here, at
    # no cost; the others are services that read it for Raphael.
    "web_read_service": "builtin",
    # The model that reads an image, or "" for the answer model (`agent_model`).
    "vision_model": "",
    # Reading a PDF: "builtin" takes its text here (pypdf) and shows the vision model the pages that
    # have none; "openrouter" sends the whole file to the vision model, through OpenRouter's
    # `file-parser` plugin.
    "pdf_service": "builtin",
    # The address of the owner's own SearXNG, for `web_search_service` "searxng"; "" when none.
    "searxng_url": "",
    # Whether each capability is used at all (the switch of its row in Settings › 工具 › 服務). The
    # search, the reading of pages, the reading of images and the reading of PDFs are on by default.
    "web_search_enabled": True,
    "web_read_enabled": True,
    "vision_enabled": True,
    "pdf_enabled": True,
}

# The longest model id or city name taken: far more than any real one, short of an accident.
AGENT_TEXT_MAX_CHARS = 100
# The roles that have favourites, and the most that one of them holds.
FAVORITE_ROLES = ("cleanup", "answer", "stt")
MAX_FAVORITES = 50
DISCONNECTABLE_CLIS = ("claude", "codex", "gemini")
STT_ENGINES = ("cloud", "local")
# The services each tool may stand on (raphael_core.services.catalog says what each needs).
WEB_SEARCH_SERVICES = ("auto", "openrouter", "brave", "tavily", "exa", "searxng")
WEB_READ_SERVICES = ("builtin", "jina", "firecrawl", "tavily")
PDF_SERVICES = ("builtin", "openrouter")
# The switches of the capabilities (the keys of DEFAULTS that are on or off).
ENABLED_SETTINGS = (
    "web_search_enabled",
    "web_read_enabled",
    "vision_enabled",
    "pdf_enabled",
)
# The longest address of a SearXNG taken.
URL_MAX_CHARS = 300
# What one background task may cost, as the settings page offers it.
_CHOICES: dict[str, tuple[Any, ...]] = {
    "computer_vm_mode": ("shared", "per-bot"),
    "raphael_computer_mode": ("host", "docker"),
    "local_commands_mode": ("ask", "always", "never"),
    "action_mode": ("ask", "direct", "plan", "bypass"),
    "stt_engine": STT_ENGINES,
    "speech_provider": tuple(SPEECH_PROVIDERS),
    "stt_local_model": tuple(entry.name for entry in LOCAL_STT_MODELS),
    "web_search_service": WEB_SEARCH_SERVICES,
    "web_read_service": WEB_READ_SERVICES,
    "pdf_service": PDF_SERVICES,
}
# The settings that hold the id of an OpenRouter model.
MODEL_SETTINGS = ("cleanup_model", "stt_cloud_model", "agent_model")
OPTIONAL_MODEL_SETTINGS = ("vision_model", "router_model", "memory_model", "pdf_model", "assistant_model", "quick_model", "image_model", "video_model")
FALLBACK_SETTINGS = tuple(purpose + "_fallbacks" for purpose in
                          ("agent", "cleanup", "router", "vision", "pdf", "stt", "memory"))
_TRIMMED = (*MODEL_SETTINGS, "agent_city")


def _checked(key: str, value: Any) -> Any:
    """The value to save, or TypeError if it does not have the type of the key's default.

    A whole number is accepted for a float setting and saved as a float. Types are compared
    exactly, so True is not a number here.
    """
    expected = float if key in _OPTIONAL_AMOUNTS else type(DEFAULTS[key])
    if type(value) is expected:
        return value
    if expected is float and type(value) is int:
        return float(value)
    raise TypeError(f"Setting {key!r} must be a {expected.__name__}, not {type(value).__name__}")


# The settings that may also be None: the local model, when there is none to fall back on.
_NULLABLE = ("stt_local_model",)
# The amounts in US dollars that are None for none at all: the monthly limit, which nobody has until the owner sets it
# (Settings › 用量, 不設上限 or 設上限).
_OPTIONAL_AMOUNTS = ("monthly_limit_usd",)


def _allowed(key: str, value: Any) -> Any:
    """`value`, or ValueError if the key has a list of choices and `value` is not on it."""
    if key == "delegate_parallel" and not 1 <= value <= 64:
        raise ValueError("Sub-workers at once must be between 1 and 64")
    if key == "worker_cost_cap_usd" and (not 0 < value < float("inf")):
        raise ValueError("Task cost must be a positive finite number")
    if key == "routine_webhook_port" and not 0 <= value <= 65535:
        raise ValueError("Webhook port must be between 0 and 65535")
    choices = ("none", "minimal", "low", "medium", "high", "xhigh", "max") if key == "quick_effort" else _CHOICES.get(key)
    if choices is not None and value not in choices:
        raise ValueError(f"Setting {key!r} must be one of {', '.join(str(c) for c in choices)}")
    return value


def _trimmed(key: str, value: str) -> str:
    """`value` without the spaces around it, or ValueError if that leaves nothing or too much.

    A model id also has no space inside it. A city may: "New York".
    """
    text = value.strip()
    if not text:
        raise ValueError(f"Setting {key!r} must not be blank")
    if len(text) > AGENT_TEXT_MAX_CHARS:
        raise ValueError(f"Setting {key!r} must be at most {AGENT_TEXT_MAX_CHARS} characters")
    if key in (*MODEL_SETTINGS, *OPTIONAL_MODEL_SETTINGS, "model_favorites") and any(char.isspace() for char in text):
        raise ValueError(f"Setting {key!r} must not contain spaces")
    return text


def _url(key: str, value: str) -> str:
    """`value` without the spaces around it: "" for none, else an http or https address with a
    host, of at most URL_MAX_CHARS and with no space inside. ValueError for anything else."""
    text = value.strip()
    if not text:
        return ""
    if len(text) > URL_MAX_CHARS or any(char.isspace() for char in text):
        raise ValueError(f"Setting {key!r} must be an address of at most {URL_MAX_CHARS} characters")
    try:
        parsed = urlsplit(text)
        host = parsed.hostname
    except ValueError:
        host = None
    if host is None or parsed.scheme.lower() not in ("http", "https"):
        raise ValueError(f"Setting {key!r} must be an http or https address")
    return text


def _optional_model(key: str, value: str) -> str:
    """`value` without the spaces around it: "" (the answer model), or a model id (`_trimmed`)."""
    text = value.strip()
    return _trimmed(key, text) if text else ""


def _favorites(value: dict) -> dict[str, list[str]]:
    """The favourites to save: every role with its list, each id once and in order.

    TypeError for a list that is not a list of texts, ValueError for a role that does not exist,
    an id that is blank, long or has a space in it, and more than MAX_FAVORITES in one list.
    """
    unknown = [role for role in value if role not in FAVORITE_ROLES]
    if unknown:
        raise ValueError(f"Setting 'model_favorites' has no role {unknown[0]!r}")
    result: dict[str, list[str]] = {}
    for role in FAVORITE_ROLES:
        ids = value.get(role, [])
        if type(ids) is not list or any(type(i) is not str for i in ids):
            raise TypeError(f"Favourites of {role!r} must be a list of model ids")
        kept = list(dict.fromkeys(_trimmed("model_favorites", i) for i in ids))
        if len(kept) > MAX_FAVORITES:
            raise ValueError(f"At most {MAX_FAVORITES} favourite models for {role!r}")
        result[role] = kept
    return result


def _no_favorites() -> dict[str, list[str]]:
    return copy.deepcopy(DEFAULTS["model_favorites"])


def _read_favorites(saved: Any) -> dict[str, list[str]]:
    """The favourites as saved; a saved value that is damaged reads as no favourites."""
    try:
        return _favorites(saved) if type(saved) is dict else _no_favorites()
    except (TypeError, ValueError):
        return _no_favorites()


def _disconnected_clis(value: list) -> list[str]:
    """The disconnected CLI names to save, each once and in order."""
    if any(type(name) is not str for name in value):
        raise TypeError("Setting 'disconnected_clis' must be a list of CLI names")
    unknown = [name for name in value if name not in DISCONNECTABLE_CLIS]
    if unknown:
        raise ValueError(f"Setting 'disconnected_clis' has no CLI {unknown[0]!r}")
    return list(dict.fromkeys(value))


def _read_disconnected_clis(saved: Any) -> list[str]:
    """The disconnected CLIs as saved; a damaged saved value reads as none."""
    if type(saved) is not list:
        return []
    return list(dict.fromkeys(name for name in saved if type(name) is str and name in DISCONNECTABLE_CLIS))


def checked(key: str, value: Any) -> tuple[str, Any]:
    """The key and the value that setting `key` to `value` saves, or the error `SettingsStore.set`
    raises for them (see there). Nothing is saved."""
    if key == "first_bot_profile":
        # Raphael's own words for how it speaks and what it does. Its name and its look are fixed, and are not here.
        limits = {"personality": 2000, "instructions": 2000}
        if not isinstance(value, dict) or set(value) - set(limits):
            raise ValueError("Invalid first Bot profile")
        if any(not isinstance(text, str) or len(text.strip()) > limits[field] or "\x00" in text
               for field, text in value.items()):
            raise ValueError("Invalid first Bot profile text")
        return key, {field: text.strip() for field, text in value.items()}
    if key == "raphael_tools":
        from ..members.store import MemberError, clean_tools
        try:
            tools = clean_tools(value)
        except MemberError as error:
            raise ValueError(str(error)) from None
        return key, None if tools is None else list(tools)
    if key == "languages":
        return key, checked_languages(key, value)
    if value is None and key in (*_NULLABLE, *_OPTIONAL_AMOUNTS):
        return key, None
    value = _allowed(key, _checked(key, value))
    # A speech model is a documented one, or one its provider lists for the account (any well-formed id).
    if key.startswith("speech_") and key.endswith("_model") and not valid_model(SPEECH_PROVIDERS[key.removeprefix("speech_").removesuffix("_model")], value):
        raise ValueError("Unknown speech model")
    if key.startswith("speech_") and key.endswith("_voice") and value:
        provider = key.removeprefix("speech_").removesuffix("_voice")
        if not valid_voice(SPEECH_PROVIDERS[provider], value):
            raise ValueError("Unknown speech voice")
    if key in _OPTIONAL_AMOUNTS and value < 0:
        raise ValueError(f"Setting {key!r} cannot be negative; null is no limit")
    if key in ("memory_threshold_tokens_cap", "memory_max_unused_days") and value < 0:
        raise ValueError("Memory limits cannot be negative; zero disables the limit")
    if key in ("routine_timezone", "routine_detected_timezone") and value:
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
        try:
            if len(value) > 100:
                raise ValueError
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Time zone must be an IANA time zone") from None
    if key == "computer_ssh_alias" and value and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", value):
        raise ValueError("Computer host must be a simple SSH config alias")
    if key == "computer_vm_idle_minutes" and value != 0 and not 5 <= value <= 1440:
        raise ValueError("Computer idle minutes must be between 5 and 1440")
    if key in ("project_folders", "member_work_folder"):
        from ..folders import PROJECT_LIMIT, checked_path, project_paths
        if key == "project_folders":
            value = list(project_paths(value).values())
            if len(value) > PROJECT_LIMIT:
                raise ValueError(f"Remember up to {PROJECT_LIMIT} project folders")
        else:
            if any(not isinstance(member, str) or not re.fullmatch(r"0|[1-9][0-9]{0,9}", member) for member in value):
                raise ValueError("Work folders are kept by member id")
            value = {member: checked_path(path) for member, path in value.items()}
    if key == "routine_owner_seen_ms" and value < 0:
        raise ValueError("Owner activity time cannot be negative")
    if key in ("owner_name", "owner_about"):
        value = value.strip()
        if len(value) > (100 if key == "owner_name" else 4000) or "\x00" in value:
            raise ValueError("Owner profile text is too long or contains a null character")
    if key == "owner_photo" and value:
        if len(value) > 400000 or not re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*", value):
            raise ValueError("Owner photo must be a small PNG, JPEG or WebP data URL")
    if key in _TRIMMED and not (key in MODEL_SETTINGS and value == ""):
        value = _trimmed(key, value)
    if key == "model_favorites":
        value = _favorites(value)
    if key == "disconnected_clis":
        value = _disconnected_clis(value)
    if key == "searxng_url":
        value = _url(key, value)
    if key in OPTIONAL_MODEL_SETTINGS:
        value = _optional_model(key, value)
    if key in (*MODEL_SETTINGS, *OPTIONAL_MODEL_SETTINGS) and value.startswith("cli:"):
        from ..agent.cli.discovery import brain_ref
        # Text tidying and speech to text never run on a subscription program; the other purposes may name one (the
        # router, memory and PDF readers then use the auxiliary API model), and a program Raphael does not know is refused.
        if key in ("cleanup_model", "stt_cloud_model") or not brain_ref(value):
            raise ValueError(f"Invalid CLI model for {key}")
    if key in FALLBACK_SETTINGS:
        if len(value) > 3:
            raise ValueError("At most three fallback models")
        kept = []
        for reference in value:
            if not isinstance(reference, str):
                raise TypeError("Fallbacks must contain model references")
            reference = _trimmed("model_favorites", reference)
            if reference.startswith("@") and not re.fullmatch(r"@[A-Za-z0-9_-]+:.+", reference):
                raise ValueError("Invalid fallback model reference")
            if reference not in kept:
                kept.append(reference)
        value = kept
    return key, value


def hosted_providers(client) -> set[str]:
    """The services a model reference may name for API work, as the provider router knows them. ChatGPT counts
    signed in or not: its own failure says to sign in again, where any other model would bill someone else."""
    return {"chatgpt", *getattr(client, "api_providers", lambda: ())()}


def api_model(settings, *candidates: object, api_providers=()) -> str:
    """Select a model for API work without inheriting a CLI or local model reference.

    Explicit API candidates retain their order. The owner's auxiliary API preference is used
    only when none of those candidates can be sent to the API.
    A provider router may explicitly identify hosted API providers whose references it resolves.
    """
    try:
        assistant = settings.get("assistant_model")
    except (KeyError, sqlite3.Error):
        assistant = ""
    for value in (*candidates, assistant):
        if isinstance(value, str) and (model := value.strip()) and not model.startswith("cli:"):
            if not model.startswith("@") or model[1:].partition(":")[0] in api_providers:
                return model
    return ""


class SettingsStore:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def _saved(self, key: str) -> Any:
        """The saved value of `key`, or None when it has none."""
        row = self._conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return None if row is None else json.loads(row["value"])

    def _languages(self) -> list[str]:
        """The saved selection, else the default. A saved selection that is no longer valid reads
        as the default."""
        saved = self._saved("languages")
        if saved is None:
            return list(DEFAULT_LANGUAGES)
        try:
            return checked_languages("languages", saved)
        except (TypeError, ValueError):
            return list(DEFAULT_LANGUAGES)

    def fill_models(self, source, choices, notify):
        """Claim each empty setting atomically before announcing the roles this source filled."""
        from .first_models import SETTINGS

        roles = []
        with self._conn:
            for role, model in choices.items():
                key = SETTINGS[role]
                try:
                    _, model = checked(key, model)
                except (ValueError, TypeError):
                    continue
                if model and self._conn.execute(
                    "INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE "
                    "SET value=excluded.value WHERE settings.value=?", (key, json.dumps(model), '""')
                ).rowcount:
                    roles.append(role)
        if roles and notify:
            notify("models.filled", {"source": source[:200], "roles": roles})

    def chosen(self, key: str) -> bool:
        """Whether `key` has a saved value, as against reading as its default."""
        return self._conn.execute("SELECT 1 FROM settings WHERE key = ?", (key,)).fetchone() is not None

    def get(self, key: str) -> Any:
        """The saved value, else the default. KeyError for a key that is not a setting."""
        default = DEFAULTS[key]
        if key == "languages":
            return self._languages()
        saved = self._saved(key)
        if key == "model_favorites":
            return _read_favorites(saved)
        if key == "disconnected_clis":
            return _read_disconnected_clis(saved)
        if key == "project_folders" and isinstance(saved, list):
            from ..folders import PROJECT_LIMIT, project_paths
            return list(project_paths(saved, ignore_invalid=True).values())[:PROJECT_LIMIT]
        if key == "member_work_folder" and isinstance(saved, dict):
            return self._project_selections(saved, self.get("project_folders"))
        if saved is None and key in _NULLABLE and self._conn.execute(
            "SELECT 1 FROM settings WHERE key = ?", (key,)
        ).fetchone():
            return None  # saved as "none", which is not the same as never saved
        return copy.deepcopy(default) if saved is None else saved

    def set(self, key: str, value: Any, *, in_transaction: bool = False) -> None:
        """Save a value.

        Raises KeyError for an unknown key, TypeError for a value of the wrong type and ValueError
        for a number JSON cannot hold (nan, inf), a value that is not one of the key's choices, a
        blank or absurd text or a selection of languages that is not valid.
        With `in_transaction`, the caller commits the write.
        """
        key, value = checked(key, value)
        if key == "stt_engine" and value == "local" and self.get("stt_local_model") is None:
            raise ValueError("Setting 'stt_local_model' must name a model for the local engine")
        if key == "stt_local_model" and value is None and self.get("stt_engine") == "local":
            raise ValueError("Setting 'stt_local_model' must name a model while the engine is local")
        if key == "member_work_folder":
            canonical = self._project_selections(value, self.get("project_folders"))
            if len(canonical) != len(value):
                raise ValueError("A work folder must be a remembered project")
            value = canonical
        elif key == "project_folders":
            from ..folders import project_names
            names = project_names(value, self.project_mount_names(self.get("project_folders")))
            old = self.get("member_work_folder")
        encoded = json.dumps(value, allow_nan=False)
        with nullcontext() if in_transaction else self._conn:
            self._conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?)"
                " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, encoded),
            )
            if key == "project_folders":
                self._conn.execute(
                    "INSERT INTO settings (key, value) VALUES ('_project_mount_names', ?)"
                    " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (json.dumps(names),),
                )
                kept = self._project_selections(old, value)
                if kept != old:
                    self._conn.execute("UPDATE settings SET value=? WHERE key='member_work_folder'", (json.dumps(kept),))

    @staticmethod
    def _project_selections(selections, projects):
        from ..folders import path_key, project_paths
        paths = project_paths(projects)
        return {member: paths[key] for member, path in selections.items()
                if isinstance(path, str) and (key := path_key(path)) in paths}

    def project_mount_names(self, projects):
        from ..folders import project_names
        return project_names(projects, self._saved("_project_mount_names"))

    def all(self) -> dict[str, Any]:
        """Every setting: the defaults with the saved values on top."""
        values = copy.deepcopy(DEFAULTS)
        for row in self._conn.execute("SELECT key, value FROM settings"):
            if row["key"] in values:
                values[row["key"]] = json.loads(row["value"])
        values["model_favorites"] = _read_favorites(values["model_favorites"])
        values["disconnected_clis"] = _read_disconnected_clis(values["disconnected_clis"])
        values["project_folders"] = self.get("project_folders")
        values["member_work_folder"] = self.get("member_work_folder")
        values["languages"] = self._languages()
        return values
