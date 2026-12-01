"""Local desktops as a PluginHub adapter, under the existing gate and snapshots."""

# Adapted from third-party code under Apache-2.0, with changes; see core/packaging/licenses/NOTICES.md.
from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import base64
import contextlib
import itertools
import json
import logging
import mimetypes
import os
import re
import secrets
import shlex
import stat
import sys
import time
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from pathlib import Path, PurePosixPath

from jsonschema import Draft202012Validator

from ..agent.plugins import PluginResult, PluginTool, tool_key
from ..agent.policy import Tier
from ..integrations.audit import AuditLog
from ..services.attachments import Attachment, MAX_FILE_BYTES, sniff_ok
from ..agent.data_floor import DataFloor
from .. import work_area
from ..folders import choice, path_key
from .vm import GUEST, SHARED, SKILLS, VmError, engine_start_allowed
from .vm_bridge import CuaBridge, call_driver_tool
from .owner_files import KEPT_WORDS, MAC_PRIVATE, kept_place, place as owner_place
from .owner_transfer import REMOTE_FILE_MAX, hand_over, place_copy, place_remote, safe_name
from .vm_catalog import DRIVER_TOOLS, FRESH_READS, NATIVE_INPUT_TOOLS, NOTICES, PAGE_TOOLS, READS, SCREEN_READS, SHARED_ARGUMENTS, BROWSER_APPS, definition as driver_definition, offline_catalog, shared_argument_paths, shared_native_input
from .takeover import TAKEOVER, TAKEOVER_REASON_REQUIRED, owner_waiting_result, takeover_detail
from .suggestions import ComputerSuggestions, OTHER, SUGGEST_COMPUTER, SUGGEST_COMPUTER_KEY, SUGGEST_THIS_PC
from .browser_tabs import BLANK, BROWSER_TABS, NEW_TAB, new_tab_of, rows as tab_rows, shown_tab
from . import seat_launch
from . import seat_view
from . import file_tools
from . import checkpoints as checkpoint_store
from .file_tools import FILE_READS, FILE_TOOLS, FileReads
from .owner_files import WRITES
from ..worker.computer_verification import meaningful_expectation

_SCOPE = ContextVar("computer_scope", default=None)
_TURN = ContextVar("computer_turn", default=(0, False, None))
# Where a call that has to wait for the desktop says so: the line for the owner, and the language of the work.
_NOTE = ContextVar("computer_note", default=(None, "en"))
_REPAIRS = ContextVar("computer_repairs", default=None)
_NOTICE = ContextVar("computer_notice", default=None)
# Where the quiet line of a wake goes: a line of its own in the conversation, never a reply (R-TEXT-08).
_WOKE = ContextVar("computer_woke", default=None)
# Whose tool call is starting a sleeping computer right now: (member id, tool name). Unset for every other start.
_WAKE = ContextVar("computer_wake", default=None)
logger = logging.getLogger(__name__)
# The tools of a member's computer that write a file at a path it names (R-FILE-06), and what a refused one says.
GUEST_WRITES = ("write_file", "edit_file")
OUTSIDE_GUEST = ("This path is on the owner's PC outside your work folder, so it is written only after the owner says yes to "
                 "this exact change. It was not written. Save it in your work folder, or ask the owner.")


def _under(path, root):
    root = root.rstrip("/")
    return path == root or path.startswith(root + "/")


def plain_read(command):
    if any(char in command for char in "$`;&|<>\n\r"):
        return False
    try:
        words = shlex.split(command)
    except ValueError:
        return False
    return bool(words) and (words[0] in ("pwd", "ls", "cat", "echo", "printf") or
                           words[0] == "date" and all(word.startswith("+") for word in words[1:]))

# The line a member shows while another has the desktop (one line per wait, never one per poll).
WAITING_FOR = with_ui_words({
    "zh-TW": "正在等 {who} 用完電腦",
    "ja": "{who} がコンピューターを使い終わるのを待っています",
    "en": "Waiting for {who} to finish with the computer",
})


# The line a member shows while Docker Desktop is being started for it; one line per start, the wait itself polls silently.
ENGINE_STARTING = with_ui_words({
    "zh-TW": "正在啟動 Docker Desktop 來準備電腦，大約需要一分鐘",
    "ja": "コンピューター用に Docker Desktop を起動しています。1分ほどかかります",
    "en": "Starting Docker Desktop for the computer; this takes about a minute",
})

# The line a member's own tool call leaves when it starts a sleeping computer (R-COMP-WAKE-01: the
# computer wakes when a member decides a task needs it, or when they start it, and never silently). One quiet line in the
# conversation, naming the member and why; no toast, and never a reply bubble (R-TEXT-08). The status's `woken` is no
# longer read by the app (R-PANEL-06).
WOKE = {reason: with_ui_words(table) for reason, table in {
    "page": {"zh-TW": "{who}為了開網頁喚醒了電腦", "ja": "{who}がウェブページを開くためにコンピューターを起こしました",
             "en": "{who} woke the computer to open a web page"},
    "command": {"zh-TW": "{who}為了執行指令喚醒了電腦", "ja": "{who}がコマンドを実行するためにコンピューターを起こしました",
                "en": "{who} woke the computer to run a command"},
    "other": {"zh-TW": "{who}為了使用電腦而將它喚醒", "ja": "{who}が使うためにコンピューターを起こしました",
              "en": "{who} woke the computer to use it"},
}.items()}


def wake_reason(tool):
    """Why a member's tool needed the computer: a page of the browser, a command in its shell, or anything else."""
    return "page" if tool.startswith(PAGE_TOOLS) else "command" if tool == "vm_exec" else "other"


@contextmanager
def _waking(member, tool):
    token = _WAKE.set((member, tool))
    try:
        yield
    finally:
        _WAKE.reset(token)


# The states a computer passes through on its way up, which a member's first call waits out instead of reporting
# (the first action after a wake failed with these, and "try again" made it work with
# nothing changed): the engine not answering yet, the container not started or not healthy yet. What is not here is a
# real answer and is reported at once: Docker not installed (`absent`), Docker Desktop that could not be launched
# (`docker_start_failed`) or that did not come up in its two minutes (`docker_start_timeout`), no image, an image that
# does not fit, no room, the owner holding control, a computer the member no longer has.
TRANSIENT_START = ("docker_stopped", "unavailable", "start_failed", "health_timeout")
# The one failure of setting a connection up that is only the driver not being ready yet.
TRANSIENT_CONNECT = ("driver_configuration_failed",)

# What the model is told when Docker Desktop cannot be had, so it never meets a bare kind with nothing to do next.
DISK_FILES_EN = ("The disk the computer's files are kept on ({p0}) is {p1}% full, with {p2} free. The computer's own folders "
                 "hold only {p3} of it, so cleaning them up would not help. Free some space on {p0} itself.")


def _size_words(kib):
    return f"{kib / 1048576:.1f} GiB" if kib >= 1048576 else f"{kib / 1024:.0f} MiB"


# How long a turn waits for its first file checkpoint: past the guest's own end of the store's script.
CHECKPOINT_WAIT_S = checkpoint_store.GUEST_SECONDS + 3

# A computer call that broke in the core itself, not in the computer or the page: what the member is told.
COMPUTER_FAULT = "computer_fault"
COMPUTER_FAULT_NOTE = ("Raphael's own computer layer failed on this call ({kind}), not the computer or the page; whether "
                       "anything was done is unknown. Read the current window or page before the next action.")


def _noted(result, note):
    """`result` with `note` said in it: a key of a JSON answer, else a last line."""
    try:
        data = json.loads(result.text)
    except ValueError:
        data = None
    if isinstance(data, dict):
        result.text = json.dumps({**data, "note": f"{data['note']} {note}" if data.get("note") else note}, ensure_ascii=False)
    else:
        result.text = (result.text + "\n" if result.text else "") + note
    return result


def _raised_at(error):
    """`file:line in function` of the innermost frame an exception was raised in: where, never what it said."""
    frame = error.__traceback__
    while frame is not None and frame.tb_next is not None:
        frame = frame.tb_next
    if frame is None:
        return "an unknown place"
    code = frame.tb_frame.f_code
    return f"{PurePosixPath(code.co_filename.replace(chr(92), '/')).name}:{frame.tb_lineno} in {code.co_name}"


ENGINE_FAILURES = {
    "docker_stopped": "Docker Desktop is not running, so the computer could not start. Tell the owner plainly that Docker Desktop "
                      "is not running, and that opening it (or pressing the computer's screen) lets you try again.",
    "docker_start_failed": "Raphael tried to start Docker Desktop and it could not be launched. Tell the owner plainly that "
                           "Docker Desktop did not start and ask them to open it themselves. Do not retry in a loop.",
    "docker_start_timeout": "Docker Desktop is still starting. Try this tool again once after about 30 seconds. If it fails "
                            "again, tell the owner plainly that Docker Desktop did not start: it may be waiting for its own "
                            "first-run question, or on Windows for WSL 2 or virtualization to be turned on. Ask them to open "
                            "Docker Desktop once and answer what it asks.",
    "absent": "This PC has no Docker Desktop, so there is no computer. Tell the owner your computer needs Docker Desktop, offer "
              "to open its download page (self_check's setup.computer.download) and say it starts by itself once Docker "
              "Desktop is installed and opened once.",
    "image_missing": "The computer's image is not built yet. It is built on first use (a few GB, several minutes, internet "
                     "needed): say so and try again once in a few minutes.",
    "pull_failed": "Downloading the computer's base image failed: usually no internet, Docker Hub out of reach or a full disk. "
                   "Tell the owner which is likely and try once more after it is fixed.",
    "build_failed": "Building the computer's image failed: usually the internet dropped or the disk has less than a few GB free. "
                    "Tell the owner and try once more after that is fixed.",
    "local_capacity": "Every computer this PC runs at once is busy with other members' work. Nothing is wrong with the setup: "
                      "wait for one to finish, or tell the owner which work is in the way.",
    "incompatible": "This computer was made by an earlier version and must be repaired before it starts. Ask the owner to "
                    "choose 修復 in your computer's ⋯ menu; its files are kept.",
    "window_list_unavailable": "The computer did not give its list of windows, even when it was asked again, so nothing was sent "
                               "to the page. Read the tabs again with browser_tabs and use the ids it gives; if that fails "
                               "too, open the browser again with browser_open. Tab ids from before a restart of the browser "
                               "are not valid.",
    "start_failed": "The computer did not start. Try once more; if it fails again, tell the owner Docker Desktop may need a "
                    "restart (quit it from its tray or menu bar icon and open it again).",
}


TAB_UNKNOWN = ("This tab or window is not available now: the browser may have been started again, the tab closed or its "
               "window moved, and tab ids do not last through a restart. Read the tabs again with browser_tabs and use the "
               "ids it gives, or open the browser again with browser_open.")


def tab_unknown(data):
    """Whether the driver refused a page call because it knows no such tab (`refusal.code`, as measured on both browsers)."""
    refusal = (data.get("structuredContent") or {}).get("refusal")
    return isinstance(refusal, dict) and refusal.get("code") == "browser_tab_not_found"


@contextmanager
def vm_scope(owner, *, turn_id=0, private=False, task=None, progress=None, notice=None, woke=None, language="en", see=None):
    """`notice` is something the owner has to answer (the disk is nearly full), said as the member's own words; `woke` is
    the quiet line that a start by the member's own tool leaves, which is nothing the member said. `see` is how a picture
    read_file finds reaches the model: (whether it reads pictures, what describes one when it does not)."""
    token = _SCOPE.set(owner)
    seeing = file_tools.SEE.set(see)
    turn = _TURN.set((turn_id, private, task))
    note = _NOTE.set((progress, language))
    public_notice = _NOTICE.set(notice)
    public_woke = _WOKE.set(woke)
    try:
        yield
    finally:
        _SCOPE.reset(token)
        _TURN.reset(turn)
        _NOTE.reset(note)
        _NOTICE.reset(public_notice)
        _WOKE.reset(public_woke)
        file_tools.SEE.reset(seeing)


# A computer tool's description is shown to a model whole (PluginTool.whole) and says what the tool is for first.
# This rule used to come first and was more than twice as long, and a description is cut at 400 characters: all
# thirty-three tools read as its same opening words and not one said what it did (a member sent PowerShell to its
# Linux shell). How to work on the computer (look before acting, where files are kept) is in the member's
# instructions once (agent/persona.py), not on every tool.
# The outward-action rule is said whole once, in the shared contract every prompt carries (agent/persona.py: no
# per-action approval in the sandbox, nothing while the owner holds control, approve or the API equivalent for the
# exact act, stop when it is unavailable, denied or expired). On each tool it is this one sentence, so that
# a tool's description is about the tool and its policy is in the system prompt: the 350 characters it was, on 34 listed
# tools, were about 1,560 tokens more in every request of a member with a computer (measured).
COMPUTER_STATUS_KEY = tool_key("computer", "computer_status")
COMPUTER_STATUS = PluginTool(
    COMPUTER_STATUS_KEY, "computer", "computer_status",
    "Check your assigned computer's availability without launching it.",
    {"type": "object", "properties": {}, "additionalProperties": False}, Tier.T0, pinned=True, whole=True,
)

VM_CONTRACT = ("Outward acts (send a message, post, delete outside the workspace, pay) need the owner's yes for the exact "
               "act first (approve on CLI); sandbox success is not approval.")
# Named: "files shared" beside vm_exec's "your own files are in /home/cua/workspace" read as two things.
SHARED_CONTRACT = (" Shared with other members, a screen each: /home/cua/workspace, the clipboard and sign-ins."
                   " The shell has no screen here; open a window with launch_app.")
# The tools that sentence is about. On every tool it would be said forty times over.
SHARED_NOTED = frozenset({"vm_exec", "launch_app", "clipboard_read", "clipboard_write"})
# What a launch at a seat adds to the driver's reply when it cannot bring a window to the member's screen (seat_launch).
UNTIED_LAUNCH = ("A window opened during this launch that nothing ties to it, so it was left where it opened, on another screen. "
                 "A program that keeps one copy running opens a second launch's window in that copy: start it as a separate "
                 "copy (xfce4-terminal --disable-server), and open web pages with browser_open.")
NO_LAUNCH_WINDOW = "No window of this launch appeared within {seconds} s; call list_windows before launching it again."

RUN_STEPS = {"description": "Perform 1–10 short driver actions, then return one window/page observation. Every step uses the ordinary gate and current control checks. Stop on the first failure; failed_step is one-based. Never batch shell commands, secrets, takeover or another composite. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {
        "steps": {"type": "array", "minItems": 1, "maxItems": 10, "items": {"type": "object", "properties": {
            "name": {"type": "string", "enum": [name for name in DRIVER_TOOLS if name not in READS]},
            "arguments": {"type": "object"}}, "required": ["name", "arguments"], "additionalProperties": False}},
        "observation": {"type": "object", "properties": {"name": {"type": "string", "enum": ["get_window_state", "get_browser_state", "verify_state"]},
            "arguments": {"type": "object"}}, "required": ["name", "arguments"], "additionalProperties": False}},
        "required": ["steps", "observation"], "additionalProperties": False}}

EXEC = {"description": "Run Linux shell commands (sh, not PowerShell) in the computer workspace, never on the host. Your files are in /home/cua/workspace; team files go in /home/cua/team. The shell has no screen: use it for programs, never to fetch a page. For files use read_file, grep, glob, edit_file and write_file, not cat, find, sed or heredocs. Commands wait timeout_seconds (60 default, 1800 max) then end. Run long builds or servers in background and read their logs and .exit files with vm_exec. Other members' commands and the screen are not held up. keys: names of saved keys (request_secret key) given to this command as environment variables; their values are withheld from every output. " + VM_CONTRACT,
        "parameters": {"type": "object", "properties": {"command": {"type": "string", "minLength": 1},
        "timeout_seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": 21600},
        "background": {"type": "boolean"},
        "keys": {"type": "array", "items": {"type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]{0,63}$"}, "maxItems": 8}}, "required": ["command"], "additionalProperties": False}}
ATTACH = {"description": "Copy a file of /home/cua/workspace or /home/cua/team into Raphael's attachments; returns its attachment ID.",
          "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"], "additionalProperties": False}}
# R-COMP-FILE-02: what the owner's drop on the screen does, for the member itself.
COPY_FROM_OWNER = {"description": "Copy a file of the owner's own computer (absolute or ~ path) into /home/cua/team to work on it; at most 250 MB.",
                   "parameters": {"type": "object", "properties": {"path": {"type": "string", "minLength": 1, "maxLength": 4096}}, "required": ["path"], "additionalProperties": False}}
