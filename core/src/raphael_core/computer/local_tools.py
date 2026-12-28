import asyncio
import json
import os
import re
import sys
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from pathlib import Path

from jsonschema import Draft202012Validator

from ..agent.plugins import PluginResult, PluginTool, tool_key
from ..agent.permissions import owner_screen as reaches_owner_screen, qualifies
from ..agent.policy import UNATTENDED_WAIT_S, Tier
from ..agent.data_floor import DataFloor, WRITE_REFUSAL, native_call
from ..brain.settings import SettingsStore
from ..services import WEB_ACTIONS
from ..folders import work_folder
from ..integrations.audit import AuditLog
from .. import work_area
from . import shell_writes
from .write_floor import WriteFloor
from .local_host import LocalHost, Output
from .vault_entries import KEYS_SCHEMA, missing_key_text
from .local_patterns import DANGEROUS_PATTERNS, MAC_DANGEROUS_PATTERNS
from .file_tools import VmError
from .on_screen import launches_on_screen, on_screen_fragment
from .owner_files import DEFINITIONS as OWNER_FILE_DEFINITIONS, READS as OWNER_FILE_READS, SERVER as OWNER_FILES, OwnerFileTools
from .owner_files import WRITES as OWNER_FILE_WRITES, place as owner_place
from . import owner_files as owner_module

LOCAL_PREFIX = "mcp:local/"
BACKGROUND_WAIT_S = UNATTENDED_WAIT_S
DEFAULT_TIMEOUT_S = 600
MAX_TIMEOUT_S = 3600
FOREGROUND_S = 120
BESIDE_BACKGROUND_S = 20
WAKES = ("This command keeps running after your turn and wakes you here with its result. "
         "Say when you expect it and finish the turn without waiting or checking in between.")
_CONTEXT = ContextVar("local_command_context", default=(None, True, False, "", False, 0))
ON_SCREEN = ("Nothing was run: this command would show something on the owner's screen, and only a quick question shows "
             "anything there. Open pages, programs and files on your own computer with its tools. To run a program and "
             "read what it prints, run it directly, without opening a window.")


def on_screen_refusal(command):
    return f"{ON_SCREEN} The part that looks like opening something: `{fragment}`." if (fragment := on_screen_fragment(command)) else None


OUTSIDE_COMMAND = ("Nothing was run: this command writes outside your work folder, which needs the owner's yes on a card "
                   "for this exact command, and none was given or this conversation cannot show one. Write inside your work "
                   "folder, or tell the owner plainly.")
NO_CARD = ("Nothing was run: a local command needs the owner's yes on a card, and this conversation cannot show one. "
           "Tell the owner plainly that it can be asked for in a private conversation in the app.")
_SECRET_WINDOWS = r"\.env(?:[.\\/\s'\"]|$)|\.codex[\\/]auth\.json|\.claude[\\/]channels|\b(?:cmdkey|vaultcmd|mimikatz|Get-StoredCredential|CredEnumerate|CredRead)\b"
_SECRET_MAC = (r"|\bsecurity\s+(?:find-(?:generic|internet)-password|find-certificate|find-identity|dump-keychain|"
               r"export|unlock-keychain|show-keychain-info)\b|library[\\/]keychains\b|\bkeychain-db\b")
_OPAQUE_WINDOWS = r"-(?:enc(?:odedcommand)?|file)\b|\b(?:iex|invoke-expression|Start-Process|Invoke-Command)\b|\b(?:claude|codex|python|node|ruby|perl|powershell|pwsh|bash|wsl)(?:\.exe)?\b|\.(?:ps1|cmd|bat|exe)\b"
_OPAQUE_MAC = r"|\b(?:osascript|bash|zsh|sh|swift)\b|\.(?:sh|command|scpt|zsh)\b"


def safety_patterns(platform):
    mac = platform == "darwin"
    dangerous = [re.compile(pattern, re.I | re.S)
                 for pattern, _ in [*DANGEROUS_PATTERNS, *(MAC_DANGEROUS_PATTERNS if mac else [])]]
    secret = re.compile(_SECRET_WINDOWS + (_SECRET_MAC if mac else ""), re.I)
    opaque = re.compile(_OPAQUE_WINDOWS + (_OPAQUE_MAC if mac else ""), re.I)
    return dangerous, secret, opaque


