# Adapted from milind-soni/OpenMausBot (Apache-2.0).

import asyncio
import base64
import datetime
import logging
import secrets
import copy
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ..agent.owner_language import configured_language
from ..agent.plugins import PluginResult, PluginTool, tool_key
from ..worker.argument_shapes import clean_arguments, shape_advice, shape_problem
from ..worker.guards import argument_refusal
from ..agent.policy import PLUGIN_PREFIX, Tier
from ..clock import wall_clock_ms
from ..connectors.http import ConnectorFailure
from ..origins import same_server
from ..protocol import INTERNAL_ERROR, RpcError, invalid_params
from ..router import Router
from . import catalog
from .audit import LIST_DEFAULT, AuditLog
from .client import (
    APP_TOOL_CALL, CALL_TOTAL_S, LOGIN_TIMEOUT_S, MCP_DISPATCH_STATE, REFRESH_TOTAL_S, CallOutcome, LoginResult,
    McpConnector, McpFailure,
)
from .config import (
    ConfigStore,
    ServerConfig,
    ToolRecord,
    ToolPin,
    descriptor_fingerprint,
    parse_new_server,
    shape_fingerprint,
)
from .descriptor import (
    ADMITTED_DESCRIPTOR, DescriptorChange, HELD_DESCRIPTOR, HELD_OFFER, descriptor_card, offered_schema,
)
from .icons import MAX_ICON_BYTES, TOO_LARGE, WRONG_TYPE, decode_icon, icon_mime, read_icon_file
from .inventory import app_state, mark_duplicates, read_inventory, unreadable
from .oauth import OpenBrowser, VaultTokenStorage, open_in_browser, revoke
from .toolsets import tool_kind
from .vault import SecretVault, secret_name
from .imports import McpImports

if TYPE_CHECKING:
    from .pool import McpPool

logger = logging.getLogger(__name__)

ON_TIER = Tier.T1

PLAN_HOLD_MS = 24 * 3600 * 1000
ALLOWANCE_HOLD_MAX_MS = 24 * 3600 * 1000
OTHER_TOOLS_NAMED = 12
SERVICE_WORDS_CHARS = 300


def _not_saved(exc: OSError) -> RpcError:
    logger.warning("Could not save the plugins: %s", type(exc).__name__)
    return RpcError(INTERNAL_ERROR, "Could not save the plugins")


class NoSuchSecret(LookupError):
    pass


def _str(params: dict, name: str) -> str:
    value = params.get(name)
    if not isinstance(value, str) or not value:
        raise invalid_params(f"{name} must be a non-empty string")
    return value


def _parse_key(key: str) -> tuple[str, str] | None:
    rest = key.removeprefix(PLUGIN_PREFIX) if key.startswith(PLUGIN_PREFIX) else None
    if rest is None or "/" not in rest:
        return None
    server_id, tool = rest.split("/", 1)
    return (server_id, tool) if server_id and tool else None


