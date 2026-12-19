import logging
import os
import re
import sqlite3
from urllib.parse import urlsplit
from collections.abc import Callable, Iterable, Mapping
from dataclasses import replace
from typing import TYPE_CHECKING, Any

from ..clock import wall_clock_ms
from ..computer.tools import GATE_TIERS as COMPUTER_TIERS
from ..computer.write_floor import has_stream
from ..integrations.audit import MODEL_APPROVAL, AuditLog
from ..memory.growth import WRITE_TOOLS as MEMORY_WRITES
from ..integrations.descriptor import ADMITTED_DESCRIPTOR, DescriptorChange, HELD_DESCRIPTOR
from ..protocol import RpcError
from .commands import COMMANDS
from .harness_tools import REMOVE_KEY, TIERS as HARNESS_TIERS
from .plugins import PluginHub, PluginResult
from .ledger import Ledger
from .policy import Action, Approval, Confirmations, NotApproved, Tier, ToolRegistry, UnknownTool, action_digest, spend
from .team import ASK_MEMBER, TEAM_MESSAGES, TEAM_TIER, TEAM_TOOLS
from .safety import ALLOW, ASK, AUTO_TOO_LARGE, DENY, PASS, AutoBlocks, AutoContext, Proposed, SafetyGuard, Screening, narrow_scope
from .speaker import own_server, plugin_server
from .steps import Step

if TYPE_CHECKING:
    from ..integrations.pool import McpPool

logger = logging.getLogger(__name__)

WEB_TOOLS = ("weather", "map", "finance_card", "stock_quote", "sports_scores", "show_items", "show_trip", "web_search", "local_time", "web_read")
ATTACHMENT_TOOLS = ("read_attachment",)
BUILTIN_SERVER = "Raphael"
MEMORY_READ_TOOLS = ("history_search",)


_PROTECTED = frozenset("""
.git .vscode .idea .husky .cargo .devcontainer .yarn .mvn .claude .gitconfig .gitmodules
.bashrc .bash_profile .bash_login .bash_logout .zshrc .zprofile .zshenv .zlogin .zlogout .profile .envrc
.kshrc .cshrc .tcshrc config.fish profile.ps1 microsoft.powershell_profile.ps1
.npmrc .yarnrc .yarnrc.yml .pnpmfile.cjs bunfig.toml .bazelrc .pre-commit-config.yaml lefthook.yml
gradle-wrapper.properties maven-wrapper.properties .devcontainer.json .mcp.json .claude.json
""".split())
WEB_ACTIONS = ("web_search", "web_read")


def protected_edit(path):
    parts = [part.rstrip(" .") for part in re.split(r"[\\/]+", str(path).casefold())]
    return bool(_PROTECTED.intersection(parts)) or "/.config/git/" in "/" + "/".join(parts) + "/" or has_stream(path)


def chrome_input(name, arguments):
    return name.startswith("mcp:computer-host-") and (name.endswith("/browser_open")
        or name.endswith("/browser_tabs") and ("show" in arguments or "close" in arguments))


