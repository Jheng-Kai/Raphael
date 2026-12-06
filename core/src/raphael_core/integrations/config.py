import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

logger = logging.getLogger(__name__)

FILE_NAME = "integrations.json"
FORMAT_VERSION = 2

TRANSPORTS = ("stdio", "http")
AUTH_KINDS = ("none", "oauth", "device")

MAX_COMMAND_CHARS = 260
MAX_ARGS = 32
MAX_ARG_CHARS = 500
MAX_PAIRS = 16
MAX_URL_CHARS = 2048
MAX_DESCRIPTION_CHARS = 1000
MAX_SCHEMA_CHARS = 16000
MAX_TITLE_CHARS = 80
DEFAULT_RESULT_SIZE = 50_000
_OLD_DEFAULT_RESULT_SIZE = 8000

_TOOL_NAME = re.compile(r"[A-Za-z0-9_.\-]{1,128}")
_ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
_HEADER_NAME = re.compile(r"[A-Za-z0-9\-]{1,64}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_OPEN_SCHEMA: dict[str, Any] = {"type": "object", "additionalProperties": True}
_EXPLAINING = frozenset(("description", "examples", "example", "title", "$comment", "markdownDescription"))
_NAMED_SCHEMAS = frozenset(("properties", "patternProperties", "$defs", "definitions", "dependentSchemas"))
_LISTED_SCHEMAS = frozenset(("anyOf", "oneOf", "allOf", "prefixItems"))
_ONE_SCHEMA = frozenset(("items", "additionalProperties", "additionalItems", "unevaluatedProperties", "not", "if", "then",
                         "else", "contains", "propertyNames"))


def _current_size(limit: int | None) -> int:
    return DEFAULT_RESULT_SIZE if limit == _OLD_DEFAULT_RESULT_SIZE else limit


@dataclass
class ToolRecord:
    name: str
    description: str
    input_schema: dict[str, Any]
    fingerprint: str
    read_only_hint: bool | None = None
    destructive_hint: bool | None = None
    title: str | None = None
    ui: dict[str, Any] = field(default_factory=dict)
    inputs_fingerprint: str = ""
    idempotent_hint: bool | None = None
    open_world_hint: bool | None = None


@dataclass(frozen=True)
class ToolPin:
    descriptor: str
    inputs: str
    legacy: bool = False
    words: str = ""
    traits: str = ""

    @classmethod
    def of(cls, tool: ToolRecord, *, legacy: bool = False) -> "ToolPin":
        return cls(descriptor_fingerprint(tool, full=not legacy),
                   fingerprint("", "", tool.input_schema) if legacy else tool.inputs_fingerprint, legacy,
                   _words_fingerprint(tool), _traits_fingerprint(tool))

    def description_changed(self, tool: ToolRecord, approved: ToolRecord | None = None) -> bool:
        if self.words:
            return self.words != _words_fingerprint(tool)
        return approved is not None and approved.description != tool.description

    def traits_changed(self, tool: ToolRecord, approved: ToolRecord | None = None) -> bool:
        if self.traits:
            return self.traits != _traits_fingerprint(tool)
        return approved is not None and _traits_fingerprint(approved) != _traits_fingerprint(tool)

    def matches(self, tool: ToolRecord) -> bool:
        return self.descriptor == descriptor_fingerprint(tool, full=not self.legacy)

    def inputs_changed(self, tool: ToolRecord) -> bool:
        inputs = fingerprint("", "", tool.input_schema) if self.legacy else tool.inputs_fingerprint
        return self.inputs != inputs


@dataclass
class ServerConfig:
    id: str
    name: str
    transport: str
    command: str = ""
    args: list[str] = field(default_factory=list)
    url: str = ""
    enabled: bool = True
    env: list[str] = field(default_factory=list)
    headers: list[str] = field(default_factory=list)
    tools: list[ToolRecord] = field(default_factory=list)
    tools_checked_at_ms: int | None = None
    disabled_tools: set[str] = field(default_factory=set)
    auth: str = "none"
    catalog_id: str = ""
    revocation_url: str = ""
    result_size_limit: int = DEFAULT_RESULT_SIZE
    managed_by: str = ""
    header_refs: dict[str, str] = field(default_factory=dict)
    last_used_at: int = 0
    tool_pins: dict[str, ToolPin] | None = None
    has_icon: bool = False

    def accept_initial_tools(self, *, legacy: bool = False) -> None:
        if self.tool_pins is None:
            self.tool_pins = {tool.name: ToolPin.of(tool, legacy=legacy) for tool in self.tools}

    def pin_tools_as_shipped(self) -> None:
        self.tool_pins = {tool.name: ToolPin.of(tool) for tool in self.tools}

    def tool(self, name: str) -> ToolRecord | None:
        return next((tool for tool in self.tools if tool.name == name), None)

    def tool_on(self, tool: ToolRecord) -> bool:
        return tool.name not in self.disabled_tools


def fingerprint(name: str, description: str, schema: Any) -> str:
    canonical = json.dumps(
        {"name": name, "description": description, "schema": schema},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:32]


def descriptor_fingerprint(tool: ToolRecord, *, full: bool = True) -> str:
    fields = {"schema": tool.input_schema, "ui": tool.ui, "read_only": tool.read_only_hint,
              "destructive": tool.destructive_hint, "title": tool.title}
    if full:
        fields.update(inputs=tool.inputs_fingerprint, idempotent=tool.idempotent_hint, open_world=tool.open_world_hint)
    return fingerprint(tool.name, tool.description, fields)


def _words_fingerprint(tool: ToolRecord) -> str:
    return fingerprint("", tool.description, "")


def _traits_fingerprint(tool: ToolRecord) -> str:
    return fingerprint("", "", {"ui": tool.ui, "read_only": tool.read_only_hint, "destructive": tool.destructive_hint,
                                "title": tool.title, "idempotent": tool.idempotent_hint, "open_world": tool.open_world_hint})


def shape_fingerprint(tool: ToolRecord) -> str:
    return fingerprint(tool.name, "", {"schema": tool.input_schema, "ui": tool.ui, "read_only": tool.read_only_hint,
                                       "destructive": tool.destructive_hint, "title": tool.title,
                                       "inputs": tool.inputs_fingerprint, "idempotent": tool.idempotent_hint,
                                       "open_world": tool.open_world_hint})


def _without_words(schema: Any) -> Any:
    if isinstance(schema, list):
        return [_without_words(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    kept: dict[str, Any] = {}
    for key, value in schema.items():
        if key in _EXPLAINING:
            continue
        if key in _NAMED_SCHEMAS and isinstance(value, dict):
            kept[key] = {name: _without_words(item) for name, item in value.items()}
        elif key in _LISTED_SCHEMAS and isinstance(value, list) or key in _ONE_SCHEMA:
            kept[key] = _without_words(value)
        else:
            kept[key] = value
    return kept


def plain_schema(schema: Any) -> Any:
    return _without_words(schema)


def _fits(schema: dict[str, Any]) -> bool:
    return len(json.dumps(schema, ensure_ascii=False)) <= MAX_SCHEMA_CHARS


def kept_schema(schema: dict[str, Any]) -> dict[str, Any]:
    if _fits(schema):
        return schema
    plain = _without_words(schema)
    own, arguments = schema.get("properties"), plain.get("properties")
    if isinstance(own, dict) and isinstance(arguments, dict):
        described = dict(plain)
        described["properties"] = {
            name: {**spec, "description": own[name]["description"]}
            if isinstance(spec, dict) and isinstance(own.get(name), dict) and isinstance(own[name].get("description"), str)
            else spec
            for name, spec in arguments.items()
        }
        if _fits(described):
            return described
    return plain if _fits(plain) else dict(_OPEN_SCHEMA)


def tool_record(
    name: Any,
    description: Any,
    schema: Any,
    read_only_hint: Any = None,
    destructive_hint: Any = None,
    title: Any = None,
    meta: Any = None,
    *,
    idempotent_hint: Any = None,
    open_world_hint: Any = None,
    inputs_fingerprint: Any = None,
) -> ToolRecord | None:
    if not isinstance(name, str) or not _TOOL_NAME.fullmatch(name):
        return None
    text = description.strip() if isinstance(description, str) else ""
    text = text[:MAX_DESCRIPTION_CHARS]
    schema = schema if isinstance(schema, dict) else dict(_OPEN_SCHEMA)
    inputs = inputs_fingerprint if isinstance(inputs_fingerprint, str) and re.fullmatch("[0-9a-f]{32}", inputs_fingerprint) else fingerprint("", "", schema)
    ui = meta.get("ui", {}) if isinstance(meta, dict) else {}
    ui = ui if isinstance(ui, dict) and len(json.dumps(ui)) <= 8000 else {}
    if "visibility" in ui:
        visibility = ui["visibility"]
        ui = {**ui, "visibility": [item for item in visibility if item in ("model", "app")]
              if isinstance(visibility, list) else []}
    kept = kept_schema(schema)
    return ToolRecord(
        name=name,
        description=text,
        input_schema=kept,
        fingerprint=fingerprint(name, text, {"schema": kept, "ui": ui} if ui else kept),
        read_only_hint=read_only_hint if isinstance(read_only_hint, bool) else None,
        destructive_hint=destructive_hint if isinstance(destructive_hint, bool) else None,
        title=(title.strip()[:MAX_TITLE_CHARS] or None) if isinstance(title, str) else None,
        ui=ui,
        inputs_fingerprint=inputs,
        idempotent_hint=idempotent_hint if isinstance(idempotent_hint, bool) else None,
        open_world_hint=open_world_hint if isinstance(open_world_hint, bool) else None,
    )


@dataclass
class NewServer:
    config: ServerConfig
    env: dict[str, str]
    headers: dict[str, str]


def _text(params: dict, name: str, *, limit: int | None) -> str:
    value = params.get(name)
    if not isinstance(value, str):
        raise ValueError(f"{name} must be text")
    value = value.strip()
    if not value:
        raise ValueError(f"{name} must not be empty")
    if limit is not None and len(value) > limit:
        raise ValueError(f"{name} must be at most {limit} characters")
    if _CONTROL.search(value):
        raise ValueError(f"{name} must not contain control characters")
    return value


def _pairs(params: dict, name: str, key_pattern: re.Pattern[str], kind: str) -> dict[str, str]:
    raw = params.get(name)
    if raw is None:
        return {}
    if not isinstance(raw, list) or len(raw) > MAX_PAIRS:
        raise ValueError(f"{name} must be a list of at most {MAX_PAIRS} pairs")
    pairs: dict[str, str] = {}
    for item in raw:
        key = item.get("name") if isinstance(item, dict) else None
        value = item.get("value") if isinstance(item, dict) else None
        if not isinstance(key, str) or not key_pattern.fullmatch(key.strip()):
            raise ValueError(f"A {kind} name is not valid")
        key = key.strip()
        if not isinstance(value, str) or not value:
            raise ValueError(f"The {kind} {key} needs a value")
        if _CONTROL.search(value):
            raise ValueError(f"The {kind} {key} must not contain control characters")
        folded = key.casefold() if kind == "header" else key
        if any((k.casefold() if kind == "header" else k) == folded for k in pairs):
            raise ValueError(f"The {kind} {key} is given twice")
        pairs[key] = value
    return pairs


def _is_loopback(host: str) -> bool:
    if host.casefold() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def checked_url(url: str) -> str:
    parts = urlsplit(url)
    host = parts.hostname
    if parts.scheme not in ("http", "https") or not host:
        raise ValueError("url must be an http or https address")
    if parts.username is not None or parts.password is not None:
        raise ValueError("url must not contain a user name or password: use a header")
    if parts.fragment:
        raise ValueError("url must not contain a fragment")
    if parts.scheme == "http" and not _is_loopback(host):
        raise ValueError("url must be https unless it is on this computer")
    return url


def parse_new_server(params: dict, taken_names: list[str]) -> NewServer:
    name = _text(params, "name", limit=None)
    if any(name.casefold() == other.casefold() for other in taken_names):
        raise ValueError("A plugin with this name exists already")
    transport = params.get("transport")
    if transport not in TRANSPORTS:
        raise ValueError("transport must be stdio or http")
    limit = params.get("result_size_limit", DEFAULT_RESULT_SIZE)
    if type(limit) is not int or not 100 <= limit <= 100000:
        raise ValueError("result_size_limit must be between 100 and 100000")
    config = ServerConfig(id=secrets.token_hex(6), name=name, transport=transport, enabled=False, result_size_limit=_current_size(limit))
    env: dict[str, str] = {}
    headers: dict[str, str] = {}
    if transport == "stdio":
        config.command = _text(params, "command", limit=MAX_COMMAND_CHARS)
        args = params.get("args", [])
        if not isinstance(args, list) or len(args) > MAX_ARGS:
            raise ValueError(f"args must be a list of at most {MAX_ARGS} items")
        for arg in args:
            if not isinstance(arg, str) or len(arg) > MAX_ARG_CHARS or "\x00" in arg:
                raise ValueError("An argument is not valid")
        config.args = list(args)
        env = _pairs(params, "env", _ENV_NAME, "environment variable")
        config.env = list(env)
    else:
        config.url = checked_url(_text(params, "url", limit=MAX_URL_CHARS))
        headers = _pairs(params, "headers", _HEADER_NAME, "header")
        config.headers = list(headers)
    return NewServer(config, env, headers)


def _tool_to_json(tool: ToolRecord) -> dict[str, Any]:
    return {
        "name": tool.name,
        "description": tool.description,
        "input_schema": tool.input_schema,
        "fingerprint": tool.fingerprint,
        "read_only_hint": tool.read_only_hint,
        "destructive_hint": tool.destructive_hint,
        "title": tool.title,
        "ui": tool.ui,
        "inputs_fingerprint": tool.inputs_fingerprint,
        "idempotent_hint": tool.idempotent_hint,
        "open_world_hint": tool.open_world_hint,
    }


def _server_to_json(server: ServerConfig) -> dict[str, Any]:
    return {
        "id": server.id,
        "name": server.name,
        "transport": server.transport,
        "command": server.command,
        "args": server.args,
        "url": server.url,
        "enabled": server.enabled,
        "env": server.env,
        "headers": server.headers,
        "tools": [_tool_to_json(tool) for tool in server.tools],
        "tools_checked_at_ms": server.tools_checked_at_ms,
        "disabled_tools": sorted(server.disabled_tools),
        "auth": server.auth,
        "catalog_id": server.catalog_id,
        "revocation_url": server.revocation_url,
        "result_size_limit": server.result_size_limit,
        "managed_by": server.managed_by,
        "header_refs": server.header_refs,
        "tool_pins": None if server.tool_pins is None else {
            name: {"descriptor": pin.descriptor, "inputs": pin.inputs, **({"legacy": True} if pin.legacy else {}),
                   **({"words": pin.words} if pin.words else {}), **({"traits": pin.traits} if pin.traits else {})}
            for name, pin in server.tool_pins.items()
        },
        **({"last_used_at": server.last_used_at} if server.last_used_at else {}),
        **({"has_icon": True} if server.has_icon else {}),
    }


def _strings(value: Any) -> list[str]:
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def _server_from_json(raw: Any) -> ServerConfig | None:
    if not isinstance(raw, dict):
        return None
    ident, name, transport = raw.get("id"), raw.get("name"), raw.get("transport")
    if not (isinstance(ident, str) and ident and isinstance(name, str) and name):
        return None
    if transport not in TRANSPORTS:
        return None
    server = ServerConfig(
        id=ident,
        name=name,
        transport=transport,
        command=raw["command"] if isinstance(raw.get("command"), str) else "",
        args=_strings(raw.get("args")),
        url=raw["url"] if isinstance(raw.get("url"), str) else "",
        enabled=raw.get("enabled") is not False,
        env=_strings(raw.get("env")),
        headers=_strings(raw.get("headers")),
        auth=raw["auth"] if raw.get("auth") in AUTH_KINDS else "none",
        catalog_id=raw["catalog_id"] if isinstance(raw.get("catalog_id"), str) else "",
        revocation_url=raw["revocation_url"] if isinstance(raw.get("revocation_url"), str) else "",
        managed_by=raw.get("managed_by") if raw.get("managed_by") in ("composio", "google") else "",
        header_refs={"x-api-key": "connectors:composio:key"} if raw.get("managed_by") == "composio" else {},
        last_used_at=raw["last_used_at"] if type(raw.get("last_used_at")) is int else 0,
        has_icon=raw.get("has_icon") is True,
    )
    checked = raw.get("tools_checked_at_ms")
    limit = raw.get("result_size_limit", DEFAULT_RESULT_SIZE)
    server.result_size_limit = _current_size(limit) if type(limit) is int and 100 <= limit <= 100000 else DEFAULT_RESULT_SIZE
    server.tools_checked_at_ms = checked if type(checked) is int else None
    for item in raw.get("tools", []) if isinstance(raw.get("tools"), list) else []:
        if not isinstance(item, dict):
            continue
        tool = tool_record(
            item.get("name"),
            item.get("description"),
            item.get("input_schema"),
            item.get("read_only_hint"),
            item.get("destructive_hint"),
            item.get("title"),
            {"ui": item.get("ui", {})},
            inputs_fingerprint=item.get("inputs_fingerprint"),
            idempotent_hint=item.get("idempotent_hint"),
            open_world_hint=item.get("open_world_hint"),
        )
        if tool is not None:
            server.tools.append(tool)
    if "tool_pins" not in raw:
        if server.tools or server.tools_checked_at_ms is not None:
            server.accept_initial_tools(legacy=True)
    elif isinstance(pins := raw["tool_pins"], dict):
        server.tool_pins = {
            name: ToolPin(pin["descriptor"], pin["inputs"], pin.get("legacy") is True,
                          pin["words"] if isinstance(pin.get("words"), str) else "",
                          pin["traits"] if isinstance(pin.get("traits"), str) else "")
            for name, pin in pins.items()
            if isinstance(pin, dict) and isinstance(pin.get("descriptor"), str) and isinstance(pin.get("inputs"), str)
        }
    elif pins is not None:
        server.tool_pins = {}
    if isinstance(raw.get("disabled_tools"), list):
        server.disabled_tools = set(_strings(raw["disabled_tools"]))
    return server


class ConfigStore:
    def __init__(self, directory: Path) -> None:
        self._path = directory / FILE_NAME
        self._icons = directory.resolve() / "integration-icons"
        self._servers: list[ServerConfig] | None = None

    def _load(self) -> list[ServerConfig]:
        if self._servers is not None:
            return self._servers
        servers: list[ServerConfig] = []
        try:
            text = self._path.read_text(encoding="utf-8")
        except FileNotFoundError:
            text = None
        except OSError as exc:
            logger.warning("Could not read the plugins file: %s", type(exc).__name__)
            text = None
        if text is not None:
            try:
                data = json.loads(text)
                raw_servers = data.get("servers") if isinstance(data, dict) else None
                if not isinstance(raw_servers, list):
                    raise ValueError("no servers")
                for raw in raw_servers:
                    server = _server_from_json(raw)
                    if server is not None and all(server.id != other.id for other in servers):
                        servers.append(server)
            except (ValueError, AttributeError) as exc:
                servers = []
                kind = type(exc).__name__
                try:
                    os.replace(self._path, self._path.with_name(FILE_NAME + ".unreadable"))
                except OSError as error:
                    logger.warning(
                        "The plugins file is not valid (%s) and could not be set aside (%s): the"
                        " next change replaces it",
                        kind,
                        type(error).__name__,
                    )
                else:
                    logger.warning("The plugins file is not valid (%s); it was set aside", kind)
        self._servers = servers
        return servers

    def servers(self) -> list[ServerConfig]:
        return list(self._load())

    def get(self, server_id: str) -> ServerConfig | None:
        return next((server for server in self._load() if server.id == server_id), None)

    def add(self, server: ServerConfig) -> None:
        servers = self._load()
        servers.append(server)
        self.save()

    def remove(self, server_id: str) -> ServerConfig | None:
        servers = self._load()
        gone = self.get(server_id)
        if gone is not None:
            icon = self.icon_path(gone)
            index = servers.index(gone)
            servers.pop(index)
            try:
                self.save()
            except OSError:
                servers.insert(index, gone)
                self._servers = servers
                raise
            try:
                icon.unlink(missing_ok=True)
            except OSError:
                servers.insert(index, gone)
                self.save()
                raise
        return gone

    def icon_path(self, server: ServerConfig) -> Path:
        from ..paths import local_storage_root

        identifier = server.id if re.fullmatch(r"[0-9a-f]{12}", server.id) else hashlib.sha256(server.id.encode()).hexdigest()
        try:
            return local_storage_root(self._icons / identifier)
        except (ValueError, RuntimeError) as exc:
            raise OSError("The icon path is unavailable") from exc

    def set_icon(self, server: ServerConfig, data: bytes | None) -> None:
        from ..bots.homes import atomic

        icon = self.icon_path(server)
        if data is not None:
            atomic(icon, data)
            if not server.has_icon:
                server.has_icon = True
                try:
                    self.save()
                except OSError:
                    server.has_icon = False
                    icon.unlink(missing_ok=True)
                    raise
        elif server.has_icon:
            server.has_icon = False
            try:
                self.save()
            except OSError:
                server.has_icon = True
                raise
            try:
                icon.unlink(missing_ok=True)
            except OSError:
                server.has_icon = True
                self.save()
                raise
        else:
            icon.unlink(missing_ok=True)

    def save(self) -> None:
        data = {"version": FORMAT_VERSION, "servers": [_server_to_json(s) for s in self._load()]}
        temporary = self._path.with_name(FILE_NAME + ".tmp")
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(temporary, self._path)
        except OSError:
            self._servers = None
            raise