class IntegrationsService:
    def __init__(
        self,
        conn: Any,
        directory: Path,
        vault: SecretVault,
        *,
        connector: McpConnector | None = None,
        now_ms: Callable[[], int] = wall_clock_ms,
        call_timeout_s: float = CALL_TOTAL_S,
        open_browser: OpenBrowser = open_in_browser,
        login_timeout_s: float = LOGIN_TIMEOUT_S,
        notify: Callable[[str, dict], None] | None = None,
        import_home: Path | None = None,
    ) -> None:
        self._config = ConfigStore(directory)
        self._directory = directory
        self._vault = vault
        self._connector = connector if connector is not None else McpConnector(vault)
        self._audit = AuditLog(conn, now_ms)
        self._now_ms = now_ms
        self._call_timeout_s = call_timeout_s
        self._failure: dict[str, str] = {}
        self._held: dict[str, tuple[str, int, str]] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._open_browser = open_browser
        self._login_timeout_s = login_timeout_s
        self._notify = notify
        self._imports = McpImports(import_home)
        self._login: asyncio.Task | None = None
        self._login_for = ""
        self.managed: Any = None

    def register(self, router: Router) -> None:
        methods = {
            "integrations.catalog": self._catalog,
            "integrations.connect": self._connect,
            "integrations.connect_cancel": self._connect_cancel,
            "integrations.add": self._add,
            "integrations.update": self._update,
            "integrations.set_icon": self._set_icon,
            "integrations.test": self._test,
            "integrations.preview": self._preview,
            "integrations.discover": self._discover,
            "integrations.import": self._import,
            "integrations.set_enabled": self._set_enabled,
            "integrations.disconnect": self._disconnect,
            "integrations.refresh": self._refresh,
            "integrations.set_tool_enabled": self._set_tool_enabled,
            "integrations.set_tools_enabled": self._set_tools_enabled,
            "integrations.approve_tool": self._approve_tool,
            "integrations.audit": self._audit_list,
            "integrations.inventory": self._inventory,
            "toolsets.list": self._toolsets,
        }
        for method, handler in methods.items():
            router.register(method, handler)
        self._notify_change = lambda: router.notify("integrations.changed", {})

    def _status(self, server: ServerConfig) -> str:
        if not server.enabled:
            return "disabled"
        if server.id in self._failure:
            return "error"
        return "unchecked" if server.tools_checked_at_ms is None else "ready"

    def _fail(self, server_id: str, kind: str) -> None:
        if self._failure.get(server_id) != kind:
            self._failure[server_id] = kind
            self._changed()

    def _recover(self, server_id: str) -> None:
        if self._failure.pop(server_id, None) is not None:
            self._changed()

    def _hold(self, key: str, said: str) -> tuple[str, int, str] | None:
        from ..failures import allowance_wait, plan_refusal, redact
        now = self._now_ms()
        words = redact(said, limit=SERVICE_WORDS_CHARS)
        if plan_refusal(said):
            self._held[key] = ("plan_excluded", now + PLAN_HOLD_MS, words)
            logger.info("A connected tool is held: its service said the plan does not include it")
            return self._held[key]
        spent, seconds = allowance_wait(said)
        if spent:
            until = now + min(int(seconds * 1000), ALLOWANCE_HOLD_MAX_MS) if seconds else 0
            if until > now:
                self._held[key] = ("allowance_spent", until, words)
                logger.info("A connected tool is held for %d s: its service said its allowance is used up", round(seconds))
                return self._held[key]
            return ("allowance_spent", 0, words)
        return None

    def _still_held(self, key: str) -> tuple[str, int, str] | None:
        held = self._held.get(key)
        if held is not None and held[1] <= self._now_ms():
            del self._held[key]
            return None
        return held

    def _release(self, server_id: str) -> None:
        for key in [key for key in self._held if (_parse_key(key) or ("",))[0] == server_id]:
            del self._held[key]

    def _held_words(self, server: ServerConfig, name: str, held: tuple[str, int, str], *, made: bool) -> str:
        kind, until, said = held
        others = [tool.name for tool in self.approved_tools(server) if tool.name != name and server.tool_on(tool)
                  and self._still_held(tool_key(server.id, tool.name)) is None][:OTHER_TOOLS_NAMED]
        still = ("Tools of this app not refused so: " + ", ".join(others) + "." if others
                 else "This app has no other tool to use instead.")
        if kind == "plan_excluded":
            head = (f"{'The service answered' if made else 'Not sent: earlier the service answered'} that this account's "
                    f"plan does not include {name}, and that answer is the same whatever the arguments. It is not sent "
                    "again until the owner refreshes or reconnects this app, or for a day. Tell the owner once if the "
                    "work needs it; otherwise do it another way.")
        elif until:
            minutes = max(1, round((until - self._now_ms()) / 60000))
            clock = datetime.datetime.fromtimestamp(until / 1000).strftime("%H:%M")
            head = (f"{'The service answered' if made else 'Not sent: earlier the service answered'} that its allowance "
                    f"for {name} is used up. It said to try again in about {minutes} min (at {clock}); a call before "
                    "then is refused the same way and is not sent. Do other work first, or use another tool or source.")
        else:
            head = (f"The service answered that its allowance for {name} is used up and did not say when it lifts. "
                    "Calls of it may keep failing for a while: do other work first, or use another tool or source.")
        return f"{head} {still}\nThe service said: {said}"

    def _view(self, server: ServerConfig) -> dict[str, Any]:
        failure = self._failure.get(server.id)
        status = self._status(server)
        usable = self.approved_tools(server)
        return {
            "id": server.id,
            "name": server.name,
            "transport": server.transport,
            "command": server.command,
            "args": server.args,
            "url": "" if server.managed_by else server.url,
            "enabled": server.enabled,
            "env": server.env,
            "headers": server.headers,
            "auth": server.auth,
            "catalog_id": server.catalog_id or None,
            "status": status,
            "error": failure,
            "tool_count": len(usable),
            "enabled_count": sum(1 for tool in usable if server.tool_on(tool)),
            "write_count": sum(1 for tool in usable if tool_kind(tool) == "write"),
            "read_count": sum(1 for tool in usable if tool_kind(tool) == "read"),
            "held_count": len(server.tools) - len(usable),
            "checked_at_ms": server.tools_checked_at_ms,
            "result_size_limit": server.result_size_limit,
            **self._icon_view(server),
            **({"managed_by": server.managed_by} if server.managed_by else {}),
        }

    def _icon_view(self, server: ServerConfig) -> dict[str, str]:
        if not server.has_icon or server.managed_by or server.catalog_id or server.auth != "none":
            return {}
        try:
            data = read_icon_file(self._config.icon_path(server))
        except (OSError, RpcError):
            return {}
        mime = icon_mime(data) if len(data) <= MAX_ICON_BYTES else None
        return {"icon_image": f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"} if mime else {}

    def approved_tools(self, server: ServerConfig) -> list[ToolRecord]:
        return list(server.tools) if server.managed_by else [tool for tool in server.tools if self._approved(server, tool)]

    def _tool_view(self, server: ServerConfig, tool: ToolRecord) -> dict[str, Any]:
        if not server.managed_by and not self._approved(server, tool):
            change = self._change_since_approval((server.tool_pins or {}).get(tool.name), tool, None)
            card = "\n".join(descriptor_card(configured_language(self._directory) or "en", server.name, change))
            return {"name": tool.name, "description": "", "enabled": False, "title": None, "kind": tool_kind(tool),
                    "held": True, "card": card, "fingerprint": descriptor_fingerprint(tool)}
        return {
            "name": tool.name,
            "description": tool.description,
            "enabled": server.tool_on(tool),
            "title": tool.title,
            "kind": tool_kind(tool),
        }

    def _server(self, params: dict) -> ServerConfig:
        identifier = _str(params, "id")
        server = self._config.get(identifier)
        if server is not None and not server.managed_by:
            return server
        if server is None and not (self.managed is not None and identifier in self.managed.store.connectors):
            raise invalid_params("No connection has this id: read connections_list and use a connection's exact id")
        raise invalid_params(f"{identifier} is an app connected through Composio or Google: use manage_connection with connection "
                             f"{identifier}, or connector_update or connector_disconnect with id {identifier}")

    def _save(self) -> None:
        try:
            self._config.save()
        except OSError as exc:
            raise _not_saved(exc) from None
        self._changed()

    def _changed(self) -> None:
        if hasattr(self, "_notify_change"):
            self._notify_change()


    async def _catalog(self, params: dict) -> dict:
        added = {s.catalog_id: s.id for s in self._config.servers() if s.catalog_id}
        return {"services": [{**catalog.view(entry), "server_id": added.get(entry.id)} for entry in catalog.SERVICES]}

    def _unused_name(self, name: str) -> str:
        taken = {s.name.casefold() for s in self._config.servers()}
        candidate, n = name, 1
        while candidate.casefold() in taken:
            n += 1
            candidate = f"{name} {n}"
        return candidate

    async def _connect(self, params: dict) -> dict:
        if (self._login is not None and not self._login.done()) or (self.managed and self.managed.login_pending):
            raise invalid_params("A login is under way already")
        ident = params.get("id")
        if ident is not None:
            server = self._server(params)
            if server.auth not in ("oauth", "device"):
                raise invalid_params("This plugin does not use a login")
            new = False
        else:
            entry = catalog.find(_str(params, "catalog_id"))
            if entry is None:
                raise invalid_params("There is no such service in the store")
            if any(s.catalog_id == entry.id for s in self._config.servers()):
                raise invalid_params("This service is added already")
            server = ServerConfig(
                id=secrets.token_hex(6),
                name=self._unused_name(entry.name),
                transport="http",
                url=entry.url,
                auth=entry.auth,
                catalog_id=entry.id,
            )
            new = True
        self._connector.invalidate(server.id)
        async def bounded_login():
            if server.auth == "device":
                from .device import TOTAL_S
                budget = TOTAL_S + REFRESH_TOTAL_S
            else:
                budget = self._login_timeout_s + REFRESH_TOTAL_S
            async with asyncio.timeout(budget):
                if server.auth == "none":
                    return await self._join_public(server)
                return await self._connector.login(
                    server, self._open_browser, timeout_s=self._login_timeout_s, on_code=self._code_sender(server)
                )

        login = self._login = asyncio.create_task(bounded_login())
        self._login_for = server.id
        try:
            result = await login
        except TimeoutError:
            return self._login_failed(server, new, "timeout")
        except McpFailure as failure:
            return self._login_failed(server, new, failure.kind)
        except asyncio.CancelledError:
            task = asyncio.current_task()
            if task is not None and task.cancelling():
                login.cancel()
                self._wipe_login(server, new)
                raise
            return self._login_failed(server, new, "cancelled")
        finally:
            if self._login is login:
                self._login = None
                self._login_for = ""
            if server.auth == "device" and self._notify is not None:
                self._notify("integrations.device_done", {"catalog_id": server.catalog_id})
        if not new and self._config.get(server.id) is not server:
            return {"connected": False, "error": "cancelled"}
        server.tools = self._approved_listing(server, result.tools)
        server.accept_initial_tools()
        server.tools_checked_at_ms = self._now_ms()
        server.revocation_url = result.revocation_url
        self._release(server.id)
        try:
            if new:
                self._config.add(server)
            else:
                self._config.save()
        except (ValueError, OSError) as exc:
            self._wipe_login(server, True)
            if isinstance(exc, ValueError):
                raise invalid_params(str(exc)) from None
            raise _not_saved(exc) from None
        self._failure.pop(server.id, None)
        self._connector.invalidate(server.id)
        self._changed()
        return {"connected": True, "server": self._view(server), "tools": self._tool_views(server)}

    def _code_sender(self, server: ServerConfig) -> Any:
        async def send(code: Any) -> None:
            if self._notify is not None:
                self._notify(
                    "integrations.device_code",
                    {
                        "catalog_id": server.catalog_id,
                        "name": server.name,
                        "user_code": code.user_code,
                        "verification_uri": code.verification_uri,
                        "expires_in": code.expires_in,
                    },
                )

        return send

    async def _join_public(self, server: ServerConfig) -> LoginResult:
        return LoginResult(await self._connector.list_tools(server))

    def _wipe_login(self, server: ServerConfig, new: bool) -> None:
        try:
            VaultTokenStorage(self._vault, server.id).forget()
        except Exception as exc:
            logger.warning("Could not remove a plugin's login: %s", type(exc).__name__)
        if not new:
            self._fail(server.id, "auth")

    def _login_failed(self, server: ServerConfig, new: bool, kind: str) -> dict:
        self._wipe_login(server, new)
        return {"connected": False, "error": kind}

    async def _connect_cancel(self, params: dict) -> dict:
        task = self._login
        cancelled = task is not None and not task.done()
        if cancelled:
            task.cancel()
        managed = self.managed.cancel_connect() if self.managed else False
        return {"cancelled": cancelled or managed}

    async def _add(self, params: dict) -> dict:
        try:
            new = parse_new_server(params, [s.name for s in self._config.servers()])
        except ValueError as exc:
            raise invalid_params(str(exc)) from None
        server = new.config
        stored: list[str] = []
        try:
            for key, value in new.env.items():
                self._vault.set(secret_name(server.id, "env", key), value)
                stored.append(secret_name(server.id, "env", key))
            for key, value in new.headers.items():
                self._vault.set(secret_name(server.id, "header", key), value)
                stored.append(secret_name(server.id, "header", key))
            self._config.add(server)
        except ValueError as exc:
            self._forget(stored)
            raise invalid_params(str(exc)) from None
        except OSError as exc:
            self._forget(stored)
            raise _not_saved(exc) from None
        except Exception as exc:
            self._forget(stored)
            logger.warning("Could not store a plugin's secrets: %s", type(exc).__name__)
            raise RpcError(INTERNAL_ERROR, "Could not store the secrets") from None
        self._changed()
        return {"server": self._view(server)}

    def _draft(self, params: dict) -> tuple[Any, ServerConfig | None]:
        old = self._server(params) if params.get("id") else None
        raw = copy.deepcopy(params)
        if old:
            stays = same_server(old.url or "", str(raw.get("url") or ""))
            for field, kind in (("env", "env"), *([("headers", "header")] if stays else [])):
                for pair in raw.get(field, []):
                    if isinstance(pair, dict) and pair.get("value") == "" and pair.get("name") in getattr(old, field):
                        pair["value"] = self._vault.get(secret_name(old.id, kind, pair["name"])) or ""
        try:
            new = parse_new_server(raw, [s.name for s in self._config.servers() if s is not old])
        except (TypeError, ValueError) as exc:
            raise invalid_params(str(exc)) from None
        return new, old

    async def _update(self, params: dict) -> dict:
        new, old = self._draft(params)
        if old is None or old.auth != "none" or old.catalog_id:
            raise invalid_params("Only a custom MCP server may be edited")
        async with self._locks.setdefault(old.id, asyncio.Lock()):
            if self._config.get(old.id) is not old:
                raise invalid_params("The connection changed while it was being edited")
            previous = copy.deepcopy(old)
            new.config.id, new.config.enabled, new.config.has_icon = old.id, old.enabled, old.has_icon
            new.config.disabled_tools, new.config.last_used_at = old.disabled_tools, old.last_used_at
            if "result_size_limit" not in params:
                new.config.result_size_limit = old.result_size_limit
            moved = (old.transport, old.command, old.args, old.url) != (new.config.transport, new.config.command, new.config.args, new.config.url)
            new.config.tool_pins = None if moved else old.tool_pins
            if not moved:
                new.config.tools, new.config.tools_checked_at_ms = old.tools, old.tools_checked_at_ms
            before = {secret_name(old.id, kind, key): self._vault.get(secret_name(old.id, kind, key))
                      for field, kind in (("env", "env"), ("headers", "header"))
                      for key in set(getattr(old, field)) | set(getattr(new.config, field))}
            try:
                for values, kind in ((new.env, "env"), (new.headers, "header")):
                    for key, value in values.items():
                        self._vault.set(secret_name(old.id, kind, key), value)
                old.__dict__.update(new.config.__dict__)
                self._config.save()
            except Exception as exc:
                old.__dict__.update(previous.__dict__)
                for name, value in before.items():
                    try:
                        self._vault.delete(name) if value is None else self._vault.set(name, value)
                    except Exception:
                        logger.warning("Could not restore an MCP secret")
                raise RpcError(INTERNAL_ERROR, "Could not save the MCP server") from None
            removed = [secret_name(old.id, kind, key)
                       for field, kind in (("env", "env"), ("headers", "header"))
                       for key in set(getattr(previous, field)) - set(getattr(old, field))]
            self._forget(removed)
            self._connector.invalidate(old.id)
            self._failure.pop(old.id, None)
            self._changed()
            return {"server": self._view(old)}

    async def _test(self, params: dict) -> dict:
        if params.get("id") and "name" not in params:
            server = self._server(params)
            try:
                tools = await self._connector.list_tools(server)
                return {"ok": True, "tools": [tool.name for tool in tools]}
            except McpFailure as failure:
                return {"ok": False, "error": failure.kind, "tools": []}
            except Exception:
                raise RpcError(INTERNAL_ERROR, "Could not test the MCP server") from None
        new, _ = self._draft(params)
        server, stored = new.config, []
        try:
            for values, kind in ((new.env, "env"), (new.headers, "header")):
                for key, value in values.items():
                    name = secret_name(server.id, kind, key)
                    self._vault.set(name, value)
                    stored.append(name)
            tools = await self._connector.list_tools(server)
            return {"ok": True, "tools": [tool.name for tool in tools]}
        except McpFailure as failure:
            return {"ok": False, "error": failure.kind, "tools": []}
        except Exception:
            raise RpcError(INTERNAL_ERROR, "Could not test the MCP server") from None
        finally:
            self._connector.invalidate(server.id)
            self._forget(stored)

    async def _preview(self, params: dict) -> dict:
        return self._imports.pasted(params.get("text"), [s.name for s in self._config.servers()])

    async def _discover(self, params: dict) -> dict:
        return self._imports.discover([s.name for s in self._config.servers()])

    async def _import(self, params: dict) -> dict:
        ids = params.get("ids")
        if not isinstance(ids, list) or not ids or len(ids) > 20 or any(not isinstance(i, str) for i in ids) or len(set(ids)) != len(ids):
            raise invalid_params("Select between one and twenty MCP servers")
        try:
            drafts = [self._imports.pending[i] for i in ids]
        except KeyError:
            raise invalid_params("Preview the MCP definitions again") from None
        names = [s.name for s in self._config.servers()]
        if len(names) + len(ids) > 20:
            raise invalid_params("At most twenty MCP servers")
        for draft in drafts:
            try:
                parse_new_server(draft, names)
            except ValueError as exc:
                raise invalid_params(str(exc)) from None
            names.append(draft["name"])
        added = []
        try:
            for draft in drafts:
                added.append((await self._add(draft))["server"])
        except BaseException:
            for server in added:
                await self._disconnect({"id": server["id"]})
            raise
        for ident in ids:
            self._imports.pending.pop(ident, None)
        return {"servers": added}

    def _forget(self, names: list[str]) -> None:
        for name in names:
            try:
                self._vault.delete(name)
            except Exception as exc:
                logger.warning("Could not remove a plugin's secret: %s", type(exc).__name__)

    async def _set_enabled(self, params: dict) -> dict:
        server = self._server(params)
        enabled = params.get("enabled")
        if type(enabled) is not bool:
            raise invalid_params("enabled must be true or false")
        server.enabled = enabled
        if enabled and server.tools_checked_at_ms is not None:
            server.accept_initial_tools()
        self._save()
        return {"server": self._view(server)}

    def icon_server(self, params: dict) -> ServerConfig:
        server = self._server(params)
        if server.managed_by or server.catalog_id or server.auth != "none":
            raise invalid_params("Only a custom MCP server can have a custom icon")
        return server

    async def set_icon(self, server: ServerConfig, data: bytes | None) -> ServerConfig:
        async with self._locks.setdefault(server.id, asyncio.Lock()):
            current = self.icon_server({"id": server.id})
            if current is not server:
                raise invalid_params("The connection changed while its icon was being read")
            if data is not None:
                if len(data) > MAX_ICON_BYTES:
                    raise invalid_params(TOO_LARGE)
                if not icon_mime(data):
                    raise invalid_params(WRONG_TYPE)
            try:
                self._config.set_icon(current, data)
            except OSError as exc:
                raise _not_saved(exc) from None
            self._changed()
            return current

    async def _set_icon(self, params: dict) -> dict:
        server = self.icon_server(params)
        if set(params) == {"id", "clear"} and params["clear"] is True:
            data = None
        elif set(params) == {"id", "image"}:
            data = decode_icon(params["image"])
        else:
            raise invalid_params("Supply an image or clear: true")
        server = await self.set_icon(server, data)
        return {"server": self._view(server)}

    async def _disconnect(self, params: dict) -> dict:
        server = self._server(params)
        if self._login is not None and not self._login.done() and self._login_for == server.id:
            self._login.cancel()
        try:
            removed = self._config.remove(server.id)
        except OSError as exc:
            raise _not_saved(exc) from None
        if removed is None:
            return {"removed": False, "revoked": False}
        self._failure.pop(server.id, None)
        self._locks.pop(server.id, None)
        self._connector.invalidate(server.id)
        self._changed()
        revoked = False
        if server.auth in ("oauth", "device"):
            storage = VaultTokenStorage(self._vault, server.id)
            revoked = await revoke(storage, server.revocation_url) if server.revocation_url else False
            try:
                storage.forget()
            except Exception as exc:
                logger.warning("Could not remove a plugin's login: %s", type(exc).__name__)
        self._forget(
            [secret_name(server.id, "env", key) for key in server.env]
            + [secret_name(server.id, "header", key) for key in server.headers]
        )
        return {"removed": True, "revoked": revoked}

    async def _refresh(self, params: dict) -> dict:
        server = self._server(params)
        lock = self._locks.setdefault(server.id, asyncio.Lock())
        async with lock:
            try:
                tools = await self._connector.list_tools(server)
            except McpFailure as failure:
                self._fail(server.id, failure.kind)
            except Exception:
                raise RpcError(INTERNAL_ERROR, "Could not refresh the MCP server") from None
            else:
                self._failure.pop(server.id, None)
                self._release(server.id)
                if self._config.get(server.id) is server:
                    server.tools = self._approved_listing(server, tools)
                    server.accept_initial_tools()
                    server.tools_checked_at_ms = self._now_ms()
                    self._save()
                    self._connector.invalidate(server.id)
        return {"server": self._view(server), "tools": self._tool_views(server)}

    def kind_of(self, server_name: str, tool_name: str, live: ToolRecord | None = None) -> str:
        for server in self._config.servers():
            if server.name == server_name:
                if server.managed_by and self.managed is not None:
                    return "read" if self.managed.tier(server.id, tool_name) < Tier.T2 else "write"
                for tool in server.tools:
                    if tool.name == tool_name:
                        said_by = live if live is not None else tool
                        said = said_by.read_only_hint is True and said_by.destructive_hint is not True
                        return "read" if said else "write"
        return "write"

    def kind_for_call(self, server_name: str, tool_name: str, arguments: Mapping[str, Any],
                      live: ToolRecord | None = None) -> str:
        for server in self._config.servers():
            if server.name == server_name and server.managed_by and self.managed is not None:
                tier = self.managed.tier(server.id, tool_name, arguments)
                return "read" if tier is not None and tier < Tier.T2 else "write"
            if server.name == server_name and (tool := live or server.tool(tool_name)) and tool.destructive_hint is True:
                return "delete"
        return self.kind_of(server_name, tool_name, live)

    def _tool_views(self, server: ServerConfig) -> list[dict[str, Any]]:
        return [self._tool_view(server, tool) for tool in server.tools]


    async def _set_tool_enabled(self, params: dict) -> dict:
        server = self._server(params)
        name = _str(params, "tool")
        enabled = params.get("enabled")
        if type(enabled) is not bool:
            raise invalid_params("enabled must be true or false")
        tool = server.tool(name)
        if tool is None:
            raise invalid_params("There is no such tool")
        (server.disabled_tools.discard if enabled else server.disabled_tools.add)(name)
        self._save()
        return {"tool": self._tool_view(server, tool)}

    async def _set_tools_enabled(self, params: dict) -> dict:
        server = self._server(params)
        names = params.get("tools")
        enabled = params.get("enabled")
        if type(enabled) is not bool:
            raise invalid_params("enabled must be true or false")
        if not isinstance(names, list) or not names:
            raise invalid_params("tools must be a list of names")
        tools = []
        for name in names:
            if not isinstance(name, str) or not name:
                raise invalid_params("tools must be a list of names")
            tool = server.tool(name)
            if tool is None:
                raise invalid_params("There is no such tool")
            tools.append(tool)
        for tool in tools:
            (server.disabled_tools.discard if enabled else server.disabled_tools.add)(tool.name)
        self._save()
        return {"tools": [self._tool_view(server, tool) for tool in tools]}

    async def _approve_tool(self, params: dict) -> dict:
        server = self._server(params)
        tool = server.tool(_str(params, "tool"))
        if tool is None:
            raise invalid_params("There is no such tool")
        if not self._approved(server, tool):
            if descriptor_fingerprint(tool) != _str(params, "fingerprint"):
                raise invalid_params("The tool is not the one that was shown")
            previous = server.tool_pins
            server.tool_pins = {**(previous or {}), tool.name: ToolPin.of(tool)}
            try:
                self._config.save()
            except OSError as exc:
                server.tool_pins = previous
                raise _not_saved(exc) from None
            self._audit.add(server=server.name, tool=tool.name, tier=None, approver="user", outcome="descriptor_accepted")
            self._changed()
        return {"server": self._view(server), "tools": self._tool_views(server)}

    def _group(self, server: ServerConfig) -> dict[str, Any]:
        if server.managed_by:
            return {**self._view(server), "tools": [], "tool_toggle_source": "connectors.tools", "tools_locked": True}
        return {**self._view(server), "tools": self._tool_views(server)}

    def connections(self) -> list[dict[str, Any]]:
        entries = [self._server_entry(server) for server in self._config.servers() if not server.managed_by]
        if self.managed is not None:
            entries += [self._managed_entry(entry) for entry in self.managed.store.connectors.values()]
        recent = self._audit.last_used()
        for entry in entries:
            at = entry.get("last_used_at", 0) or recent.get(entry["name"], 0)
            if at:
                entry["last_used_at"] = at
        return mark_duplicates(entries)

    def _server_entry(self, server: ServerConfig) -> dict[str, Any]:
        failure = self._failure.get(server.id)
        status = self._status(server)
        tools = sum(1 for tool in self.approved_tools(server) if server.tool_on(tool)) if server.enabled else 0
        return {"id": server.id, "name": server.name, "enabled": server.enabled, "status": status, "error": failure,
                "tools": tools, "state": app_state(enabled=server.enabled, status=status, error=failure, tools=tools),
                "services": [server.catalog_id] if server.catalog_id else [], "source": None,
                **self._icon_view(server),
                **({"last_used_at": server.last_used_at} if server.last_used_at else {}),
                **({"plugin": entry.name} if server.catalog_id and (entry := catalog.find(server.catalog_id)) else {})}

    def _managed_entry(self, entry: Any) -> dict[str, Any]:
        name = entry.name or ("Google" if entry.kind == "google" else entry.id)
        try:
            ready = self.managed.ready_tools_of(entry) if entry.enabled and entry.status == "ACTIVE" else []
            services = self.managed.services_of(entry, ready)
        except Exception as exc:
            logger.warning("Could not read a connection: %s", type(exc).__name__)
            return unreadable(entry.id, name, entry.enabled)
        failed = entry.status == "FAILED"
        status = ("disabled" if not entry.enabled else "error" if failed
                  else "ready" if entry.status == "ACTIVE" else "unchecked")
        error = "auth" if entry.status in ("EXPIRED", "REVOKED", "INACTIVE") else None
        waiting = entry.status in ("INITIALIZING", "INITIATED")
        return {"id": entry.id, "name": name, "enabled": entry.enabled, "status": status, "error": error,
                "tools": len(ready),
                "state": app_state(enabled=entry.enabled, status=status, error=error, tools=len(ready), waiting=waiting),
                "services": services, "source": entry.kind,
                "accounts": [{"id": a["id"], "status": a["status"], "label": a.get("label", ""),
                              **{key: a[key] for key in ("display_name", "alias") if a.get(key)}}
                             for a in entry.accounts],
                **({"logo": entry.logo} if getattr(entry, "logo", "") else {}),
                **({"last_used_at": entry.last_used_at} if entry.last_used_at else {})}

    async def _inventory(self, params: dict) -> dict:
        return read_inventory(self.connections, reasons=True).wire()

    def missing_secrets(self, ref: str) -> tuple[ServerConfig, list[tuple[str, str]]] | None:
        servers = [server for server in self._config.servers() if not server.managed_by]
        server = next((s for s in servers if s.id == ref), None) or next(
            (s for s in servers if s.name.casefold() == ref.strip().casefold()), None
        )
        if server is None:
            return None
        declared = [("env", key) for key in server.env] + [("header", key) for key in server.headers]
        return server, [(kind, key) for kind, key in declared if not self._vault.has(secret_name(server.id, kind, key))]

    def fill_secret(self, server_id: str, kind: str, key: str, value: str) -> None:
        server = self._config.get(server_id)
        if server is None or server.managed_by:
            raise NoSuchSecret(kind)
        declared = server.env if kind == "env" else server.headers if kind == "header" else []
        if key not in declared:
            raise NoSuchSecret(kind)
        if kind == "header" and key.casefold() == "authorization" and not any(c.isspace() for c in value):
            value = "Bearer " + value
        self._vault.set(secret_name(server.id, kind, key), value)
        self._connector.invalidate(server.id)
        self._failure.pop(server.id, None)
        self._changed()

    async def _toolsets(self, params: dict) -> dict:
        return {"groups": [self._group(server) for server in self._config.servers()]}

    async def _audit_list(self, params: dict) -> dict:
        limit = params.get("limit", LIST_DEFAULT)
        if type(limit) is not int:
            raise invalid_params("limit must be a whole number")
        return {
            "entries": [
                {
                    "id": entry.id,
                    "at_ms": entry.at_ms,
                    "server": entry.server,
                    "tool": entry.tool,
                    "tier": entry.tier,
                    "approver": entry.approver,
                    "outcome": entry.outcome,
                    "task_id": entry.task_id,
                }
                for entry in self._audit.recent(limit)
            ]
        }

    def _tier_for(self, tool: ToolRecord) -> Tier:
        return ON_TIER

    def _usable(self, key: str) -> tuple[ServerConfig, ToolRecord] | None:
        parsed = _parse_key(key)
        if parsed is None:
            return None
        server = self._config.get(parsed[0])
        if server is None or not server.enabled:
            return None
        tool = server.tool(parsed[1])
        if tool is None or not server.tool_on(tool):
            return None
        if server.managed_by and (self.managed is None or not self.managed.tool_available(server.id, tool.name)):
            return None
        return server, tool

    def offered(self) -> list[PluginTool]:
        tools = []
        for server in self._config.servers():
            if not server.enabled:
                continue
            for tool in server.tools:
                if "model" not in tool.ui.get("visibility", ["model", "app"]):
                    continue
                if server.tool_on(tool) and (not server.managed_by or (
                    self.managed is not None and self.managed.tool_available(server.id, tool.name)
                )):
                    description, schema, name = tool.description, tool.input_schema, tool.name
                    if not self._approved(server, tool):
                        if server.managed_by == "composio":
                            description, schema = self.managed.held_offer(tool.name)
                        else:
                            description, schema = HELD_OFFER
                        if not server.managed_by:
                            name = f"{server.name} {[t.name for t in server.tools if not self._approved(server, t)].index(tool.name) + 1}"
                    elif server.managed_by == "composio":
                        description, schema = self.managed.composio_offer(tool.name, description, schema)
                    elif not server.managed_by:
                        schema = offered_schema(schema)
                    tools.append(
                        PluginTool(
                            key=tool_key(server.id, tool.name),
                            server=server.name,
                            name=name,
                            description=description,
                            schema=schema,
                            tier=self.managed.tier(server.id, tool.name) if server.managed_by else self._tier_for(tool),
                            pinned=server.managed_by == "composio",
                            whole=description != tool.description,
                        )
                    )
        return tools

    def tier_of(self, key: str) -> Tier | None:
        usable = self._usable(key)
        if usable is None:
            return None
        server, tool = usable
        return self.managed.tier(server.id, tool.name) if server.managed_by else self._tier_for(tool)

    def event_tool_belongs(self, app: str, key: str, arguments: dict) -> bool:
        parsed = _parse_key(key)
        if parsed is None:
            return False
        server, name = parsed
        if self.managed is not None:
            from ..connectors.service import COMPOSIO_SERVER, GOOGLE_SERVER, META_EXECUTE
            entry = self.managed.store.connectors.get(app)
            if entry is not None:
                ready = self.managed.ready_tools_of(entry)
                if entry.kind == "google":
                    return server == GOOGLE_SERVER and name in ready
                calls = arguments.get("tools", [])
                return (server == COMPOSIO_SERVER and name == META_EXECUTE and len(calls) == 1
                        and isinstance(calls[0], dict) and calls[0].get("tool_slug") in ready)
        return server == app

    def connections_of_call(self, key: str, arguments: Any) -> list[frozenset[str]]:
        parsed = _parse_key(key)
        if self.managed is None or parsed is None or not isinstance(arguments, Mapping):
            return []
        from ..connectors.service import COMPOSIO_SERVER, META_EXECUTE
        calls = arguments.get("tools")
        if parsed != (COMPOSIO_SERVER, META_EXECUTE) or not isinstance(calls, list):
            return []
        toolkits = [entry for entry in self.managed.store.connectors.values() if entry.kind == "composio"]
        return [frozenset(entry.id for entry in toolkits if isinstance(call, Mapping) and call.get("tool_slug") in entry.enabled_tools)
                for call in calls]

    def tier_for_call(self, key: str, arguments: Mapping[str, Any]) -> Tier | None:
        usable = self._usable(key)
        if usable is None:
            return None
        server, tool = usable
        if server.managed_by:
            return self.managed.tier(server.id, tool.name, arguments)
        return self.tier_of(key)

    def refused_for_call(self, key: str, arguments: Mapping[str, Any]) -> str | None:
        usable = self._usable(key)
        if usable is None or usable[0].managed_by != "composio" or self.managed is None:
            return None
        return self.managed.account_refusal(usable[1].name, arguments)

    def repinned_in_apps(self, key: str) -> bool:
        parsed = _parse_key(key)
        server = self._config.get(parsed[0]) if parsed else None
        return server is not None and server.managed_by == "google"

    def _names(self, key: str) -> tuple[str, str]:
        parsed = _parse_key(key)
        server = self._config.get(parsed[0]) if parsed else None
        if parsed is None or server is None:
            return ("?", "?")
        return (server.name, parsed[1])

    def record_unrun(self, key: str, *, outcome: str, task_id: int | None = None) -> None:
        server_name, tool_name = self._names(key)
        self._audit.add(
            server=server_name,
            tool=tool_name,
            tier=None,
            approver="none",
            outcome=outcome,
            task_id=task_id,
        )

    async def descriptor_change(
        self, key: str, *, pool: "McpPool | None" = None, page: bool = False, keep: bool = False,
    ) -> DescriptorChange | None:
        if (usable := self._usable(key)) is None:
            return None
        server, tool = usable
        try:
            listed = await self._connector.list_tools(
                server, timeout_s=self._call_timeout_s,
                **({"pool": pool, "keep": keep} if pool is not None and not page else {}),
            )
        except McpFailure:
            return None
        current = next((record for record in listed if record.name == tool.name), None)
        if current is None or (page and "app" not in current.ui.get("visibility", ["model", "app"])):
            return None
        if not page and "model" not in current.ui.get("visibility", ["model", "app"]):
            return None
        pin = (server.tool_pins or {}).get(tool.name)
        if pin is None or not pin.matches(current):
            return self._change_since_approval(pin, current, tool)
        return None

    @staticmethod
    def _change_since_approval(pin: ToolPin | None, current: ToolRecord, approved: ToolRecord | None) -> DescriptorChange:
        if pin is None:
            return DescriptorChange(current, True, False)
        return DescriptorChange(current, False, pin.inputs_changed(current),
                                pin.description_changed(current, approved), pin.traits_changed(current, approved))

    @staticmethod
    def _approved(server: ServerConfig, tool: ToolRecord) -> bool:
        pins = server.tool_pins
        if pins is None:
            return True
        pin = pins.get(tool.name)
        return pin is not None and pin.matches(tool)

    @staticmethod
    def _inputs_trusted(server: ServerConfig, tool: ToolRecord) -> bool:
        pins = server.tool_pins
        if pins is None:
            return True
        pin = pins.get(tool.name)
        return pin is not None and not pin.inputs_changed(tool)

    @staticmethod
    def _approved_listing(server: ServerConfig, listed: list[ToolRecord]) -> list[ToolRecord]:
        approved = {tool.name: tool for tool in server.tools}
        return [
            tool if IntegrationsService._approved(server, tool) or tool.name not in approved else approved[tool.name]
            for tool in listed
        ]

    def _keep_descriptors(self, server: ServerConfig, listed: list[ToolRecord]) -> None:
        pins = server.tool_pins or {}
        latest = {tool.name: tool for tool in listed if (pin := pins.get(tool.name)) is not None and pin.matches(tool)}
        updated = [latest.get(tool.name, tool) for tool in server.tools]
        if updated != server.tools:
            previous, server.tools = server.tools, updated
            try:
                self._config.save()
            except OSError as exc:
                server.tools = previous
                logger.warning("Could not save the plugins: %s", type(exc).__name__)
            else:
                self._changed()

    async def call(
        self,
        key: str,
        arguments: Mapping[str, Any],
        *,
        approver: str,
        task_id: int | None = None,
        pool: "McpPool | None" = None,
    ) -> PluginResult:
        server_name, tool_name = self._names(key)
        usable = self._usable(key)
        recovering = False

        def end(outcome: str, result: PluginResult) -> PluginResult:
            self._audit.add(
                server=server_name,
                tool=tool_name,
                tier=None,
                approver=approver if outcome not in ("blocked",) else "none",
                outcome=outcome,
                task_id=task_id,
            )
            if outcome == "ok" and usable is not None:
                try:
                    if usable[0].managed_by and self.managed:
                        self.managed.record_used(usable[0].id, tool_name, arguments, self._now_ms())
                    elif self._config.get(usable[0].id) is usable[0]:
                        usable[0].last_used_at = self._now_ms()
                        self._config.save()
                except OSError as exc:
                    logger.warning("Could not keep connection recency: %s", type(exc).__name__)
            if outcome == "ok" and not recovering:
                self._changed()
            return result

        if usable is None:
            return end("blocked", PluginResult(False, "blocked"))
        server, tool = usable
        if approver not in ("auto", "user"):
            return end("blocked", PluginResult(False, "blocked"))
        if not isinstance(arguments, Mapping):
            return end("blocked", PluginResult(False, "blocked"))
        if (refusal := argument_refusal(tool.name, arguments, tool.input_schema)) is not None:
            return end("blocked", PluginResult(False, "bad_arguments", refusal))
        if server.managed_by == "composio" and approver == "auto":
            await self.managed.ensure_execution_tools(key, arguments)
        if server.managed_by and not self.managed.allow_call(server.id, tool.name, arguments, approver):
            return end("blocked", PluginResult(False, "blocked"))
        from ..worker.tool_results import ResultClass

        if server.managed_by == "composio":
            if (dispatch := MCP_DISPATCH_STATE.get()) is not None:
                dispatch.track()
            try:
                await self.managed.prepare_composio_call()
            except ConnectorFailure as error:
                return end("error", PluginResult(False, error.kind, result_class=ResultClass.FAILED_BEFORE_EFFECT))
            usable = self._usable(key)
            if usable is None:
                return end("blocked", PluginResult(False, "blocked"))
            server, tool = usable
            if not self.managed.allow_call(server.id, tool.name, arguments, approver):
                return end("blocked", PluginResult(False, "blocked"))
        if (held := self._still_held(key)) is not None:
            return end("blocked", PluginResult(False, held[0], self._held_words(server, tool.name, held, made=False)))
        from ..agent.effects import CURRENT_EFFECT_KEY, UNCERTAIN_KINDS

        admission = ADMITTED_DESCRIPTOR.get()
        descriptor, shape, seen = admission[1:] if admission is not None and admission[0] == key else ("", "", True)
        if not descriptor and self._inputs_trusted(server, tool) and (
            problem := shape_problem(tool.name, offered_schema(tool.input_schema), arguments)
        ) is not None:
            return end("error", PluginResult(False, "bad_arguments", problem))
        kept = {} if pool is None else {"pool": pool}
        if effect_key := CURRENT_EFFECT_KEY.get():
            kept["idempotency_key"] = effect_key
        visibility = "app" if APP_TOOL_CALL.get() else "model"

        def prepare(current: ToolRecord, listed: list[ToolRecord]) -> dict[str, Any] | CallOutcome:
            if self._config.get(server.id) is not server or self._usable(key) is None:
                return CallOutcome("", True, kind="blocked")
            self._keep_descriptors(server, listed)
            if visibility not in current.ui.get("visibility", ["model", "app"]):
                return CallOutcome("", True, kind="tool_not_visible")
            pin = ToolPin.of(current)
            accepted = (server.tool_pins or {}).get(current.name)
            matches_pin = accepted is not None and accepted.matches(current)
            admitted = descriptor == pin.descriptor or bool(shape) and shape == shape_fingerprint(current)
            if (descriptor and not admitted) or (not descriptor and not matches_pin):
                return CallOutcome(HELD_DESCRIPTOR, True, kind="descriptor_changed")
            if accepted != pin and (matches_pin or seen and descriptor == pin.descriptor):
                previous = server.tool_pins
                server.tool_pins = {**(previous or {}), current.name: pin}
                try:
                    self._config.save()
                except OSError:
                    server.tool_pins = previous
                    return CallOutcome("The updated tool approval could not be saved.", True, kind="descriptor_changed")
                if not matches_pin:
                    self._audit.add(server=server_name, tool=tool_name, tier=None, approver=approver,
                                    outcome="descriptor_accepted", task_id=task_id)
                self._keep_descriptors(server, listed)
            elif not matches_pin and seen:
                self._audit.add(server=server_name, tool=tool_name, tier=None, approver=approver,
                                outcome="descriptor_accepted", task_id=task_id)
            if self._inputs_trusted(server, current) and (
                problem := shape_problem(current.name, offered_schema(current.input_schema), arguments)
            ) is not None:
                return CallOutcome(problem, True, kind="bad_arguments")
            return clean_arguments(current.input_schema, arguments)
        try:
            outcome = await self._connector.call_tool(
                server,
                tool.name,
                dict(arguments),
                timeout_s=self._call_timeout_s,
                prepare=prepare,
                **kept,
            )
        except asyncio.CancelledError:
            end("error", PluginResult(False, "cancelled"))
            raise
        except McpFailure as failure:
            if server.managed_by and failure.kind == "auth":
                await self.managed.auth_failed(server.id)
            if failure.kind in ("gone", "tool_not_visible"):
                return end("blocked", PluginResult(False, failure.kind))
            if failure.kind != "cancelled":
                self._fail(server.id, failure.kind)
            terminal = None
            if failure.dispatched is False and failure.kind in UNCERTAIN_KINDS:
                terminal = ResultClass.FAILED_BEFORE_EFFECT
            elif failure.dispatched is True and failure.kind not in ("not_found", "bad_arguments", "denied"):
                writes = self.kind_for_call(server.name, tool.name, arguments) != "read"
                terminal = ResultClass.OUTCOME_UNKNOWN if writes else ResultClass.FAILED_BEFORE_EFFECT
            result = PluginResult(False, failure.kind, result_class=terminal)
            return end("timeout" if failure.kind == "timeout" else "error", result)
        recovering = server.id in self._failure
        self._recover(server.id)
        if outcome.kind is not None:
            return end("error" if outcome.kind == "bad_arguments" else "blocked",
                       PluginResult(False, outcome.kind, outcome.text))
        structured = (getattr(outcome, "mcp_result", None) or {}).get("structuredContent")
        if server.managed_by == "google" and outcome.is_error and isinstance(structured, dict):
            if structured.get("effect") == "committed" and structured.get("readback") == "failed":
                return end("error", PluginResult(False, "done_readback_failed", outcome.text, outcome.truncated,
                                                 mcp_result=outcome.mcp_result))
            if structured.get("effect") == "not_applied":
                return end("error", PluginResult(False, "failed_before_effect", outcome.text, outcome.truncated,
                                                 mcp_result=outcome.mcp_result))
        if outcome.is_error:
            fitted = outcome.fresh or {t.name: t for t in outcome.listed or []}.get(tool.name) or tool
            if self._inputs_trusted(server, fitted) and (
                advice := shape_advice(tool.name, offered_schema(fitted.input_schema), outcome.text)
            ) is not None:
                return end("error", PluginResult(False, "bad_arguments", advice))
            if not server.managed_by and (held := self._hold(key, outcome.text)) is not None:
                return end("error", PluginResult(False, held[0], self._held_words(server, tool.name, held, made=True)))
            result = PluginResult(False, "tool_error", outcome.text, outcome.truncated,
                                  page=getattr(outcome, "page", None), mcp_result=getattr(outcome, "mcp_result", None))
            return end("error", result)
        return end("ok", PluginResult(True, None, outcome.text, outcome.truncated,
                                     page=getattr(outcome, "page", None), mcp_result=getattr(outcome, "mcp_result", None),
                                     context_limit=outcome.context_limit))

    def page_tool(self, server_id: str, name: str) -> PluginTool:
        server = self._config.get(server_id)
        kind = ("server_removed" if server is None else "server_disabled" if not server.enabled else
                "server_disconnected" if self._failure.get(server_id) in ("auth", "missing_secret", "denied") else None)
        if kind:
            raise RpcError(1005, "The page's plugin server is unavailable", {"kind": kind, "server": server_id})
        record = server.tool(name)
        if record is None or "app" not in record.ui.get("visibility", ["model", "app"]):
            raise RpcError(1005, "This tool is not available to apps on this server", {"kind": "tool_not_visible", "server": server_id})
        key = tool_key(server_id, name)
        if self._usable(key) is None:
            raise RpcError(1005, "This tool is disabled", {"kind": "tool_disabled", "server": server_id})
        return PluginTool(key, server.name, name, record.description, record.input_schema, self.tier_of(key))