_DANGEROUS, _SECRET, _OPAQUE = safety_patterns(sys.platform)

EXEC_DESCRIPTION = (
    ("Run hidden zsh on the owner's Mac" if sys.platform == "darwin" else "Run hidden PowerShell on the owner's PC")
    + " first for system checks, files, apps and logs. For Raphael use self_check first. "
    "Approval is required unless granted. Allow all covers other projects. If off, ask to enable. "
    "No windows outside quick questions. 600 s default, 3600 max, local_job at 120 s. "
    "claude -p/codex exec bill the owner's plan. "
    "keys: request_secret names become env vars, hidden in output."
)
EXEC_SCHEMA = {"type": "object", "properties": {
    "command": {"type": "string", "minLength": 1, "maxLength": 16000},
    "description": {"type": "string", "maxLength": 500,
                    "description": "One plain sentence in the owner's language: what this does and why. The approval card shows it."},
    "cwd": {"type": "string", "minLength": 1, "description": "Working folder. Defaults to the chosen project or your workspace."},
    "timeout_seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": MAX_TIMEOUT_S},
    "background": {"type": "boolean", "description": "Return a job ID for a long command; local_job reads output or stops it."},
    "keys": KEYS_SCHEMA,
}, "required": ["command"], "additionalProperties": False}
JOB_SCHEMA = {"type": "object", "properties": {"job_id": {"type": "string"}, "stop": {"type": "boolean"}}, "required": ["job_id"], "additionalProperties": False}


def secret_command(arguments):
    return _SECRET.search(arguments["command"]) or _SECRET.search(arguments.get("cwd", ""))


def is_local(key):
    return key.startswith(LOCAL_PREFIX)


def owner_file_tool(key):
    prefix = tool_key(OWNER_FILES, "")
    name = key[len(prefix):] if key.startswith(prefix) else None
    return name if name in OWNER_FILE_DEFINITIONS else None


def card_arguments(key, arguments):
    if owner_file_tool(key) not in OWNER_FILE_WRITES or not isinstance(arguments.get("path"), str):
        return arguments
    try:
        return {**arguments, "path": work_area.shown(owner_place(arguments["path"]))}
    except (VmError, OSError, ValueError):
        return arguments


def command_of(arguments):
    if not isinstance(arguments, dict):
        return ""
    command = arguments.get("command")
    if isinstance(command, str):
        return command
    for key in ("input", "tool_input", "toolCall", "args", "details"):
        value = arguments.get(key)
        if isinstance(value, dict):
            command = value.get("command")
            if isinstance(command, str):
                return command
            for nested in ("input", "args"):
                part = value.get(nested)
                if isinstance(part, dict) and isinstance(part.get("command"), str):
                    return part["command"]
    return ""


_PROGRAM = re.compile(r"[a-zA-Z0-9_-]+")
_NO_PREFIX = {*shell_writes.SHELLS, *shell_writes.PREFIXES, *shell_writes.WRAPPERS, *shell_writes.KEYWORDS, *shell_writes.CHANGE_DIRECTORY}


def command_folder(settings, member_id, folders=None):
    from ..folders import default_folders, work_folder
    from .vm import bound_folder
    folders = folders or default_folders
    own = folders(member_id)[0]
    project = work_folder(settings, member_id, folders)
    if project != own and project.is_dir():
        return str(project)
    bound_folder(own)
    return str(own)


def requires_command_approval(settings, command, *, external):
    if settings.get("action_mode") == "bypass":
        return False
    return (settings.get("action_mode") == "plan" or unsafe_command(command, external)
            or not DataFloor._read_command(command))


def unsafe_command(command, external):
    return external or any(p.search(command) for p in _DANGEROUS) or bool(_OPAQUE.search(command))


def starts_with_wait(command, *, windows):
    pieces = shell_writes.split(command, windows=windows)
    if not pieces:
        return False
    words = [token.text.lower() for token in pieces[0] if not token.redirect]
    if len(words) < 2 or shell_writes.name_of(words[0]) not in (("sleep", "start-sleep") if windows else ("sleep",)):
        return False
    value = words[1]
    scale = 1
    if windows:
        flag, _, inline = value.partition(":")
        if flag in ("-s", "-seconds", "-milliseconds", "-m", "-ms"):
            value = inline or (words[2] if len(words) > 2 else "")
            scale = 0.001 if flag.startswith("-m") else 1
    elif value.endswith(("s", "m", "h", "d")):
        scale = {"s": 1, "m": 60, "h": 3600, "d": 86400}[value[-1]]
        value = value[:-1]
    try:
        return float(value) * scale >= 20
    except ValueError:
        return False


