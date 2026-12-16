import logging
import sqlite3
from collections.abc import Callable, Iterable, Mapping
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from ..clock import wall_clock_ms
from ..computer.tools import GATE_TIERS as COMPUTER_TIERS
from ..integrations.audit import AuditLog
from ..integrations.descriptor import ADMITTED_DESCRIPTOR, DescriptorChange, HELD_DESCRIPTOR
from ..protocol import RpcError
from .commands import COMMANDS
from .harness_tools import REMOVE_KEY, TIERS as HARNESS_TIERS
from .plugins import PluginHub, PluginResult
from .ledger import Ledger
from .policy import Action, Approval, NotApproved, Tier, ToolRegistry, UnknownTool, action_digest, spend
from .team import ASK_MEMBER, TEAM_TIER, TEAM_TOOLS
from .safety import ALLOW, ASK, DENY, PASS, Proposed, SafetyGuard, Screening, narrow_scope
from .speaker import own_server, plugin_server
from .steps import Step

if TYPE_CHECKING:
    from ..integrations.pool import McpPool

logger = logging.getLogger(__name__)

WEB_TOOLS = ("weather", "map", "finance_card", "stock_quote", "sports_scores", "show_items", "show_trip", "web_search", "local_time", "web_read")
ATTACHMENT_TOOLS = ("read_attachment",)
BUILTIN_SERVER = "Raphael"
MEMORY_READ_TOOLS = ("history_search",)


