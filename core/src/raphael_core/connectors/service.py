"""Connector RPC contract and managed tool policy, independent of the later UI."""

import asyncio
import json
import logging
import os
import re
import time
from dataclasses import asdict
from datetime import datetime, timezone
from contextvars import ContextVar

from keyring.errors import KeyringError

from .. import keychain
from ..agent.policy import Tier
from ..integrations.config import ServerConfig, ToolPin, tool_record
from ..integrations.descriptor import HELD_OFFER
from ..integrations.oauth import open_in_browser
from ..integrations.toolsets import tool_kind
from ..protocol import INTERNAL_ERROR, RpcError, invalid_params
from .apps import APPS
from .composio import KEY, ComposioClient, segment, trusted_url
from .google import PREFIX, READ_TOOLS, TOOLS, GoogleClient, permitted, scopes_for
from .http import ConnectorFailure
from .mcp import GoogleTools, ManagedMcp
from .router_tools import COMPOSIO_NAME, META, META_EXECUTE, META_READ, SHIPPED, as_shipped, is_shipped, offered_words
from .store import STATUSES, Connector, ConnectorStore
from .toolkits import KEY as NEEDS_KEY, OWN_APP, SIGN_IN, check_values, credentials_of, needs_of_row, plan_of, view_of

MULTI_ACCOUNT = {"enable": True, "max_accounts_per_toolkit": 5, "require_explicit_selection": True}
_SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,99}")
_TOOL = re.compile(r"[A-Za-z0-9_.-]{1,128}")
COMPOSIO_SERVER = "connectors_composio"
GOOGLE_SERVER = "connectors_google"
_CALENDAR_READ = ContextVar("calendar_read", default=None)
logger = logging.getLogger(__name__)
RPC_TIMEOUT_S = 120.0
# How long the app store's list of apps counts as fresh, and the file that keeps the last good one between runs.
CATALOG_TTL_S = 3600
CATALOG_FILE = "connectors-catalog.json"
# A sign-in that was started and not finished is given up after this long (the wait for the browser ends then too),
# and the account Composio made for it goes with it.
WAITING = ("INITIALIZING", "INITIATED")
SIGN_IN_LIMIT_S = 600
# The accounts are read this long after start and then this often, so that one that stopped is told while the apps are shut.
WATCH_FIRST_S = 60
WATCH_EVERY_S = 1200
# A read of the accounts that the window asks for when it opens an app's page is not repeated within this long.
ACCOUNTS_FRESH_S = 30
# What `_signing_in` holds while the built-in Google sign-in waits: the account ids of Composio never look like this.
GOOGLE_SIGN_IN = "google"


def _created_at(value) -> float | None:
    """When Composio made an account, in seconds since 1970, from its `created_at`; None when it says nothing usable."""
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)).timestamp()


def _text(params: dict, key: str, *, optional=False, maximum=1000) -> str:
    value = params.get(key, "" if optional else None)
    if not isinstance(value, str) or (maximum is not None and len(value) > maximum) or any(ord(c) < 32 for c in value) or (not optional and not value.strip()):
        raise invalid_params(f"{key} must be valid text")
    return value.strip()


def _slug(params: dict, key="toolkit") -> str:
    value = _text(params, key)
    if not _SLUG.fullmatch(value):
        raise invalid_params("toolkit must be a lowercase slug")
    return value


def _names(value) -> list[str]:
    if not isinstance(value, list) or len(value) > 5000 or any(not isinstance(t, str) or not _TOOL.fullmatch(t) for t in value):
        raise invalid_params("disabled_tools must be a list of tool names")
    return sorted(set(value))


def _validate(value, schema: dict) -> bool:
    """Validate the small private Google surface before creating a request."""
    kind = schema.get("type")
    types = {"string": str, "integer": int, "boolean": bool, "object": dict, "array": list}
    if kind in types and type(value) is not types[kind]:
        return False
    if kind == "object":
        props = schema.get("properties", {})
        return (all(k in value for k in schema.get("required", []))
                and (schema.get("additionalProperties") is not False or all(k in props for k in value))
                and all(_validate(v, props[k]) for k, v in value.items() if k in props))
    if kind == "array":
        return all(_validate(v, schema.get("items", {})) for v in value)
    if kind == "integer":
        return schema.get("minimum", value) <= value <= schema.get("maximum", value)
    return True


def _kind(tool: dict, toolkit: str) -> str:
    tags = tool.get("tags") if isinstance(tool.get("tags"), list) else []
    if any(tag in tags for tag in ("createHint", "updateHint", "destructiveHint")):
        return "write"
    if "readOnlyHint" in tags:
        return "read"
    name = tool["slug"].removeprefix(toolkit.upper() + "_")
    record = tool_record(name, "", {})
    return tool_kind(record) if record else "write"


