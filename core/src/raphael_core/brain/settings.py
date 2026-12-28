import copy
import json
import re
import sqlite3
from contextlib import nullcontext
from typing import Any
from urllib.parse import urlsplit

from ..device.models import LOCAL_STT_MODELS
from ..services.speech_backends import STT_IDS
from ..services.tts_providers import PROVIDERS as SPEECH_PROVIDERS, valid_model, valid_voice
from ..languages import DEFAULT_LANGUAGES, checked_languages
from .clis import CLI_IDS

DEFAULTS: dict[str, Any] = {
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
    "monthly_limit_usd": None,
    "memory_threshold_tokens_cap": 24000,
    "memory_max_unused_days": 90,
    "memory_background": True,
    "cleanup_model": "",
    "languages": list(DEFAULT_LANGUAGES),
    "history_retention_days": 30,
    "stt_engine": "cloud",
    "speech_enabled": True,
    "speech_provider": "edge",
    "speech_edge_voice": "",
    "speech_openai_voice": "alloy",
    "speech_openai_model": "gpt-4o-mini-tts",
    "speech_elevenlabs_model": "eleven_flash_v2_5",
    "speech_fish_audio_model": "s2.1-pro-free",
    "speech_gemini_model": "gemini-3.8-flash-lite-tts",
    "speech_elevenlabs_voice": "",
    "speech_fish_audio_voice": "",
    "speech_gemini_voice": "",
    "stt_local_model": "qwen3-asr",
    "stt_cloud_model": "",
    "stt_service": "",
    "stt_model": "",
    "agent_model": "",
    "quick_model": "",
    "image_model": "",
    "video_model": "",
    "quick_effort": "low",
    "agent_city": "",
    "action_mode": "direct",
    "next_message_prediction": True,
    "computer_vm_mode": "shared",
    "computer_ssh_alias": "",
    "local_commands_mode": "ask",
    "local_commands_seen": False,
    "computer_vm_idle_minutes": 15,
    "worker_cost_cap_usd": 0.20,
    "delegate_parallel": 4,
    "model_favorites": {"cleanup": [], "answer": [], "stt": []},
    "disconnected_clis": [],
    "fast_members": [],
    "web_search_service": "auto",
    "web_read_service": "builtin",
    "vision_model": "",
    "pdf_service": "builtin",
    "searxng_url": "",
    "web_search_enabled": True,
    "web_read_enabled": True,
    "vision_enabled": True,
    "pdf_enabled": True,
    "proactive_routines": {},
}

AGENT_TEXT_MAX_CHARS = 100
FAVORITE_ROLES = ("cleanup", "answer", "stt")
MAX_FAVORITES = 50
DISCONNECTABLE_CLIS = CLI_IDS
STT_ENGINES = ("cloud", "local")
WEB_SEARCH_SERVICES = ("auto", "openrouter", "brave", "tavily", "exa", "searxng")
WEB_READ_SERVICES = ("builtin", "jina", "firecrawl", "tavily")
PDF_SERVICES = ("builtin", "openrouter")
ENABLED_SETTINGS = (
    "web_search_enabled",
    "web_read_enabled",
    "vision_enabled",
    "pdf_enabled",
)
URL_MAX_CHARS = 300
_CHOICES: dict[str, tuple[Any, ...]] = {
    "computer_vm_mode": ("shared", "per-bot"),
    "raphael_computer_mode": ("host", "docker"),
    "local_commands_mode": ("ask", "never"),
    "action_mode": ("ask", "direct", "plan", "bypass"),
    "stt_engine": STT_ENGINES,
    "stt_service": ("", *STT_IDS),
    "speech_provider": tuple(SPEECH_PROVIDERS),
    "stt_local_model": tuple(entry.name for entry in LOCAL_STT_MODELS),
    "web_search_service": WEB_SEARCH_SERVICES,
    "web_read_service": WEB_READ_SERVICES,
    "pdf_service": PDF_SERVICES,
}
MODEL_SETTINGS = ("cleanup_model", "stt_cloud_model", "agent_model")
OPTIONAL_MODEL_SETTINGS = ("vision_model", "quick_model", "image_model", "video_model")
_TRIMMED = (*MODEL_SETTINGS, "agent_city")