OWN_DATA_WORDS = "This is Raphael's own data, which is never copied into a computer."
BROWSER_OPEN = {"description": "Open an http/https URL in your browser and return its page references, no screenshot. " + NEW_TAB + "Use the typed browser tools for follow-ups. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {"url": {"type": "string", "pattern": "^https?://", "maxLength": 8192},
        "query": {"type": "string"}, "scope_ref": {"type": "string"}, "new_tab": {"type": "boolean"}}, "required": ["url"], "additionalProperties": False}}
FILL_LOGIN = {"description": "Use vault_entries labels and owner hints to choose a saved login; if two fit, ask_owner. Fill only the current exact HTTPS origin. Never submit or request private values in chat; use request_takeover for owner-only steps. Legacy request_secret(site) references still work. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {key: {"type": "string", "minLength": 1, "maxLength": 2048} for key in
        ("reference", "site", "target_id", "username_ref", "password_ref")},
        "required": ["reference", "site", "target_id", "username_ref", "password_ref"], "additionalProperties": False}}

ENTRY_CHOICES = {"description": "List the saved entries this member may use: opaque IDs, kinds, labels and owner hints only. Choose by the owner's hint. If two entries fit, ask_owner before choosing. Never ask for private values in chat.",
    "parameters": {"type": "object", "properties": {}, "additionalProperties": False}}


def fill_definition(kind, fields):
    properties = {key: {"type": "string", "minLength": 1, "maxLength": 2048} for key in ("reference", "site", "target_id", "label")}
    properties["fields"] = {"type": "object", "properties": {key: {"type": "string", "minLength": 1} for key in fields},
                            "minProperties": 1, "additionalProperties": False}
    if kind == "card":
        properties["amount"] = {"type": "string", "maxLength": 120}
    guidance = ("Every use needs owner approval naming site/merchant, visible amount (empty if absent), and label. Never pay/submit; request_takeover lets the owner finish. " if kind == "card" else "Never submit or request private values in chat. ")
    return {"description": f"Fill a saved {kind}. " + guidance + "Use vault_entries labels/hints; if two fit, ask_owner. fields maps private field names to page refs, never values. Exact HTTPS site and label are required. " + VM_CONTRACT,
            "parameters": {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}}


FILL_CONTACT = fill_definition("contact", ("name", "address", "phone", "email"))
FILL_CARD = fill_definition("card", ("name", "number", "expiry", "cvc"))


class SavedFieldRefused(ValueError):
    """Fixed, value-free guidance for a saved field that cannot be safely selected."""


CLOSED_TAB_ATTACH = re.compile(
    r"cannot attach to tab target [0-9A-F]{32}: CDP Target\.attachToTarget failed \(-32602\): No target with given id found")


def closed_private_tab(reply, tab_id):
    """Whether the driver's answer to a read of exactly this tab proves the tab is gone.

    Driver 0.37.0 says it in two ways, both measured on real computers, each matched whole and only as measured:
    - a browser the seat attached to (shared): an error, refusal.message
      "confirmation provider failed: tab <tab id> no longer has a live CDP page target";
    - a browser the driver launched (per-bot): NOT an error, status "refused", refusal.code
      "browser_tab_not_found", refusal.message "cannot attach to tab target <CDP id>: CDP Target.attachToTarget
      failed (-32602): No target with given id found".
    A tab id the driver never knew has the same codes and other words ("tab <id> is not known for target ..."),
    so only the message tells; anything else keeps the mark.
    """
    data = reply.get("structuredContent") or {}
    refusal = data.get("refusal") or {}
    message = refusal.get("message")
    if not tab_id or not isinstance(message, str):
        return False
    if reply.get("isError"):
        return message == f"confirmation provider failed: tab {tab_id} no longer has a live CDP page target"
    return (data.get("status") == "refused" and refusal.get("code") == "browser_tab_not_found"
            and bool(CLOSED_TAB_ATTACH.fullmatch(message)))