class ToolGate:
    def __init__(
        self,
        plugins: PluginHub | None = None,
        *,
        conn: sqlite3.Connection | None = None,
        now_ms: Callable[[], int] = wall_clock_ms,
        safety: SafetyGuard | None = None,
    ) -> None:
        from .data_floor import DataFloor
        self.data_floor = DataFloor(conn)
        self._plugins = plugins
        bind_computer = getattr(plugins, "bind_computer_gate", None)
        if bind_computer:
            bind_computer(self)
        self._safety = safety
        from ..brain.settings import SettingsStore
        self._settings = None if conn is None else SettingsStore(conn)
        self._registry = ToolRegistry(
            {name: command.tier for name, command in COMMANDS.items()},
            plugin_tier=None if plugins is None else plugins.tier_of,
            plugin_action_tier=getattr(plugins, "tier_for_call", None),
            ask_first=lambda name, tier: self.ask_first and tier > Tier.T0 and name != "ask_member",
            full_permission=lambda: self.full_permission,
            firm_confirmation=self.firm_confirmation,
        )
        for name in (*WEB_TOOLS, *MEMORY_READ_TOOLS, *ATTACHMENT_TOOLS):
            self._registry.register(name, Tier.T0)
        for name, tier in COMPUTER_TIERS.items():
            self._registry.register(name, tier)
        for name in TEAM_TOOLS:
            self._registry.register(name, TEAM_TIER)
        for name, tier in HARNESS_TIERS.items():
            self._registry.register(name, tier)
        self._registry.register("cli_permission", Tier.T2)
        self._registry.register("team_admin_batch", Tier.T2)
        self._registry.register("management_batch", Tier.T3)
        self._audit = None if conn is None else AuditLog(conn, now_ms)

    @property
    def plugins(self) -> PluginHub | None:
        return self._plugins

    def firm_confirmation(self, name, arguments) -> bool:
        from ..management import refreshes_skill_package
        if self.data_floor.access(name, arguments) == "read" or name.endswith("/fill_card"):
            return True
        if refreshes_skill_package(name, arguments):
            return True
        operations = arguments.get("operations")
        if name == "management_batch" and isinstance(operations, list) and any(
            isinstance(op, dict) and isinstance(op.get("arguments"), dict)
            and refreshes_skill_package(op.get("name"), op["arguments"])
            for op in operations
        ):
            return True
        return not self.full_permission and (self.outside_work_folder(name, arguments) or self.destructive_change(name, arguments))

    def refused_for_call(self, name, arguments) -> str | None:
        refuse = getattr(self._plugins, "refused_for_call", None)
        if not callable(refuse) or not (name.startswith("mcp:") or name == "cli_permission"):
            return None
        try:
            words = refuse(name, arguments)
        except Exception as exc:
            logger.warning("Could not tell whether a write is refused: %s", type(exc).__name__)
            from .. import work_area
            return work_area.UNCHECKED_WORDS
        return words if isinstance(words, str) and words else None

    def destructive_change(self, name, arguments) -> bool:
        from ..management import destructive, background_requires_approval
        retention = self._settings.get("history_retention_days") if self._settings else None
        return (background_requires_approval(name, arguments)
                or name in ("routine_delete", REMOVE_KEY, "management_batch")
                or destructive(name, arguments, retention))

    def outside_work_folder(self, name, arguments) -> bool:
        firm = getattr(self._plugins, "firm_for_call", None)
        if not callable(firm) or not (name.startswith("mcp:") or name == "cli_permission"):
            return False
        try:
            return firm(name, arguments) is True
        except Exception as exc:
            logger.warning("Could not tell where a write goes: %s", type(exc).__name__)
            return True

    @property
    def ask_first(self) -> bool:
        return self._settings is not None and self._settings.get("action_mode") in ("ask", "plan")

    @property
    def plan_first(self) -> bool:
        return self._settings is not None and self._settings.get("action_mode") == "plan"

    @property
    def full_permission(self) -> bool:
        return self._settings is not None and self._settings.get("action_mode") == "bypass"

    def tier(self, name: str, arguments: Mapping[str, Any] | None = None) -> Tier:
        tier = self._registry.tier(name, arguments)
        return Tier.T3 if self.data_floor.access(name, arguments or {}) == "read" else tier

    def tier_now(self, name: str, arguments: Mapping[str, Any] | None = None) -> Tier | None:
        try:
            return self.tier(name, arguments)
        except UnknownTool:
            return None

    def needs_confirmation(self, name: str, arguments: Mapping[str, Any] | None = None) -> bool:
        return self._registry.needs_confirmation(name, arguments)

    def mode_asks(self, name: str, arguments: Mapping[str, Any] | None = None) -> bool:
        if not self.ask_first:
            return False
        try:
            if not self._registry.needs_confirmation(name, arguments):
                return False
        except UnknownTool:
            return False
        return not self.waived(Action(name, dict(arguments or {})))

    def check(self, action: Action, approval: Approval | None, *, worker: bool = False) -> None:
        if worker and (action.tool in COMMANDS or action.tool in COMPUTER_TIERS):
            raise NotApproved(action.tool)
        self._door(action, approval)

    def check_for(self, action: Action, tool: str, arguments: Mapping[str, Any], approval: Approval | None) -> None:
        if action.tool != tool or action.digest != action_digest(tool, arguments):
            raise NotApproved(f"{tool} is not the action that was said yes to")
        self.check(action, approval)

    def _door(self, action: Action, approval: Approval | None) -> str:
        if self.data_floor.access(action.tool, action.args) == "write":
            raise NotApproved("Raphael data writes require management tools")
        try:
            self._registry.check(action, approval)
        except NotApproved:
            if approval is None and not action.descriptor_approval and self.waived(action):
                return "user"
            raise
        return "user" if self.full_permission or approval is not None else "auto"

    def waived(self, action: Action) -> bool:
        if (self.data_floor.access(action.tool, action.args) is not None or self.firm_confirmation(action.tool, action.args)
                or self.destructive_change(action.tool, action.args)):
            return False
        if action.tool.startswith("mcp:local/"):
            return False
        tier = self.tier_now(action.tool, action.args)
        if self._safety is None or tier is None or tier >= Tier.T3:
            return False
        try:
            return self._safety.rules.always_allows(narrow_scope(action.tool))
        except sqlite3.Error:
            return False

    def always_allow(self, key: str, server: str, tool: str, language: str) -> bool:
        if self._safety is None:
            return False
        try:
            rule = self._safety.rules.always(narrow_scope(key), f"{server}：{tool}", language)
        except RpcError:
            return False
        except sqlite3.Error as exc:
            logger.warning("Could not keep an Always: %s", type(exc).__name__)
            return False
        return rule.verdict == ALLOW

    def check_admin_batch(self, action: Action, approval: Approval | None) -> None:
        from .team_admin import BATCH_TOOLS

        if action.tool != "team_admin_batch" or not action.args.get("operations"):
            raise NotApproved("team_admin_batch")
        for operation in action.args["operations"]:
            if operation["name"] not in BATCH_TOOLS or self.tier(operation["name"]) > Tier.T1:
                raise NotApproved(operation["name"])
        self.check(action, approval)

    def check_management_batch(self, action: Action, approval: Approval | None) -> None:
        from .team_admin import BATCH_TOOLS, STAGED_TOOLS

        operations = action.args.get("operations")
        if action.tool != "management_batch" or not isinstance(operations, list) or not operations:
            raise NotApproved("management_batch")
        retention = self._settings.get("history_retention_days") if self._settings else None
        from ..management import destructive
        for operation in operations:
            if operation["name"] not in STAGED_TOOLS or (
                    operation["name"] in BATCH_TOOLS and not destructive(operation["name"], operation["arguments"], retention)):
                raise NotApproved(operation["name"])
        spend(action, approval)

    @property
    def safety(self) -> SafetyGuard | None:
        return self._safety

    async def screen(self, proposed: Proposed, *, language: str, ledger: Ledger,
                     descriptor: DescriptorChange | None = None) -> Screening:
        if descriptor is not None:
            proposed = replace(proposed, description=descriptor.tool.description)
        result = PASS if self._safety is None else await self._safety.screen(proposed, language=language, ledger=ledger)
        if descriptor is not None:
            if result.verdict in (DENY, ASK):
                return replace(result, descriptor=descriptor)
            return replace(PASS if self.full_permission else Screening(ASK), descriptor=descriptor)
        if self.full_permission and result.verdict not in ("deny", "ask"):
            return PASS
        if self.ask_first and result.verdict != "deny":
            if result.narrow:
                return result
            asked = result.verdict == "ask"
            return Screening("ask", result.rule if asked else None, unchecked=result.unchecked, switch=not asked)
        return result

    async def owner_step(self, step: Mapping[str, Any], ledger: Ledger) -> bool:
        return self._safety is None or await self._safety.judge.owner_step(step, ledger)

    async def descriptor_change(
        self, key: str, *, pool: "McpPool | None" = None, page: bool = False, keep: bool = False,
    ) -> DescriptorChange | None:
        inspect = getattr(self._plugins, "descriptor_change", None)
        if inspect is None or not key.startswith("mcp:"):
            return None
        return await inspect(key, pool=pool, page=page, **({"keep": True} if keep else {}))

    def reads_only(self, server: str, tool: str, arguments: Mapping[str, Any] | None = None, live: Any = None) -> bool:
        kind_of = getattr(self._plugins, "kind_of", None)
        if kind_of is None:
            return False
        extra = {} if live is None else {"live": live}
        try:
            kind_for_call = getattr(self._plugins, "kind_for_call", None)
            return (kind_for_call(server, tool, arguments, **extra) if arguments is not None and kind_for_call is not None
                    else kind_of(server, tool, **extra)) == "read"
        except Exception:
            return False

    def mark_outside(self, screening: Screening, key: str, server: str, tool: str, arguments: Mapping[str, Any],
                     *, read: bool) -> Screening:
        connection = plugin_server(key)
        if (read and screening.verdict == PASS.verdict and not self.full_permission and connection is not None
                and not own_server(connection) and not self.reads_only(server, tool, arguments)):
            return replace(screening, outside=True)
        return screening

    def read_outside(self, steps: Iterable[Step]) -> bool:
        return any(step.kind == "computer" or step.tool in ("web_search", "web_read", "read_attachment", "computer", ASK_MEMBER)
                   or step.detail == "external_content"
                   or (step.kind == "tool" and step.server not in (None, "", BUILTIN_SERVER, "local") and not self.step_changes(step))
                   for step in steps)

    def step_changes(self, step: Step) -> bool:
        if step.kind == "tool" and step.server != BUILTIN_SERVER:
            return not self.reads_only(step.server or "", step.tool)
        tier = self.tier_now(step.tool)
        if tier is None:
            return step.kind != "tool"
        return tier > Tier.T0

    def is_vm_tool(self, key: str) -> bool:
        return bool(getattr(self._plugins, "is_computer_tool", lambda _: False)(key)) and not key.endswith(("/fill_login", "/fill_contact", "/fill_card", "/dataset"))

    async def call_plugin(
        self,
        key: str,
        arguments: Mapping[str, Any],
        *,
        approval: Approval | None = None,
        action: Action | None = None,
        task_id: int | None = None,
        pool: "McpPool | None" = None,
    ) -> PluginResult:
        from .data_floor import WRITE_REFUSAL
        if self.data_floor.access(key, arguments) == "write":
            self.record_unrun(key, outcome="blocked", task_id=task_id)
            return PluginResult(False, "protected_data", WRITE_REFUSAL)
        plugins = self._plugins
        if plugins is None:
            return PluginResult(False, "blocked")
        action = action or Action(key, arguments)
        try:
            if action.tool != key or action.digest != action_digest(key, arguments, action.descriptor):
                raise NotApproved(key)
            if action.descriptor and not action.descriptor_approval and not self.full_permission:
                raise NotApproved(key)
            approver = self._door(action, approval)
        except (UnknownTool, NotApproved) as refusal:
            if self.data_floor.access(key, arguments) == "read":
                from .data_floor import READ_CONSENT
                self.record_unrun(key, outcome="blocked", task_id=task_id)
                return PluginResult(False, "approval_required", READ_CONSENT)
            if action.descriptor and isinstance(refusal, NotApproved):
                self.record_unrun(key, outcome="blocked", task_id=task_id)
                return PluginResult(False, "descriptor_changed", HELD_DESCRIPTOR)
            approver = "none"
        kept = {} if pool is None else {"pool": pool}
        seen = action.descriptor_seen and action.descriptor_approval
        admitted = (key, action.descriptor, action.descriptor_shape, seen) if action.descriptor else None
        token = ADMITTED_DESCRIPTOR.set(admitted)
        try:
            return await plugins.call(key, arguments, approver=approver, task_id=task_id, **kept)
        except Exception as exc:
            from ..failures import classify
            failure = classify(exc)
            return PluginResult(False, failure.kind, failure.reason)
        finally:
            ADMITTED_DESCRIPTOR.reset(token)

    def record_unrun(self, key: str, *, outcome: str, task_id: int | None = None) -> None:
        if key in HARNESS_TIERS or key in COMMANDS:
            self.record_builtin(key, outcome=outcome, task_id=task_id, approver="none")
            return
        if self._plugins is None:
            return
        try:
            self._plugins.record_unrun(key, outcome=outcome, task_id=task_id)
        except Exception as exc:
            logger.warning("Could not write down a call that was not made: %s", type(exc).__name__)

    def record_builtin(self, name: str, *, outcome: str, task_id: int | None = None,
                       approver: str = "auto") -> None:
        if self._audit is None:
            return
        tier = self.tier_now(name)
        self._audit.add(
            server=BUILTIN_SERVER,
            tool=name,
            tier=None if tier is None else tier.name,
            approver="none" if outcome == "blocked" else approver,
            outcome=outcome,
            task_id=task_id,
        )
