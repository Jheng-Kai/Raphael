import asyncio
from ..failures import classify
import json
import logging
import re
import secrets
import sqlite3
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass

from ..clock import wall_clock_ms
from ..integrations.service import NoSuchSecret
from ..protocol import invalid_params
from .cards import CARD_WAIT_MS
from .composio import KEY as COMPOSIO_KEY
from .http import ConnectorFailure

logger = logging.getLogger(__name__)

MOVES: dict[str, tuple[str, ...]] = {
    "pending": ("saved", "failed", "cancelled", "expired"),
    "failed": ("failed", "saved", "cancelled", "expired"),
    "saved": ("resuming", "cancelled", "expired"),
    "resuming": ("resumed", "saved"),
    "resumed": (),
    "cancelled": (),
    "expired": (),
}
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
PURPOSE_CHARS = 120


def refusal(*, key=None, purpose=None, site=None) -> str:
    from ..computer.logins import origin
    from ..computer.vault_entries import KEY_REFUSED, KEY_REFUSED_PREFIXES, key_name_ok, no_secret_name
    if site is not None:
        try:
            origin(site)
        except ValueError:
            return "Give the full address of the site's sign-in page, beginning with https://, and call request_secret again."
    if key is None:
        return ""
    if no_secret_name(key):
        return (f"{key} names a value that is no secret, such as a user name, an e-mail or a site: ask the owner for it in "
                "this conversation, then pass it to the program yourself. "
                "request_secret is for secret values only: a password, a token or an API key.")
    if not key_name_ok(key):
        return (f"{key[:64]} cannot name a saved key. A name holds only letters, digits and underscores, at most 64, and begins with no digit. "
                f"These are reserved: {', '.join(sorted(KEY_REFUSED))}, and every name that begins with {', '.join(KEY_REFUSED_PREFIXES)}. "
                "Choose another name and call request_secret again.")
    if not isinstance(purpose, str) or not purpose.strip() or len(purpose) > PURPOSE_CHARS or _CONTROL.search(purpose):
        return f"Say in purpose what the key is for, in one line of at most {PURPOSE_CHARS} characters, and call request_secret again."
    return ""
_COLUMNS = ("id, turn_id, member_id, conversation_id, server_id, kind, secret, name, language, state, error,"
            " attempts, done, created_at_ms, expires_at_ms, resumed_at_ms")


@dataclass(frozen=True)
class SecretCard:
    id: str
    turn_id: int
    member_id: int
    conversation_id: int | None
    server_id: str
    kind: str
    secret: str
    name: str
    language: str
    state: str
    error: str
    attempts: int
    done: tuple[tuple[str, str], ...]
    created_at_ms: int
    expires_at_ms: int
    resumed: bool

    def view(self) -> dict:
        if self.kind == "key":
            return {"id": self.id, "name": self.server_id, "secret": self.server_id, "state": self.state,
                    "error": self.error or None, "expires_at_ms": self.expires_at_ms, "resumed": self.resumed,
                    "key": True, "purpose": self.name}
        return {"id": self.id, "name": self.name, "secret": self.secret, "state": self.state,
                "error": self.error or None, "expires_at_ms": self.expires_at_ms, "resumed": self.resumed,
                **({"login": True} if self.kind == "login" else {}),
                **({"composio": True} if self.kind == "composio" else {}),
                **self.messaging_view()}


    def messaging_view(self):
        if self.kind != "messaging":
            return {}
        from ..messaging.cards import LINKS
        return {"platform": self.server_id, "link": LINKS[self.server_id]}


def _card(row: sqlite3.Row) -> SecretCard:
    return SecretCard(row["id"], row["turn_id"], row["member_id"], row["conversation_id"], row["server_id"], row["kind"],
                      row["secret"], row["name"], row["language"], row["state"], row["error"], row["attempts"],
                      tuple((key, digest) for key, digest in json.loads(row["done"])),
                      row["created_at_ms"], row["expires_at_ms"], row["resumed_at_ms"] is not None)