class VmTools:
    # How long a member waits for another to finish with the screen, and how often it looks: a bounded wait,
    # then a result that says who holds it and for how long.
    busy_wait_s = 60.0
    busy_poll_s = 0.5
    # A holder that has not touched the screen for this long (it is thinking, or busy with commands) has let go
    # of it: another may take it, and the holder looks at it again when it comes back.
    lease_idle_s = 60.0
    read_progress_s = 10.0
    # A browser's first window took 13 to 41 s on a loaded PC, so the waits for it are minutes' worth of
    # patience, not seconds': the member's call says it is still reading after `read_progress_s` and reports its elapsed
    # time. A window is polled with a growing pause, so a long wait is not a hundred driver calls.
    browser_window_wait_s = 60.0
    browser_window_poll_s = 0.2
    browser_window_poll_max_s = 1.0
    # Everything one browser_open may take: the window's own wait, a carry-over's budget, the seat's launcher script
    # (`LocalVm.seat_browser_s`) and the page's load and read. The launcher's own deadline ends first and says why.
    browser_open_s = 300.0
    # How long a window that was moved onto its screen is waited for before it is called outside it.
    window_fit_wait_s = 10.0
    window_list_retry_s = 0.25
    # How long a launch at a seat waits for a window it opened: one handed to a copy already running, or started on a
    # loaded PC, maps after the driver has answered. The wait ends at the first such window.
    launch_window_wait_s = 10.0
    # A first call after a wake waits for the computer to be ready, and when it finds the computer still on its way up
    # (`TRANSIENT_START`, `TRANSIENT_CONNECT`) it looks again: this many tries in all, after a growing pause, and never
    # past this many seconds since the first. A real failure is not tried again.
    start_attempts = 3
    start_retry_s = 3.0
    start_budget_s = 150.0
    connect_attempts = 3
    connect_retry_s = 2.0

    def __init__(self, delegate, vm, *, attachments, conn=None, bridge=CuaBridge):
        self.delegate, self.vm, self.attachments, self.bridge = delegate, vm, attachments, bridge
        # What a member is called (told by the app), when each holder took the screen and last used it, and the
        # (desktop, scope) pairs whose picture of the screen is out of date because another used it since.
        self.names = lambda member_id: None
        self.lease_since, self.lease_used, self.stale = {}, {}, set()
        self.commands = {}  # the shell commands under way on each desktop: they are not input at the screen
        self.detached_commands = {}
        self.audit = AuditLog(conn) if conn is not None else None
        self.conn = conn
        self.host_computer = None
        self.suggestions = ComputerSuggestions(conn, self) if conn is not None else None
        self.catalogs, self.tools, self.routes, self.locks, self.actions = {}, {}, {}, {}, {}
        self.schemas = {}
        self.problem = None
        self.leases = {}
        self.scope_busy = lambda scope: scope[0] == "async" and not scope[1].done()
        self.vm.busy = lambda key: key in self.leases and self.scope_busy(self.leases[key])
        self.mount_start = ContextVar("computer_mount_start", default=None)
        self.vm.mount_busy = self._mount_busy
        self.listed = set()
        self.connections, self.labels = {}, itertools.count(1)
        # The driver in a running computer remembers every session label that has ended and refuses it for good. A
        # core that starts again beside a computer still running must therefore never count from 1 once more.
        self.session_prefix = f"raphael-{secrets.token_hex(4)}"
        self.connection_locks, self.native_actions = {}, {}
        self.native_owners = {}
        self.vm.native_busy = lambda target: bool(self.native_actions.get(target.state_key) and self.native_actions[target.state_key].locked())
        self.vm.input_busy = lambda target: self.vm.active.get(target.key, 0) > self.commands.get(target.key, 0)
        self.logins = None
        self.private_pages = {}
        self.page_windows = {}
        # target key -> {tab_id: (url, title, target_id)} of the tabs a member was told of: what browser_tabs' show brings forward.
        self.tab_names = {}
        self.page_tabs = {}
        self.page_refs = {}
        self.payment_holds = set() if conn is None else {row[0] for row in conn.execute("SELECT target FROM computer_payment_holds")}
        self.checkpointed, self.checkpoint_locks = set(), {}
        self.file_reads = FileReads()  # what each run read of each file, for edit_file and write_file
        self.refreshes = {}
        self.step_gate = None
        self.vm.rebuild_notice = self._rebuild_notice
        self.vm.engine_notice = self._engine_notice
        self.vm.wake_notice = self._wake_notice
        self.vm.disconnect_driver = self._disconnect
        self.vm.repair_admit = self._repair_admit
        self.vm.seat_observation = self.seat_observation

    def _repair_admit(self, target):
        attempts = _REPAIRS.get()
        if attempts is None:
            return True  # The viewer has its own single retry outside a member call.
        if target.physical in attempts:
            return False
        attempts.add(target.physical)
        return True

    def _engine_notice(self, target):
        progress, language = _NOTE.get()
        if progress:
            progress(ENGINE_STARTING.get(language, ENGINE_STARTING["en"]))

    def _wake_notice(self, target):
        """A computer was just started. If it was a member's own tool that did it, say who and why, once, in that member's
        conversation (or task); a start the owner asked for leaves no record, and clears the last one."""
        wake = _WAKE.get()
        if wake is None:
            self.vm.woken.pop(target.state_key, None)
            return
        member, tool = wake
        who = self.names(member) or ("Raphael" if member == 0 else f"#{member}")
        reason = wake_reason(tool)
        self.vm.woken[target.state_key] = {"member": member, "name": who, "reason": reason}
        progress, language = _NOTE.get()
        publish = _WOKE.get() or progress
        if publish:
            table = WOKE[reason]
            publish(table.get(language, table["en"]).format(who=who))

    async def _disk_notice(self, target):
        from .lifecycle import disk_pressure
        progress, language = _NOTE.get()
        publish = _NOTICE.get() or progress
        if not publish:
            return
        try:
            pressure = await disk_pressure(self.vm, target)
        except (VmError, OSError, TimeoutError):
            return  # Disk diagnostics never block the owner's work.
        if not pressure:
            return
        if pressure.disk == "files" and not pressure.folders_matter:
            # The disk that is full is not the computer's: folders of a few hundred MiB are not what fills it.
            fields = (pressure.filesystem, pressure.percent, _size_words(pressure.free_kib), _size_words(pressure.own_kib))
            publish(with_ui_words({"zh-TW": f"存放電腦檔案的磁碟（{fields[0]}）已用 {fields[1]}%，只剩 {fields[2]}。電腦自己的資料夾只佔 {fields[3]}，清理它們幫不上忙，需要在 {fields[0]} 本身騰出空間。",
                "ja": f"コンピューターのファイルを置いているディスク（{fields[0]}）が {fields[1]}% 使用され、空きは {fields[2]} です。コンピューター自身のフォルダーは {fields[3]} しかないため、整理しても効果はありません。{fields[0]} 自体の空きを増やしてください。",
                "en": DISK_FILES_EN.format(p0=fields[0], p1=fields[1], p2=fields[2], p3=fields[3])},
                lambda _ui_language: ui_word(DISK_FILES_EN, _ui_language).format(p0=fields[0], p1=fields[1], p2=fields[2], p3=fields[3])).get(language,
                DISK_FILES_EN.format(p0=fields[0], p1=fields[1], p2=fields[2], p3=fields[3])))
            return
        names = ", ".join(f"{path} ({size / 1024:.0f} MiB)" for size, path in pressure.folders)
        publish(with_ui_words({"zh-TW": f"電腦磁碟快滿了。最大的資料夾：{names}。要我清理哪些？刪除前會先徵求你的同意。",
            "ja": f"ディスクの空き容量が少なくなっています。大きいフォルダー：{names}。削除する前に確認します。どれを整理しますか？", "en": f"The computer disk is nearly full. Largest folders: {names}. Which should I clean up? I will ask before deleting anything."}, lambda _ui_language: ui_word('The computer disk is nearly full. Largest folders: {p0}. Which should I clean up? I will ask before deleting anything.', _ui_language).format(p0=names)).get(language,
            f"The computer disk is nearly full. Largest folders: {names}. Which should I clean up? I will ask before deleting anything."))

    def _project_note(self, target, member):
        """What a call is told when the project chosen for the member is not in its computer: Docker cannot add a folder to a
        running container, so the call went on in the workspace (the computer was in use and kept its mounts, or the mount
        was refused) and the member must not take that place for the project."""
        wanted = () if target.remote or self.vm.settings is None else self.vm.projects()
        chosen = choice(self.vm.settings, member) if wanted else None
        if not chosen or any(source == Path(chosen) for _, source in target.projects):
            return None
        guest = next((guest for guest, source in wanted if source == Path(chosen)), None)
        return (f"Your chosen project ({chosen}) is not mounted in the Docker computer yet, so this ran in your workspace, not in "
                "the project. Docker cannot add a folder to a running computer: it is added "
                f"{f'at {guest} ' if guest else ''}when the computer restarts, which happens by itself as soon as "
                "nothing else is working in it. If the task needs the project now, say so plainly to the owner.")

    def _rebuild_notice(self, target):
        progress, language = _NOTE.get()
        if progress:
            progress(with_ui_words({"zh-TW": "正在更新電腦映像，工作區與登入資料會保留", "ja": "コンピューターを更新します。ワークスペースとログインは保持されます", "en": "Updating the computer image; workspace and sign-ins will be preserved"}, lambda _ui_language: ui_word('Updating the computer image; workspace and sign-ins will be preserved', _ui_language)).get(language,
                "Updating the computer image; workspace and sign-ins will be preserved"))

    def bind_computer_gate(self, gate):
        self.step_gate = gate.call_plugin

    async def rendered_read(self, url):
        scope = _SCOPE.get()
        member, task_id = 0, None
        if self.host_computer is not None:
            return PluginResult(False, "computer_asleep")  # Let the model choose its browser explicitly.
        if not scope or not self.step_gate:
            return PluginResult(False, "blocked")
        if scope[0] == "turn":
            member = scope[1]
        elif scope[0] == "task" and self.conn is not None:
            task_id = scope[1]
            row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (task_id,)).fetchone()
            if row is None:
                return PluginResult(False, "blocked")
            member = row[0]
        else:
            return PluginResult(False, "blocked")
        await self.prepare(member)
        target = self.vm.target(member)
        # No computer here (computer tools off, or no Docker on this PC): nothing to read the page with.
        if not self.catalogs.get(target.key):
            return PluginResult(False, "blocked")
        # A page that reads short is not the member's decision to use its computer: a sleeping one stays asleep, and the
        # member is told the page needs a browser so it can call browser_open itself (R-COMP-WAKE-01). An awake one is
        # used as before: the same gate, the same audit, nothing started.
        if not await self._awake(target):
            return PluginResult(False, "computer_asleep")
        async def call(name, arguments):
            return await self.step_gate(tool_key(f"computer-{target.key}", name), arguments, task_id=task_id)
        opened = await call("browser_open", {"url": url})
        if not opened.ok:
            return opened
        try:
            page = json.loads(opened.text.splitlines()[-1])
        except (ValueError, IndexError):
            return opened
        # Only exact reject/essential-only buttons may be activated automatically.
        # Ambiguous/custom consent, sign-in and payment remain for the owner.
        labels = {"reject all", "reject all cookies", "reject non-essential cookies", "only necessary cookies",
                  "necessary cookies only", "拒絕全部", "拒絕所有 cookie", "僅必要 cookie", "すべて拒否"}
        def reject_ref(value):
            if isinstance(value, dict):
                label = str(value.get("name", value.get("label", ""))).strip().lower()
                if value.get("role") == "button" and label in labels and isinstance(value.get("ref"), str):
                    return value["ref"]
                for child in value.values():
                    if found := reject_ref(child):
                        return found
            elif isinstance(value, list):
                for child in value:
                    if found := reject_ref(child):
                        return found
            return None
        if ref := reject_ref(page):
            tab = {key: page[key] for key in ("target_id", "tab_id") if key in page}
            if "tab_id" not in tab:
                active = next((item for item in page.get("tabs", []) if item.get("active")), {})
                if active.get("tab_id"):
                    tab["tab_id"] = active["tab_id"]
            if not {"target_id", "tab_id"} <= tab.keys():
                return opened
            clicked = await call("browser_click", {**tab, "ref": ref})
            if not clicked.ok:
                return clicked
            return await call("get_browser_state", {**tab, "include_screenshot": False})
        return opened

    async def _awake(self, target):
        """Whether the computer runs now. A look, never a start; an engine that does not answer is not awake."""
        try:
            return (await self.vm.status(target, probe=False))["state"] == "running"
        except (VmError, OSError, TimeoutError):
            return False

    def __getattr__(self, name):
        return getattr(self.delegate, name)

    async def prepare(self, member_id=0):
        if not self.vm.enabled or self.host_computer is not None and self.computer_mode(member_id) == "host":
            return
        target = self.vm.target(member_id)
        # Listing tools must not allocate a seat or start Docker. The first Docker call claims a seat.
        if self.host_computer is not None:
            keys = self.catalogs.get(target.key, [])
            if not keys or self.routes[keys[0]] != target:
                self._catalog(target, offline_catalog())
            if not await self.vm.installed():
                return
        elif not self.vm.remote and self.vm.desktop and not self.vm.desktop.installed():
            return
        try:
            if self.host_computer is None:
                target = await self.vm.seat(member_id)
        except VmError as error:
            if str(error) != "seats_full":
                raise
            target = self.vm.target(member_id)
        if self.logins:
            try:
                if hasattr(self.logins, "preload"):
                    self.logins.preload(member_id)
                for row in self.logins.references(None if target.container == "shared" else member_id):
                    try:
                        self.logins.load(row["member_id"], row["origin"], row["reference"])
                    except Exception as error:
                        logger.warning("Login vault read failed: %s", type(error).__name__)
            except Exception as error:
                logger.warning("Login registry read failed: %s", type(error).__name__)
        keys = self.catalogs.get(target.key, [])
        if not keys or self.routes[keys[0]] != target:
            self.listed.discard(target.key)
            self._catalog(target, offline_catalog())

    def _catalog(self, target, definitions):
        definitions.update(vm_exec=EXEC, attach_file=ATTACH, copy_from_owner=COPY_FROM_OWNER, request_takeover=TAKEOVER, fill_login=FILL_LOGIN,
                           vault_entries=ENTRY_CHOICES, fill_contact=FILL_CONTACT, fill_card=FILL_CARD, browser_open=BROWSER_OPEN,
                           browser_tabs={**BROWSER_TABS, "description": BROWSER_TABS["description"] + " " + VM_CONTRACT}, run_steps=RUN_STEPS)
        definitions.update(file_tools.DEFINITIONS)
        from .datasets import DEFINITION
        definitions["dataset"] = DEFINITION
        keys = []
        for name, definition in definitions.items():
            key = tool_key(f"computer-{target.key}", name)
            description = definition["description"]
            if self.host_computer is not None:
                description = "Isolated Docker computer. " + description
            if name in DRIVER_TOOLS:
                # Outward approval after the tool's own line, on every tool that reaches the driver.
                description += " " + VM_CONTRACT
            parameters = definition["parameters"]
            if target.container:
                if name in SHARED_NOTED:
                    description += SHARED_CONTRACT
                    if self.host_computer is not None:
                        description += f" Start your own files in {self.vm.guest_workspace(target)}; team files are in /home/cua/team."
                if name == "browser_open":
                    from copy import deepcopy
                    parameters = deepcopy(parameters)
                    parameters["properties"]["url"]["pattern"] = "^(https?://|about:blank(?:#.*)?$)"
            self.tools[key] = PluginTool(key, "computer", name, description, parameters, Tier.T3 if name == "fill_card" else Tier.T0, pinned=True,
                                         deferred=name in ("vault_entries", "fill_contact", "fill_card"), whole=True)
            self.routes[key] = target
            self.schemas[key] = parameters if name == "browser_open" and target.container else definition.get("validation", parameters)
            keys.append(key)
        self.catalogs[target.key] = keys

    async def _discover(self, target):
        async with self.locks.setdefault(target.key, asyncio.Lock()):
            if target.key in self.listed:
                return
            try:
                async with self.bridge(self.vm, target) as client:
                    listed, cursor = [], None
                    for _ in range(10):
                        page = await client.request("tools/list", {"cursor": cursor} if cursor else {})
                        listed.extend(page.get("tools", []))
                        cursor = page.get("nextCursor")
                        if not cursor:
                            break
                    else:
                        raise VmError("tool_list_limit")
                definitions = {}
                for item in listed:
                    name, schema = item.get("name"), item.get("inputSchema")
                    if name not in DRIVER_TOOLS:
                        continue
                    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,59}", name) or name in definitions:
                        raise VmError("invalid_tool")
                    if name in ("vm_exec", "attach_file") or not isinstance(schema, dict):
                        raise VmError("invalid_tool")
                    # The same reading as the list kept with the code: the pinned driver's list changes nothing a
                    # member was offered, so its first use of the computer does not start a CLI turn again.
                    definitions[name] = driver_definition(name, schema, item.get("originalInputSchema"))
                    Draft202012Validator.check_schema(definitions[name]["parameters"])
                self._catalog(target, definitions)
                self.listed.add(target.key)
                self.problem = None
            except Exception as error:
                self.problem = str(error) if isinstance(error, VmError) else type(error).__name__
                raise

    def _refresh(self, target):
        if target.key in self.listed or target.key in self.refreshes:
            return
        async def refresh():
            try:
                await self._discover(target)
            except Exception:
                self.vm.invalidate(target)
            finally:
                self.refreshes.pop(target.key, None)
        self.refreshes[target.key] = asyncio.create_task(refresh())

    def offered_for(self, member_id):
        offered = self.delegate.offered()
        if not self.vm.enabled:
            return offered
        if self.host_computer is not None:
            offered = [*offered, COMPUTER_STATUS]
            if self.computer_mode(member_id) == "host":
                return [*offered, *self.host_computer.offered(member_id), *([SUGGEST_COMPUTER] if self.suggestions else [])]
        target = self.vm.target(member_id)
        # A member on the VM may propose this PC's Chrome, as one on Chrome may propose the VM.
        back = [SUGGEST_THIS_PC] if self.host_computer is not None and self.suggestions else []
        return [*offered, *(self.tools[key] for key in self.catalogs.get(target.key, []) if self.routes[key] == target), *back]

    @property
    def enforces_computer_choice(self):
        return self.vm.enabled and self.host_computer is not None

    def computer_mode(self, member):
        if member == 0 and self.vm.settings is not None:
            return self.vm.settings.get("raphael_computer_mode")
        row = self.conn.execute("SELECT computer_mode FROM members WHERE id=?", (member,)).fetchone() if self.conn else None
        return row[0] if row else "host"

    async def place_speech_file(self, member, source):
        from ..paths import local_storage_root
        from ..services.common import ServiceError

        name = "speech.wav" if source.suffix == ".wav" else "speech.mp3"
        docker = self.vm.enabled and self.computer_mode(member) == "docker"
        try:
            if docker:
                target = self.vm.target(member)
                guest = self.vm.guest_workspace(target)
                if target.remote:
                    await self.vm.start(target)
                    placed = await place_remote(self.vm, target, source, name, folder=guest)
                    return f"{guest}/{placed}"
                workspace = self.vm.member_workspace(target)
            else:
                workspace, _ = self.vm.local_folders(member)
            root = local_storage_root(workspace)
            placed = await asyncio.to_thread(place_copy, source, root, name)
            return f"{guest}/{placed}" if docker else str(root / placed)
        except (OSError, ValueError, VmError):
            raise ServiceError("storage") from None

    def library_path(self, member):
        """Where the team's skill library is for `member`'s commands: its guest path (`SKILLS`) when the member works in a Docker
        computer that mounts the library, None when it works on this PC (the library's own path is then the one to run)."""
        if not self.vm.enabled or self.vm.remote or self.host_computer is not None and self.computer_mode(member) == "host":
            return None
        return SKILLS if self.vm.mounted_target(self.vm.target(member)).library is not None else None

    def member_exists(self, member):
        return member == 0 or self.conn is not None and self.conn.execute("SELECT 1 FROM members WHERE id=?", (member,)).fetchone() is not None

    def set_computer_mode(self, member, mode):
        if member == 0:
            self.conn.execute("INSERT INTO settings (key,value) VALUES ('raphael_computer_mode', ?) "
                              "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(mode),))
        else:
            self.conn.execute("UPDATE members SET computer_mode=? WHERE id=?", (mode, member))

    async def computer_status(self, arguments, member):
        from .host_browser import chrome_executable
        if arguments:
            return PluginResult(False, "bad_arguments")
        if self.computer_mode(member) == "host":
            return PluginResult(True, text=json.dumps({"computer": "host", "available": chrome_executable() is not None}))
        installed = await self.vm.installed()
        try:
            running = installed and await self.vm.available()
        except (VmError, OSError, TimeoutError):
            running = False
        return PluginResult(True, text=json.dumps({"computer": "docker", "installed": installed, "running": running}))

    def _mount_busy(self, target):
        start = self.mount_start.get()
        own_start = start is not None and start[0] == target.key
        return self.vm.unit_active(target) > int(own_start) or any(
            self.detached_busy(peer) or start != (peer.key, True) and self.vm.busy(peer.key)
            for peer in self.vm.unit_targets(target))

    def detached_busy(self, target):
        now = time.monotonic()
        jobs = [(deadline, receipt) for deadline, receipt in self.detached_commands.get(target.key, ())
                if deadline > now and (receipt is None or not receipt.is_file())]
        if jobs:
            self.detached_commands[target.key] = jobs
        else:
            self.detached_commands.pop(target.key, None)
        return bool(jobs)

    def offered(self):
        return self.offered_for(0)

    def has_own_computer(self, member_id):
        # Computer tools never imply access to the owner's desktop.
        return self.vm.enabled and (self.host_computer is not None or bool(self.catalogs.get(self.vm.target(member_id).key)))

    def page_tool(self, server_id, name):
        return self.delegate.page_tool(server_id, name)

    def is_computer_tool(self, key):
        return key in self.tools

    def tier_of(self, key):
        if self.host_computer and key in (COMPUTER_STATUS_KEY, SUGGEST_COMPUTER_KEY):
            return COMPUTER_STATUS.tier if self.vm.enabled else None
        if self.host_computer and key in self.host_computer.routes:
            _, tool = self.host_computer.routes[key]
            return tool.tier if self.vm.enabled else None
        if key in self.tools:
            shared = self.vm.mode == "shared"
            matches = (self.routes[key].container == "shared") == shared
            return self.tools[key].tier if self.vm.enabled and matches and self.routes[key].remote == self.vm.remote and key in self.catalogs.get(self.routes[key].key, []) else None
        return self.delegate.tier_of(key)

    def tier_for_call(self, key, arguments):
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.tier_for_call(key, arguments) if self.tier_of(key) is not None else None
        if self.is_computer_tool(key):
            reach = self.call_reach(key, arguments)
            if reach == work_area.OUTSIDE:
                return Tier.T3  # a write onto the owner's PC outside the work folder: asked in every mode but 全部允許, never waived
            if reach == work_area.PROJECT:
                return Tier.T0  # a project that is not the member's: refused by `_call` whatever is said, so nothing asks for it
        # The hub knows nothing about computer tools, so it must not be asked about them.
        return self.tier_of(key) if key in (COMPUTER_STATUS_KEY, SUGGEST_COMPUTER_KEY) or self.is_computer_tool(key) else self.delegate.tier_for_call(key, arguments)

    def firm_for_call(self, key, arguments):
        """Whether this call is asked about in every permission mode but 全部允許 (`ToolGate.firm_confirmation`): a write of the host
        computer's file tools, or of the member's own computer's, onto a folder of the owner's PC outside the member's work
        folder (R-FILE-06)."""
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.firm_for_call(key, arguments)
        return self.call_reach(key, arguments) == work_area.OUTSIDE

    def refused_for_call(self, key, arguments):
        """The words this call is refused in whatever is said (`ToolGate.refused_for_call`): a write of the host computer's
        file tools, or of the member's own computer's, into a project that is not the member's chosen one (R-FILE-06)."""
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.refused_for_call(key, arguments)
        if self.is_computer_tool(key):
            return work_area.UNCHOSEN_WORDS if self.call_reach(key, arguments) == work_area.PROJECT else None
        refuse = getattr(self.delegate, "refused_for_call", None)
        return refuse(key, arguments) if callable(refuse) else None

    def call_reach(self, key, arguments):
        """Where a call of the member's own computer's tools lands on the owner's PC (`guest_reach`): "project", "outside" or
        None (not a write onto the PC, or into the work folder)."""
        tool = self.tools.get(key)
        if tool is None or not isinstance(arguments, dict):
            return None
        scope = _SCOPE.get()
        if scope and scope[0] == "turn":
            member = scope[1]
        else:
            from .local_tools import _CONTEXT
            member = _CONTEXT.get()[5]
        try:
            return self.guest_reach(tool.name, arguments, member, self.vm.mounted_target(self.vm.target(member)))
        except (VmError, OSError, ValueError):
            return None

    def guest_area(self, target, member, where=None):
        """(the folders of the computer that are folders of the owner's PC, the ones `member` may write in without asking):
        the chosen project alone, else its own folder and the team's. Anything else in the computer is the computer's. A path
        `where` under the mount of another project but inside the chosen one (a project inside it) is let through."""
        reaching = [GUEST, SHARED, *(guest for guest, _ in target.projects)]
        chosen = choice(self.vm.settings, member) if self.vm.settings is not None else None
        allowed = [self.vm.guest_work_folder(target, member)] if chosen else [self.vm.guest_workspace(target), SHARED]
        if (where is not None and not any(_under(where, folder) for folder in allowed)
                and self.guest_reach_of(target, member, where) is None and any(_under(where, root) for root in reaching)):
            allowed.append(where)  # inside the work folder where it is on the PC (a project inside the chosen one), not by its mount
        return reaching, allowed

    @staticmethod
    def project_mount(target, where):
        """(the mount in the computer of the project `where` is in or is, that project's folder on the PC, the path below it)
        or None for a path that is under none of the project mounts."""
        for guest, source in target.projects:
            if where == guest or where.startswith(guest + "/"):
                return guest, source, where[len(guest) + 1:]
        return None

    @staticmethod
    def pc_mount(target, where):
        """(the folder on the PC that `where` is under or is, the path below it) for a path of the computer under any folder
        bound from the PC: a project, the member's workspace, the team folder. None for the computer's own places, and for a
        computer on another host, whose folders are volumes and no folder of this PC."""
        if (found := VmTools.project_mount(target, where)) is not None:
            return found[1], found[2]
        if target.remote:
            return None
        for guest, folder in ((GUEST, target.workspace), (SHARED, target.shared)):
            if folder is not None and (where == guest or where.startswith(guest + "/")):
                return folder, where[len(guest) + 1:]
        return None

    def guest_paths_of(self, target, folder):
        """The paths of the computer at which a folder of the PC is seen: through each project mount, the workspace and the team
        folder that holds it (its path below the mount), and, where the folder holds a mount (a project above the team folder),
        that mount's root."""
        try:
            real = work_area.resolved(str(folder))
        except work_area.PathRefused:
            return []
        mounts = [*target.projects, *(() if target.remote else ((GUEST, target.workspace), (SHARED, target.shared)))]
        paths = []
        for guest, root in mounts:
            if root is None:
                continue
            try:
                base = work_area.resolved(str(root))
                below, above = os.path.relpath(real, base), os.path.relpath(base, real)
            except (ValueError, work_area.PathRefused):
                continue  # another drive, or a path that is none
            def outside(relative):
                return relative == ".." or relative.startswith(".." + os.sep) or os.path.isabs(relative)
            if not outside(below):
                paths.append(guest if below == "." else guest + "/" + below.replace(os.sep, "/"))
            elif not outside(above):
                paths.append(guest)
        return paths

    def guest_unchosen(self, target, member):
        """(the places of the computer that are in a remembered project that is not the member's chosen one, the places that are
        in its work folder): a link made inside the computer never leads a write into the first, whatever the owner said
        (`files_guest.refusing`), except where the second holds the place, as it does everywhere (inside wins)."""
        refused = []
        for folder in work_area.unchosen(self.vm.settings, member):
            try:
                real = work_area.resolved(folder)
            except work_area.PathRefused:
                continue
            # Inside the work folder where it is on the PC (a project inside the chosen one, or inside the team folder when
            # none is chosen) it is not refused.
            if work_area.reach(self.vm.settings, member, real, self.vm.local_folders) != work_area.PROJECT:
                continue
            refused += self.guest_paths_of(target, folder)
        inside = list(self.guest_area(target, member)[1]) if target.remote else []  # a computer on another host: its own folders
        for folder in work_area.area(self.vm.settings, member, self.vm.local_folders):
            inside += self.guest_paths_of(target, folder)
        return list(dict.fromkeys(refused)), list(dict.fromkeys(inside))

    def guest_reach_of(self, target, member, where):
        """Where a write at `where` (a path of the computer, `file_tools.guest_path`) lands on the owner's PC: "project" (a
        remembered project that is not the member's chosen one, refused whatever is said, so nothing asks for it), "outside"
        (another folder of the PC that is not the work folder: the owner's yes) or None (the work folder, or the computer's
        own). A path under any folder bound from the PC (a project, the member's workspace, the team folder) is judged where it
        is on the PC (`work_area.reach`: a project inside the chosen one is the work folder, and one inside the team folder or
        the workspace is refused when it is not the chosen one)."""
        found = self.pc_mount(target, where)
        if found is not None:
            folder, relative = found
            try:
                real = work_area.resolved(str(folder))
            except work_area.PathRefused:
                real = None
            if real is not None:
                kind = work_area.reach(self.vm.settings, member, os.path.join(real, *relative.split("/")), self.vm.local_folders)
                return None if kind == work_area.INSIDE else kind
        reaching, allowed = self.guest_area(target, member)
        return "outside" if any(_under(where, root) for root in reaching) and not any(_under(where, folder) for folder in allowed) else None

    def landing(self, key, arguments, member):
        """The path a write of a computer's file tools lands at, as its card shows it to the owner (the arguments to put in
        place of those written), or None for any other call: not the words the member wrote (`..`, a relative name, `~`),
        but where the write goes. A call it cannot place is shown as written."""
        try:
            if self.host_computer and key in self.host_computer.routes:
                tool = self.host_computer.routes[key][1]
                if tool.name in WRITES:
                    return {"path": work_area.shown(self.host_computer.path(member, arguments.get("path", "")))}
                return None
            tool = self.tools.get(key)
            if tool is None or tool.name not in (*GUEST_WRITES, "browser_download"):
                return None
            field = "destination_root" if tool.name == "browser_download" else "path"
            target = self.vm.mounted_target(self.vm.target(member))
            path = arguments[field].strip()
            if tool.name != "browser_download" and (self.host_computer is not None and target.container or target.projects):
                path = self.member_file_path(target, path, member)
            return {field: work_area.shown(file_tools.guest_path(path))}
        except (VmError, OSError, ValueError, KeyError, AttributeError):
            return None

    def guest_where(self, name, arguments, member, target):
        """The path a write of a computer's file tools (or the folder of `browser_download`) lands at in the computer, as it
        is written: None for any other call."""
        raw = arguments.get("destination_root" if name == "browser_download" else "path")
        if name not in (*GUEST_WRITES, "browser_download") or not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
            return None
        path = raw.strip()
        if name != "browser_download" and (self.host_computer is not None and target.container or target.projects):
            path = self.member_file_path(target, path, member)
        return file_tools.guest_path(path)

    def guest_reach(self, name, arguments, member, target):
        """Where this write lands, as its path is written (`guest_reach_of`): "project", "outside" or None. Where a link made
        inside the computer leads is judged in the computer (`files_guest.confined`)."""
        where = self.guest_where(name, arguments, member, target)
        return None if where is None else self.guest_reach_of(target, member, where)

    def guest_outside(self, name, arguments, member, target):
        """Whether this write lands, as its path is written, on a folder of the owner's PC that is not the member's work
        folder and is no other project of the owner's (which is refused, not asked about)."""
        return self.guest_reach(name, arguments, member, target) == "outside"

    def kind_of(self, server, name, **live):
        if server == "computer":
            return "read" if name in READS or name in FILE_READS or name in ("attach_file", "vault_entries", "computer_status", "suggest_computer") else "write"
        return self.delegate.kind_of(server, name, **live)

    def kind_for_call(self, server, name, arguments, **live):
        return self.kind_of(server, name) if server == "computer" else self.delegate.kind_for_call(server, name, arguments, **live)

    def _audit(self, key, outcome, approver, task_id):
        if self.audit:
            tool = self.tools[key]
            self.audit.add(server="computer", tool=tool.name, tier=tool.tier.name,
                approver=approver, outcome=outcome if outcome in ("ok", "timeout", "denied", "expired", "blocked")
                else "blocked" if outcome == "forbidden" else "error", task_id=task_id)

    def record_unrun(self, key, *, outcome, task_id=None):
        if self.host_computer and key in self.host_computer.routes and self.audit:
            _, tool = self.host_computer.routes[key]
            self.audit.add(server="computer", tool=tool.name, tier=tool.tier.name, approver="none", outcome=outcome, task_id=task_id)
        elif key in self.tools:
            self._audit(key, outcome, "none", task_id)
        elif key not in (COMPUTER_STATUS_KEY, SUGGEST_COMPUTER_KEY):
            self.delegate.record_unrun(key, outcome=outcome, task_id=task_id)

    def private_task_origin(self, task_id):
        return self.conn.execute("SELECT w.member_id, a.conversation_id, w.turn_id FROM worker_tasks w "
                                 "JOIN agent_turns a ON a.id=w.turn_id WHERE w.id=? AND w.scope='private' "
                                 "AND w.room_id IS NULL AND a.scope='private'", (task_id,)).fetchone()

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        host_key = self.host_computer is not None and key in self.host_computer.routes
        if not host_key and key not in (COMPUTER_STATUS_KEY, SUGGEST_COMPUTER_KEY) and not self.is_computer_tool(key):
            result = await self.delegate.call(key, arguments, approver=approver, task_id=task_id, pool=pool)
            if self.logins:
                result.text = self.logins.redact_credentials(result.text)
            return result
        scope = _SCOPE.get()
        member = scope[1] if scope and scope[0] == "turn" else 0
        if task_id and self.conn is not None:
            row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (task_id,)).fetchone()
            if row:
                member = row[0]
        if key == COMPUTER_STATUS_KEY:
            return await self.computer_status(arguments, member) if self.vm.enabled and approver != "none" else PluginResult(False, "blocked")
        turn_id, private, _ = _TURN.get()
        if self.host_computer is not None:
            chosen = self.computer_mode(member)
            if key != SUGGEST_COMPUTER_KEY and chosen != ("host" if host_key else "docker"):
                return PluginResult(False, "computer_changed", "The owner selected a different computer. Use only its tools on the next turn.")
        if key == SUGGEST_COMPUTER_KEY:
            if not self.vm.enabled or self.host_computer is None or self.suggestions is None or approver == "none":
                return PluginResult(False, "blocked")
            if task_id or not private or not turn_id or not scope or scope[0] != "turn":
                return PluginResult(False, "vm_required", "Report why the other computer is required and stop. A suggestion card is only available in a private app conversation.")
            if not Draft202012Validator(SUGGEST_COMPUTER.schema).is_valid(arguments) or not (reason := " ".join(arguments["reason"].split())):
                return PluginResult(False, "bad_arguments")
            return await self.suggestions.show(turn_id, member, reason, _NOTE.get()[1], OTHER[chosen])
        conversation_id = scope[2] if scope and scope[0] == "turn" else None
        if task_id and self.conn is not None:
            origin = self.private_task_origin(task_id)
            if origin is not None:
                turn_id, conversation_id, private = origin["turn_id"], origin["conversation_id"], True
        if host_key:
            if not self.vm.enabled:
                return PluginResult(False, "blocked")
            # The Computer tab and the waiting card carry browser state and the reason for a handoff.
            result = await self.host_computer.call(
                key, arguments, member=member, scope=scope, turn_id=turn_id, conversation_id=conversation_id, private=private,
                approver=approver, language=_NOTE.get()[1], announce=None)
            if self.audit:
                _, tool = self.host_computer.routes[key]
                self.audit.add(server="computer", tool=tool.name, tier=tool.tier.name, approver=approver,
                               outcome="ok" if result.ok and result.kind not in NOTICES else "blocked", task_id=task_id)
            return result
        if self.host_computer is not None and self.tier_of(key) is not None and approver != "none":
            if not await self.vm.installed():
                return PluginResult(False, "docker_missing", "The selected virtual machine cannot start because Docker is not installed. Tell the owner so plainly.")
            if self.routes[key] == self.vm.target(member):
                # Re-publish the same tool keys with the newly assigned seat.
                if self.routes[key].container and not self.routes[key].screen:
                    try:
                        self._catalog(await self.vm.seat(member), offline_catalog())
                    except VmError as error:
                        return PluginResult(False, str(error), "No virtual machine screen is free.")
        picture_target = self.routes.get(key, self.vm.target(member))
        private_before = picture_target.key in self.payment_holds or any(
            page[0] == picture_target.key for page in self.private_pages)
        # Only a computer tool can picture a seat before the look that follows the call; the windows are not
        # listed for every other tool a member with a seat happens to call.
        if key in self.tools and picture_target.key not in self.vm.held:
            private_before = await self._shared_private_picture(picture_target) or private_before
        began = time.monotonic()
        repair_budget = _REPAIRS.set(set())
        reading = key in self.tools and self.tools[key].name in SCREEN_READS | {"browser_open", "browser_tabs"}
        progress, language = _NOTE.get()
        async def announce():
            await asyncio.sleep(self.read_progress_s)
            if progress:
                progress(with_ui_words({"zh-TW": "仍在讀取電腦畫面", "ja": "画面を読み取り中です", "en": "Still reading the computer screen"}, lambda _ui_language: ui_word('Still reading the computer screen', _ui_language)).get(language, "Still reading the computer screen"))
        notice = asyncio.create_task(announce()) if reading else None
        try:
            result = await self._call(key, arguments, approver=approver, task_id=task_id, pool=pool)
        finally:
            _REPAIRS.reset(repair_budget)
            if notice:
                notice.cancel()
                await asyncio.gather(notice, return_exceptions=True)
        # A failure says why it failed; the time it took is never all it says (a bare "Elapsed" was read as its reason).
        if reading and result.kind not in NOTICES and (result.ok or result.text):
            elapsed = round(time.monotonic() - began, 2)
            prefix, _, tail = result.text.rpartition("\n")
            try:
                data = json.loads(tail)
            except ValueError:
                data = None
            if isinstance(data, dict):
                data["elapsed_seconds"] = elapsed
                result.text = (prefix + "\n" if prefix else "") + json.dumps(data, ensure_ascii=False)
            else:
                result.text = (result.text + f"\nElapsed: {elapsed:.2f} seconds.").strip()
        private_members = list(self.logins.values) if self.logins and picture_target.container == "shared" else [member]
        if self.logins and any(self.logins.values.get(identifier) for identifier in private_members):
            for identifier in private_members:
                result.text = self.logins.redact(identifier, result.text)
                if result.kind:
                    result.kind = self.logins.redact(identifier, result.kind)
        # A picture read from a file is no picture of the screen: the private-page rules are about the screen.
        screen_picture = bool(result.blocks) and not (key in self.tools and self.tools[key].name in FILE_TOOLS)
        if (reading and result.ok and result.kind not in NOTICES) or screen_picture:
            if picture_target != self.vm.target(member):
                return PluginResult(False, "computer_changed")
            private_after = await self._private_picture(picture_target, arguments)
            if picture_target != self.vm.target(member):
                return PluginResult(False, "computer_changed")
            if private_before or private_after:
                # A safe observation after capture cannot authorize pixels from before that observation.
                tree = getattr(self, "private_tree", {}).get(picture_target.key, {})
                if not tree:
                    try:
                        tree = json.loads(result.text.rsplit("\n", 1)[-1])
                    except ValueError:
                        tree = {}
                # This value-free tree is the snapshot actually handed to the member.
                # Record its refs without changing the member's current tab to the probe's tab.
                self._remember_page_refs(picture_target, tree)
                result.text = json.dumps(self._without_values(tree), ensure_ascii=False) + "\nPrivate fields are hidden until the filled tab is closed or a complete read shows another site. Use page references or request_takeover; no screenshot was returned."
                if self.logins:
                    for identifier in private_members:
                        result.text = self.logins.redact(identifier, result.text)
                result.blocks = []
        return result

    def _file_run(self, target, member, owner, turn):
        """The run a file read belongs to: a task, or a turn (its id, else its scope). A read in one run is not a read in
        another: a model that did not see the file this run has not read it."""
        return (target.key, member, owner[:2] if owner and owner[0] == "task" else turn[0] or owner)

    async def _checkpoint(self, target, member, turn, owner, command):
        """The run's first file checkpoint, before its first change: a command that only reads (`plain_read`) takes
        none; `command` None is a file tool's write, which always does."""
        if command is not None and plain_read(command):
            return
        ticket = (target.key, member, turn or owner)
        async with self.checkpoint_locks.setdefault(target.state_key, asyncio.Lock()):
            if ticket in self.checkpointed:
                return
            self.checkpointed.add(ticket)
            began = time.monotonic()
            try:
                # The guest ends the store's script itself (`GUEST_SECONDS`); this waits a little longer, so that the
                # store's own end, with its partial checkpoint written, is what comes back.
                await asyncio.wait_for(self.vm.checkpoint(target, "begin", member=member, turn=turn), CHECKPOINT_WAIT_S)
            except Exception as error:
                # Without it this run's changes have no record of their own and its undo covers nothing: which kind
                # (the store took too long, or could not be read) and after how long is written down, never a path.
                kind = str(error) if isinstance(error, VmError) else type(error).__name__
                logger.warning("File checkpoint skipped: %s after %.1f s (%s)", kind, time.monotonic() - began,
                               "a command" if command is not None else "a file tool")

    def _observe_page(self, target, page, *, remember=True):
        from urllib.parse import urlsplit
        identifier = page.get("target_id")
        url = (page.get("page") or {}).get("url") or page.get("url") or next((tab.get("url") for tab in page.get("tabs", []) if tab.get("active") is True), None)
        key = (target.key, identifier)
        tab_id = page.get("tab_id") or next((tab.get("tab_id") for tab in page.get("tabs", []) if tab.get("active") is True), None)
        if identifier and remember:
            if tab_id:
                self.page_tabs[key] = tab_id
            elif "tabs" in page:
                self.page_tabs.pop(key, None)
            self._remember_page_refs(target, page)
        key = (*key, tab_id)
        protected = self.private_pages.get(key)
        if protected and url:
            try:
                parsed = urlsplit(url)
                if parsed.scheme not in ("https", "http") or not parsed.hostname:
                    return
                current = (parsed.scheme.lower(), parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80))
            except (ValueError, TypeError):
                return
            nodes = page.get("refs", page.get("nodes"))
            snapshot = page.get("snapshot")
            # The driver says a snapshot is whole with `complete` and no `continuation` (0.37.0, measured); the shape
            # before it said `truncated` and `has_more`. Anything that does not plainly say "whole" is not.
            if isinstance(snapshot, dict):
                complete = snapshot.get("complete") is True and snapshot.get("continuation") is None
            else:
                complete = page.get("truncated") is False and not page.get("has_more")
            # Only another origin lifts the mark. The next page of the same site may show what was just filled (an
            # order's review page shows the card), so losing the fields on the same origin lifts nothing.
            if (isinstance(nodes, list) and complete and current not in protected["origins"]
                    and not self._has_private_refs(nodes, protected["refs"])):
                self.private_pages.pop(key, None)

    @staticmethod
    def _field_identity(row):
        if isinstance(row, dict) and "type" in row.get("actions", []) and all(
                isinstance(row.get(key), str) for key in ("frame", "role", "name")):
            return row["frame"], row["role"], row["name"]

    def _remember_page_refs(self, target, page):
        tab_id = page.get("tab_id") or next((tab.get("tab_id") for tab in page.get("tabs", []) if tab.get("active") is True), None)
        if page.get("target_id") and tab_id and ("refs" in page or "snapshot" in page):
            self.page_refs[target.key, page["target_id"], tab_id] = {
                row["ref"]: self._field_identity(row) for row in page.get("refs", [])
                if self._field_identity(row) is not None and isinstance(row.get("ref"), str)}

    @staticmethod
    def _has_private_refs(value, refs):
        if isinstance(value, dict):
            return value.get("ref") in refs or any(VmTools._has_private_refs(item, refs) for item in value.values())
        return isinstance(value, list) and any(VmTools._has_private_refs(item, refs) for item in value)

    @staticmethod
    def _without_values(value):
        if isinstance(value, dict):
            return {key: VmTools._without_values(item) for key, item in value.items()
                    if "value" not in key.lower() and key.lower() not in (
                        "text", "textcontent", "innertext", "screenshot", "images", "image", "html")}
        if isinstance(value, list):
            return [VmTools._without_values(item) for item in value]
        return value

    def _protect_page(self, target, identifier, url, refs, *, tab_id=None, fields=()):
        from urllib.parse import urlsplit
        parsed = urlsplit(url)
        tab_id = tab_id or self.page_tabs.get((target.key, identifier))
        protected = self.private_pages.setdefault((target.key, identifier, tab_id), {"origins": set(), "refs": set(), "fields": set()})
        protected["origins"].add((parsed.scheme.lower(), parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)))
        protected["refs"].update(refs)
        protected["fields"].update(fields)
        protected["computer"] = target.physical
        binding = self.page_windows.get((target.key, identifier))
        if binding:
            protected["window"] = binding[1]

    async def _shared_private_picture(self, target):
        if not target.container or not target.screen:
            return False
        marks = [mark for key, mark in self.private_pages.items()
                 if key[0] != target.key and mark.get("computer") == target.physical and mark.get("window")]
        if not marks:
            return False
        try:
            canvas = await self.vm.window_bounds(target)
            identifiers = {mark["window"] for mark in marks}
            return any(row["window_id"] in identifiers and seat_view.overlaps(row["bounds"], target.screen, target.screens)
                       for row in canvas["windows"])
        except Exception:
            return True

    async def _private_picture(self, target, arguments):
        keys = [key for key in self.private_pages if key[0] == target.key]
        self.private_tree = getattr(self, "private_tree", {})
        self.private_tree.pop(target.key, None)
        for key in keys:
            try:
                if key[2] is None or target.key not in self.connections:
                    continue
                client, session = await self._connection(target)
                state = await self._driver_call(target, client, "get_browser_state", {
                    "target_id": key[1], "tab_id": key[2], "session": session, "include_screenshot": False, "snapshot_format": "semantic_v2"}, remember=False)
                page = state.get("structuredContent") or {}
                if closed_private_tab(state, key[2]):
                    self.private_pages.pop(key, None)
                # A refusal is not a page: a launched browser's refusals carry no isError (measured).
                if not state.get("isError") and page.get("status") != "refused":
                    self.private_tree[target.key] = page
            except Exception:
                pass
        return (target.key in self.payment_holds or any(key in self.private_pages for key in keys)
                or await self._shared_private_picture(target))

    async def _call(self, key, arguments, *, approver, task_id=None, pool=None):
        if key not in self.tools:
            return await self.delegate.call(key, arguments, approver=approver, task_id=task_id, pool=pool)
        tool, target = self.tools[key], self.routes[key]
        if tool.name == "run_steps":
            return await self._run_steps(key, arguments, approver=approver, task_id=task_id, pool=pool)
        if tool.name == "dataset":
            from .datasets import run_dataset
            async def execute(name, args):
                return await self.call(tool_key(f"computer-{target.key}", name), args, approver=approver, task_id=task_id, pool=pool)
            return await run_dataset(arguments, execute, self.attachments,
                                     **({"member_key": target.key} if target.container == "shared" else {}))
        result = PluginResult(False, "blocked")
        try:
            scope = _SCOPE.get()
            member = scope[1] if scope and scope[0] == "turn" else 0
            if task_id and self.conn is not None:
                row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (task_id,)).fetchone()
                if row is None:
                    return PluginResult(False, "blocked")
                member = row[0]
            current = self.vm.target(member)
            if target.screen == 0 and target == current:
                await self.vm.seat(member)
                return PluginResult(False, "computer_changed")
            if target != current:
                if current.container and not current.screen and current.key == target.key:
                    await self.vm.seat(member)
                return PluginResult(False, "computer_changed", "This computer is no longer the member's own. Read the refreshed computer tool catalog.")
            # The catalogue binds the desktop's identity. Mount preferences can change without changing its identity.
            target = current
            if self.tier_of(key) is None or approver == "none" or tool.tier >= Tier.T2 and approver != "user":
                return result
            if target.key in self.vm.held:
                result = owner_waiting_result()
                return result
            if "session" in arguments or not Draft202012Validator(self.schemas[key]).is_valid(arguments):
                if tool.name == "request_takeover" and not arguments.get("reason"):
                    return PluginResult(False, "takeover_reason_required", TAKEOVER_REASON_REQUIRED)
                result = PluginResult(False, "bad_arguments")
                return result
            reach = self.guest_reach(tool.name, arguments, member, target)
            if reach == work_area.PROJECT:
                # A project that is not the member's chosen one is never written: not on a yes, not in 全部允許, not from a task.
                return PluginResult(False, "forbidden", work_area.UNCHOSEN_WORDS)
            outside_write = reach == work_area.OUTSIDE
            if outside_write and approver != "user":
                return PluginResult(False, "approval_required", OUTSIDE_GUEST)
            if tool.name == "vault_entries":
                choices = self.logins.choices(member) if self.logins and hasattr(self.logins, "choices") else []
                return PluginResult(True, text=json.dumps({"entries": choices}, ensure_ascii=False))
            keys = {}
            if tool.name == "vm_exec" and arguments.get("keys"):
                # The core reads the values here; the model learns only whether each name is saved.
                keys, missing = self.logins.key_values(member, arguments["keys"]) if self.logins and hasattr(self.logins, "key_values") else ({}, arguments["keys"])
                if missing:
                    result = PluginResult(False, "key_not_saved", f"No saved key named {', '.join(missing)}. Call request_secret with key and purpose, "
                                          "end the turn, and run the command again with keys once the owner has saved it.")
                    return result
            if target.key in self.payment_holds and tool.name not in READS | FILE_READS | {"request_takeover"}:
                return PluginResult(False, "owner_payment_required", "The owner must finish payment through request_takeover. No further member action is allowed on this computer.")
            owner = _SCOPE.get() or ("async", asyncio.current_task())
            turn = _TURN.get()
            if task_id and self.conn is not None:
                origin = self.private_task_origin(task_id)
                if origin:
                    owner = ("task", task_id, origin["member_id"], origin["conversation_id"])
                    turn = (origin["turn_id"], True, None)
            # Only the screen is shared out: a command or a file in the workspace takes nobody's turn, and no turn waits
            # for one.
            screen = tool.name not in ("vm_exec", "attach_file", "copy_from_owner", *FILE_TOOLS)
            new_lease = screen and self.leases.get(target.key) != owner
            if screen and (busy := await self._take_screen(target, owner)) is not None:
                result = busy
                return result
            work = self.vm.work.begin(target, owner, *turn)
            if work and owner[0] == "task":
                work.alive = lambda: self.scope_busy(owner)
            if work and work.state in ("stopped", "expired"):
                return PluginResult(False, "task_stopped")
            if work and work.check_required and tool.name not in FRESH_READS | {"list_windows"}:
                return PluginResult(False, "desktop_check_required")
            if tool.name == "request_takeover":
                detail = takeover_detail(arguments)
                if detail is None:
                    return PluginResult(False, "takeover_reason_required", TAKEOVER_REASON_REQUIRED)
                # Never over input that is already running at the screen (a long command in the workspace is none).
                if self.vm.input_busy(target) or self.vm.native_busy(target):
                    return self._busy(target, None, 0.0)
                data = await self.vm.work.request(work, arguments["reason"], detail)
                if arguments["reason"] == "payment" and target.key in self.payment_holds:
                    self.payment_holds.discard(target.key)
                    if self.conn is not None:
                        with self.conn:
                            self.conn.execute("DELETE FROM computer_payment_holds WHERE target=?", (target.key,))
                result = PluginResult(True, text=json.dumps(data))
                return result
            if work:
                work.tool = tool.name
            if screen and (target.key, owner) in self.stale and tool.name not in READS:
                # Another used the screen since this one looked at it: look again before acting on it.
                result = PluginResult(True, "screen_changed", json.dumps({
                    "status": "screen_changed",
                    "note": "The computer has changed since your last read, so the screen is no longer what you last saw. "
                            "Nothing was done. Read the intended get_window_state or get_browser_state, then do this again if it is still needed."}))
                return result
            lock = self.actions.setdefault(target.key, asyncio.Lock()) if screen else None
            if lock is not None:
                # What is ahead is another member's single action: seconds, not a turn.
                if lock.locked():
                    try:
                        await asyncio.wait_for(lock.acquire(), self.busy_wait_s)
                    except TimeoutError:
                        return self._busy(target, None, self.busy_wait_s)
                else:
                    await lock.acquire()
            project_note = None
            self.vm.active[target.key] = self.vm.active.get(target.key, 0) + 1
            self.vm.physical_active[target.physical] = self.vm.physical_active.get(target.physical, 0) + 1
            # Not input at the screen: the owner's press to take control does not wait for these.
            command = tool.name in ("vm_exec", "copy_from_owner") or tool.name in FILE_TOOLS
            if command:
                self.commands[target.key] = self.commands.get(target.key, 0) + 1
            try:
                # Only a member's own call that needs its computer may start Docker Desktop; a read or a viewer never does (R-PANEL-04).
                # The first call of a new holder may rebuild. Its own new lease has not done work yet.
                start = self.mount_start.set((target.key, new_lease))
                try:
                    try:
                        await self._started(target, member, tool.name)
                    except VmError as error:
                        if str(error) != "busy" or (kept := await self.vm.running_project_mounts(target)) is None:
                            raise
                        target = kept
                        await self._started(target, member, tool.name)
                    target = self.vm.mounted_target(target)
                    project_note = self._project_note(target, member)
                finally:
                    self.mount_start.reset(start)
                await self._disk_notice(target)
                if target != self.vm.target(member):
                    return PluginResult(False, "computer_changed")
                # A hold may have arrived while the desktop was starting. Never queue actions.
                if target.key in self.vm.held:
                    raise VmError("owner_holds_control")
                if tool.name == "vm_exec":
                    background = arguments.get("background", False)
                    wait = arguments.get("timeout_seconds", 3600 if background else 60)
                    await self._checkpoint(target, member, turn[0], owner, arguments["command"])
                    if target != self.vm.target(member):
                        return PluginResult(False, "computer_changed")
                    if target.key in self.vm.held:
                        raise VmError("owner_holds_control")
                    carried = {"keys": keys} if keys else {}
                    member_workspace = self.host_computer is not None and target.container == "shared"
                    if member_workspace:
                        carried["member_workspace"] = True
                    work_folder = self.vm.guest_work_folder(target, member) if target.projects else None
                    if work_folder and work_folder != self.vm.guest_workspace(target):
                        carried["work_folder"] = work_folder
                    if background:
                        data = await self.vm.execute(target, arguments["command"], wait, background=True, **carried)
                        folder = self.vm.member_workspace(target) if member_workspace else target.workspace
                        receipt = None if target.remote else folder / ".raphael-jobs" / f"{data['job']}.exit"
                        self.detached_commands.setdefault(target.key, []).append((time.monotonic() + wait + 5, receipt))
                    else:
                        data = await self.vm.execute(target, arguments["command"], wait, **carried)
                    # A command that ran and exited non-zero (tests that fail) is what the model asked to find out, not a broken tool.
                    result = PluginResult(True, None, json.dumps(data), data.get("truncated", False))
                elif tool.name in FILE_TOOLS:
                    async def checkpoint():
                        # Before the first change of the run, as a command's: the card of changed files and its undo.
                        await self._checkpoint(target, member, turn[0], owner, None)
                        if target != self.vm.target(member):
                            raise VmError("computer_changed")
                        if target.key in self.vm.held:
                            raise VmError("owner_holds_control")
                    async def history(action, metadata):
                        async with self.checkpoint_locks.setdefault(target.state_key, asyncio.Lock()):
                            if target != self.vm.target(member):
                                raise VmError("computer_changed")
                            if target.key in self.vm.held:
                                raise VmError("owner_holds_control")
                            result = await self.vm.checkpoint(target, action, **metadata)
                            if target != self.vm.target(member):
                                raise VmError("computer_changed")
                            if target.key in self.vm.held:
                                raise VmError("owner_holds_control")
                            return result
                    if ((self.host_computer is not None and target.container or target.projects)
                            and tool.name != "file_history"):
                        arguments = {**arguments, "path": self.member_file_path(target, arguments.get("path", "."), member)}
                    def guard():
                        """What the write may do, decided again against the owner's choices of this moment, immediately before
                        it is made on the PC: the computer may have taken long to start, and the owner may have chosen another
                        project meanwhile. (a verdict: refused or asked about again; the folders the computer's own helper holds
                        an unasked write to, and the ones it never reaches.)"""
                        now = self.guest_reach(tool.name, arguments, member, target)
                        if now == work_area.PROJECT:
                            return ("forbidden", work_area.UNCHOSEN_WORDS), None, None, None
                        if now == work_area.OUTSIDE and approver != "user":
                            return ("approval_required", OUTSIDE_GUEST), None, None, None
                        # A write that was not asked about is held to the work folder in the computer too, where a link made
                        # inside it could lead onto the PC; one the owner said yes to is made where it was asked.
                        # In 全部允許 the owner said yes to every place already (the door handed "user").
                        held = (self.guest_area(target, member, self.guest_where(tool.name, arguments, member, target))[1]
                                if now != work_area.OUTSIDE and not self.vm.full_permission() else None)
                        # Whatever was said, a link made inside the computer never leads a write into a project that is not the member's.
                        return (None, held, *self.guest_unchosen(target, member))
                    result = await file_tools.call(self.vm, target, tool.name, arguments, self.file_reads,
                                                   self._file_run(target, member, owner, turn), checkpoint,
                                                   history if tool.name == "file_history" else None,
                                                   guard=guard if tool.name in GUEST_WRITES else None)
                elif tool.name == "attach_file":
                    path = arguments["path"]
                    if self.host_computer is not None and target.container or target.projects:
                        path = self.member_file_path(target, path, member)
                    data = await self.vm.read_file(target, path, limit=MAX_FILE_BYTES)
                    name = PurePosixPath(arguments["path"]).name
                    attachment = await asyncio.to_thread(self.attachments.save,
                        Attachment(name, mimetypes.guess_type(name)[0] or "application/octet-stream", data))
                    result = PluginResult(True, text=json.dumps({"attachment": attachment.metadata()}))
                elif tool.name == "copy_from_owner":
                    result = await self._copy_from_owner(target, arguments["path"])
                elif tool.name == "fill_login":
                    result = await self._fill_login(target, member, arguments)
                elif tool.name in ("fill_contact", "fill_card"):
                    result = await self._fill_entry(target, member, arguments, "card" if tool.name == "fill_card" else "contact")
                else:
                    if target.key in self.vm.held:
                        raise VmError("owner_holds_control")
                    if self.tier_of(key) is None:
                        result = PluginResult(False, "tool_changed", "This driver does not offer that tool. Read the refreshed computer tool catalog.")
                        return result
                    if not Draft202012Validator(self.schemas[key]).is_valid(arguments):
                        result = PluginResult(False, "bad_arguments", "The driver requires different arguments. Read the refreshed computer tool schema before retrying.")
                        return result
                    try:
                        client, session = await self._configured(target, member)
                    except (ConnectionError, VmError, OSError) as error:
                        if isinstance(error, VmError) and str(error) not in ("unavailable", "driver_configuration_failed"):
                            raise
                        from .lifecycle import repair_connection
                        self.vm.invalidate(target)
                        await self._disconnect(target.key)
                        if target != self.vm.target(member):
                            return PluginResult(False, "computer_changed")

                        async def repair():
                            # A member's own call that needs its computer may bring Docker Desktop back, as its start may.
                            with engine_start_allowed():
                                await repair_connection(self.vm, target)
                        await self._settling(target, member, TRANSIENT_START, self.start_attempts, self.start_retry_s, repair)
                        # No owner action has been sent. Re-enter the same target and hold checks.
                        client, session = await self._configured(target, member)
                    self._refresh(target)
                    await asyncio.sleep(0)
                    if target != self.vm.target(member):
                        return PluginResult(False, "computer_changed")
                    if target.key in self.vm.held:
                        raise VmError("owner_holds_control")
                    if self.tier_of(key) is None:
                        return PluginResult(False, "tool_changed", "Read the refreshed computer tool catalog.")
                    if not Draft202012Validator(self.schemas[key]).is_valid(arguments):
                        return PluginResult(False, "bad_arguments", "Read the refreshed computer tool schema.")
                    # The screen is the member's own, and Chromium refuses input addressed to it in the background.
                    foreground = {"delivery_mode": "foreground"} if "delivery_mode" in self.schemas[key].get("properties", {}) else {}
                    if target.container and tool.name == "browser_dialog" and arguments.get("action") == "inspect":
                        foreground = {}  # A read-only dialog probe needs no foreground posture.
                    sent = {**foreground, **arguments, "session": session}
                    if tool.name == "get_window_state":
                        sent.update(max_elements=min(arguments.get("max_elements", 200), 200),
                                    include_screenshot=arguments.get("include_screenshot", False))
                    elif tool.name == "get_browser_state":
                        sent.setdefault("include_screenshot", False)
                        sent.setdefault("snapshot_format", "semantic_v2")
                    try:
                        if tool.name in ("browser_open", "browser_tabs"):
                            async with asyncio.timeout(self.browser_open_s):
                                data = await (self._browser_open if tool.name == "browser_open" else self._browser_tabs)(
                                    target, member, client, session, arguments)
                        else:
                            data = await self._driver_call(target, client, tool.name, sent, own=True)
                    except (VmError, ConnectionError, TimeoutError) as error:
                        if isinstance(error, VmError) and str(error) in ("computer_busy", "owner_holds_control", "computer_changed"):
                            # Waiting for shared input is not a broken session: its bound pages must survive.
                            raise
                        self.vm.invalidate(target)
                        await self._disconnect(target.key)
                        if isinstance(error, ConnectionError) or isinstance(error, VmError) and str(error) in ("transport_closed", "unavailable", "viewer_tunnel_failed"):
                            if target != self.vm.target(member):
                                return PluginResult(False, "computer_changed")
                            from .lifecycle import repair_connection
                            try:
                                await repair_connection(self.vm, target)
                            finally:
                                self.vm.invalidate(target)
                            self.stale.add((target.key, owner))
                            if work:
                                work.check_required = True
                            result = PluginResult(False, "connection_repaired", "Computer connection repaired. The previous action was not replayed because its outcome is unknown. Read the current window or page before deciding the next action.")
                            return result
                        raise
                    if not data.get("isError"):
                        self._observe_page(target, data.get("structuredContent") or {})
                    blocks, text = [], []
                    for block in data.get("content", []):
                        if block.get("type") == "text":
                            text.append(str(block.get("text", "")))
                        elif block.get("type") == "image" and not data.get("isError"):
                            if block.get("mimeType") not in ("image/png", "image/jpeg", "image/webp") or len(block.get("data", "")) > 14_000_000:
                                raise VmError("invalid_image")
                            if not sniff_ok(block["mimeType"], base64.b64decode(block["data"], validate=True)):
                                raise VmError("invalid_image")
                            blocks.append({key: block[key] for key in ("type", "data", "mimeType")})
                            if len(blocks) > 4 or sum(len(item["data"]) for item in blocks) > 14_000_000:
                                raise VmError("image_limit")
                    # A page tool says its tabs, refs and what came of a gesture only here; its text is one line about them.
                    if tool.name.startswith(PAGE_TOOLS) and data.get("structuredContent"):
                        text.append(json.dumps(data["structuredContent"], ensure_ascii=False))
                    if tool.name.startswith(PAGE_TOOLS) and tab_unknown(data):
                        text.append(TAB_UNKNOWN)
                    combined = "\n".join(text)
                    if self.logins:
                        for identifier in self.logins.values if target.container == "shared" else (member,):
                            combined = self.logins.redact(identifier, combined)
                    limit = 60_000 if tool.name.startswith(PAGE_TOOLS) else 20_000
                    result = PluginResult(not data.get("isError", False), "tool_error" if data.get("isError") else None,
                        combined[:limit], len(combined) > limit, blocks=blocks)
                if work and result.ok and tool.name in FRESH_READS:
                    work.check_required = False
                if screen and result.ok and tool.name in FRESH_READS:
                    self.stale.discard((target.key, owner))
            finally:
                self.vm.active[target.key] -= 1
                self.vm.physical_active[target.physical] -= 1
                if command:
                    self.commands[target.key] -= 1
                self.vm.last_activity[target.state_key] = self.vm.clock()
                if target.container:
                    holder = self.vm.seats.holders(target.remote).get(target.screen)
                    if holder is not None and self.vm.key_for(target.remote, holder) == target.key:
                        self.vm.seats.touch(target.remote, holder)
                if lock is not None:
                    self.lease_used[target.key] = self.vm.clock()
                    lock.release()
            if project_note and tool.name in ("vm_exec", "attach_file", *FILE_TOOLS):
                result = _noted(result, project_note)
            return result
        except asyncio.CancelledError:
            self.vm.invalidate(target)
            result = PluginResult(False, "cancelled")
            raise
        except TimeoutError:
            self.vm.invalidate(target)
            result = PluginResult(False, "timeout")
            return result
        except VmError as error:
            if str(error) == "owner_holds_control":
                result = owner_waiting_result()
                return result
            self.vm.invalidate(target)
            if str(error) in ("seats_full", "computer_busy"):
                return self._busy(target, None, self.busy_wait_s if str(error) == "computer_busy" else 0,
                                  note="every screen of the computer is in use" if str(error) == "seats_full"
                                  else self.vm.owner_note(target) if self.vm.unit_held(target) else None,
                                  held_by="the owner" if self.vm.unit_held(target) else None)
            kind = str(error)
            if kind == "browser_window_missing":
                note = "The browser did not open a window. It may have started and closed."
                if target.container:
                    note += " Its profile may have been locked. If the profile was idle, stale locks were cleared before this attempt."
                note += " Try again, and tell the owner if it keeps failing."
            else:
                note = ENGINE_FAILURES.get(kind, "")
            result = PluginResult(False, kind, note)
            return result
        except ConnectionError:
            self.vm.invalidate(target)
            result = PluginResult(False, "connection_error")
            return result
        except Exception as error:
            # Nothing the computer said: a fault of this layer, told as one to the member and the owner rather than as a
            # cause unknown. Its type and where it was raised are written down (never its message, which can hold what
            # the screen showed).
            self.vm.invalidate(target)
            logger.warning("Computer tool %s failed in the core: %s at %s", tool.name, type(error).__name__, _raised_at(error))
            result = PluginResult(False, COMPUTER_FAULT, COMPUTER_FAULT_NOTE.format(kind=type(error).__name__))
            return result
        finally:
            if self.logins and result.kind:
                for identifier in self.logins.values:
                    result.kind = self.logins.redact(identifier, result.kind)
            self._audit(key, "blocked" if result.kind in NOTICES else "ok" if result.ok else result.kind or "error", approver, task_id)

    # --- waking and connecting ----------------------------------------------------------------------

    async def _settling(self, target, member, kinds, attempts, delay, work):
        """`work()`, again after a pause (`delay`, then twice that) while it fails with one of `kinds`: a computer still on
        its way up. At most `attempts` tries and `start_budget_s` seconds since the first; any other failure, the last of
        these, and the member no longer having this computer end it with the failure as it was."""
        began = time.monotonic()
        for attempt in range(1, attempts + 1):
            try:
                return await work()
            except VmError as error:
                if (str(error) not in kinds or attempt == attempts or time.monotonic() - began >= self.start_budget_s
                        or target != self.vm.target(member)):
                    raise
                logger.info("The computer is not ready yet (%s): looking again, %d of %d", error, attempt + 1, attempts)
                self.vm.invalidate(target)
                await asyncio.sleep(delay * attempt)

    def member_file_path(self, target, path, member=None):
        guest = PurePosixPath(path)
        workspace = PurePosixPath(self.vm.guest_workspace(target))
        if target.container and guest.is_relative_to(GUEST) and not guest.is_relative_to(PurePosixPath(GUEST) / "members"):
            return str(workspace / guest.relative_to(GUEST))
        if not guest.is_absolute() and not path.startswith("~"):
            work = self.vm.guest_work_folder(target, member) if target.projects and member is not None else workspace
            return str(PurePosixPath(work) / guest)
        return path

    async def _copy_from_owner(self, target, path):
        """A file of the owner's computer copied into the member's team folder (R-COMP-FILE-02): reached as the owner's file
        tools reach it, so where keys are kept is refused, and Raphael's own data is never copied; placed as the owner's
        own drop is placed (`hand_over`), never over a file that is there."""
        try:
            if kept_place(path):
                return PluginResult(False, "kept", KEPT_WORDS)
            source = owner_place(path)
        except VmError:
            return PluginResult(False, "bad_path", "This path is not valid.")
        if DataFloor(self.conn).protected(source):
            return PluginResult(False, "protected_data", OWN_DATA_WORDS)
        try:
            info = await asyncio.to_thread(os.stat, source)
        except FileNotFoundError:
            return PluginResult(False, "file_missing", "No file is at this path on the owner's computer.")
        except PermissionError:
            return PluginResult(False, "permission_denied", "Permission denied: the owner's account cannot open this path."
                                + (MAC_PRIVATE if sys.platform == "darwin" else ""))
        except (OSError, ValueError):
            return PluginResult(False, "file_unavailable", "The file could not be opened.")
        if stat.S_ISDIR(info.st_mode):
            return PluginResult(False, "not_a_file", "This path is a folder: copy its files one at a time (glob lists them).")
        if not stat.S_ISREG(info.st_mode):
            return PluginResult(False, "not_a_file", "This path is not a file.")
        limit = REMOTE_FILE_MAX if target.remote else MAX_FILE_BYTES
        if info.st_size > limit:
            return PluginResult(False, "file_too_large", f"This file is {info.st_size:,} bytes; at most {limit:,} go into "
                                f"{'a computer on another machine' if target.remote else 'a computer'}.")
        try:
            name = await hand_over(self.vm, target, source, safe_name(path.strip().rstrip("/\\") or "file"))
        except PermissionError:
            return PluginResult(False, "permission_denied", "Permission denied: the owner's account cannot open this path.")
        except (OSError, ValueError, VmError):
            return PluginResult(False, "file_unavailable", "The file could not be copied into your computer.")
        return PluginResult(True, text=json.dumps({"path": f"{SHARED}/{name}", "bytes": info.st_size}, ensure_ascii=False))

    async def _started(self, target, member, tool):
        """The computer up and healthy for a member's call: its start, waited for, with what is only a start in progress
        tried again (`TRANSIENT_START`). Only a member's own call that needs its computer may start Docker Desktop; a
        read or a viewer never does (R-PANEL-04)."""
        async def start():
            with engine_start_allowed(), _waking(member, tool):
                return await self.vm.start(target)
        return await self._settling(target, member, TRANSIENT_START, self.start_attempts, self.start_retry_s, start)

    async def _configured(self, target, member):
        """The driver connection of a computer that has just come up: the driver may answer its first set-up calls with a
        refusal until it has finished starting, so that is waited out (`TRANSIENT_CONNECT`) before it is called a failure."""
        return await self._settling(target, member, TRANSIENT_CONNECT, self.connect_attempts, self.connect_retry_s,
                                    lambda: self._connection(target, member=member))

    # --- the driver connection -------------------------------------------------------------------

    async def _run_steps(self, key, arguments, *, approver, task_id, pool):
        target = self.routes[key]
        if target.key in self.vm.held:
            return owner_waiting_result()
        if approver == "none" or self.step_gate is None:
            return PluginResult(False, "blocked")
        if not Draft202012Validator(RUN_STEPS["parameters"]).is_valid(arguments):
            return PluginResult(False, "bad_arguments")
        try:
            await self._discover(target)
        except Exception:
            return PluginResult(False, "tool_changed")
        observation = arguments['observation']
        schema = self.schemas.get(tool_key(f"computer-{target.key}", observation['name']))
        if not schema or not Draft202012Validator(schema).is_valid(observation['arguments']):
            return PluginResult(False, "bad_arguments")
        if observation['name'] == 'verify_state' and not meaningful_expectation(observation['arguments'].get('expect')):
            return PluginResult(False, "bad_arguments", "verify_state needs a nonempty expectation before any batch action.")
        completed = 0
        # Subcalls retain the ordinary action lock, audit, lease and private-field redaction.
        # Do not hold that lock across recursive gate calls or replay uncertain actions.
        for index, step in enumerate([*arguments["steps"], arguments["observation"]], 1):
            child = tool_key(f"computer-{target.key}", step["name"])
            if child not in self.catalogs.get(target.key, []):
                result = PluginResult(False, "tool_changed")
            else:
                result = await self.step_gate(child, step["arguments"], task_id=task_id, pool=pool)
            if result.kind == "waiting_for_owner":
                data = json.loads(result.text)
                data.update(completed_steps=completed, action_not_performed=index)
                result.text = json.dumps(data)
                return result
            if not result.ok or result.kind in NOTICES:
                return PluginResult(False, result.kind or "step_failed", json.dumps({
                    "failed_step": index, "completed_steps": completed, "observation_failed": index > len(arguments["steps"]),
                    "error": result.kind or "step_failed"}))
            completed += 1
        return PluginResult(True, text=result.text, blocks=result.blocks, truncated=result.truncated)

    def _page_call(self, target, member, client, session, failure):
        async def call(name, args):
            if target != self.vm.target(member) or target.key in self.vm.held:
                raise VmError("owner_holds_control")
            key = tool_key(f"computer-{target.key}", name)
            if name.startswith("browser_") and "delivery_mode" in self.schemas.get(key, {}).get("properties", {}):
                args = {"delivery_mode": "foreground", **args}
            reply = await self._driver_call(target, client, name, {**args, "session": session})
            if reply.get("isError"):
                raise VmError(failure)
            return reply
        return call

    async def _browser_window(self, target, client, session, call, *, new_tab=False):
        """The member's own browser window, attached, back on its screen if it was minimized, and showing a new tab when
        asked (raphael-browser-tabs brings the window to the front for it, so on a shared computer under the unit lock)."""
        if target.container:
            async with self._native_lock(target):
                window = await self._shared_browser_window(target, client, session)
                prepared = await self._seat_driver_call(target, client, "browser_prepare", {
                    "pid": window["pid"], "window_id": window["window_id"], "session": session, "delivery_mode": "foreground"})
                if prepared.get("isError"):
                    raise VmError("browser_open_failed")
                if new_tab:
                    await self.vm.browser_tabs(target, "new", window["window_id"], BLANK)
            return window
        prepared = await call("browser_prepare", {"allow_launch": True, "profile": {"mode": "isolated_named", "name": "main"}})
        prepared_pid = (prepared.get("structuredContent") or {}).get("pid")
        until = time.monotonic() + self.browser_window_wait_s
        pause = self.browser_window_poll_s
        while True:
            windows = await call("list_windows", {})
            state = windows.get("structuredContent") or {}
            if not state:
                for block in windows.get("content", []):
                    if block.get("type") == "text":
                        try:
                            state = json.loads(block["text"])
                            break
                        except ValueError:
                            state = {"windows": [{"window_id": int(match[1]), "pid": int(match[2]), "app_name": match[3]}
                                for match in re.finditer(r'window_id=(\d+) pid=(\d+) "[^"]*"[^\n]*app=([^\n]+)', block["text"])]}
            rows = state if isinstance(state, list) else state.get("windows", [])
            matches = [row for row in rows if "chrom" in str(row.get("app_name", row.get("title", ""))).lower()
                       and isinstance(row.get("pid"), int) and isinstance(row.get("window_id"), int)
                       and (not prepared_pid or row["pid"] == prepared_pid)]
            if len(matches) == 1:
                break
            if matches or time.monotonic() >= until:
                raise VmError("browser_window_ambiguous" if matches else "browser_window_missing")
            # Preparing the CDP endpoint can finish before the window manager maps its window.
            await asyncio.sleep(min(pause, max(0, until - time.monotonic())))
            pause = min(pause * 1.5, self.browser_window_poll_max_s)
        window = matches[0]
        if window.get("is_on_screen") is False:
            await self.vm.restore_window(target, window["window_id"])
        if new_tab:
            await self.vm.browser_tabs(target, "new", window["window_id"], BLANK)
        return window

    async def _tab_listing(self, target, window):
        """What the browser itself says of the window's tabs, or None: a list that cannot be had leaves the driver's word."""
        try:
            return await self.vm.browser_tabs(target, "list", window["window_id"])
        except VmError:
            return None

    def _name_tabs(self, target, found, target_id):
        names = self.tab_names.setdefault(target.key, {})
        for row in found:
            names[row["tab_id"]] = (row["url"], row["title"], target_id)
        while len(names) > 64:
            names.pop(next(iter(names)))

    async def _browser_open(self, target, member, client, session, arguments):
        call = self._page_call(target, member, client, session, "browser_open_failed")
        new_tab = arguments.get("new_tab") is True
        window = await self._browser_window(target, client, session, call, new_tab=new_tab)

        async def bind():
            bound = await call("get_browser_state", {"pid": window["pid"], "window_id": window["window_id"],
                "include_screenshot": False, "snapshot_format": "semantic_v2"})
            page = bound.get("structuredContent") or {}
            if not page.get("target_id"):
                raise VmError("browser_target_missing")
            return page, [tab for tab in page.get("tabs", []) if tab.get("tab_id")]
        page, tabs = await bind()
        if new_tab:
            selected = new_tab_of(tabs)
        elif len(tabs) == 1:
            selected = tabs[0]
        else:
            # The page goes to the tab the owner sees. The driver cannot say which one that is among the browser's own pages
            # (a new tab page), and its first tab was taken, which could be one behind the shown one.
            listing = None if shown_tab(tabs) else await self._tab_listing(target, window)
            selected = shown_tab(tabs, listing)
            if selected is None and listing is not None:
                # Which tab is shown cannot be told: a new one is, rather than a page behind it being replaced.
                async with (self._native_lock(target) if target.container else contextlib.nullcontext()):
                    await self.vm.browser_tabs(target, "new", window["window_id"], BLANK)
                page, tabs = await bind()
                selected = new_tab_of(tabs)
            elif selected is None:
                selected = tabs[0] if tabs else None
        if not selected:
            raise VmError("browser_tab_missing")
        tab = {"target_id": page["target_id"], "tab_id": selected["tab_id"]}
        await call("browser_navigate", {**tab, "url": arguments["url"]})
        reply = await call("get_browser_state", {**tab, "include_screenshot": False, "snapshot_format": "semantic_v2",
            **{key: arguments[key] for key in ("query", "scope_ref") if key in arguments}})
        reply["content"] = [block for block in reply.get("content", []) if block.get("type") != "image"]
        opened = (reply.get("structuredContent") or {}).get("page") or {}
        found = [{"tab_id": row["tab_id"], "title": opened.get("title", "") if row["tab_id"] == selected["tab_id"] else row["title"],
                  "url": opened.get("url", arguments["url"]) if row["tab_id"] == selected["tab_id"] else row["url"],
                  "shown": row["tab_id"] == selected["tab_id"]} for row in tab_rows(tabs)]
        self._name_tabs(target, found, page["target_id"])
        if len(found) > 1:
            # What else the window holds, so a member knows its tabs without asking (the same ids work with this target_id).
            reply["content"].append({"type": "text", "text": "Tabs of this window: " + json.dumps(found, ensure_ascii=False)})
        return reply

    async def _browser_tabs(self, target, member, client, session, arguments):
        call = self._page_call(target, member, client, session, "browser_tabs_failed")
        window = await self._browser_window(target, client, session, call)
        if "show" in arguments:
            named = self.tab_names.get(target.key, {}).get(arguments["show"])
            if named is None:
                return self._seat_error("No tab of this window has that tab_id: call browser_tabs and pass one from its list.")
            try:
                async with (self._native_lock(target) if target.container else contextlib.nullcontext()):
                    await self.vm.browser_tabs(target, "show", window["window_id"], named[0], named[1])
            except VmError:
                return self._seat_error("That tab is no longer as it was listed: call browser_tabs for the window's tabs now.")
        bound = await call("get_browser_state", {"pid": window["pid"], "window_id": window["window_id"],
            "include_screenshot": False, "snapshot_format": "semantic_v2"})
        page = bound.get("structuredContent") or {}
        if not page.get("target_id"):
            raise VmError("browser_target_missing")
        found = tab_rows([tab for tab in page.get("tabs", []) if tab.get("tab_id")], await self._tab_listing(target, window))
        self._name_tabs(target, found, page["target_id"])
        shown = [row["tab_id"] for row in found if row["shown"] is True]
        # As a bind's answer, the tab named at the top is the one shown: the core remembers it as this target's tab.
        state = {"target_id": page["target_id"], **({"tab_id": shown[0]} if len(shown) == 1 else {}), "tabs": found}
        return {"content": [{"type": "text", "text": f"Your browser window has {len(found)} tab(s); shown marks the one on your screen."}],
                "structuredContent": state}

    @staticmethod
    def _page_tab(page):
        tabs = page.get("tabs", [])
        selected = next((tab for tab in tabs if tab.get("active") is True), {})
        tab_id = page.get("tab_id") or selected.get("tab_id")
        url = (page.get("page") or {}).get("url") or page.get("url") or selected.get("url")
        if not tab_id:
            raise ValueError("Current browser tab is unavailable")
        return tab_id, url

    async def _type_page_fields(self, target, member, identifier, fields, check_page, *, private=True, skip_empty=False):
        """Resolve member refs once, then match and type against each freshly checked page.

        check_page receives the same raw reply and URL used for that field. Vault callers
        keep their HTTPS/grant/amount rules there; acceptance can check its own loopback origin.
        No driver diagnostics or values leave this boundary.
        """
        # The displayed private tree may name a different tab from the last foreground read.
        # Resolve all refs to one known tab; identical ref strings across tabs are ambiguous.
        fields = list(fields)
        candidates = [(key[2], meanings) for key, meanings in self.page_refs.items()
                      if key[:2] == (target.key, identifier) and all(ref in meanings for ref, _ in fields)]
        if len(candidates) != 1:
            raise ValueError()
        tab_id, meanings = candidates[0]
        resolved = [(meanings[ref], text) for ref, text in fields]
        for meaning, _ in resolved:
            if meaning[0] != "main":
                raise SavedFieldRefused("The field is inside an embedded frame. Saved values are typed only into the page's own fields; ask the owner to take over with request_takeover.")
            if sum(value == meaning for value in meanings.values()) != 1:
                raise SavedFieldRefused("The fields have the same name and cannot be told apart. Ask the owner to take over with request_takeover.")
        if skip_empty:
            resolved = [(meaning, text) for meaning, text in resolved if text]
        if not tab_id or not resolved:
            raise ValueError()
        client, session = await self._connection(target, member=member)
        schema = self.schemas.get(tool_key(f"computer-{target.key}", "browser_type"))
        if not schema:
            raise ValueError()
        # Every read below invalidates member refs, including a read before a refused fill.
        # Reuse the screen lease's stale marker, which a fresh member read clears.
        owner = self.leases.get(target.key)
        if owner is not None:
            self.stale.add((target.key, owner))
        self.page_refs.pop((target.key, identifier, tab_id), None)
        for meaning, text in resolved:
            state = await self._driver_call(target, client, "get_browser_state", {
                "target_id": identifier, "tab_id": tab_id, "session": session,
                "include_screenshot": False, "snapshot_format": "semantic_v2"}, remember=False)
            page = state.get("structuredContent") or {}
            actual_tab, url = self._page_tab(page)
            if (state.get("isError") or page.get("effect") == "refused" or page.get("target_id") != identifier
                    or actual_tab != tab_id or target != self.vm.target(member) or target.key in self.vm.held):
                raise ValueError()
            check_page(state, url)
            matches = [row for row in page.get("refs", []) if row.get("frame") == "main" and self._field_identity(row) == meaning]
            if len(matches) != 1:
                raise ValueError()
            call = {"target_id": identifier, "tab_id": tab_id, "ref": matches[0]["ref"], "text": text, "replace": True}
            if "delivery_mode" in schema.get("properties", {}):
                call["delivery_mode"] = "foreground"
            if not Draft202012Validator(schema).is_valid(call):
                raise ValueError()
            if private:
                self._protect_page(target, identifier, url, (call["ref"],), tab_id=tab_id, fields=(meaning,))
            reply = await self._driver_call(target, client, "browser_type", {**call, "session": session}, remember=False)
            result = reply.get("structuredContent") or {}
            count = (result.get("delivery") or {}).get("delivered_count")
            if reply.get("isError") or result.get("effect") == "refused" or type(count) is not int or count != len(text):
                raise ValueError()

    async def _fill_login(self, target, member, args):
        from .logins import origin
        if self.logins is None:
            return PluginResult(False, "login_missing", "Use request_secret with the HTTPS site, or request_takeover.")
        try:
            await self._discover(target)
            values = self.logins.load(member, args["site"], args["reference"])
            def check_page(state, url):
                if origin(url) != origin(args["site"]):
                    raise ValueError()
                self.logins.load(member, args["site"], args["reference"])
            await self._type_page_fields(target, member, args["target_id"],
                [(args[field + "_ref"], values[field]) for field in ("username", "password")], check_page)
            return PluginResult(True, text='{"filled": true}')
        except SavedFieldRefused as error:
            return PluginResult(False, "login_not_filled", json.dumps({"filled": False, "hint": str(error)}))
        except Exception:
            self.vm.invalidate(target)
            # Transport and vault exceptions may echo input; none of their diagnostics leave this boundary.
            return PluginResult(False, "login_not_filled", '{"filled": false}')

    async def _fill_entry(self, target, member, args, kind):
        from .logins import origin
        if self.logins is None or not hasattr(self.logins, "entry"):
            return PluginResult(False, "entry_not_filled", '{"filled": false}')
        try:
            row, values = self.logins.entry(member, args["reference"], kind)
            if row["label"] != args["label"]:
                raise ValueError()
            await self._discover(target)
            def check_page(state, url):
                if origin(url) != origin(args["site"]):
                    raise ValueError()
                if not any(entry["id"] == args["reference"] and entry["label"] == args["label"]
                           for entry in self.logins.entries(member)):
                    raise ValueError()
                if kind == "card":
                    # Require the owner-approved amount to match the current page on every field.
                    text = json.dumps(state, ensure_ascii=False)
                    amounts = re.findall(r"(?:NT\$|US\$|[$€£¥]|(?:USD|TWD|EUR|JPY)\s*)\s*\d[\d,.]*(?:\s*(?:USD|TWD|EUR|JPY))?", text)
                    if (amounts and args["amount"] not in amounts) or (not amounts and args["amount"]):
                        raise ValueError()
                    # Set the hold before sending the first private byte, even if the driver fails.
                    self.payment_holds.add(target.key)
                    if self.conn is not None:
                        with self.conn:
                            self.conn.execute("INSERT OR IGNORE INTO computer_payment_holds VALUES (?)", (target.key,))
            await self._type_page_fields(target, member, args["target_id"],
                [(ref, values[field]) for field, ref in args["fields"].items()], check_page, skip_empty=True)
            return PluginResult(True, text=json.dumps({"filled": True, "owner_finishes": kind == "card"}))
        except SavedFieldRefused as error:
            return PluginResult(False, "entry_not_filled", json.dumps({"filled": False, "hint": str(error)}))
        except Exception:
            self.vm.invalidate(target)
            return PluginResult(False, "entry_not_filled", '{"filled": false}')

    async def _driver_call(self, target, client, name, arguments, *, remember=True, own=False):
        """`own` is the member's own tool call, as against a read or a fill the core makes for it."""
        if not target.container:
            reply = await call_driver_tool(client, name, arguments)
        elif shared_native_input(name, arguments):
            async with self._native_lock(target):
                reply = await self._seat_driver_call(target, client, name, arguments, own=own)
        else:
            reply = await self._seat_driver_call(target, client, name, arguments, own=own)
        if not reply.get("isError"):
            self._observe_page(target, reply.get("structuredContent") or {}, remember=remember)
        return reply

    @asynccontextmanager
    async def _native_lock(self, target):
        if self.native_owners.get(target.state_key) is asyncio.current_task():
            yield
            return
        began = time.monotonic()
        lock = self.native_actions.setdefault(target.state_key, asyncio.Lock())
        while True:
            if self.vm.unit_held(target):
                raise VmError("owner_holds_control")
            if not lock.locked():
                await lock.acquire()
                break
            remaining = self.busy_wait_s - (time.monotonic() - began)
            if remaining <= 0:
                raise VmError("computer_busy")
            await asyncio.sleep(min(self.busy_poll_s, remaining))
        try:
            # No await separates the last hold check and acquisition on the core loop.
            member = self.vm.seats.holders(target.remote).get(target.screen)
            if member is None or self.vm.shared_target(target.remote, member, target.screen) != target:
                raise VmError("computer_changed")
            self.native_owners[target.state_key] = asyncio.current_task()
            yield
        finally:
            self.native_owners.pop(target.state_key, None)
            lock.release()

    async def seat_observation(self, target, *, connection):
        """Owner teaching uses the same window projection and clipped pixels as member reads."""
        from .teaching import safe_observation
        from .rfb_view import capture
        unsafe = {"safe": False, "screen": "", "images": []}

        def current():
            member = self.vm.seats.holders(target.remote).get(target.screen)
            return member is not None and self.vm.target(member) == target

        def private(canvas):
            for key, mark in self.private_pages.items():
                if key[0] == target.key:
                    return True
                if mark.get("computer") == target.physical and mark.get("window"):
                    if any(row["window_id"] == mark["window"] and seat_view.overlaps(
                            row["bounds"], target.screen, target.screens) for row in canvas["windows"]):
                        return True
            return target.key in self.payment_holds

        if not current():
            return unsafe
        client, session = await self._connection(target, owner_observation=True)
        canvas = await self._canvas_windows(client, session, owner_observation=True)
        if not current() or private(canvas):
            return unsafe
        local = seat_view.windows(canvas, target.screen, target.screens)
        observation = safe_observation(seat_view.projected_reply({}, local, seat_view.windows_text(local)))
        if not observation["safe"]:
            return unsafe
        port, password = connection
        picture = await asyncio.to_thread(capture, port, password, target.screen)
        if not current() or private(canvas):
            return unsafe
        observation["images"] = [{"type": "image", "mimeType": "image/png", "data": base64.b64encode(picture).decode()}]
        return observation

    async def _canvas_windows(self, client, session, filters=None, *, owner_observation=False):
        # A read, so asking once more is safe: the driver sometimes gives no list the first time, and nothing has been sent
        # to a page yet when a window is looked up.
        for attempt in (0, 1):
            reply = await call_driver_tool(client, "list_windows", {**(filters or {}), "session": session},
                                           **({"owner_observation": True} if owner_observation else {}))
            try:
                return seat_view.canvas_windows(reply)
            except (ValueError, KeyError, TypeError):
                if attempt:
                    raise VmError("window_list_unavailable") from None
                await asyncio.sleep(self.window_list_retry_s)

    async def _shared_browser_window(self, target, client, session):
        # The caller holds the unit native lock across discovery, launcher and attach.
        canvas = await self._canvas_windows(client, session)
        own = seat_view.windows(canvas, target.screen, target.screens)["windows"]
        found = [row for row in own if row.get("app_name", "").lower() in BROWSER_APPS]
        if found:
            window = min(found, key=lambda row: row["window_id"])
            # A window the owner minimized is still listed, and a member went on working in it where nobody could see:
            # it comes back to the screen first. The driver says so of a window it lists.
            if window.get("is_on_screen") is False:
                await self.vm.restore_window(target, window["window_id"])
            return window
        return await self.vm.seat_browser(target)

    @staticmethod
    def _seat_error(text):
        return {"isError": True, "content": [{"type": "text", "text": text}]}

    async def _own_window(self, target, client, session, identifier, pid=None):
        canvas = await self._canvas_windows(client, session)
        row = next((row for row in canvas["windows"] if row.get("window_id") == identifier), None)
        if (row is None or not seat_view.mine(identifier, canvas, target.screen, target.screens)
                or pid is not None and row.get("pid") != pid):
            return None
        if not seat_view.contains(row["bounds"], target.screen, target.screens):
            # A centre-owned window must fit wholly before any pixels, tree or input can cross the wall.
            try:
                async with self._native_lock(target):
                    await self.vm.fit_window(target, row)
            except VmError as error:
                if str(error) != "window_move_failed":
                    raise
                return None
            # The window manager applies the move when it gets to it: half a second was enough on an idle PC and not on a loaded one.
            until, pause = time.monotonic() + self.window_fit_wait_s, .05
            while True:
                canvas = await self._canvas_windows(client, session)
                fresh = next((item for item in canvas["windows"] if item.get("window_id") == identifier), None)
                if fresh is None or fresh.get("pid") != row.get("pid"):
                    return None
                if seat_view.contains(fresh["bounds"], target.screen, target.screens):
                    return fresh
                if time.monotonic() >= until:
                    return None
                await asyncio.sleep(pause)
                pause = min(pause * 2, 1.0)
        return row

    async def _bound_window(self, target, client, args):
        """One fresh gate for public page calls and private-picture/vault reads alike."""
        key = (target.key, args["target_id"])
        binding = self.page_windows.get(key)
        if binding is None or binding[0] != args.get("session"):
            self.page_windows.pop(key, None)
            return None
        _, identifier, pid = binding
        row = await self._own_window(target, client, args.get("session"), identifier, pid)
        if row is None or args.get("window_id", identifier) != identifier or args.get("pid", pid) != pid:
            self.page_windows.pop(key, None)
            return None
        return row

    async def _seat_driver_call(self, target, client, name, arguments, *, own=False):
        session = arguments.get("session")
        args = dict(arguments)
        policy = SHARED_ARGUMENTS.get(name, {})
        refused = [key for key in shared_argument_paths(args) if key not in policy or policy[key] == "refuse"]
        refused.extend(key for key in args if "." in key or "[" in key)
        if refused:
            return self._seat_error("Unsupported shared-screen arguments: " + ", ".join(sorted(refused)))
        # move_cursor's "desktop" is the driver's own word for "the real pointer": the point is still this member's,
        # checked against its screen and translated below. Everywhere else a desktop frame names the whole canvas.
        if name != "move_cursor" and args.get("scope") == "desktop" or args.get("coordinate_frame") == "desktop":
            return self._seat_error("Desktop targeting is unavailable here; name one of this member's own windows.")
        window_native = NATIVE_INPUT_TOOLS - {"move_cursor", "launch_app", "clipboard_write", "browser_prepare"}
        if name in window_native and (not args.get("window_id") or args.get("scope") == "desktop"):
            return self._seat_error("The computer's focus and pointer are shared. Please name one of this member's own windows; call list_windows.")
        window = None
        if own and name == "get_browser_state" and not args.get("window_id") and (
                "target_id" not in args or (target.key, args["target_id"]) not in self.page_windows):
            # What real members sent at a seat. The driver's reply to browser_prepare says the next call
            # is get_browser_state, and a member then names the browser's process, or nothing; and a CLI turn that is
            # started again when the computer's catalog changes has only a cut record of its last reply, and names
            # ids it never had ("2"). Each was told its window was not on its screen and gave up. One browser serves
            # every seat, so its process names no window: the one browser window on this member's own screen is the
            # one it means, and the reply names the real target and tabs. Only the member's own read: its input still
            # names its window, a target it did bind is judged as before, and what the core reads for it (a private
            # page's state, a field before a saved value is typed) must be the tab it asked for or nothing.
            canvas = await self._canvas_windows(client, session)
            fits = [row for row in seat_view.windows(canvas, target.screen, target.screens)["windows"]
                    if row.get("app_name", "").lower() in BROWSER_APPS and args.get("pid", row.get("pid")) == row.get("pid")]
            if len(fits) != 1:
                return self._seat_error(TAB_UNKNOWN if "target_id" in args else
                                        "Name one of this member's own windows or a bound target_id; call list_windows.")
            args.pop("target_id", None)
            args.pop("tab_id", None)
            args["window_id"], args["pid"] = fits[0]["window_id"], fits[0]["pid"]
        if "target_id" in args:
            window = await self._bound_window(target, client, args)
            if window is None:
                return self._seat_error(TAB_UNKNOWN)
        if "window_id" in args or ("pid" in args and name != "list_windows"):
            window = await self._own_window(target, client, session, args.get("window_id"), args.get("pid"))
            if window is None:
                # A process alone names no window here, and saying "not on your screen" sends a member away from
                # a window that is its own.
                return self._seat_error("The window is not on this member's screen. Call list_windows and name an own window."
                                        if args.get("window_id") else
                                        "A process alone names no window on a shared computer: pass window_id with pid. Call list_windows.")
        if name == "browser_prepare":
            window = (args if args.get("window_id") else await self._shared_browser_window(target, client, session))
            args = {"pid": window["pid"], "window_id": window["window_id"],
                    "strategy": {"kind": "existing_profile"}, "session": session,
                    **{key: args[key] for key in ("delivery_mode",) if key in args}}
            # A newly launched window must pass the same fresh wall as an existing one.
            window = await self._own_window(target, client, session, args["window_id"], args["pid"])
            if window is None:
                return self._seat_error("The window is not on this member's screen. Call list_windows.")
        if name == "get_browser_state" and not (args.get("window_id") or args.get("target_id")):
            return self._seat_error("Name one of this member's own windows or a bound target_id; call list_windows.")
        if name == "move_cursor":
            _, _, width, height = seat_view.rectangle(target.screen, target.screens)
            if not (0 <= args["x"] < width and 0 <= args["y"] < height):
                return self._seat_error("Cursor coordinates must be inside this member's screen.")
            args["x"], args["y"] = seat_view.to_canvas(target.screen, target.screens, args["x"], args["y"])
            args["scope"] = "desktop"
        elif name in window_native:
            for xkey, ykey in (("x", "y"), ("from_x", "from_y"), ("to_x", "to_y")):
                if xkey not in args and ykey not in args:
                    continue
                if (xkey not in args or ykey not in args or window is None
                        or seat_view.to_seat(target.screen, target.screens,
                            window["bounds"]["x"] + args[xkey], window["bounds"]["y"] + args[ykey]) is None):
                    return self._seat_error("Pointer coordinates must be inside this member's screen.")
            # The driver's drag interpolates a straight path: both endpoints in this convex rectangle bound every step.
        if name == "verify_state":
            from copy import deepcopy
            args = deepcopy(args)
            for predicate in args.get("expect", []):
                bounds = predicate.get("window", {}).get("bounds")
                if isinstance(bounds, dict):
                    bounds["x"], bounds["y"] = seat_view.to_canvas(target.screen, target.screens, bounds["x"], bounds["y"])
        if name in ("list_windows", "get_desktop_state"):
            canvas = await self._canvas_windows(client, session, args if name == "list_windows" else None)
            local = seat_view.windows(canvas, target.screen, target.screens)
            if name == "list_windows" and "pid" in args:
                local["windows"] = [row for row in local["windows"] if row["pid"] == args["pid"]]
            reply = seat_view.projected_reply({}, local, seat_view.windows_text(local))
            if name == "get_desktop_state":
                from .rfb_view import capture
                port, password = await self.vm.viewer_connection(target)
                picture = await asyncio.to_thread(capture, port, password, target.screen)
                reply["content"].append({"type": "image", "mimeType": "image/png", "data": base64.b64encode(picture).decode()})
            return reply
        if name == "launch_app":
            return await self._seat_launch(target, client, session, args)
        reply = await call_driver_tool(client, name, args)
        if reply.get("isError"):
            return reply
        state = self._reply_state(reply)
        if name == "get_cursor_position":
            if not isinstance(state, dict) or not {"x", "y"} <= state.keys():
                return self._seat_error("Pointer position is unavailable.")
            point = seat_view.to_seat(target.screen, target.screens, state["x"], state["y"])
            return seat_view.projected_reply(reply, dict(x=point[0], y=point[1]) if point else {},
                                             f"✅ Cursor at ({point[0]}, {point[1]})" if point else "The pointer is on another screen.")
        if name == "get_browser_state" and isinstance(state, dict) and state.get("target_id") and window:
            self.page_windows[(target.key, state["target_id"])] = (session, window["window_id"], window["pid"])
        if name == "move_cursor":
            text = f"Moved the real desktop pointer to ({arguments['x']}, {arguments['y']})."
            state = {**(state or {}), "summary": text}
            return seat_view.projected_reply(reply, state, text)
        if name in ("click", "double_click", "right_click", "drag", "scroll", "type_text", "press_key", "hotkey"):
            # Only this trailer names canvas coordinates; retain the driver's action wording and evidence.
            from copy import deepcopy
            reply = deepcopy(reply)
            for block in reply.get("content", []):
                if block.get("type") == "text":
                    block["text"] = re.sub(r"\s*\[window_point=.*?screen_point=.*?\]", "", block.get("text", ""))
            if isinstance(state, dict) and isinstance(state.get("summary"), str):
                state = {**state, "summary": re.sub(r"\s*\[window_point=.*?screen_point=.*?\]", "", state["summary"])}
                reply["structuredContent"] = state
        if isinstance(state, dict) and name in ("get_window_state", "verify_state", "get_browser_state", "browser_prepare"):
            state = seat_view.window_state(state, target.screen, target.screens)
            return seat_view.projected_reply(reply, state)
        return reply

    @staticmethod
    def _reply_state(reply):
        state = reply.get("structuredContent")
        if not isinstance(state, dict):
            for block in reply.get("content", []):
                if block.get("type") == "text":
                    try:
                        state = json.loads(block["text"])
                    except ValueError:
                        continue
                    if isinstance(state, dict):
                        break
        return state

    async def _seat_launch(self, target, client, session, args):
        """The windows a launch at a seat opened are brought to this member's screen, and no other window is
        (seat_launch). The caller holds the unit native lock: no other member's launch runs meanwhile."""
        tag = seat_launch.token()
        program = seat_launch.program(args)
        sent = seat_launch.tagged(args, tag, program and await self.vm.command_path(target, program))
        if sent is None:
            tag, sent = None, args
        before = await self._canvas_windows(client, session)
        reply = await call_driver_tool(client, "launch_app", sent)
        if tag is not None:
            reply = seat_launch.as_asked(reply, sent, args)
        # A refusal stands, in the member's words. The driver refuses when the process it started ended and no new
        # window of the launch appeared within 8 s anywhere on the canvas (launch_handoff_timeout), not by a seat.
        if reply.get("isError"):
            return reply
        launched = reply.get("structuredContent") or {}
        pids = {launched.get("pid"), launched.get("launcher_pid")} - {None, 0}
        existing = {row["window_id"] for row in before["windows"]}
        # A window is judged once, when it first appears: what ties it is written before it maps.
        judged = {}
        until, pause = time.monotonic() + self.launch_window_wait_s, .1
        while True:
            after = await self._canvas_windows(client, session)
            fresh = [row for row in after["windows"] if row["window_id"] not in existing and row["window_id"] not in judged]
            if fresh:
                found = await self.vm.launch_marks(target, fresh)
                judged.update((row["window_id"], seat_launch.tied(found.get(row["window_id"]), tag, row.get("pid"), pids))
                              for row in fresh)
            if any(judged.values()) or time.monotonic() >= until:
                break
            await asyncio.sleep(min(pause, max(0.0, until - time.monotonic())))
            pause = min(pause * 2, 1.0)
        mine = {identifier for identifier, own in judged.items() if own}
        away = [identifier for identifier in mine if not seat_view.mine(identifier, after, target.screen, target.screens)]
        for identifier in away:
            await self.vm.move_window(target, identifier)
        # The window manager applies a move when it gets to it.
        until, pause = time.monotonic() + self.window_fit_wait_s, .05
        while away:
            after = await self._canvas_windows(client, session)
            present = {row["window_id"] for row in after["windows"]}
            if time.monotonic() >= until or all(identifier not in present or seat_view.mine(
                    identifier, after, target.screen, target.screens) for identifier in away):
                break
            await asyncio.sleep(pause)
            pause = min(pause * 2, 1.0)
        local = seat_view.windows(after, target.screen, target.screens)["windows"]
        state = self._reply_state(reply)
        if isinstance(state, dict):
            state = seat_view.window_state(state, target.screen, target.screens)
            if isinstance(state.get("windows"), list) or mine:
                # Settled bounds after any move, of the windows the driver named or this launch opened, on this screen only.
                named = {row.get("window_id") for row in state.get("windows") or [] if isinstance(row, dict)} | mine
                state["windows"] = [row for row in local if row["window_id"] in named]
            reply = seat_view.projected_reply(reply, state)
        own = [row for row in local if row["window_id"] in mine]
        shown = {row["window_id"] for row in local}
        present = {row["window_id"] for row in after["windows"]}
        elsewhere = [identifier for identifier, tied in judged.items() if not tied and identifier in present - shown]
        if own:
            # A member is shown a reply's text: the window's id is here, not only in the structured rows.
            note = "This launch's window on your screen:\n" + "\n".join(seat_view.windows_text({"windows": own}).splitlines()[1:])
        elif elsewhere:
            note = UNTIED_LAUNCH
        elif not judged:
            note = NO_LAUNCH_WINDOW.format(seconds=f"{self.launch_window_wait_s:g}")
        else:
            note = None
        if note:
            reply = {**reply, "content": [*reply.get("content", []), {"type": "text", "text": note}]}
        return reply

    async def _connection(self, target, *, member=None, owner_observation=False):
        async with self.connection_locks.setdefault(target.key, asyncio.Lock()):
            return await self._connect(target, member=member, owner_observation=owner_observation)

    async def _connect(self, target, *, member=None, owner_observation=False):
        """A computer's one connection to its driver, and its session label. The driver ends a session with the connection
        that used it, and with it the browser it opened, the tab it bound and the screenshot a gesture needs. A new
        connection takes a new label: the driver refuses one that has ended."""
        held = self.connections.get(target.key)
        if held is not None and held[0].alive:
            return held
        await self._disconnect(target.key)
        client = self.bridge(self.vm, target)
        await client.__aenter__()
        session = f"{self.session_prefix}-{next(self.labels)}"
        try:
            # The driver refuses an argument its schema does not name (`additionalProperties: false`), and a refused
            # set-up call fails every tool of the computer. cua-driver 0.37.0 `describe set_agent_cursor_enabled`:
            # `enabled` and `session` only; the cursor is the session's.
            for name, arguments in (("set_config", {"max_image_dimension": 1456}),
                                    ("set_agent_cursor_enabled", {"enabled": False})):
                if member is not None and target != self.vm.target(member):
                    raise VmError("computer_changed")
                if target.key in self.vm.held and not owner_observation:
                    raise VmError("owner_holds_control")
                reply = await call_driver_tool(client, name, {**arguments, "session": session},
                                               **({"owner_observation": True} if owner_observation else {}))
                if reply.get("isError"):
                    raise VmError("driver_configuration_failed")
        except BaseException:
            await client.__aexit__(None, None, None)
            self.vm.invalidate(target)
            raise
        self.connections[target.key] = client, session
        return self.connections[target.key]

    async def _disconnect(self, key):
        for remembered in (self.page_windows, self.page_tabs, self.page_refs):
            for binding in list(remembered):
                if binding[0] == key:
                    remembered.pop(binding, None)
        held = self.connections.pop(key, None)
        if held is not None:
            await held[0].__aexit__(None, None, None)

    async def close_task_browser(self, task_id, *, keep_page=False):
        if self.host_computer is not None:
            self.host_computer.finish_work(task_id=task_id)

    def close_turn_browser(self, turn_id, *, keep_page=False):
        if self.host_computer is not None:
            self.host_computer.finish_work(turn_id=turn_id)

    async def aclose(self):
        if self.suggestions is not None:
            await self.suggestions.aclose()
        if self.host_computer is not None:
            await self.host_computer.aclose()
        for task in list(self.refreshes.values()):
            task.cancel()
        await asyncio.gather(*list(self.refreshes.values()), return_exceptions=True)
        for key in list(self.connections):
            await self._disconnect(key)

    # --- sharing the screen ---------------------------------------------------------------------

    def _holder(self, target, owner):
        """The scope that has the screen, if it is another's, still at work, and has touched the screen lately."""
        previous = self.leases.get(target.key)
        if previous is None or previous == owner or not self.scope_busy(previous):
            return None
        return None if self.vm.clock() - self.lease_used.get(target.key, 0.0) >= self.lease_idle_s else previous

    async def _take_screen(self, target, owner):
        """Take the desktop's screen for `owner`: while another's turn at it goes on, wait a bounded time, with one
        line saying so. None once it is `owner`'s; else the result to give in place of the action (`_busy`). A screen
        that was another's since `owner` last looked at it is stale: `owner` must look again before it acts on it."""
        began = time.monotonic()
        said = False
        while (held := self._holder(target, owner)) is not None:
            if target.key in self.vm.held:
                return owner_waiting_result()
            waited = time.monotonic() - began
            if waited >= self.busy_wait_s:
                return self._busy(target, held, waited)
            if not said:
                said = True
                progress, language = _NOTE.get()
                if progress is not None:
                    progress(WAITING_FOR.get(language, WAITING_FOR["en"]).format(who=self._name_of(held)))
            await asyncio.sleep(min(self.busy_poll_s, self.busy_wait_s - waited))
        if target.key in self.vm.held:
            return owner_waiting_result()
        previous = self.leases.get(target.key)
        if previous != owner:
            if previous is not None and owner[0] != "async":  # a call outside any turn or task has no picture to go stale
                self.stale.add((target.key, owner))
            self.lease_since[target.key] = self.vm.clock()
        self.leases[target.key] = owner
        self.vm.lease_targets[target.key] = target
        self.lease_used[target.key] = self.vm.clock()
        return None

    def _busy(self, target, held, waited, *, note=None, held_by=None):
        """Not a tool failing: how things stand, so that the model can do other work or ask again later."""
        held = held or self.leases.get(target.key)
        name = held_by or ("someone" if held is None else self._name_of(held))
        since = self.lease_since.get(target.key)
        return PluginResult(True, "computer_busy", json.dumps({
            "status": "computer_busy", "held_by": name,
            "held_for_s": None if since is None else round(self.vm.clock() - since), "waited_s": round(waited),
            "note": note or f"{name} is using the computer. Nothing was done. Do other work that does not need it, or call again "
                    "later; this is not an error."}, ensure_ascii=False))

    def _name_of(self, scope):
        """What the member whose turn `scope` is is called."""
        member = scope[1] if scope[0] == "turn" else scope[2] if scope[0] == "task" and len(scope) > 2 else None
        if member is None and scope[0] == "task" and self.conn is not None:
            row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (scope[1],)).fetchone()
            member = None if row is None else row[0]
        if member is None:
            return "someone"
        return self.names(member) or ("Raphael" if member == 0 else f"#{member}")