def command_prefixes(arguments, *, restrictions=False):
    command = arguments.get("command", "")
    if not isinstance(command, str):
        return []
    if not restrictions and (unsafe_command(command, _CONTEXT.get()[1])
            or re.search(r"[`$(){}<>#^]|(?:^|[^&])&(?!&)", command)):
        return []
    pieces = shell_writes.split(command, windows=os.name == "nt")
    if restrictions:
        found = [_prefix(words) for tokens in pieces if (words := shell_writes.begun([token for token in tokens if not token.redirect]))]
        return list(dict.fromkeys(filter(None, found)))
    if not 1 <= len(pieces) <= 5 or any(token.redirect or token.dynamic for tokens in pieces for token in tokens):
        return []
    found = [_prefix(tokens) if _PROGRAM.fullmatch(tokens[0].text) else "" for tokens in pieces]
    return list(dict.fromkeys(found)) if all(found) else []


def _prefix(words):
    program = words[0].text if _PROGRAM.fullmatch(words[0].text) else shell_writes.name_of(words[0].text)
    if not _PROGRAM.fullmatch(program) or program.lower() in _NO_PREFIX:
        return ""
    if len(words) > 1 and re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_-]*", words[1].text):
        return program + " " + words[1].text
    return "" if len(words) > 1 and program.lower() in ("git", "npm", "pnpm", "yarn", "cargo", "docker", "gh") else program


def ask_context(ask, results=()):
    external = bool(ask.memory_untrusted or ask.attachments or ask.nested or any(getattr(r, "untrusted", False) for r in results)
                    or any(s.tool in (*WEB_ACTIONS, "read_attachment") or s.server not in (None, "Raphael", "local") for s in ask.steps))
    place = getattr(ask, "lane", (ask.speaker.id, ask.conversation_id))
    return (("chat", *place), external,
            qualifies(source=ask.source, quick=ask.quick, nested=ask.nested, scope=ask.scope), ask.session_id,
            reaches_owner_screen(source=ask.source, quick=ask.quick, nested=ask.nested), ask.speaker.id, getattr(ask, "turn_id", None))


def run_context(run):
    task = run._store.get(run.task_id)
    return (("task", run.task_id), bool(run._memory_untrusted or run.attachments), True, "", False, task.member_id if task else 0)


def member_context(member_id):
    return (("member", member_id), False, True, "", True, member_id)


def shows_on_screen(key, arguments):
    return (key == tool_key("local", "local_exec") and isinstance(arguments, dict) and isinstance(arguments.get("command"), str)
            and not _CONTEXT.get()[4] and launches_on_screen(arguments["command"]))


@contextmanager
def command_scope(context):
    token = _CONTEXT.set(context)
    try:
        yield
    finally:
        _CONTEXT.reset(token)


def command_context(select):
    def decorate(function):
        @wraps(function)
        async def scoped(*args, **kwargs):
            token = _CONTEXT.set(select(*args, **kwargs))
            try:
                return await function(*args, **kwargs)
            finally:
                _CONTEXT.reset(token)
        return scoped
    return decorate