class SecretCardStore:
    def __init__(self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms,
                 wait_ms: int = CARD_WAIT_MS) -> None:
        self._conn, self._now_ms, self._wait_ms = conn, now_ms, wait_ms
        with conn:
            conn.execute("UPDATE secret_cards SET state='saved', error='interrupted', updated_at_ms=?"
                         " WHERE state='resuming'", (now_ms(),))

    def open(self, *, turn_id: int, member_id: int, conversation_id: int | None, server_id: str, kind: str,
             secret: str, name: str, language: str, done: Iterable[tuple[str, str]] = ()) -> SecretCard:
        now = self._now_ms()
        with self._conn:
            self._conn.execute(
                "INSERT OR IGNORE INTO secret_cards (id, turn_id, member_id, conversation_id, server_id, kind, secret,"
                " name, language, state, done, created_at_ms, updated_at_ms, expires_at_ms)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)",
                (secrets.token_hex(8), turn_id, member_id, conversation_id, server_id, kind, secret, name, language,
                 json.dumps(sorted(set(done))), now, now, now + self._wait_ms))
        row = self._conn.execute(
            f"SELECT {_COLUMNS} FROM secret_cards WHERE turn_id=? AND server_id=? AND kind=? AND secret=?",
            (turn_id, server_id, kind, secret)).fetchone()
        return _card(row)

    def expire_due(self) -> None:
        now = self._now_ms()
        with self._conn:
            self._conn.execute("UPDATE secret_cards SET state='expired', updated_at_ms=?"
                               " WHERE state IN ('pending','failed','saved') AND expires_at_ms<=?", (now, now))

    def get(self, card_id: str) -> SecretCard | None:
        self.expire_due()
        row = self._conn.execute(f"SELECT {_COLUMNS} FROM secret_cards WHERE id=?", (card_id,)).fetchone()
        return None if row is None else _card(row)

    def for_turns(self, turn_ids: Iterable[int]) -> dict[int, list[SecretCard]]:
        self.expire_due()
        ids = sorted({int(turn_id) for turn_id in turn_ids})
        found: dict[int, list[SecretCard]] = {}
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM secret_cards WHERE turn_id IN ({','.join('?' * len(chunk))})"
                " ORDER BY created_at_ms, rowid", chunk)
            for card in map(_card, rows):
                found.setdefault(card.turn_id, []).append(card)
        return found

    def move(self, card_id: str, to: str, *, error: str = "") -> SecretCard | None:
        sources = [state for state, targets in MOVES.items() if to in targets]
        with self._conn:
            moved = self._conn.execute(
                f"UPDATE secret_cards SET state=?, error=?, updated_at_ms=? WHERE id=?"
                f" AND state IN ({','.join('?' * len(sources))})",
                (to, error, self._now_ms(), card_id, *sources)).rowcount
        return self.get(card_id) if moved else None

    def claim_resume(self, turn_id: int) -> bool:
        self.expire_due()
        with self._conn:
            return self._conn.execute(
                "UPDATE secret_cards SET state='resuming', error='', attempts=attempts+1, updated_at_ms=?"
                " WHERE turn_id=? AND state='saved'"
                " AND NOT EXISTS (SELECT 1 FROM secret_cards WHERE turn_id=? AND state!='saved')",
                (self._now_ms(), turn_id, turn_id)).rowcount > 0

    def attempt(self, turn_id: int) -> int:
        row = self._conn.execute("SELECT MAX(attempts) FROM secret_cards WHERE turn_id=?", (turn_id,)).fetchone()
        return int(row[0] or 0)

    def resume_finished(self, turn_id: int, ok: bool, made: Iterable[tuple[str, str]] = ()) -> None:
        now = self._now_ms()
        with self._conn:
            if ok:
                self._conn.execute("UPDATE secret_cards SET state='resumed', error='', resumed_at_ms=?, updated_at_ms=?"
                                   " WHERE turn_id=? AND state='resuming'", (now, now, turn_id))
                return
            rows = self._conn.execute("SELECT id, done FROM secret_cards WHERE turn_id=? AND state='resuming'",
                                      (turn_id,)).fetchall()
            for row in rows:
                done = sorted({*(tuple(item) for item in json.loads(row["done"])), *map(tuple, made)})
                self._conn.execute("UPDATE secret_cards SET state='saved', error='resume_failed', done=?, updated_at_ms=?"
                                   " WHERE id=?", (json.dumps(done), now, row["id"]))

    def cancel_session(self, session_id: str, *, turn_id: int | None = None) -> list[SecretCard]:
        with self._conn:
            ids = [row["id"] for row in self._conn.execute(
                "SELECT c.id FROM secret_cards c JOIN agent_turns t ON t.id=c.turn_id"
                " WHERE t.session_id=? AND (? IS NULL OR c.turn_id=?) AND c.state IN ('pending','failed','saved')",
                (session_id, turn_id, turn_id))]
            if ids:
                self._conn.execute(
                    f"UPDATE secret_cards SET state='cancelled', updated_at_ms=? WHERE id IN ({','.join('?' * len(ids))})",
                    (self._now_ms(), *ids))
        return [card for card in (self.get(card_id) for card_id in ids) if card is not None]