def ordinary_read(name, arguments):
    from ..management import only_reads, READS
    return (name in READS or name in ("team_overview", "team_work", "skills_list", "skill_read",
                                      "work_status", "room_list", "connections_list", "routine_list", "history_search")
            or only_reads(name, arguments))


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
        self._blocks: dict[tuple, AutoBlocks] = {}
        self._edits: set[tuple] = set()
        from ..brain.settings import SettingsStore
        self._settings = None if conn is None else SettingsStore(conn)
        self._registry = ToolRegistry(
            {name: command.tier for name, command in COMMANDS.items()},
            plugin_tier=None if plugins is None else plugins.tier_of,
            plugin_action_tier=getattr(plugins, "tier_for_call", None),
            ask_first=self._manual_card,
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

    def edit_path(self, name, arguments):
        if not name.startswith("mcp:"):
            return None
        from ..computer.local_tools import owner_file_tool
        from ..computer.owner_files import place
        from ..computer.vm import VmError
        try:
            if owner_file_tool(name) in ("write_file", "edit_file"):
                return place(arguments.get("path"))
            locate = getattr(self._plugins, "pc_edit", None)
            if locate and (path := locate(name, arguments)):
                return os.path.realpath(path)
        except (ValueError, OSError, VmError):
            return arguments.get("path")
        return None

    def _manual_card(self, name, tier, arguments):
        if not self.ask_first or name in TEAM_MESSAGES:
            return False
        if self.plan_first:
            return tier > Tier.T0 or (name.startswith("mcp:computer-host-") and name.endswith(("/browser_open", "/browser_tabs")))
        if ordinary_read(name, arguments):
            return False
        server = plugin_server(name)
        return (tier > Tier.T0 or name in WEB_ACTIONS or chrome_input(name, arguments)
                or bool(self.edit_path(name, arguments)) and not self.refused_for_call(name, arguments)
                or bool(server and not own_server(server)))

    def permission(self, name, arguments, screening=PASS, *, read_only=False):
        access = self.data_floor.access(name, arguments)
        if access == "write" or screening.verdict == DENY or self.refused_for_call(name, arguments):
            return "refused"
        from ..management import refreshes_skill_package
        if (access == "read" or name.endswith("/fill_card") or screening.verdict == ASK
                or refreshes_skill_package(name, arguments)):
            return "card"
        if self.full_permission:
            return "runs"
        tier = self.tier_now(name, arguments)
        if tier is None:
            return "refused"
        if self.ask_first:
            if tier < Tier.T3 and screening.narrow and not self.firm_confirmation(name, arguments):
                return "runs"
            return "card" if screening.outside or self.mode_asks(name, arguments) else "runs"
        edit = self.edit_path(name, arguments)
        if edit and (protected_edit(edit) or protected_edit(arguments.get("path"))):
            return "classifier"
        if tier < Tier.T3 and not edit and not name.endswith("/vm_exec") and (screening.narrow or self.waived(Action(name, arguments))):
            return "runs"
        if edit and tier < Tier.T3:
            return "runs"
        server = plugin_server(name)
        if tier < Tier.T3 and (read_only or tier == Tier.T1 and (name in COMPUTER_TIERS or name in COMMANDS)):
            return "runs"
        if name in WEB_ACTIONS or chrome_input(name, arguments) or screening.outside or server and not own_server(server):
            return "classifier"
        if tier == Tier.T0 or ordinary_read(name, arguments) or name in TEAM_MESSAGES or name in MEMORY_WRITES:
            return "runs"
        return "classifier"

    @property
    def automatic(self):
        return self._settings is not None and self._settings.get("action_mode") == "direct"

    def resume_auto(self, conversation):
        self._blocks.pop(conversation, None)

    async def review(self, name, arguments, screening, context: AutoContext, ledger, *, read_only=False):
        mode = self._settings.get("action_mode") if self._settings else ""
        choice = self.permission(name, arguments, screening, read_only=read_only)
        if choice == "refused":
            return screening if screening.verdict == DENY else replace(screening, verdict=DENY, protected=True)
        digest = action_digest(name, arguments) if self.needs_confirmation(name, arguments) else ""
        if choice == "card":
            if screening.verdict == ASK:
                return screening
            if (context.owner_chat and not context.unattended and context.conversation in self._edits
                    and self.chat_edit(name, arguments)):
                return replace(screening, automatic=True, approved_digest=digest, approved_mode=mode)
            return replace(screening, verdict=ASK, rule=None, switch=True)
        if choice == "runs":
            return replace(screening, automatic=True, approved_digest=digest, approved_mode=mode)
        reason = (await self._safety.judge.classify(context, name, arguments, ledger)
                  if self._safety is not None else "classifier unavailable")
        if not reason:
            if context.conversation in self._blocks:
                self._blocks[context.conversation].consecutive = 0
            return replace(screening, automatic=True, approved_digest=digest, approved_mode=mode)
        if not context.unattended and reason != AUTO_TOO_LARGE:
            blocks = self._blocks.setdefault(context.conversation, AutoBlocks())
            if blocks.paused:
                return replace(screening, verdict=ASK, fallback=context.conversation)
            blocks.consecutive += 1
            blocks.total += 1
            blocks.paused = blocks.consecutive >= 3 or blocks.total >= 20
        return replace(screening, blocked=f"Auto mode blocked this: {reason}. Do it another way, or ask the owner in your reply.")

    def authorization(self, action, screening):
        if (screening.automatic and screening.approved_digest and not action.descriptor and self._settings
                and screening.approved_mode == self._settings.get("action_mode")
                and not action.tool.endswith("/fill_card") and self.data_floor.access(action.tool, action.args) is None
                and self.needs_confirmation(action.tool, action.args)):
            import uuid
            approval = Confirmations.restore_approval(uuid.uuid4().hex, action, screening.approved_digest)
            approval.automatic = self.automatic and not screening.narrow
            return approval
        return None

    async def screen_action(self, name, arguments, proposed, context, *, language, ledger, descriptor=None, outside=False, read_only=False):
        result = PASS
        if name in TEAM_MESSAGES or name == "mcp:computer/computer_status" or (
                self.is_vm_tool(name) and not self.edit_path(name, arguments) and self.tier_now(name, arguments) == Tier.T0):
            proposed = None
        if proposed is not None:
            if name in WEB_ACTIONS or name == "mcp:local/local_exec" or self.edit_path(name, arguments):
                scopes = tuple(scope for scope, label in self.scopes(name, arguments))
                holds = [narrow_scope(name)]
                if name == "mcp:local/local_exec" and not scopes:
                    holds.extend(scope for scope, label in self.scopes(name, arguments, restrictions=True))
                proposed = replace(proposed, scope=scopes, restrictions=tuple(holds))
            command = arguments.get("command")
            scoped_only = (read_only or name in WEB_ACTIONS or name in COMMANDS
                           or name == "mcp:local/local_job" and not arguments.get("stop"))
            if name == "mcp:local/local_exec" and isinstance(command, str):
                from ..computer import shell_writes
                try:
                    scoped_only = shell_writes.names_writes(command, windows=os.name == "nt") is False
                except Exception as exc:
                    logger.warning("Could not tell whether a command writes: %s", type(exc).__name__)
                    scoped_only = False
            if scoped_only:
                proposed = replace(proposed, scoped_only=True)
            result = await self.screen(proposed, language=language, ledger=ledger, descriptor=descriptor, rules_only=True)
        if outside and result.verdict == PASS.verdict and not self.full_permission:
            result = replace(result, outside=True)
        return await self.review(name, arguments, result, context, ledger, read_only=read_only)

    def chat_edit(self, name, arguments):
        return (self.ask_first and not self.plan_first and self._ordinary_edit(name, arguments)
                and not self.firm_confirmation(name, arguments))

    def _ordinary_edit(self, name, arguments):
        path = self.edit_path(name, arguments)
        return (bool(path) and not protected_edit(path) and not protected_edit(arguments.get("path"))
                and self.tier_now(name, arguments) in (Tier.T0, Tier.T1, Tier.T2)
                and not self.refused_for_call(name, arguments))

    def _automatic_edit(self, name, arguments):
        return self.automatic and self._ordinary_edit(name, arguments)

    def needs_confirmation(self, name: str, arguments: Mapping[str, Any] | None = None) -> bool:
        return self._registry.needs_confirmation(name, arguments) and not self._automatic_edit(name, arguments or {})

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
            if approval is None and not action.descriptor_approval:
                if self._automatic_edit(action.tool, action.args):
                    return "auto"
                if self.waived(action):
                    return "user"
            raise
        return "user" if self.full_permission or approval is not None else "auto"

    def scopes(self, name, arguments, *, restrictions=False):
        from ..computer.local_tools import command_prefixes
        from ..folders import work_folder
        if name not in WEB_ACTIONS and name != "mcp:local/local_exec":
            return []
        folder = getattr(self._plugins, "permission_folder", None)
        if self._settings is None:
            return []
        root = folder() if folder else work_folder(self._settings, 0)
        project = os.path.normcase(os.path.realpath(root))
        if name == "mcp:local/local_exec":
            if not restrictions:
                from ..computer import shell_writes
                segments = shell_writes.split(arguments.get("command", ""), windows=os.name == "nt")
                if any(protected_edit(token.text) for segment in segments for token in segment):
                    return []
            if not restrictions and arguments.get("cwd"):
                from ..work_area import inside
                cwd = arguments["cwd"]
                if not isinstance(cwd, str) or not os.path.isabs(cwd) or not inside(os.path.realpath(cwd), [project]):
                    return []
                if protected_edit(cwd) or protected_edit(os.path.realpath(cwd)):
                    return []
            labels = command_prefixes(arguments, restrictions=restrictions)
        elif name == "web_read":
            try:
                url = urlsplit(arguments.get("url", ""))
                if url.scheme not in ("http", "https") or not url.hostname or url.username:
                    return []
                labels = [url.hostname]
            except ValueError:
                return []
        else:
            labels = ["web_search"]
        return [(name + ":" + action_digest(name, {"folder": project, "prefix": label}),
                 f"{label} · {root.name} · {root}") for label in labels]

    def remember(self, name, arguments, language, conversation, scopes):
        if self.firm_confirmation(name, arguments):
            return False
        if self.edit_path(name, arguments):
            if len(conversation) != 2 or conversation[0] == "task" or not self.chat_edit(name, arguments):
                return False
            self._edits.add(conversation)
            return True
        if not scopes or self._safety is None or scopes != self.scopes(name, arguments):
            return False
        try:
            return self._safety.rules.remember_scopes(scopes, language)
        except (RpcError, sqlite3.Error):
            return False

    def clear_session(self, session_id):
        for key in self._edits.union(self._blocks):
            if key[1:] == ("turn", session_id):
                self.clear_conversation(key)

    def clear_member(self, member):
        for key in self._edits.union(self._blocks):
            if key[0] == member:
                self.clear_conversation(key)

    def clear_conversation(self, key=None):
        if key is None:
            self._edits.clear()
            self._blocks.clear()
        else:
            self._edits.discard(key)
            self.resume_auto(key)

    def waived(self, action: Action) -> bool:
        if (self.data_floor.access(action.tool, action.args) is not None or self.firm_confirmation(action.tool, action.args)
                or self.destructive_change(action.tool, action.args)):
            return False
        if self.edit_path(action.tool, action.args) or action.tool.endswith("/vm_exec"):
            return False
        tier = self.tier_now(action.tool, action.args)
        if self._safety is None or tier is None or tier >= Tier.T3:
            return False
        try:
            if action.tool.startswith("mcp:local/") or action.tool in WEB_ACTIONS:
                scopes = self.scopes(action.tool, action.args)
                return bool(scopes) and all(self._safety.rules.always_allows(scope) for scope, _ in scopes)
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
                     descriptor: DescriptorChange | None = None, rules_only=False) -> Screening:
        if descriptor is not None:
            proposed = replace(proposed, description=descriptor.tool.description)
        result = PASS if self._safety is None else await self._safety.screen(proposed, language=language, ledger=ledger)
        if descriptor is not None:
            if result.verdict in (DENY, ASK):
                return replace(result, descriptor=descriptor)
            return replace(PASS if self.full_permission else Screening(ASK), descriptor=descriptor)
        if self.full_permission and result.verdict not in ("deny", "ask"):
            return PASS
        if self.ask_first and not rules_only and result.verdict != "deny":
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

    def outside_action(self, key, *, read, read_only):
        connection = plugin_server(key)
        return read and not read_only and connection is not None and not own_server(connection)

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
        automatic = MODEL_APPROVAL.set(isinstance(approval, Approval) and approval.automatic)
        try:
            return await plugins.call(key, arguments, approver=approver, task_id=task_id, **kept)
        except Exception as exc:
            from ..failures import classify
            failure = classify(exc)
            return PluginResult(False, failure.kind, failure.reason)
        finally:
            MODEL_APPROVAL.reset(automatic)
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