class LocalTools:
    def __init__(self, delegate, conn, *, host=None, enabled=True):
        self.delegate, self.conn = delegate, conn
        self.settings, self.audit = SettingsStore(conn), AuditLog(conn)
        self.data_floor = DataFloor(conn)
        self.host, self.enabled = host or LocalHost(), enabled
        self.jobs = {}
        self.wakes = None
        self.owner_files = OwnerFileTools(self.settings, self.data_floor)
        self.data_floor.work_place = self.own_place

    def own_place(self, path):
        return self.owner_files.shared_path(path, _CONTEXT.get()[5])

    def _prepared_logins(self):
        logins = getattr(self, "logins", None)
        if hasattr(logins, "prepare_credential_redaction"):
            logins.prepare_credential_redaction()
        return logins

    def __getattr__(self, name):
        return getattr(self.delegate, name)

    def offered_for(self, member_id):
        offered = getattr(self.delegate, "offered_for", lambda _: self.delegate.offered())(member_id)
        native = [PluginTool(tool_key("local", "local_exec"), "local", "local_exec", EXEC_DESCRIPTION, EXEC_SCHEMA, Tier.T2, pinned=True),
                  PluginTool(tool_key("local", "local_job"), "local", "local_job", "Read bounded output/state of your local command job, or stop its process tree. Jobs belong to this conversation or task.", JOB_SCHEMA, Tier.T0, pinned=True)]
        files = [PluginTool(tool_key(OWNER_FILES, name), OWNER_FILES, name, item["description"], item["parameters"],
                            Tier.T0 if name in OWNER_FILE_READS else Tier.T2, pinned=True, whole=True)
                 for name, item in OWNER_FILE_DEFINITIONS.items()]
        return [*offered, *native, *files]

    def offered(self):
        return self.offered_for(0)

    def tier_of(self, key):
        if (name := owner_file_tool(key)) is not None:
            return Tier.T0 if name in OWNER_FILE_READS else Tier.T2
        return Tier.T2 if key == tool_key("local", "local_exec") else Tier.T0 if is_local(key) else self.delegate.tier_of(key)

    def _full_permission(self):
        return self.settings.get("action_mode") == "bypass"

    def shared_owner_file(self, key, arguments):
        name = owner_file_tool(key)
        return (name is not None and Draft202012Validator(OWNER_FILE_DEFINITIONS[name]["parameters"]).is_valid(arguments)
                and self.owner_files.shared_path(arguments.get("path"), _CONTEXT.get()[5]))

    def requires_approval(self, arguments):
        return (self.data_floor.access("local_exec", arguments) is not None
                or requires_command_approval(self.settings, arguments.get("command", ""), external=_CONTEXT.get()[1]))

    def tier_for_call(self, key, arguments):
        if (name := owner_file_tool(key)) is not None:
            schema = OWNER_FILE_DEFINITIONS[name]["parameters"]
            if name in OWNER_FILE_READS or not Draft202012Validator(schema).is_valid(arguments):
                return Tier.T0
            reach = self.owner_files.reach(arguments, _CONTEXT.get()[5])
            return Tier.T2 if reach == "inside" else Tier.T3 if reach == "outside" else Tier.T0
        if not is_local(key):
            return getattr(self.delegate, "tier_for_call", lambda k, a: self.delegate.tier_of(k))(key, arguments)
        schema = JOB_SCHEMA if key.endswith("/local_job") else EXEC_SCHEMA
        if not Draft202012Validator(schema).is_valid(arguments):
            return Tier.T0
        if (key.endswith("/local_job") or self.settings.get("local_commands_mode") == "never" or _SECRET.search(str(arguments))
                or shows_on_screen(key, arguments)):
            return Tier.T0
        project, outside = self.shell_reach(arguments)
        if project:
            return Tier.T0
        if outside:
            return Tier.T3
        return Tier.T2 if _CONTEXT.get()[2] and self.requires_approval(arguments) else Tier.T0

    def firm_for_call(self, key, arguments):
        if owner_file_tool(key) in OWNER_FILE_WRITES or key == tool_key("local", "local_exec"):
            return self.tier_for_call(key, arguments) == Tier.T3
        if key == "cli_permission":
            return bool(self.cli_reach(arguments)[1])
        firm = getattr(self.delegate, "firm_for_call", None)
        return callable(firm) and firm(key, arguments) is True

    def permission_folder(self):
        return work_folder(self.settings, _CONTEXT.get()[5], self.owner_files.member_folders)

    def shell_start(self, arguments, member, home):
        cwd = arguments.get("cwd")
        try:
            if cwd is None:
                start = str(work_folder(self.settings, member, self.owner_files.member_folders))
            else:
                start = work_area.resolved(cwd, None, home) if isinstance(cwd, str) and (os.path.isabs(cwd) or cwd.startswith("~")) else None
        except work_area.PathRefused:
            start = None
        return start

    def shell_reach(self, arguments, *, targets=None):
        if not isinstance(arguments.get("command"), str):
            return [], []
        member, home = _CONTEXT.get()[5], owner_module._home()
        start = self.shell_start(arguments, member, home)
        def reach(path):
            if targets is not None:
                targets.add(path)
            return work_area.reach(self.settings, member, path, self.owner_files.member_folders)
        return shell_writes.classify(arguments["command"], start, reach, home=home)

    def shell_refusal(self, arguments):
        member, home = _CONTEXT.get()[5], owner_module._home()
        start = self.shell_start(arguments, member, home)
        if words := shell_writes.refusal(arguments["command"], start, WriteFloor(home)):
            return words
        if not self._full_permission() and self.shell_reach(arguments)[0]:
            return work_area.UNCHOSEN_WORDS
        return None

    def cli_reach(self, arguments):
        if not (command := command_of(arguments)):
            return [], []
        cwd = arguments.get("cwd")
        return self.shell_reach({"command": command, **({"cwd": cwd} if isinstance(cwd, str) and cwd else {})})

    def refused_for_call(self, key, arguments):
        member = _CONTEXT.get()[5]
        if (name := owner_file_tool(key)) is not None:
            schema = OWNER_FILE_DEFINITIONS[name]["parameters"]
            if name in OWNER_FILE_READS or not Draft202012Validator(schema).is_valid(arguments):
                return None
            return self.owner_files.refusal(arguments, member)
        if key == tool_key("local", "local_exec"):
            if not Draft202012Validator(EXEC_SCHEMA).is_valid(arguments):
                return None
            return self.shell_refusal(arguments)
        if key == "cli_permission":
            tool, native = native_call(arguments)
            command = command_of(arguments) or native.get("command")
            if isinstance(command, str) and command:
                return self.shell_refusal({"command": command, "cwd": native.get("cwd") or arguments.get("cwd")})
            if tool.casefold() not in {"read", "read_file", "grep", "glob"}:
                floor = WriteFloor(owner_module._home())
                changes = native.get("fileChanges")
                paths = dict(changes) if isinstance(changes, dict) else {}
                for field in ("path", "file_path"):
                    if isinstance(path := native.get(field), str):
                        paths.setdefault(path, {"type": tool})
                for path, change in paths.items():
                    remove = isinstance(change, dict) and str(change.get("type")).casefold() in {"delete", "remove"}
                    if isinstance(path, str) and (words := floor.refusal(path, native.get("cwd"), delete=remove, recursive=remove)):
                        return words
            return None
        if is_local(key):
            return None
        refuse = getattr(self.delegate, "refused_for_call", None)
        return refuse(key, arguments) if callable(refuse) else None

    def shell_outside(self, arguments):
        return self.shell_reach(arguments)[1]

    def kind_of(self, server, name, **live):
        if server == OWNER_FILES:
            return "read" if name in OWNER_FILE_READS else "write"
        return "write" if server == "local" else self.delegate.kind_of(server, name, **live)

    def kind_for_call(self, server, name, arguments, **live):
        return self.kind_of(server, name) if server in ("local", OWNER_FILES) else getattr(self.delegate, "kind_for_call", lambda s, n, a, **kept: self.delegate.kind_of(s, n, **kept))(server, name, arguments, **live)

    def record_unrun(self, key, *, outcome, task_id=None):
        if (name := owner_file_tool(key)) is not None:
            self.audit.add(server=OWNER_FILES, tool=name, tier=self.tier_of(key).name, approver="none", outcome=outcome, task_id=task_id)
        elif is_local(key):
            self.audit.add(server="local", tool=key.split("/")[-1], tier="T2", approver="none", outcome=outcome, task_id=task_id)
        else:
            self.delegate.record_unrun(key, outcome=outcome, task_id=task_id)

    def use_command_wakes(self, service):
        self.wakes = service

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        if (name := owner_file_tool(key)) is not None:
            return await self._owner_file(key, name, arguments, approver=approver, task_id=task_id)
        if not is_local(key):
            return await self.delegate.call(key, arguments, approver=approver, task_id=task_id, **({"pool": pool} if pool is not None else {}))
        result = PluginResult(False, "approval_required", "This local command needs the owner's approval in the app. Wait for that approval before trying it again.")
        outcome = "blocked"
        background = False
        try:
            owner, external, present, session, _screen, member, *turn = _CONTEXT.get()
            from ..worker.turn_waits import active
            waits = active(self.conn, owner[1] if owner and owner[0] == "task" else None, turn[0] if turn else None)
            schema = JOB_SCHEMA if key.endswith("/local_job") else EXEC_SCHEMA
            if key not in (tool_key("local", "local_exec"), tool_key("local", "local_job")) or not Draft202012Validator(schema).is_valid(arguments):
                return PluginResult(False, "bad_arguments")
            if shows_on_screen(key, arguments):
                return PluginResult(False, "shows_on_screen", on_screen_refusal(arguments["command"]) or ON_SCREEN)
            access = self.data_floor.access(key, arguments)
            if access == "write":
                return PluginResult(False, "protected_data", WRITE_REFUSAL)
            if key.endswith("/local_exec") and (words := self.shell_refusal(arguments)):
                return PluginResult(False, "forbidden", words)
            if (not present and not self._full_permission()) or owner is None:
                return PluginResult(False, "presence_required", NO_CARD)
            source = self.wakes.command_source(owner, turn[0] if turn else None) if self.wakes and present else None
            conversation = source.lane if source else None
            if key.endswith("/local_job"):
                job = self.jobs.get(arguments["job_id"])
                if job is None or (job["owner"] != owner and (not conversation or job.get("conversation") != conversation)):
                    return PluginResult(False, "not_found")
                if job.get("wake") and (arguments.get("stop") or job["task"].done()):
                    self.wakes.drop_command(arguments["job_id"])
                if arguments.get("stop"):
                    job["task"].cancel()
                    await asyncio.gather(job["task"], return_exceptions=True)
                data = {"job_id": arguments["job_id"], "state": "stopped" if job["task"].cancelled() else "done" if job["task"].done() else "running", "stdout": job["output"].text(), "stderr": job["errors"].text(), "truncated": job["output"].truncated or job["errors"].truncated}
                if job["task"].done() and not job["task"].cancelled():
                    data.update(job["task"].result())
                elif job.get("wake") and data["state"] == "running":
                    data["message"] = WAKES
                if waits and job["task"].done():
                    waits.commands.pop(arguments["job_id"], None)
                result = PluginResult(True, text=json.dumps(data))
                return result
            if self.settings.get("local_commands_mode") == "never":
                return PluginResult(False, "disabled", "Local commands are off. The owner can ask Raphael to turn them back on.")
            if access is None and secret_command(arguments):
                return PluginResult(False, "secret_store", "Reading secret stores is refused.")
            if not self.enabled:
                return PluginResult(False, "disabled", "Local commands are disabled in this test environment.")
            if self.shell_reach(arguments)[1] and approver != "user":
                return PluginResult(False, "approval_required", OUTSIDE_COMMAND)
            if approver == "none" or self.requires_approval(arguments) and approver != "user":
                return result
            if source and not arguments.get("background") and starts_with_wait(arguments["command"], windows=os.name == "nt"):
                return PluginResult(False, "long_wait", "Nothing ran. Start the check with background:true and finish the turn.")
            timeout = min(arguments.get("timeout_seconds", DEFAULT_TIMEOUT_S), MAX_TIMEOUT_S)
            params = {"cwd": arguments.get("cwd") or command_folder(self.settings, member, self.owner_files.member_folders), "timeout_seconds": timeout}
            if len(self.jobs) >= 64:
                for old, job in list(self.jobs.items()):
                    if job["task"].done():
                        del self.jobs[old]
            if arguments.get("background") and len(self.jobs) >= 64:
                return PluginResult(False, "job_limit")
            logins = self._prepared_logins()
            if names := arguments.get("keys"):
                keys, missing = logins.key_values(member, names) if hasattr(logins, "key_values") else ({}, names)
                if missing:
                    return PluginResult(False, "key_not_saved", missing_key_text(missing))
                params["keys"] = keys
            values = getattr(logins, "credential_values", ())
            job_id, output, errors = uuid.uuid4().hex, Output(values=values), Output(values=values)
            audit_id = self.audit.add(server="local", tool="local_exec", tier="T2", approver=approver, outcome="ok", task_id=task_id)
            background = True
            started = asyncio.get_running_loop().time()
            interrupted = False
            task = asyncio.create_task(self._execute(arguments["command"], output=output, errors=errors, audit=audit_id, **params))
            running = {"job_id": job_id, "state": "running"}
            if not arguments.get("background"):
                beside = conversation and any(
                    job.get("wake") and job["conversation"] == conversation and not job["task"].done() for job in self.jobs.values())
                limit = BESIDE_BACKGROUND_S if beside else FOREGROUND_S
                try:
                    if waits and len(self.jobs) < 64:
                        interrupted = await waits.wait(task, limit)
                    else:
                        await asyncio.wait({task}, timeout=limit)
                except asyncio.CancelledError:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                    raise
                if task.done():
                    data = task.result()
                    outcome = "timeout" if data.get("timed_out") else "error" if data.get("error") else "ok"
                    if data.get("timed_out"):
                        data["error"] = "timeout"
                        data["message"] = "The command timed out and was stopped. Output may be partial. Use background:true for long commands."
                    return PluginResult(outcome == "ok", kind=data.get("error"), text=json.dumps(data), truncated=data.get("truncated", False))
                running |= {"stdout": output.text(), "stderr": errors.text(), "message": (
                    f"Still running after {limit} s, so it moved to the background and keeps running. "
                    "Do not run it again: read its output or stop it with local_job.")}
                if interrupted:
                    waits.commands[job_id] = task
                    running["message"] = ("The command is still running. Read the new message now. Use local_job with "
                                          "this job ID to get the result or stop it. Do not start the command again.")
            self.jobs[job_id] = {"task": task, "owner": owner, "session": session, "turn_id": turn[0] if turn else None,
                                 "output": output, "errors": errors}
            if source and not interrupted:
                description = arguments.get("description", "").strip() or arguments["command"]
                if logins:
                    description = logins.redact_credentials(description)
                self.wakes.watch_command(source, job_id, task, description, started)
                self.jobs[job_id].update(conversation=conversation, wake=job_id)
                running["message"] = WAKES
            return PluginResult(True, text=json.dumps(running))
        except asyncio.CancelledError:
            outcome = "denied"
            raise
        finally:
            if not background:
                self.audit.add(server="local", tool=key.split("/")[-1], tier="T2", approver=approver,
                               outcome="ok" if result.ok and outcome == "blocked" else outcome, task_id=task_id)

    async def _owner_file(self, key, name, arguments, *, approver, task_id):
        if not Draft202012Validator(OWNER_FILE_DEFINITIONS[name]["parameters"]).is_valid(arguments):
            return PluginResult(False, "bad_arguments")
        context = _CONTEXT.get()
        run = (*context[0], *context[6:]) if context[0] else ("task", task_id)
        redact = getattr(self._prepared_logins(), "redact_credentials", None)
        result = await self.owner_files.call(name, arguments, approver=approver, run=run, member_id=context[5], redact=redact)
        if redact:
            result.text = redact(result.text)
        self.audit.add(server=OWNER_FILES, tool=name, tier=self.tier_of(key).name, approver=approver,
                       outcome="ok" if result.ok else "blocked" if result.kind in ("kept", "approval_required",
                                                                                     "protected_data", "forbidden") else "error", task_id=task_id)
        return result

    async def _execute(self, command, *, audit=None, **params):
        outcome = "denied"
        try:
            result = await self.host.execute(command, **params)
            if logins := getattr(self, "logins", None):
                for field in ("stdout", "stderr"):
                    if field in result:
                        result[field] = logins.redact_credentials(result[field])
            outcome = "timeout" if result.get("timed_out") else "error" if result.get("error") else "ok"
            return result
        except OSError as error:
            outcome = "error"
            return {"error": type(error).__name__}
        finally:
            if audit is not None:
                self.audit.settle(audit, outcome)

    def stop_session(self, session, *, turn_id=None):
        for job in self.jobs.values():
            if job["session"] == session and (turn_id is None or job["turn_id"] == turn_id):
                self._stop_job(job)

    def _stop_job(self, job):
        if job.get("wake"):
            self.wakes.drop_command(job["wake"])
        job["task"].cancel()

    async def stop_task(self, task_id):
        tasks = []
        for job in self.jobs.values():
            if job["owner"] == ("task", task_id):
                self._stop_job(job)
                tasks.append(job["task"])
        await asyncio.gather(*tasks, return_exceptions=True)

    async def aclose(self):
        tasks = [job["task"] for job in self.jobs.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