class SecretCards:
    waiting_states = ("pending", "failed")

    def __init__(self, conn: sqlite3.Connection, integrations, *, notify: Callable[[str, dict], None] | None = None,
                 now_ms: Callable[[], int] = wall_clock_ms, wait_ms: int = CARD_WAIT_MS) -> None:
        self.store = SecretCardStore(conn, now_ms, wait_ms)
        self._conn, self._integrations, self._notify = conn, integrations, notify
        self.resume: Callable[[int, int], Awaitable[object]] | None = None
        self.defer_resume: Callable[[int], bool] | None = None
        self.failure = None
        self._reported_failures = set()
        self._tasks: set[asyncio.Task] = set()
        self.logins = None
        self.messaging = None
        self._save_locks = {}

    def register(self, router) -> None:
        router.register("integrations.card_save", self._save)
        router.register("integrations.card_resume", self._retry)

    def show_composio(self, *, turn_id, member_id, conversation_id, language, app=None, done=()):
        connectors = self._integrations.managed
        if connectors is None:
            raise LookupError("connection")
        if connectors.vault.filled(COMPOSIO_KEY):
            return []
        return [self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
            server_id=f"composio:{app}" if app else "composio", kind="composio", secret="API key", name="Composio",
            language=language, done=done)]

    def show_messaging(self, *, turn_id, member_id, conversation_id, platform, language, done=()):
        from ..messaging.cards import LINKS, NAMES
        if not isinstance(platform, str) or platform not in LINKS:
            raise invalid_params("platform must be telegram, slack or discord")
        if self.messaging is None or member_id not in self.messaging._members():
            raise LookupError("messaging")
        view = self.messaging._member_view(member_id, platform)
        if view["connected"] and view.get("token_present") is not False:
            if self.messaging.cards:
                self.messaging.cards.watch(self.messaging._member_type(member_id, platform), turn_id)
            return None, view
        return self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
            server_id=platform, kind="messaging", secret="bot_token", name=NAMES[platform], language=language, done=done), view

    def messaging_notes(self, cards):
        if self.messaging is None:
            return ()
        return tuple(f"{card.name}: @{view['bot']['username']}" for card in cards
                     if card.kind == "messaging" and card.state in ("saved", "resuming", "resumed")
                     and (view := self.messaging._member_view(card.member_id, card.server_id))["connected"])

    def show_login(self, *, turn_id, member_id, conversation_id, site, language, done=()):
        from ..computer.logins import origin
        if self.logins is None:
            raise LookupError("login")
        site = origin(site)
        reference = self.logins.reference(member_id, site)
        try:
            self.logins.load(member_id, site, reference)
            return reference, []
        except ValueError as error:
            if str(error) != "login_missing":
                raise
        return reference, [self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
            server_id=reference, kind="login", secret="login", name=site, language=language, done=done)]

    def show_key(self, *, turn_id, member_id, conversation_id, name, purpose, language, replace=False, done=()):
        if self.logins is None or not hasattr(self.logins, "put_key"):
            raise LookupError("key")
        if reason := refusal(key=name, purpose=purpose):
            raise ValueError(reason)
        if not replace and self.logins.has_key(name):
            return None
        return self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id, server_id=name, kind="key",
                               secret="key", name=purpose.strip(), language=language, done=done)

    def show(self, *, turn_id: int, member_id: int, conversation_id: int | None, connection: str, secret: str | None,
             language: str, done: Iterable[tuple[str, str]] = ()) -> list[SecretCard]:
        found = self._integrations.missing_secrets(connection)
        if found is None:
            raise LookupError("connection")
        server, missing = found
        if secret is not None:
            named = [(kind, key) for kind, key in [("env", k) for k in server.env] + [("header", k) for k in server.headers]
                     if key == secret or key.casefold() == secret.strip().casefold()]
            if not named:
                raise LookupError("secret")
            missing = [slot for slot in missing if slot in named]
        return [self.store.open(turn_id=turn_id, member_id=member_id, conversation_id=conversation_id,
                                server_id=server.id, kind=kind, secret=key, name=server.name, language=language, done=done)
                for kind, key in missing]

    def views(self, turn_ids: Iterable[int]) -> dict[int, list[dict]]:
        return {turn_id: [card.view() for card in cards] for turn_id, cards in self.store.for_turns(turn_ids).items()}

    def cards_of(self, turn_id: int) -> list[SecretCard]:
        return self.store.for_turns([turn_id]).get(turn_id, [])

    def close(self, card: SecretCard, *, error: str = "") -> SecretCard | None:
        if card.state not in self.waiting_states:
            return None
        moved = self.store.move(card.id, "cancelled", error=error)
        if moved is not None:
            self._changed(moved)
        return moved

    def cancel_session(self, session_id: str, *, turn_id: int | None = None) -> None:
        for card in self.store.cancel_session(session_id, turn_id=turn_id):
            self._changed(card)

    def _card(self, params: dict) -> SecretCard:
        card_id = params.get("id")
        card = self.store.get(card_id) if isinstance(card_id, str) and card_id else None
        if card is None or self._conn.execute("SELECT 1 FROM agent_turns WHERE id=?", (card.turn_id,)).fetchone() is None:
            raise invalid_params("There is no such card")
        return card

    async def _save(self, params: dict) -> dict:
        card = self._card(params)
        lock = self._save_locks.setdefault(card.id, asyncio.Lock())
        async with lock:
            return await self._save_locked(params)

    async def _save_locked(self, params: dict) -> dict:
        card = self._card(params)
        value = params.get("value")
        if not isinstance(value, str):
            raise invalid_params("value must be text")
        if card.state not in ("pending", "failed"):
            return {"card": card.view(), "saved": False}

        def active():
            current = self.store.get(card.id)
            return current is not None and current.state in ("pending", "failed") and self._conn.execute(
                "SELECT 1 FROM agent_turns WHERE id=?", (card.turn_id,)).fetchone() is not None

        error = ""
        value = value.strip()
        if not value or _CONTROL.search(value):
            error = "invalid"
        else:
            try:
                if card.kind == "messaging":
                    if self.messaging is None:
                        raise ValueError("messaging unavailable")
                    kind = self.messaging._member_type(card.member_id, card.server_id)
                    result = await self.messaging._connect(kind, {"token": value}, guard=active, card_id=card.id)
                    if not result["ok"]:
                        if result["reason"] == "cancelled":
                            return {"card": (self.store.get(card.id) or card).view(), "saved": False}
                        error = "offline" if result["reason"] == "network" else "invalid"
                elif card.kind == "composio":
                    connectors = self._integrations.managed
                    if connectors is None:
                        raise NoSuchSecret()
                    if not connectors.vault.filled(COMPOSIO_KEY):
                        await connectors.set_key({"key": value}, card_active=active)
                elif card.kind == "login" and self.logins is not None:
                    self.logins.save(card.server_id, value, member=card.member_id, site=card.name)
                    self.logins.load(card.member_id, card.name, card.server_id)
                elif card.kind == "key":
                    if self.logins is None or not hasattr(self.logins, "put_key"):
                        raise ValueError("keys unavailable")
                    self.logins.put_key(card.member_id, card.server_id, card.name, value)
                else:
                    self._integrations.fill_secret(card.server_id, card.kind, card.secret, value)
            except ConnectorFailure as failure:
                if failure.kind == "cancelled" or not active():
                    return {"card": (self.store.get(card.id) or card).view(), "saved": False}
                error = {"auth": "key_refused", "network": "offline", "timeout": "offline",
                         "openrouter_key": "invalid", "consumer_key": "invalid"}.get(failure.kind, "invalid")
            except NoSuchSecret:
                error = "gone"
            except ValueError:
                error = "invalid"
            except Exception as exc:
                logger.warning("A card's secret could not be kept: %s", type(exc).__name__)
                error = "vault"
        value = ""
        if error:
            failed = self.store.move(card.id, "failed", error=error) or card
            self._changed(failed)
            if card.kind != "messaging":
                self._report_failure(card.turn_id, classify({"kind": "tool_broken" if error == "vault" else "not_found" if error == "gone" else "refused",
                                                         "message": f"The secret could not be saved ({error})."}))
            return {"card": failed.view(), "saved": False}
        moved = self.store.move(card.id, "saved")
        started = not (self.defer_resume and self.defer_resume(card.turn_id)) and self.store.claim_resume(card.turn_id)
        self._changed(moved or card)
        if started:
            self._start(card.turn_id)
        return {"card": (self.store.get(card.id) or card).view(), "saved": moved is not None}

    async def _retry(self, params: dict) -> dict:
        card = self._card(params)
        started = card.state == "saved" and not (self.defer_resume and self.defer_resume(card.turn_id)) and self.store.claim_resume(card.turn_id)
        if started:
            self._changed(card)
            self._start(card.turn_id)
        return {"card": (self.store.get(card.id) or card).view(), "resumed": bool(started)}

    def _start(self, turn_id: int) -> None:
        if self.resume is None:
            return
        task = asyncio.create_task(self._resume(turn_id, self.store.attempt(turn_id)))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _resume(self, turn_id: int, attempt: int) -> None:
        ok, made = False, ()
        cancelled = False
        try:
            outcome = await self.resume(turn_id, attempt)
            ok, made = bool(getattr(outcome, "ok", False)), tuple(getattr(outcome, "made", ()))
        except asyncio.CancelledError:
            cancelled = True
            raise
        except Exception as exc:
            self._report_failure(turn_id, classify({"kind": "tool_broken", "message": type(exc).__name__}))
        finally:
            self.store.resume_finished(turn_id, ok, made)
            if not ok and not cancelled:
                self._report_failure(turn_id, classify("resume_failed"))
            for card in self.cards_of(turn_id)[:1]:
                self._changed(card)

    def _report_failure(self, turn_id, failure):
        if self.failure is None or turn_id in self._reported_failures:
            return
        self._reported_failures.add(turn_id)

        async def report():
            try:
                await self.failure(turn_id, failure)
            except Exception as exc:
                classify({"kind": "unknown", "message": type(exc).__name__})
        task = asyncio.create_task(report())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def _changed(self, card: SecretCard) -> None:
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": card.turn_id, "member_id": card.member_id})

    async def idle(self) -> None:
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def aclose(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*list(self._tasks), return_exceptions=True)