class ConnectorsService:
    def __init__(self, directory, vault, integrations, *, transport=None, open_browser=open_in_browser,
                 sleep=asyncio.sleep, now=time.monotonic, poll_timeout=600, google_listener=None, wall=time.time) -> None:
        self.store = ConnectorStore(directory)
        # The list of apps outlives a run: `now` is monotonic and means nothing next time, so the file holds `wall` time.
        self._catalog_path, self._wall = directory / CATALOG_FILE, wall
        self._catalog_read = False  # whether the file was looked at since the key last changed
        # Counts the keys saved: a list fetched with an earlier key is never kept once another key took its place (#320).
        self._key_generation = 0
        self._catalog_renewal: asyncio.Task | None = None
        self._catalog_lock = asyncio.Lock()
        self.vault = vault
        self.hub = integrations
        self.composio = ComposioClient(lambda: vault.get(KEY), transport=transport, now=now)
        self.google = GoogleClient(vault, transport=transport, **({"listener": google_listener} if google_listener else {}))
        self.open_browser, self.sleep, self.now = open_browser, sleep, now
        self.poll_timeout = poll_timeout
        self._lock = asyncio.Lock()
        self._multi_account_session = ""
        self._connect_task: asyncio.Task | None = None
        # Set when the sign-in page of the sign-in under way has been opened for the owner (a card tells a sign-in that is
        # still being set up from one that waits in the browser).
        self.page_opened = asyncio.Event()
        # The accounts a sign-in of this run is waiting for: a read of the list never gives these up before the wait ends.
        self._signing_in: set[str] = set()
        self._tool_catalog: dict[str, list[dict]] = {}
        self._tool_load_locks: dict[str, asyncio.Lock] = {}
        self._store_catalog: tuple[float, dict] | None = None
        self._important: dict[str, set[str]] = {}
        self._notify = lambda: None
        self._tell_lost = lambda entry: None
        # The accounts told as lost in this run: each is told once, and again only after it worked in between.
        self._told_lost: set[str] = set()
        self._watch: asyncio.Task | None = None
        # When the accounts were last read from Composio (`now`), for a read that must not be repeated at once.
        self._read_at: float | None = None
        self._transport = transport
        integrations.managed = self
        integrations._connector.managed_opener = self.open_managed
        # Existing cached tool lists must already obey connector policy before any RPC runs.
        for server in integrations._config.servers():
            if server.managed_by and server.id not in (COMPOSIO_SERVER, GOOGLE_SERVER):
                server.enabled = False
            if server.id == COMPOSIO_SERVER and server.managed_by == "composio":
                self._repin_router(server)

    @staticmethod
    def _repin_router(server) -> None:
        pins = dict(server.tool_pins or {})
        tools = []
        for tool in server.tools:
            pin = pins.get(tool.name)
            shipped_tool = as_shipped(tool) if pin is not None and pin.legacy else None
            if shipped_tool is not None:
                pins[tool.name] = ToolPin.of(shipped_tool)
            tools.append(shipped_tool or tool)
        server.tools, server.tool_pins = tools, pins

    def register(self, router) -> None:
        methods = {"catalog": self.catalog, "categories": self.categories, "toolkit": self.toolkit, "connect": self.connect,
                   "status": self.status, "disconnect": self.disconnect, "tools": self.tools,
                   "set_tools": self.set_tools, "set_key": self.set_key, "reveal_key": self.reveal_key, "label": self.label,
                   "remove_account": self.remove_account,
                   "google.configure": self.google_configure, "google.connect": self.google_connect}
        for name, handler in methods.items():
            router.register("connectors." + name, self._handler(handler, name))
        self._notify = lambda: router.notify("connectors.changed", {})
        self._tell_lost = lambda entry: router.notify("connectors.lost", {"id": entry.id, "name": entry.name or entry.id.split(":", 1)[1]})

    def _handler(self, handler, name):
        async def operation(params):
            # A whole operation has a ceiling, including pagination, lock acquisition and browser launch.
            budget = self.poll_timeout + RPC_TIMEOUT_S if name == "connect" else 120 + RPC_TIMEOUT_S if name == "google.connect" else RPC_TIMEOUT_S
            async with asyncio.timeout(budget):
                # These take the lock themselves, for the steps that need it and never for a wait: a sign-in waits in the browser
                # for up to ten minutes, and nothing else the owner presses may queue behind it.
                if name in {"catalog", "categories", "toolkit", "status", "remove_account", "connect", "disconnect", "reveal_key",
                            "google.configure", "google.connect"}:
                    return await handler(params)
                async with self._lock:
                    return await handler(params)

        async def run(params):
            try:
                if name not in {"connect", "google.connect"}:
                    return await operation(params)
                builtin = self.hub._login
                if self.login_pending or self._lock.locked() or (builtin is not None and not builtin.done()):
                    raise ConnectorFailure("busy")
                self.page_opened.clear()
                task = asyncio.create_task(operation(params))
                self._connect_task = task
                try:
                    return await task
                except asyncio.CancelledError:
                    if asyncio.current_task().cancelling():
                        raise
                    return {"connected": False, "error": "cancelled"}
                finally:
                    if self._connect_task is task:
                        self._connect_task = None
            except TimeoutError:
                return {"ok": False, "error": "timeout", "http_status": None}
            except ConnectorFailure as error:
                return {"ok": False, "error": error.kind, "http_status": error.status or None,
                        **({"stage": error.stage} if error.stage and name in ("connect", "google.connect") else {}),
                        **({"failure": error.diagnostic.wire()} if error.diagnostic else {})}
            except RpcError:
                raise
            except Exception:
                # The router normally logs exception tracebacks; never let secret-bearing
                # vault, browser, callback or HTTP exception messages reach that path.
                raise RpcError(INTERNAL_ERROR, "Connector operation failed") from None
        return run

    async def _open(self, url: str) -> None:
        """Open a sign-in page for the owner. A browser that cannot be opened is its own named failure, never an
        internal error: the exception may carry the link, which is never shown or logged."""
        try:
            await self.open_browser(url)
        except asyncio.CancelledError:
            raise
        except Exception:
            raise ConnectorFailure("browser") from None
        self.page_opened.set()

    @property
    def login_pending(self):
        return self._connect_task is not None and not self._connect_task.done()

    def cancel_connect(self):
        if not self.login_pending:
            return False
        self._connect_task.cancel()
        return True

    def _save(self):
        self.store.save()
        self._notify()
        self.hub._changed()

    def _entry(self, params) -> Connector:
        entry = self.store.connectors.get(_text(params, "id"))
        if entry is None:
            raise invalid_params("There is no such connector")
        return entry

    async def label(self, params):
        entry = self._entry(params)
        account_id, label = _text(params, "account_id"), _text(params, "label")
        if not label or len(label) > 100:
            raise invalid_params("A label needs 1 to 100 characters")
        account = next((a for a in entry.accounts if a["id"] == account_id), None)
        if account is None:
            raise invalid_params("No such connected account")
        account["label"] = label
        self._save()
        return {"connector": self._view(entry)}

    @staticmethod
    def account_view(account, previous=()):
        old = next((a for a in previous if a["id"] == account["id"]), {})
        # Keep only public address metadata; never copy provider tokens or auth state.
        data = account.get("data") if isinstance(account.get("data"), dict) else {}
        address = account.get("email") or data.get("email") or ""
        label = old.get("label") or (address if isinstance(address, str) and len(address) <= 100 else "")
        view = {"id": account["id"], "status": account["status"], "label": label}
        state = account.get("state")
        values = state.get("val") if isinstance(state, dict) else None
        display_name = values.get("displayName") if isinstance(values, dict) else None
        if account["status"] == "ACTIVE" and isinstance(display_name, str) and display_name.strip():
            view["display_name"] = " ".join(display_name.split())[:320]
        elif old.get("display_name"):
            view["display_name"] = old["display_name"]
        alias = account.get("alias", old.get("alias"))
        if isinstance(alias, str) and alias.strip():
            view["alias"] = alias[:320]
        # When Composio made the account: all that tells two accounts without an address or a name apart (a key's account).
        created = _created_at(account.get("created_at")) or old.get("created_at")
        if created:
            view["created_at"] = created
        if account["status"] in WAITING:
            # When a sign-in began: Composio's own created time, else the time Raphael started it. A sign-in nobody can
            # date (one an earlier build left behind) has none, and counts as old.
            since = _created_at(account.get("created_at")) or old.get("since")
            if since:
                view["since"] = since
        return view

    def _stale(self, account) -> bool:
        """Whether a sign-in still waiting has outlived the limit and is not the one being waited for now."""
        if account["status"] not in WAITING or account["id"] in self._signing_in:
            return False
        since = account.get("since")
        return not since or self._wall() - since > SIGN_IN_LIMIT_S

    async def _delete_account(self, account, *, revoke=False) -> None:
        """Give one connected account back to Composio (an ACTIVE one is revoked there too). An account that is already
        gone counts as given back; any other failure is raised and the account stays."""
        try:
            result = await self.composio.request("DELETE", "/connected_accounts/" + segment(account["id"]),
                                                 **({"params": {"revoke_on_delete": "true"}} if revoke else {}))
            if revoke and result.get("success") is not True:
                raise ConnectorFailure("revocation_failed")
        except ConnectorFailure as error:
            if error.kind != "gone":
                raise

    async def _delete_quietly(self, account) -> bool:
        """The same for an account nobody asked about (a sign-in given up): Composio unreachable, or a key the Keychain
        would not give (on a Mac), leaves it for the next read, which tries again; the list it was swept for still answers."""
        try:
            await self._delete_account(account)
        except (ConnectorFailure, KeyringError):
            return False
        return True

    @staticmethod
    def _settle(entry: Connector) -> None:
        """The status of an app from its accounts: connected when any is, else the first one's, else not connected."""
        entry.status = "ACTIVE" if any(a["status"] == "ACTIVE" for a in entry.accounts) else (
            entry.accounts[0]["status"] if entry.accounts else "INACTIVE")

    async def _give_up(self, entry: Connector, account_id: str) -> None:
        """A sign-in that ended without success leaves no account: the one it made, if it is still waiting, goes back to
        Composio and off the list. One that became something else (connected, failed, expired) is not touched."""
        account = next((a for a in entry.accounts if a["id"] == account_id), None)
        if account is not None and account["status"] in WAITING and await self._delete_quietly(account):
            entry.accounts = [a for a in entry.accounts if a["id"] != account_id]

    async def _sweep(self) -> None:
        """Give up every sign-in that waited longer than the limit (the page was closed, or the owner walked away).
        Run whenever the accounts are read; an ACTIVE account is never touched. Composio unreachable: they stay."""
        for entry in self.store.connectors.values():
            if entry.kind != "composio":
                continue
            gone = [a for a in entry.accounts if self._stale(a) and await self._delete_quietly(a)]
            if gone:
                entry.accounts = [a for a in entry.accounts if a not in gone]
                self._settle(entry)
                self._save()

    async def _end_sign_in(self, account_ids) -> bool:
        """Whether one of these accounts is the one a sign-in is waiting for: that sign-in is ended first and its call is
        waited for, so the account it made is given back by the sign-in itself (`_give_up`). Called before the lock is taken:
        the sign-in needs the lock to finish."""
        task = self._connect_task
        if not self._signing_in.intersection(account_ids) or task is None or task.done():
            return False
        task.cancel()
        await asyncio.wait({task}, timeout=RPC_TIMEOUT_S / 2)
        return True

    async def remove_account(self, params):
        """Remove one account of an app. One that is waiting, expired, revoked, failed or not active goes at once; an
        ACTIVE one is revoked at Composio first. The last connected account is the app itself: that is a disconnect.
        Removing the account a sign-in waits for ends that sign-in first (the removal used to queue behind the sign-in's
        lock until it timed out, and the account stayed listed)."""
        ended = await self._end_sign_in([params.get("account_id")])
        async with self._lock:
            return await self._remove_account(params, ended)

    async def _remove_account(self, params, ended):
        entry = self._entry(params)
        account_id = _text(params, "account_id")
        if entry.kind != "composio":
            raise invalid_params("Only an app of Composio has accounts to remove")
        account = next((a for a in entry.accounts if a["id"] == account_id), None)
        if account is None and ended:  # the sign-in just ended gave it back: removed, as asked
            return {"connector": self._view(entry)}
        if account is None:
            raise invalid_params("No such connected account")
        # The list is the last read of Composio, not Composio: counting its connected accounts from it could revoke the
        # only one that works, and an account removed elsewhere is gone as asked.
        listed_active = sum(a["status"] == "ACTIVE" for a in entry.accounts)
        await self._reread()
        account = next((a for a in entry.accounts if a["id"] == account_id), None)
        if account is None:
            return {"connector": self._view(entry)}
        active = account["status"] == "ACTIVE"
        if active and sum(a["status"] == "ACTIVE" for a in entry.accounts) == 1:
            if listed_active > 1:
                # The owner chose one of several on a list that was out of date, and it is the only one that works: nothing is
                # revoked on that. The list they see now is Composio's, and the last connected account is the app (a disconnect).
                return {"connector": self._view(entry)}
            return await self._disconnect(entry)
        await self._delete_account(account, revoke=active)
        entry.accounts = [a for a in entry.accounts if a["id"] != account_id]
        self._settle(entry)
        self._save()
        return {"connector": self._view(entry)}

    def _view(self, entry: Connector) -> dict:
        view = asdict(entry)
        view.pop("auth_config_id", None)
        # With several accounts the newest is said, so that the one a sign-in just made is not guessed.
        dated = [a for a in view["accounts"] if a.get("created_at")]
        if entry.kind == "composio" and len(view["accounts"]) > 1 and dated:
            max(dated, key=lambda a: a["created_at"])["newest"] = True
        if entry.kind == "google":
            view["enabled_tools"] = [name for name in TOOLS if self.tool_available(GOOGLE_SERVER, name)]
        return {**view, "stores_tool_payloads": entry.kind == "composio",
                "payload_retention_days": 365 if entry.kind == "composio" else 0,
                "draft_only_enforced_by": "raphael"}

    async def catalog(self, params):
        # Publish only a complete snapshot; a failed refresh must not replace the last good list.
        if not self.vault.filled(KEY):
            raise ConnectorFailure("missing_key")
        async with self._catalog_lock:
            return await self._catalog()

    async def _catalog(self):
        before = self._store_catalog
        if before is None and not self._catalog_read:
            # A new run starts from the last good list on disk, which answers at once; an old one is renewed after.
            self._catalog_read = True
            saved = await asyncio.to_thread(self._read_saved_catalog)
            if saved is not None and self._store_catalog is None:  # a fetch that finished meanwhile is newer
                before = self._store_catalog = saved
                if self.now() - saved[0] >= CATALOG_TTL_S:
                    self._renew_catalog()
                return saved[1]
            before = self._store_catalog
        renewing = self._catalog_renewal
        if before and renewing is not None and not renewing.done():
            return before[1]
        if before and self.now() - before[0] < CATALOG_TTL_S:
            return before[1]
        return await self._fetch_catalog(before)

    async def _fetch_catalog(self, before):
        generation = self._key_generation
        try:
            items, slugs, cursors = [], set(), set()
            cursor, count, truncated = None, 0, False
            for _ in range(100):
                data = await self.composio.page("/toolkits", {"limit": 500, "sort_by": "usage", "cursor": cursor})
                remaining = 3000 - count
                for item in data["items"][:remaining]:
                    count += 1
                    if not isinstance(item, dict) or not isinstance(item.get("slug"), str):
                        raise ConnectorFailure("protocol")
                    if item["slug"] in slugs:
                        continue
                    slugs.add(item["slug"])
                    meta = item.get("meta") or {}
                    if (not isinstance(meta, dict) or not isinstance(meta.get("categories", []), list)
                            or not isinstance(item.get("auth_schemes", []), list)):
                        raise ConnectorFailure("protocol")
                    # Account state and auth configuration never reach the UI.
                    items.append({"slug": item["slug"], "name": item.get("name", item["slug"]),
                        "description": meta.get("description", ""), "logo": meta.get("logo", ""),
                        "categories": meta.get("categories", []), "tools_count": meta.get("tools_count", 0),
                        # Every app can be added; `needs` says what the owner brings (see `toolkits`).
                        "needs": needs_of_row(item),
                        "no_auth": bool(item.get("no_auth")),
                        "auth_schemes": [str(x).lower() for x in item.get("auth_schemes", [])]})
                next_cursor = data.get("next_cursor")
                if count >= 3000 or not next_cursor:
                    truncated = bool(next_cursor or len(data["items"]) > remaining)
                    break
                if not isinstance(next_cursor, str) or next_cursor in cursors:
                    raise ConnectorFailure("pagination")
                cursors.add(next_cursor)
                cursor = next_cursor
            else:
                raise ConnectorFailure("pagination")
            categories = await self.composio.pages("/toolkits/categories")
            result = {"items": items, "categories": categories, "next_cursor": None,
                      "total_items": len(items), "truncated": truncated, "stale": False,
                      "stores_tool_payloads": True, "payload_retention_days": 365}
            if generation != self._key_generation:
                # Fetched with the key that was replaced meanwhile: given to the one who asked, never kept or saved.
                return result
            self._store_catalog = (self.now(), result)
            await asyncio.to_thread(self._save_catalog, result)
            if generation != self._key_generation:
                # The key was replaced while the file was written: the old key's list leaves the disk as it left memory.
                self._catalog_path.unlink(missing_ok=True)
            return result
        except ConnectorFailure:
            if before and generation == self._key_generation:
                return {**before[1], "stale": True}
            raise

    def _read_saved_catalog(self):
        """The last good list from an earlier run as (monotonic time it was fetched, list), or None; the file is a cache."""
        try:
            raw = json.loads(self._catalog_path.read_text(encoding="utf-8"))
            result, fetched = raw["result"], raw["fetched_at"]
            if (raw.get("version") != 1 or type(fetched) not in (int, float) or not isinstance(result, dict)
                    or not isinstance(result.get("items"), list) or not isinstance(result.get("categories"), list)
                    or not all(isinstance(item, dict) and isinstance(item.get("slug"), str) for item in result["items"])):
                return None
        except (OSError, ValueError, KeyError, TypeError):
            return None
        # A clock that went back counts the list as old.
        age = self._wall() - fetched
        return self.now() - (age if 0 <= age < CATALOG_TTL_S else CATALOG_TTL_S), {**result, "stale": False}

    def _save_catalog(self, result) -> None:
        try:
            temporary = self._catalog_path.with_suffix(".json.tmp")
            temporary.write_text(json.dumps({"version": 1, "fetched_at": self._wall(), "result": result},
                                            separators=(",", ":")), encoding="utf-8")
            os.replace(temporary, self._catalog_path)
        except OSError as exc:
            logger.warning("Could not save the list of apps: %s", type(exc).__name__)

    def _renew_catalog(self) -> None:
        if self._catalog_renewal is None or self._catalog_renewal.done():
            self._catalog_renewal = asyncio.get_running_loop().create_task(self._renew_catalog_now())

    async def _renew_catalog_now(self) -> None:
        before = self._store_catalog
        try:
            async with asyncio.timeout(120):
                result = await self._fetch_catalog(before)
        except (ConnectorFailure, TimeoutError, OSError) as exc:
            # The old list stays, and the next ask tries again and says what went wrong (`stale`).
            logger.info("The list of apps was not renewed: %s", type(exc).__name__)
            return
        if before is None or (result["items"], result["categories"]) != (before[1]["items"], before[1]["categories"]):
            self._notify()

    async def aclose(self) -> None:
        for task in (self._catalog_renewal, self._watch):
            if task is not None and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self._catalog_renewal = self._watch = None
        # A sign-in still waiting in the browser ends here, so that nothing is left half done when the core goes.
        await self._end_sign_in(set(self._signing_in))

    async def categories(self, params):
        return await self.composio.page("/toolkits/categories", cache=True)

    async def reveal_key(self, params):
        """The saved Composio key, for the owner's Settings to show behind an eye (R-VAULT-07); empty when none is saved.
        Only the owner's RPC calls this: no model tool does, and nothing here logs or keeps the key."""
        return {"key": self.vault.get(KEY) or ""}

    async def set_key(self, params, *, card_active=None):
        key = _text(params, "key", optional=True)
        if key.startswith("sk-or-"):
            raise ConnectorFailure("openrouter_key")
        if key.startswith("ck_"):
            raise ConnectorFailure("consumer_key")
        before = self.vault.get(KEY)
        if key:
            probe = ComposioClient(lambda: key, transport=self._transport)
            try:
                await probe.request("GET", "/toolkits", params={"limit": 1})
            except ConnectorFailure as error:
                if error.status in (401, 403):
                    raise ConnectorFailure("auth", error.status) from None
                raise
        if card_active is not None:
            # The card can be cancelled while the provider checks the key. It can only fill an empty vault slot.
            if not card_active():
                raise ConnectorFailure("cancelled")
            if self.vault.filled(KEY):
                return {"configured": True}
        if key != before:
            self._key_generation += 1
            self._remove_managed(COMPOSIO_SERVER)
            self.store.session_id, self.store.config_version = "", None
            self._multi_account_session = ""
            self.store.connectors = {k: v for k, v in self.store.connectors.items() if v.kind != "composio"}
            if key:
                self.vault.set(KEY, key)
            else:
                self.vault.delete(KEY)
            self.composio._cache.clear()
            self._store_catalog = None
            self._catalog_read = False
            self._catalog_path.unlink(missing_ok=True)
            self._tool_catalog.clear()
            self._important.clear()
        self._save()
        return {"configured": bool(key)}

    def _config(self):
        active = {c.id.split(":", 1)[1]: c for c in self.store.connectors.values()
                  if c.kind == "composio" and c.status == "ACTIVE" and c.enabled}
        config = {"toolkits": {"enable": sorted(active)},
                  "tools": {slug: {"disable": c.disabled_tools} for slug, c in active.items()},
                  "multi_account": MULTI_ACCOUNT,
                  "manage_connections": {"enable": False}, "workbench": {"enable": False},
                  "proxy_execute": {"enable": False}}
        # An app added with a key, or with a developer app of the owner's own, signs in through its auth config.
        own = {slug: c.auth_config_id for slug, c in active.items() if c.auth_config_id}
        return {**config, "auth_configs": own} if own else config

    async def _session(self):
        data = None
        if self.store.session_id:
            try:
                data = await self.composio.request("GET", "/tool_router/session/" + segment(self.store.session_id))
            except ConnectorFailure as error:
                if error.kind != "gone":
                    raise
        created = data is None
        if created:
            data = await self.composio.request("POST", "/tool_router/session", json={"user_id": self.store.user_id, **self._config()})
        ident = data.get("session_id", self.store.session_id)
        if not isinstance(ident, str) or not ident:
            raise ConnectorFailure("protocol")
        url = trusted_url(data.get("mcp", {}).get("url", ""))
        self.store.session_id = ident
        self.store.config_version = data.get("config_version")
        if created or (data.get("config") or {}).get("multi_account") == MULTI_ACCOUNT:
            self._multi_account_session = ident
        self._save()
        await self._install_composio(url, refresh=False)
        return data

    async def _patch(self, config=None, *, refresh=True):
        if not self.store.session_id:
            await self._session()
        config = ({**self._config(), "search": {"enable": True}, "execute": {"enable_multi_execute": True}}
                  if config is None else config)
        data = await self.composio.patch(self.store.session_id, config, self.store.config_version)
        self.store.config_version = data.get("config_version", self.store.config_version)
        self._save()
        server = self.hub._config.get(COMPOSIO_SERVER)
        if server and refresh:
            await self._install_composio(server.url)
        if config.get("multi_account") == MULTI_ACCOUNT:
            self._multi_account_session = self.store.session_id

    async def _install_composio(self, url, *, refresh=True):
        server = self.hub._config.get(COMPOSIO_SERVER)
        active = any(c.kind == "composio" and c.status == "ACTIVE" for c in self.store.connectors.values())
        if server is None:
            server = ServerConfig(id=COMPOSIO_SERVER, name=COMPOSIO_NAME, transport="http", url=url,
                headers=["x-api-key"], managed_by="composio", header_refs={"x-api-key": KEY}, enabled=False)
            self.hub._config.add(server)
        if server.url != url:
            self.hub._connector.invalidate(server.id)
        server.url, server.enabled = url, active
        if active and refresh:
            try:
                listed = await self.hub._connector.list_tools(server)
                approved = {tool.name: tool for tool in server.tools}
                pins = dict(server.tool_pins or {})
                tools = []
                for tool in listed:
                    if is_shipped(tool):
                        pins[tool.name] = ToolPin.of(tool)
                        tools.append(tool)
                    else:
                        tools.append(approved.get(tool.name, tool))
                server.tools, server.tool_pins = tools, pins
                server.tools_checked_at_ms = self.hub._now_ms()
            except Exception:
                server.enabled = False
                self.hub._config.save()
                raise ConnectorFailure("mcp_unavailable") from None
        self.hub._config.save()
        self.hub._changed()

    def needs_cached(self, slug: str) -> str | None:
        """What an app of the catalog needs, from the list the store last read (None: it was never read)."""
        if self._store_catalog is None:
            return None
        return next((item["needs"] for item in self._store_catalog[1]["items"] if item["slug"] == slug), None)

    async def toolkit(self, params):
        """What adding the toolkit asks of the owner and where they find it: the fields, never a value."""
        slug = _slug(params)
        data = await self.composio.request("GET", "/toolkits/" + segment(slug))
        return view_of(slug, str(data.get("name") or slug), plan_of(data))

    async def _auth_config(self, slug, name, plan, values) -> str:
        """The auth config Composio keeps for this app: the owner's key goes to Composio here and nowhere else
        (the owner's developer app, when it is that). Its id is all that stays."""
        body = {"toolkit": {"slug": slug}, "auth_config": {
            "type": "use_custom_auth", "authScheme": plan["scheme"] or "API_KEY", "name": f"Raphael {name}"[:60],
            "credentials": credentials_of(plan, values, "app")}}
        try:
            data = await self.composio.request("POST", "/auth_configs", json=body, hide=values.values())
        except ConnectorFailure as error:
            raise ConnectorFailure("key_rejected" if error.kind == "invalid_request" else error.kind, error.status) from None
        ident = (data.get("auth_config") or {}).get("id")
        if not isinstance(ident, str) or not ident:
            raise ConnectorFailure("protocol")
        return ident

    async def _forget_auth_config(self, ident: str) -> None:
        """Give an auth config back to Composio (one that was made for an add that did not finish, or whose app is gone)."""
        if ident:
            try:
                await self.composio.request("DELETE", "/auth_configs/" + segment(ident))
            except ConnectorFailure:
                pass

    async def connect(self, params):
        slug = _slug(params)
        details = await self.composio.request("GET", "/toolkits/" + segment(slug))
        plan = plan_of(details)
        if details.get("no_auth") or details.get("composio_managed_auth_schemes"):
            return await self._connect_link(slug, details, params)
        values = params.get("fields")
        problem = check_values(plan, {} if values is None else values)
        if problem == "bad_fields":
            raise invalid_params("fields must be text for the fields the app asks for")
        if problem and plan["needs"] != SIGN_IN:
            # Nothing was given (or too little): the window asks for it before it asks to connect.
            raise ConnectorFailure("needs_key" if plan["needs"] == NEEDS_KEY else "needs_own_app")
        before = self.store.connectors.get("composio:" + slug)
        auth_id = await self._auth_config(slug, str(details.get("name") or slug), plan, values or {})
        connected = False
        try:
            if plan["needs"] == NEEDS_KEY:
                async with self._lock:
                    result = await self._connect_key(slug, details, plan, values, auth_id, *self._replacing(params))
            else:
                result = await self._connect_link(slug, details, params, auth_id=auth_id)
            connected = bool(result.get("connected"))
            return result
        finally:
            if not connected:
                await self._forget_auth_config(auth_id)
            elif before is not None and before.auth_config_id and before.auth_config_id != auth_id:
                await self._forget_auth_config(before.auth_config_id)

    async def _connect_key(self, slug, details, plan, values, auth_id, replace=(), again=False):
        """Add an app that signs in with the owner's own key: Composio makes the account from it, here, at once. With
        `again` (a card or a row that connects the app anew) the account it made takes the place of the app's earlier ones
        (`_replace`), so that a new key never leaves a second account beside the old one."""
        await self._session()
        state = {"authScheme": plan["scheme"] or "API_KEY", "val": {**credentials_of(plan, values, "account"), "status": "ACTIVE"}}
        try:
            made = await self.composio.request("POST", "/connected_accounts", hide=list(values.values()), json={
                "auth_config": {"id": auth_id}, "connection": {"user_id": self.store.user_id, "state": state}})
        except ConnectorFailure as error:
            raise ConnectorFailure("key_rejected" if error.kind == "invalid_request" else error.kind, error.status) from None
        state = values = None  # the key leaves this call with the request
        account_id = made.get("id")
        if not isinstance(account_id, str) or not account_id:
            raise ConnectorFailure("protocol")
        status = "INITIALIZING"
        try:
            for _ in range(10):
                account = await self.composio.request("GET", "/connected_accounts/" + segment(account_id))
                status = account.get("status")
                if status not in STATUSES:
                    raise ConnectorFailure("protocol")
                if status != "INITIALIZING":
                    break
                await self.sleep(1)
            if status != "ACTIVE":
                raise ConnectorFailure("key_rejected")
        except BaseException:
            try:
                await self.composio.request("DELETE", "/connected_accounts/" + segment(account_id), params={"revoke_on_delete": "true"})
            except ConnectorFailure:
                pass
            raise
        ident = "composio:" + slug
        entry = self.store.connectors.setdefault(ident, Connector(ident, "composio"))
        entry.name = details.get("name", slug)
        entry.description = (details.get("meta") or {}).get("description", "")
        entry.logo = (details.get("meta") or {}).get("logo", "")
        entry.status, entry.auth_config_id = "ACTIVE", auth_id
        # The accounts the app had stay on the list (Composio keeps them, and the next read would bring them back) unless
        # the new one takes their place.
        entry.accounts = [a for a in entry.accounts if a["id"] != account_id] + [self.account_view(account, entry.accounts)]
        await self._replace(entry, account_id, list(replace), again=again)
        self._save()
        await self._load_tools(entry)
        await self._patch()
        return {"connected": True, "connector": self._view(entry)}

    @staticmethod
    def _replacing(params) -> tuple[list[str], bool]:
        """The accounts a sign-in is for to take the place of (`replace`) and whether it is the app's sign-in `again`."""
        replace = params.get("replace", [])
        if not isinstance(replace, list) or len(replace) > 20 or any(not isinstance(i, str) or not i for i in replace):
            raise invalid_params("replace must be a list of account ids")
        again = params.get("again", False)
        if type(again) is not bool:
            raise invalid_params("again must be boolean")
        return replace, again

    async def _connect_link(self, slug, details, params, *, auth_id=""):
        """Add an app the owner signs in to in the browser: Composio's own login, or the OAuth app of the owner's own
        (`auth_id`, an auth config Composio keeps with its id and secret)."""
        body = {"toolkit": slug}
        if "alias" in params:
            body["alias"] = _text(params, "alias")
        replace, again = self._replacing(params)
        connected = permitted = False
        try:
            # The lock is taken to set the sign-in up and to finish it, never for the wait between: the owner goes on working
            # in the apps while the browser waits, and whatever they do meanwhile is the state the sign-in leaves.
            async with self._lock:
                await self._session()
                before = self._config()
                pending = {**before, "toolkits": {"enable": sorted(set(before["toolkits"]["enable"]) | {slug})}}
                if auth_id:
                    pending["auth_configs"] = {**before.get("auth_configs", {}), slug: auth_id}
                # The toolkit must be permitted before the provider can issue a login link.
                permitted = True
                await self._patch(pending, refresh=False)
                link = await self.composio.request("POST", "/tool_router/session/" + segment(self.store.session_id) + "/link", json=body)
                url = trusted_url(link.get("redirect_url", ""))
                account_id = link.get("connected_account_id")
                if not isinstance(account_id, str) or not account_id:
                    raise ConnectorFailure("protocol")
                ident = "composio:" + slug
                entry = self.store.connectors.setdefault(ident, Connector(ident, "composio"))
                entry.name = details.get("name", slug)
                entry.description = (details.get("meta") or {}).get("description", "")
                entry.logo = (details.get("meta") or {}).get("logo", "")
                prior_active = entry.status == "ACTIVE"
                entry.status = "INITIALIZING"
                entry.accounts = [a for a in entry.accounts if a["id"] != account_id] + [
                    {"id": account_id, "status": "INITIALIZING", "since": self._wall()}]
                self._signing_in.add(account_id)
                self._save()
            try:
                await self._open(url)
                deadline = self.now() + self.poll_timeout
                while self.now() < deadline:
                    account = await self.composio.request("GET", "/connected_accounts/" + segment(account_id))
                    status = account.get("status")
                    if status not in STATUSES:
                        raise ConnectorFailure("protocol")
                    if account.get("id") != account_id:
                        raise ConnectorFailure("account_mismatch")
                    if account.get("toolkit", {}).get("slug", slug) != slug:
                        raise ConnectorFailure("account_mismatch")
                    entry.accounts = [a for a in entry.accounts if a["id"] != account_id] + [self.account_view(account, entry.accounts)]
                    entry.status = "ACTIVE" if prior_active else status
                    self._save()
                    if status == "ACTIVE":
                        async with self._lock:
                            if auth_id:
                                entry.auth_config_id = auth_id
                            await self._replace(entry, account_id, replace, again=again)
                            self._save()
                            await self._load_tools(entry)
                            await self._patch()
                        connected = True
                        return {"connected": True, "connector": self._view(entry)}
                    if status not in ("INITIALIZING", "INITIATED"):
                        return {"connected": False, "error": status.lower(), "connector": self._view(entry)}
                    await self.sleep(2)
                entry.status = "ACTIVE" if prior_active else "EXPIRED"
                # Nobody finished it: the account Composio made for it goes back, so none is left waiting.
                async with self._lock:
                    await self._give_up(entry, account_id)
                    self._save()
                return {"connected": False, "error": "timeout", "connector": self._view(entry)}
            except BaseException:
                entry.status = "ACTIVE" if prior_active else "INACTIVE"
                # Closed, cancelled or failed on the way: the same.
                async with self._lock:
                    await self._give_up(entry, account_id)
                    self._save()
                raise
            finally:
                self._signing_in.discard(account_id)
        finally:
            if permitted and not connected:
                # Take the toolkit's permission back on refusal, timeout or cancellation. What the apps are now says what is
                # permitted (an app the owner switched off or took away while the sign-in waited stays so), not what they were.
                async with self._lock:
                    await self._patch(self._config(), refresh=False)

    async def _replace(self, entry: Connector, new_id: str, replace: list[str], *, again: bool = False) -> None:
        """A sign-in again takes the place of the accounts it was for: the new account keeps the name the owner gave the old
        one, and each old one goes back to Composio and off the list, so that signing in again never leaves a second account
        beside a dead one. Composio makes a new account for every sign-in, so this is the only way the old one goes.

        `replace` names the accounts (a row's own 重新登入). `again` (重新登入 on the app, a card that reconnects) lets the
        core choose from what it holds now rather than from a list the window drew earlier, which may be older than the last
        read: every account that stopped working. A connected account is never taken, except the app's only other one when
        the sign-in is `again`: signing in again to an app with one login is that login again (its tools may have been
        refused while Composio still reads it as connected). One Composio cannot take back stays as it was."""
        new = next((a for a in entry.accounts if a["id"] == new_id), None)
        others = [a for a in entry.accounts if a["id"] != new_id and a["status"] not in WAITING]
        only = others[0]["id"] if again and len(others) == 1 else None
        wanted = [a for a in others if (a["id"] in replace if replace else again) and (a["status"] != "ACTIVE" or a["id"] == only)]
        kept = 0
        for old in wanted:
            try:
                await self._delete_account(old)
            except ConnectorFailure:
                kept += 1
                continue
            if new is not None and old.get("label"):
                new["label"] = old["label"]
            entry.accounts.remove(old)
            self._told_lost.discard(old["id"])
        if wanted:
            logger.info("A sign-in again to %s took the place of %d account(s); %d could not be given back",
                        entry.id, len(wanted) - kept, kept)
        self._settle(entry)

    async def ensure_tools(self, entry):
        """Load provider classification hints once per toolkit, including after restart."""
        if entry.kind != "composio" or entry.id in self._tool_catalog:
            return
        async with self._tool_load_locks.setdefault(entry.id, asyncio.Lock()):
            if entry.id not in self._tool_catalog:
                await self._load_tools(entry)

    async def _load_tools(self, entry):
        slug = entry.id.split(":", 1)[1]
        if entry.id not in self._important:
            featured = await self.composio.pages("/tools", {"toolkit_slug": slug, "limit": 1000, "important": "true"})
            self._important[entry.id] = {t["slug"] for t in featured if isinstance(t.get("slug"), str)}
        tools = await self.composio.pages("/tools", {"toolkit_slug": slug, "limit": 1000})
        checked = [t for t in tools if isinstance(t, dict) and isinstance(t.get("slug"), str) and _TOOL.fullmatch(t["slug"])]
        # New tools are on by default; only the owner's explicit exclusions persist.
        entry.enabled_tools = sorted({t["slug"] for t in checked} - set(entry.disabled_tools))
        self._tool_catalog[entry.id] = checked
        self._save()

    async def tools(self, params):
        entry = self._entry(params)
        if entry.kind == "google":
            items = [{"slug": name, "name": name, "description": description,
                      "enabled": name not in entry.disabled_tools and permitted(name, entry.granted_scopes, entry.draft_only)
                          and permitted(name, scopes_for(entry.gmail, entry.calendar), entry.draft_only),
                      "kind": "read" if name in READ_TOOLS else "write"}
                     for name, (description, _) in TOOLS.items()]
        else:
            await self._load_tools(entry)
            items = [{"slug": t["slug"], "name": t.get("name", t["slug"]), "description": t.get("description", ""),
                      "tags": t.get("tags", []), "enabled": t["slug"] in entry.enabled_tools,
                      "kind": _kind(t, entry.id.split(":", 1)[1]),
                      "important": t["slug"] in self._important.get(entry.id, set())}
                     for t in self._tool_catalog[entry.id]]
        return {"items": items, "total_items": len(items)}

    async def set_tools(self, params):
        entry = self._entry(params)
        names = _names(params.get("disabled_tools", entry.disabled_tools))
        enabled = params.get("enabled", entry.enabled)
        if type(enabled) is not bool:
            raise invalid_params("enabled must be boolean")
        if entry.kind == "google":
            known = set(TOOLS)
        elif "disabled_tools" not in params:
            # A service switch preserves tool decisions and can narrow access offline.
            known = set(entry.enabled_tools) | set(entry.disabled_tools)
        else:
            await self._load_tools(entry)
            known = {t["slug"] for t in self._tool_catalog[entry.id]}
        if set(names) - known:
            raise invalid_params("Unknown tool name")
        before = set(entry.disabled_tools)
        draft_only = params.get("draft_only", entry.draft_only)
        if type(draft_only) is not bool:
            raise invalid_params("draft_only must be boolean")
        # This is a local policy and takes effect even if the remote PATCH is unavailable.
        entry.draft_only = draft_only
        # A failed remote update must never undo a local switch-off.
        entry.enabled = entry.enabled and enabled
        # Narrow locally before a network call. Broaden only after PATCH succeeds.
        entry.disabled_tools = sorted(before | set(names))
        entry.enabled_tools = sorted(known - set(entry.disabled_tools))
        self._save()
        if entry.kind == "composio":
            await self._session()
            config = self._config()
            if entry.status == "ACTIVE" and enabled:
                config["toolkits"]["enable"] = sorted(set(config["toolkits"]["enable"]) | {entry.id.split(":", 1)[1]})
                config["tools"][entry.id.split(":", 1)[1]] = {"disable": names}
            result = await self.composio.patch(self.store.session_id, config, self.store.config_version)
            self.store.config_version = result.get("config_version", self.store.config_version)
        entry.disabled_tools, entry.enabled_tools = names, sorted(known - set(names))
        entry.enabled = enabled
        self.hub._connector.invalidate(COMPOSIO_SERVER if entry.kind == "composio" else GOOGLE_SERVER)
        self._save()
        return {"connector": self._view(entry)}

    def views(self) -> list[dict]:
        return [self._view(c) for c in self.store.connectors.values()]

    async def status(self, params):
        refresh = params.get("refresh", True)
        if type(refresh) is not bool:
            raise invalid_params("refresh must be boolean")
        accounts = params.get("accounts", False)
        if type(accounts) is not bool:
            raise invalid_params("accounts must be boolean")
        if accounts and not refresh:
            # The window drew what is stored; this reads only the accounts, as the watch does and not more than twice a minute,
            # so that one removed or changed elsewhere is not kept on the page.
            try:
                await self.watch_once(fresh_for=ACCOUNTS_FRESH_S)
            except KeyringError:
                pass
        configured = await asyncio.to_thread(self.vault.filled, KEY)
        if refresh and configured and not self._lock.locked() and not self.login_pending:
            async with self._lock:
                await self._read_accounts()
                await self._session()
                await self.composio.pages("/tool_router/session/" + segment(self.store.session_id) + "/toolkits",
                                          {"is_connected": "true", "limit": 50})
                await self._patch()
                self._save()
        elif configured and not self._lock.locked() and any(
                self._stale(a) for c in self.store.connectors.values() if c.kind == "composio" for a in c.accounts):
            async with self._lock:
                await self._sweep()
        google = self.hub._config.get(GOOGLE_SERVER)
        if ("google" in self.store.connectors and google is not None and not self._lock.locked()
                and google.tools != self._shipped_google()):
            async with self._lock:
                await self.sync_google()
                self._save()
        composio_configured, google_configured = await asyncio.gather(
            asyncio.to_thread(self.vault.filled, KEY), asyncio.to_thread(self.vault.filled, PREFIX + "client_id"))
        return {"connectors": self.views(),
                "composio_configured": composio_configured,
                "google_configured": google_configured,
                "duplicate_google_paths": "google" in self.store.connectors and any(
                    c.id in ("composio:gmail", "composio:googlecalendar") and c.status == "ACTIVE"
                    for c in self.store.connectors.values())}

    async def _read_accounts(self) -> None:
        """Every app's accounts as Composio has them now (under the lock). A sign-in nobody finished is given back, and an
        account that was connected and has stopped working (expired, failed, revoked, gone) is told to the window once."""
        before = {c.id: {a["id"]: a["status"] for a in c.accounts} for c in self.store.connectors.values() if c.kind == "composio"}
        accounts = await self.composio.pages("/connected_accounts", {"user_ids": self.store.user_id, "limit": 500})
        self._read_at = self.now()
        by_slug = {}
        for account in accounts:
            slug = account.get("toolkit", {}).get("slug")
            status = account.get("status")
            if isinstance(slug, str) and status in STATUSES and isinstance(account.get("id"), str):
                prior = self.store.connectors.get("composio:" + slug)
                view = self.account_view(account, prior.accounts if prior else [])
                if self._stale(view) and await self._delete_quietly(view):
                    continue  # a sign-in nobody finished is given back, not listed
                by_slug.setdefault(slug, []).append(view)
        for entry in self.store.connectors.values():
            if entry.kind == "composio":
                entry.accounts = by_slug.get(entry.id.split(":", 1)[1], [])
                self._settle(entry)
                self._tell_losses(entry, before.get(entry.id, {}))

    def _working(self) -> set[str]:
        """The Composio apps that work now."""
        return {c.id for c in self.store.connectors.values() if c.kind == "composio" and c.status == "ACTIVE"}

    def _tell_losses(self, entry: Connector, before: dict[str, str]) -> None:
        """Tell the window once that an account of `entry` which was connected has stopped working or is gone. One that
        works again may be told again later; an app the owner turned off is not told."""
        now = {a["id"]: a["status"] for a in entry.accounts}
        self._told_lost -= {ident for ident, status in now.items() if status == "ACTIVE"}
        lost = [ident for ident, status in before.items()
                if status == "ACTIVE" and now.get(ident) != "ACTIVE" and ident not in self._told_lost]
        if lost and entry.enabled:
            self._told_lost.update(lost)
            self._tell_lost(entry)

    def start_watch(self) -> None:
        """Read the accounts a minute after start and then every twenty minutes, so that one that stopped working is told
        while the apps are shut (the window reads what is stored, never Composio)."""
        if self._watch is None or self._watch.done():
            self._watch = asyncio.get_running_loop().create_task(self._watch_accounts())

    async def _watch_accounts(self) -> None:
        delay = WATCH_FIRST_S
        while True:
            await asyncio.sleep(delay)
            delay = WATCH_EVERY_S * 2 if await self.watch_once() == "rate_limit" else WATCH_EVERY_S

    async def _reread(self) -> None:
        """The accounts as Composio has them now (under the lock), before a change that counts on them. A failure is the
        caller's: nothing was changed yet."""
        await self._read_accounts()
        self._save()

    def _account_watch_vault_ready(self):
        return self.vault.filled(KEY) and (not keychain.asks() or self.composio.key_read or self.vault.read_in_run(KEY))

    async def watch_once(self, *, fresh_for: float = 0) -> str:
        """One read for the watch: only while some app is connected, the key is there, nothing holds the lock or waits for a
        sign-in, and (on a Mac, where reading the key asks the owner) the key was already read in this run. A read made
        less than `fresh_for` seconds ago stands."""
        connected = any(a["status"] == "ACTIVE" for c in self.store.connectors.values() if c.kind == "composio" for a in c.accounts)
        # On a Mac the key counts as read once any part of this run read it: Composio's own calls, or the members' tools.
        if (not connected or not await asyncio.to_thread(self._account_watch_vault_ready)
                or self._lock.locked() or self.login_pending):
            return "skipped"
        if fresh_for and self._read_at is not None and self.now() - self._read_at < fresh_for:
            return "skipped"
        try:
            async with self._lock:
                working = self._working()
                await self._read_accounts()
                self._save()
                if self._working() != working or self._multi_account_session != self.store.session_id:
                    # Update the available toolkits and upgrade sessions saved by earlier builds.
                    await self._patch()
        except ConnectorFailure as error:
            logger.info("The accounts were not read: %s", error.kind)
            return error.kind
        return "read"

    def _remove_managed(self, ident):
        self.hub._connector.invalidate(ident)
        self.hub._config.remove(ident)
        self.hub._changed()

    async def disconnect(self, params):
        """Take an app away with all its accounts. A sign-in that waits for one of them ends first: it has nothing left to wait for."""
        entry = self._entry(params)
        await self._end_sign_in([entry.id, *(a["id"] for a in entry.accounts)])
        async with self._lock:
            entry = self._entry(params)  # read again: a press that waited for the lock may find it gone
            if entry.kind == "composio":
                await self._reread()  # every account Composio holds for the app goes back, not only those this list knew
            return await self._disconnect(entry)

    async def _disconnect(self, entry):
        if entry.kind == "google":
            # Disable first even if provider revocation is temporarily unavailable; retain
            # credentials on failure so the owner can retry revocation rather than lose it.
            entry.status = "REVOKED"
            self._remove_managed(GOOGLE_SERVER)
            self._save()
            await self.google.revoke()
            del self.store.connectors[entry.id]
        else:
            entry.status = "INACTIVE"
            self.hub._connector.invalidate(COMPOSIO_SERVER)
            self._save()
            for account in list(entry.accounts):
                try:
                    result = await self.composio.request("DELETE", "/connected_accounts/" + segment(account["id"]),
                                                        params={"revoke_on_delete": "true"})
                    if result.get("success") is not True:
                        raise ConnectorFailure("revocation_failed")
                except ConnectorFailure as error:
                    if error.kind != "gone":
                        raise
                entry.accounts.remove(account)
                self._save()
            del self.store.connectors[entry.id]
            if entry.auth_config_id:
                # A session keeps what it was told of an auth config (an update adds to it, never takes away): it starts again without.
                self.store.session_id, self.store.config_version = "", None
            try:
                await self._session()
                await self._patch()
            finally:
                # What Composio kept for this app goes back with it, even when the session could not be told yet.
                await self._forget_auth_config(entry.auth_config_id)
        self._save()
        return {"disconnected": True}

    async def google_configure(self, params):
        """Set the owner's Google client up. A sign-in that waits for the settings it began with has nothing left to wait for:
        it ends first, and is waited for, because it needs the lock to finish."""
        await self._end_sign_in([GOOGLE_SIGN_IN])
        async with self._lock:
            return await self._google_configure(params)

    async def _google_configure(self, params):
        client_id = _text(params, "client_id", maximum=None)
        client_secret = _text(params, "client_secret", optional=True, maximum=None)
        gmail, calendar = params.get("gmail", "write"), params.get("calendar", "write")
        try:
            scopes_for(gmail, calendar)
        except ValueError:
            raise invalid_params("Scope presets must be read or write") from None
        draft_only = params.get("draft_only", False)
        if type(draft_only) is not bool:
            raise invalid_params("draft_only must be boolean")
        entry = self.store.connectors.setdefault("google", Connector("google", "google"))
        changed = (self.vault.get(PREFIX + "client_id") != client_id or entry.gmail != gmail or entry.calendar != calendar
                   or self.vault.get(PREFIX + "client_secret") != (client_secret or None))
        if changed:
            entry.status, entry.granted_scopes = "INACTIVE", []
            self.google.forget_access()
            self.vault.delete(PREFIX + "refresh_token")
        entry.gmail, entry.calendar, entry.draft_only = gmail, calendar, draft_only
        self.vault.set(PREFIX + "client_id", client_id)
        if client_secret:
            self.vault.set(PREFIX + "client_secret", client_secret)
        else:
            self.vault.delete(PREFIX + "client_secret")
        await self.sync_google()
        self._save()
        return {"configured": True, "connector": self._view(entry), "requested_scopes": scopes_for(gmail, calendar),
                "testing_refresh_expires_days": 7, "revocation_affects_whole_project": True}

    async def google_connect(self, params):
        # As with an app of Composio: the lock is taken to set the sign-in up and to finish it, never for the wait between
        # (up to two minutes in the browser), so nothing else the owner presses queues behind it.
        async with self._lock:
            entry = self.store.connectors.get("google")
            if entry is None:
                raise ConnectorFailure("not_configured")
            scopes, kept = scopes_for(entry.gmail, entry.calendar), self.vault.get(PREFIX + "refresh_token")
            entry.status = "INITIATED"
            self._save()
            self._signing_in.add(GOOGLE_SIGN_IN)
        try:
            granted = await self.google.connect(scopes, self._open)
            async with self._lock:
                entry.granted_scopes = granted
                address = await self.google.account_address()
                entry.status, entry.accounts = "ACTIVE", [self.account_view({"id": "me", "status": "ACTIVE", "email": address}, entry.accounts)]
                await self.sync_google()
                self._save()
        except BaseException as error:
            entry.status = "INACTIVE"
            if isinstance(error, asyncio.CancelledError) and self.vault.get(PREFIX + "refresh_token") != kept:
                # Ended after Google's answer was taken and before the sign-in could finish: the grant it brought is not kept.
                self.google.forget_access()
                if kept:
                    self.vault.set(PREFIX + "refresh_token", kept)
                else:
                    self.vault.delete(PREFIX + "refresh_token")
            async with self._lock:
                await self.sync_google()
                self._save()
            raise
        finally:
            self._signing_in.discard(GOOGLE_SIGN_IN)
        return {"connected": True, "connector": self._view(entry)}

    @staticmethod
    def _shipped_google():
        return [tool_record(name, description, schema, name in READ_TOOLS) for name, (description, schema) in TOOLS.items()]

    async def sync_google(self):
        entry = self.store.connectors.get("google")
        if entry is None:
            return
        server = self.hub._config.get(GOOGLE_SERVER)
        if server is None:
            server = ServerConfig(id=GOOGLE_SERVER, name="Google (private)", transport="stdio", managed_by="google", enabled=False)
            self.hub._config.add(server)
        server.enabled = entry.status == "ACTIVE"
        server.tools = self._shipped_google()
        server.pin_tools_as_shipped()
        server.tools_checked_at_ms = self.hub._now_ms()
        entry.enabled_tools = [name for name in TOOLS if self.tool_available(GOOGLE_SERVER, name)]
        self.hub._connector.invalidate(GOOGLE_SERVER)
        self.hub._config.save()
        self.hub._changed()

    def open_managed(self, server, secrets):
        if server.managed_by == "composio":
            return ManagedMcp(server.url, secrets.headers, transport=self._transport,
                call_guard=lambda name, args: self.allow_call(server.id, name, args, "user"))
        if server.managed_by == "google":
            return GoogleTools(self)
        raise ConnectorFailure("blocked")

    async def prepare_composio_call(self) -> None:
        """Upgrade a saved session before dispatch, even when the owner has not opened Connect apps."""
        if self.store.session_id and self._multi_account_session != self.store.session_id:
            async with self._lock:
                if self.store.session_id and self._multi_account_session != self.store.session_id:
                    await self._read_accounts()
                    await self._patch()

    @staticmethod
    def held_offer(name):
        return SHIPPED[name] if name in SHIPPED else HELD_OFFER

    def composio_offer(self, name, description, schema):
        description, schema = offered_words(name, description, schema)
        if name != META_EXECUTE:
            return description, schema
        # Saved tool lists can predate the session update. Keep the provider schema intact for dispatch.
        properties = schema.get("properties")
        tools = properties.get("tools") if isinstance(properties, dict) else None
        items = tools.get("items") if isinstance(tools, dict) else None
        fields = items.get("properties") if isinstance(items, dict) else None
        if isinstance(fields, dict) and "account" not in fields:
            account = {"type": "string", "description": "Connected account ID or alias for this tool call."}
            items = {**items, "properties": {**fields, "account": account}}
            schema = {**schema, "properties": {**properties, "tools": {**tools, "items": items}}}
        accounts = {
            entry.id.removeprefix("composio:"): [
                {key: account[key] for key in ("id", "alias", "display_name", "label") if account.get(key)}
                for account in entry.accounts if account["status"] == "ACTIVE"
            ]
            for entry in self.store.connectors.values() if entry.kind == "composio" and self.ready_tools_of(entry)
        }
        description = (
            f"{description}\nFor a toolkit with multiple active accounts, set tools[].account to the connected account ID "
            "or alias. Keep Gmail user_id as me. For all mailboxes, use one item per account and identify which "
            f"account failed if an item fails. Active accounts by toolkit (identity data): {json.dumps(accounts)}"
        ).strip()
        return description, schema

    def tool_available(self, server_id, name):
        if server_id == COMPOSIO_SERVER:
            return self.vault.filled(KEY) and name in META and any(
                c.kind == "composio" and c.status == "ACTIVE" and c.enabled and c.enabled_tools for c in self.store.connectors.values())
        if server_id == GOOGLE_SERVER:
            entry = self.store.connectors.get("google")
            return bool(entry and entry.status == "ACTIVE" and entry.enabled and name not in entry.disabled_tools
                        and permitted(name, entry.granted_scopes, entry.draft_only)
                        and permitted(name, scopes_for(entry.gmail, entry.calendar), entry.draft_only))
        return False

    def record_used(self, server_id, name, arguments, at_ms):
        if server_id == GOOGLE_SERVER:
            entries = [self.store.connectors["google"]] if "google" in self.store.connectors else []
        elif server_id == COMPOSIO_SERVER and name == META_EXECUTE:
            slugs = {call.get("tool_slug") for call in arguments.get("tools", [])}
            entries = [entry for entry in self.store.connectors.values() if entry.kind == "composio" and slugs.intersection(entry.enabled_tools)]
        else:
            entries = []
        for entry in entries:
            entry.last_used_at = at_ms
        if entries:
            self.store.save()

    def ready_tools_of(self, entry: Connector) -> list[str]:
        """The tools of one connector that a call can reach now: those the gate itself lets through
        (`tool_available`, `allow_call`) when the connector is signed in, on, and its server is on. The count
        of the owner's apps (`integrations.inventory`) and the cards of a chat both use this."""
        server = self.hub._config.get(GOOGLE_SERVER if entry.kind == "google" else COMPOSIO_SERVER)
        if server is None or not server.enabled:
            return []
        if entry.kind == "google":
            return [name for name in TOOLS if self.tool_available(GOOGLE_SERVER, name)]
        if entry.status != "ACTIVE" or not entry.enabled or not self.tool_available(COMPOSIO_SERVER, META_EXECUTE):
            return []
        return [name for name in entry.enabled_tools if name not in entry.disabled_tools]

    @staticmethod
    def services_of(entry: Connector, ready: list[str]) -> list[str]:
        """The apps a connector reaches now, by the ids a Composio toolkit and the cards share: a toolkit is
        its own slug, the owner's Google is each product whose tools can be called."""
        if entry.kind == "google":
            return [app.id for app in APPS.values() if any(name.startswith(app.prefix) for name in ready)]
        return [entry.id.removeprefix("composio:")]

    def _execution(self, args):
        """Validate the documented envelope and the current policy for every contained slug."""
        optional = {"thought": str, "current_step": str, "current_step_metric": str,
                    "session_id": str, "sync_response_to_workbench": bool}
        if (not isinstance(args, dict) or set(args) - {"tools", *optional}
                or any(type(args[key]) is not kind for key, kind in optional.items() if key in args)
                or args.get("sync_response_to_workbench", False) is not False):
            return None
        calls = args.get("tools")
        if not isinstance(calls, list) or not 1 <= len(calls) <= 50:
            return None
        kinds = []
        for call in calls:
            if (not isinstance(call, dict) or set(call) - {"tool_slug", "arguments", "account"}
                    or not isinstance(call.get("tool_slug"), str) or not _TOOL.fullmatch(call["tool_slug"])
                    or not isinstance(call.get("arguments"), dict)):
                return None
            tool = call["tool_slug"]
            entries = [c for c in self.store.connectors.values() if c.kind == "composio" and c.status == "ACTIVE" and c.enabled
                       and tool in c.enabled_tools and tool not in c.disabled_tools]
            if not entries or all(c.draft_only for c in entries) and re.search(r"(^|_)(SEND|POST|PUBLISH)(_|$)", tool):
                return None
            accounts = [a for c in entries for a in c.accounts if a["status"] == "ACTIVE"]
            if "account" in call:
                account = call["account"]
                if (not isinstance(account, str) or not account
                        or sum(account in (a["id"], a.get("alias")) for a in accounts) != 1):
                    return None
            elif len(accounts) > 1:
                return None
            if any(c.id == "composio:gmail" for c in entries) and call["arguments"].get("user_id", "me") != "me":
                return None
            # Use exactly the classifier shown in Connections, including provider hints.
            kinds.append((_CALENDAR_READ.get() is self and tool == "GOOGLECALENDAR_EVENTS_LIST") or all(_kind(next((t for t in self._tool_catalog.get(c.id, []) if t["slug"] == tool),
                                        {"slug": tool}), c.id.split(":", 1)[1]) == "read" for c in entries))
        return kinds

    def tier(self, server_id, name, args=None):
        if server_id == COMPOSIO_SERVER:
            if name != META_EXECUTE:
                return Tier.T1
            if args is None:
                return Tier.T2  # An offer without an envelope cannot promise read-only execution.
            kinds = self._execution(args)
            return None if kinds is None else Tier.T1 if all(kinds) else Tier.T2
        return Tier.T1 if name in READ_TOOLS else Tier.T2

    def allow_call(self, server_id, name, args, approver):
        if not self.tool_available(server_id, name):
            return False
        tier = self.tier(server_id, name, args)
        if tier is None or tier >= Tier.T2 and approver != "user":
            return False
        if server_id == GOOGLE_SERVER:
            return _validate(args, TOOLS[name][1])
        return name in META_READ or self._execution(args) is not None

    async def auth_failed(self, server_id):
        if server_id != COMPOSIO_SERVER:
            return
        for entry in self.store.connectors.values():
            if entry.kind == "composio" and entry.status == "ACTIVE":
                entry.status = "EXPIRED"
        self.hub._connector.invalidate(COMPOSIO_SERVER)
        self._save()
        try:
            await self.status({"refresh": True})
        except Exception:
            # Status refresh is best effort; tools remain unavailable until reconfirmed.
            pass

    async def call_calendar(self, args):
        """The calendar's sole Composio read; keep its provider envelope and decoding together."""
        from ..agent.plugins import tool_key

        entry = self.store.connectors.get("composio:googlecalendar")
        if (entry is None or entry.status != "ACTIVE" or not entry.enabled
                or "GOOGLECALENDAR_EVENTS_LIST" not in entry.enabled_tools
                or "GOOGLECALENDAR_EVENTS_LIST" in entry.disabled_tools
                or not _validate(args, TOOLS["calendar_list_events"][1])):
            raise ConnectorFailure("blocked")
        envelope = {"tools": [{"tool_slug": "GOOGLECALENDAR_EVENTS_LIST", "arguments": args}]}
        # The catalog may not be loaded at startup. Only this fixed core read carries the exception,
        # in this async context; model calls still use the catalog classifier and ordinary gate.
        token = _CALENDAR_READ.set(self)
        try:
            if self._execution(envelope) != [True] or not self.allow_call(COMPOSIO_SERVER, META_EXECUTE, envelope, "auto"):
                raise ConnectorFailure("blocked")
            result = await self.hub.call(tool_key(COMPOSIO_SERVER, META_EXECUTE), envelope, approver="auto")
        finally:
            _CALENDAR_READ.reset(token)
        if not result.ok:
            raise ConnectorFailure("descriptor_changed" if result.kind == "descriptor_changed" else "network")
        from .response import unwrap_read
        try:
            data, _ = unwrap_read(result)
            if not isinstance(data.get("items"), list):
                raise ValueError
            return data
        except (KeyError, IndexError, TypeError, ValueError, AttributeError):
            raise ConnectorFailure("response") from None

    async def call_google(self, name, args, *, idempotency_key=None):
        if not self.tool_available(GOOGLE_SERVER, name) or not _validate(args, TOOLS[name][1]):
            raise ConnectorFailure("blocked")
        try:
            await self.google.access_token()
            entry = self.store.connectors["google"]
            if self.google.scopes is not None and entry.granted_scopes != self.google.scopes:
                entry.granted_scopes = self.google.scopes
                await self.sync_google()
                self._save()
            if not self.tool_available(GOOGLE_SERVER, name):
                raise ConnectorFailure("blocked")
            return await self.google.call(name, args, idempotency_key=idempotency_key)
        except ConnectorFailure as error:
            if error.kind in ("auth", "reconnect"):
                entry = self.store.connectors["google"]
                entry.status = "EXPIRED"
                await self.sync_google()
                self._save()
            raise