def _checked(key: str, value: Any) -> Any:
    expected = float if key in _OPTIONAL_AMOUNTS else type(DEFAULTS[key])
    if type(value) is expected:
        return value
    if expected is float and type(value) is int:
        return float(value)
    raise TypeError(f"Setting {key!r} must be a {expected.__name__}, not {type(value).__name__}")


_NULLABLE = ("stt_local_model",)
_OPTIONAL_AMOUNTS = ("monthly_limit_usd",)


def _allowed(key: str, value: Any) -> Any:
    if key == "delegate_parallel" and not 1 <= value <= 64:
        raise ValueError("Sub-workers at once must be between 1 and 64")
    if key == "worker_cost_cap_usd" and (not 0 < value < float("inf")):
        raise ValueError("Task cost must be a positive finite number")
    if key == "routine_webhook_port" and not 0 <= value <= 65535:
        raise ValueError("Webhook port must be between 0 and 65535")
    if key == "proactive_routines" and (set(value) - {"brief", "patrol"} or any(type(item) is not int or item <= 0 for item in value.values())):
        raise ValueError("Built-in routines are kept by key and routine id")
    choices = ("none", "minimal", "low", "medium", "high", "xhigh", "max") if key == "quick_effort" else _CHOICES.get(key)
    if choices is not None and value not in choices:
        raise ValueError(f"Setting {key!r} must be one of {', '.join(str(c) for c in choices)}")
    return value


def _trimmed(key: str, value: str) -> str:
    text = value.strip()
    if not text:
        raise ValueError(f"Setting {key!r} must not be blank")
    if len(text) > AGENT_TEXT_MAX_CHARS:
        raise ValueError(f"Setting {key!r} must be at most {AGENT_TEXT_MAX_CHARS} characters")
    if key in (*MODEL_SETTINGS, *OPTIONAL_MODEL_SETTINGS, "model_favorites") and any(char.isspace() for char in text):
        raise ValueError(f"Setting {key!r} must not contain spaces")
    return text


def _url(key: str, value: str) -> str:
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
    text = value.strip()
    return _trimmed(key, text) if text else ""


def _favorites(value: dict) -> dict[str, list[str]]:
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
    try:
        return _favorites(saved) if type(saved) is dict else _no_favorites()
    except (TypeError, ValueError):
        return _no_favorites()


def _disconnected_clis(value: list) -> list[str]:
    if any(type(name) is not str for name in value):
        raise TypeError("Setting 'disconnected_clis' must be a list of CLI names")
    unknown = [name for name in value if name not in DISCONNECTABLE_CLIS]
    if unknown:
        raise ValueError(f"Setting 'disconnected_clis' has no CLI {unknown[0]!r}")
    return list(dict.fromkeys(value))


def _fast_members(value: list) -> list[int]:
    if any(type(member) is not int or member < 0 for member in value):
        raise ValueError("Setting 'fast_members' must be a list of member ids")
    return list(dict.fromkeys(value))


def _read_fast_members(saved: Any) -> list[int]:
    return list(dict.fromkeys(member for member in saved if type(member) is int and member >= 0)) if type(saved) is list else []


def _read_disconnected_clis(saved: Any) -> list[str]:
    if type(saved) is not list:
        return []
    return list(dict.fromkeys(name for name in saved if type(name) is str and name in DISCONNECTABLE_CLIS))


