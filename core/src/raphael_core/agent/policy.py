import enum
import hashlib
import json
import time
import uuid
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

PLUGIN_PREFIX = "mcp:"
CONFIRM_TIMEOUT_S = 600.0
NO_TIMER_S = float("inf")
CONFIRM_TIMEOUT_MS = round(CONFIRM_TIMEOUT_S * 1000)
EXPIRED_NOTE = "Nobody answered the owner's approval in time. The action was not done and nothing was executed."
UNATTENDED_WAIT_S = 30 * 60.0
_EXPIRED_MEMORY = 64


class Tier(enum.IntEnum):
    T0 = 0
    T1 = 1
    T2 = 2
    T3 = 3


class UnknownTool(KeyError):
    pass


class NotApproved(Exception):
    pass


def action_digest(tool: str, args: Mapping[str, Any], descriptor: str = "") -> str:
    bound = {"tool": tool, "args": args}
    if descriptor:
        bound["descriptor"] = descriptor
    body = json.dumps(bound, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


@dataclass(frozen=True, eq=False)
class Action:
    tool: str
    args: Mapping[str, Any] = field(default_factory=dict)
    descriptor: str = ""
    descriptor_approval: bool = False
    descriptor_shape: str = ""
    descriptor_seen: bool = True
    live: Any = None

    @property
    def digest(self) -> str:
        return action_digest(self.tool, self.args, self.descriptor)


_MINT = object()


class Approval:
    __slots__ = ("action", "digest", "pending_id", "spent", "automatic")

    def __init__(self, mint: object, pending_id: str, action: Action, digest: str) -> None:
        if mint is not _MINT:
            raise TypeError("An Approval comes from Confirmations.resolve only")
        self.pending_id = pending_id
        self.action = action
        self.digest = digest
        self.spent = False
        self.automatic = False

    def covering(self, index: int) -> "Approval":
        operations = self.action.args.get("operations")
        if not self.spent or not isinstance(operations, list) or not 0 <= index < len(operations):
            raise NotApproved("this yes covers no such change")
        part = Action(operations[index]["name"], operations[index]["arguments"])
        return Approval(_MINT, f"{self.pending_id}#{index}", part, part.digest)


class ToolRegistry:
    def __init__(
        self,
        tiers: Mapping[str, Tier] | None = None,
        *,
        plugin_tier: Callable[[str], Tier | None] | None = None,
        ask_first: Callable[[str, Tier, Mapping[str, Any]], bool] | None = None,
        plugin_action_tier: Callable[[str, Mapping[str, Any]], Tier | None] | None = None,
        full_permission: Callable[[], bool] | None = None,
        firm_confirmation: Callable[[str, Mapping[str, Any]], bool] | None = None,
    ) -> None:
        self._tiers: dict[str, Tier] = {}
        self._plugin_action_tier = plugin_action_tier
        self._plugin_tier = plugin_tier
        self._ask_first = ask_first
        self._full_permission = full_permission
        self._firm_confirmation = firm_confirmation
        for name, tier in (tiers or {}).items():
            self.register(name, tier)

    def register(self, name: str, tier: Tier) -> None:
        if name in self._tiers:
            raise ValueError(f"The tool {name!r} is registered already")
        if name.startswith(PLUGIN_PREFIX):
            raise ValueError(f"The name {name!r} is for the tools of plugins")
        self._tiers[name] = Tier(tier)

    def tier(self, name: str, arguments: Mapping[str, Any] | None = None) -> Tier:
        if name in self._tiers and self._firm_confirmation and self._firm_confirmation(name, arguments or {}):
            return Tier.T3
        if name.startswith(PLUGIN_PREFIX):
            tier = (self._plugin_action_tier(name, arguments) if arguments is not None and self._plugin_action_tier is not None
                    else self._plugin_tier(name) if self._plugin_tier is not None else None)
            if tier is None:
                raise UnknownTool(name)
            return Tier(tier)
        try:
            return self._tiers[name]
        except KeyError:
            raise UnknownTool(name) from None

    def needs_confirmation(self, name: str, arguments: Mapping[str, Any] | None = None) -> bool:
        from ..worker.web_names import OFFER_SEARCHES
        tier = self.tier(name, arguments)
        if name in OFFER_SEARCHES:
            return True
        if self._firm_confirmation and self._firm_confirmation(name, arguments or {}):
            return True
        if self._full_permission and self._full_permission():
            return False
        return tier >= Tier.T2 or bool(self._ask_first and self._ask_first(name, tier, arguments or {}))

    def check(self, action: Action, approval: Approval | None) -> None:
        if not self.needs_confirmation(action.tool, action.args) and not action.descriptor_approval:
            return
        spend(action, approval)


def spend(action: Action, approval: Approval | None) -> None:
    if not isinstance(approval, Approval) or approval.action is not action or approval.spent:
        raise NotApproved(f"{action.tool} needs a yes")
    if approval.digest != action.digest:
        raise NotApproved(f"{action.tool} changed after the yes")
    approval.spent = True


class Outcome(enum.Enum):
    APPROVED = "approved"
    DENIED = "denied"
    EXPIRED = "expired"
    UNKNOWN = "unknown"
    CHANGED = "changed"


@dataclass
class Pending:
    id: str
    session_id: str
    turn_id: int
    action: Action
    tier: Tier
    language: str
    created_at: float
    digest: str = ""
    wait_s: float = CONFIRM_TIMEOUT_S
    phone: dict | None = None


@dataclass
class Resolution:
    outcome: Outcome
    pending: Pending | None = None
    approval: Approval | None = None


class Confirmations:
    def __init__(
        self,
        clock: Callable[[], float] = time.monotonic,
        *,
        timeout_s: float = CONFIRM_TIMEOUT_S,
    ) -> None:
        self._clock = clock
        self._timeout_s = timeout_s
        self._pending: dict[str, Pending] = {}
        self._expired: OrderedDict[str, Pending] = OrderedDict()

    @property
    def waiting(self) -> int:
        return len(self._pending)

    def open(
        self, session_id: str, turn_id: int, action: Action, tier: Tier, language: str,
        *, wait_s: float | None = None,
    ) -> Pending:
        pending = Pending(
            id=str(uuid.uuid4()),
            session_id=session_id,
            turn_id=turn_id,
            action=action,
            tier=tier,
            language=language,
            created_at=self._clock(),
            digest=action.digest,
            wait_s=self._timeout_s if wait_s is None else wait_s,
        )
        self._pending[pending.id] = pending
        return pending

    def pending(self, identifier):
        pending = self._pending.get(identifier)
        if pending and self._clock() - pending.created_at < pending.wait_s:
            return pending

    def open_now(self) -> list[Pending]:
        return [pending for identifier in self._pending if (pending := self.pending(identifier))]

    def resolve(self, confirm_id: object, approved: bool, digest: str | None = None) -> Resolution:
        self.sweep()
        if not isinstance(confirm_id, str):
            return Resolution(Outcome.UNKNOWN)
        late = self._expired.get(confirm_id)
        if late is not None:
            return Resolution(Outcome.EXPIRED, late)
        pending = self._pending.get(confirm_id)
        if pending is None:
            return Resolution(Outcome.UNKNOWN)
        if digest is not None and digest != pending.digest:
            return Resolution(Outcome.CHANGED, pending)
        del self._pending[confirm_id]
        if not approved:
            return Resolution(Outcome.DENIED, pending)
        return Resolution(Outcome.APPROVED, pending, Approval(_MINT, pending.id, pending.action, pending.digest))

    @staticmethod
    def restore_approval(identifier: str, action: Action, digest: str) -> Approval:
        if action.digest != digest:
            raise NotApproved(action.tool)
        return Approval(_MINT, identifier, action, digest)

    def sweep(self) -> list[Pending]:
        now = self._clock()
        overdue = [p for p in self._pending.values() if now - p.created_at >= p.wait_s]
        for pending in overdue:
            del self._pending[pending.id]
            self._expired[pending.id] = pending
        while len(self._expired) > _EXPIRED_MEMORY:
            self._expired.popitem(last=False)
        return overdue

    def cancel_session(self, session_id: str, *, turn_id: int | None = None) -> list[Pending]:
        return self.cancel_where(lambda pending: pending.session_id == session_id
                                 and (turn_id is None or pending.turn_id == turn_id))

    def cancel_all(self) -> list[Pending]:
        return self.cancel_where(lambda pending: True)

    def cancel_where(self, replaced: Callable[[Pending], bool]) -> list[Pending]:
        self.sweep()
        cancelled = [p for p in self._pending.values() if replaced(p)]
        for pending in cancelled:
            del self._pending[pending.id]
        return cancelled