def checked(key: str, value: Any) -> tuple[str, Any]:
    if key == "first_bot_profile":
        from ..members.store import MemberError, clean_instructions, clean_personality
        cleaners = {"personality": clean_personality, "instructions": clean_instructions}
        if not isinstance(value, dict) or set(value) - set(cleaners):
            raise ValueError("Invalid first Bot profile")
        try:
            return key, {field: cleaners[field](text) for field, text in value.items()}
        except MemberError as error:
            raise ValueError(f"Invalid first Bot profile text: {error}") from None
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
    if key == "stt_model":
        value = value.strip()
    if key == "model_favorites":
        value = _favorites(value)
    if key == "disconnected_clis":
        value = _disconnected_clis(value)
    if key == "fast_members":
        value = _fast_members(value)
    if key == "searxng_url":
        value = _url(key, value)
    if key in OPTIONAL_MODEL_SETTINGS:
        value = _optional_model(key, value)
    if key in (*MODEL_SETTINGS, *OPTIONAL_MODEL_SETTINGS) and value.startswith("cli:"):
        from ..agent.cli.discovery import brain_ref
        if key in ("cleanup_model", "stt_cloud_model") or not brain_ref(value):
            raise ValueError(f"Invalid CLI model for {key}")
    return key, value


def hosted_providers(client) -> set[str]:
    return {"chatgpt", *getattr(client, "api_providers", lambda: ())()}


def api_model(*candidates: object, api_providers=()) -> str:
    for value in candidates:
        if isinstance(value, str) and (model := value.strip()) and not model.startswith("cli:"):
            if not model.startswith("@") or model[1:].partition(":")[0] in api_providers:
                return model
    return ""


class SettingsStore:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def _saved(self, key: str) -> Any:
        row = self._conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return None if row is None else json.loads(row["value"])

    def cli_access(self, name):
        value = self._saved("cli_access." + name)
        return value if isinstance(value, dict) else {}

    def save_cli_access(self, name, access):
        with self._conn:
            self._conn.execute("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)",
                               ("cli_access." + name, json.dumps(access)))

    def _languages(self) -> list[str]:
        saved = self._saved("languages")
        if saved is None:
            return list(DEFAULT_LANGUAGES)
        try:
            return checked_languages("languages", saved)
        except (TypeError, ValueError):
            return list(DEFAULT_LANGUAGES)

    def fill_models(self, source, choices, notify):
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
        return self._conn.execute("SELECT 1 FROM settings WHERE key = ?", (key,)).fetchone() is not None

    def get(self, key: str) -> Any:
        default = DEFAULTS[key]
        if key == "languages":
            return self._languages()
        saved = self._saved(key)
        if key == "local_commands_mode" and saved not in _CHOICES[key]:
            return default
        if key == "model_favorites":
            return _read_favorites(saved)
        if key == "disconnected_clis":
            return _read_disconnected_clis(saved)
        if key == "fast_members":
            return _read_fast_members(saved)
        if key == "project_folders" and isinstance(saved, list):
            from ..folders import PROJECT_LIMIT, project_paths
            return list(project_paths(saved, ignore_invalid=True).values())[:PROJECT_LIMIT]
        if key == "member_work_folder" and isinstance(saved, dict):
            return self._project_selections(saved, self.get("project_folders"))
        if saved is None and key in _NULLABLE and self._conn.execute(
            "SELECT 1 FROM settings WHERE key = ?", (key,)
        ).fetchone():
            return None
        return copy.deepcopy(default) if saved is None else saved

    def set(self, key: str, value: Any, *, in_transaction: bool = False) -> None:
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
        values = copy.deepcopy(DEFAULTS)
        for row in self._conn.execute("SELECT key, value FROM settings"):
            if row["key"] in values:
                values[row["key"]] = json.loads(row["value"])
        values["local_commands_mode"] = self.get("local_commands_mode")
        values["model_favorites"] = _read_favorites(values["model_favorites"])
        values["disconnected_clis"] = _read_disconnected_clis(values["disconnected_clis"])
        values["fast_members"] = _read_fast_members(values["fast_members"])
        values["project_folders"] = self.get("project_folders")
        values["member_work_folder"] = self.get("member_work_folder")
        values["languages"] = self._languages()
        return values
