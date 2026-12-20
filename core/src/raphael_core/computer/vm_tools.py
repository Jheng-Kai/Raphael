# Adapted from milind-soni/OpenMausBot (Apache-2.0).

from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import base64
import contextlib
import hashlib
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
from ..agent.data_floor import DataFloor, WRITE_REFUSAL
from .. import work_area
from ..folders import choice, path_key
from .vm import GUEST, SHARED, VmError, engine_start_allowed
from .vm_bridge import CuaBridge, call_driver_tool
from .owner_files import KEPT_WORDS, MAC_PRIVATE, kept_place, place as owner_place
from .owner_transfer import REMOTE_FILE_MAX, hand_over, safe_name
from .vm_catalog import DRIVER_TOOLS, FRESH_READS, NATIVE_INPUT_TOOLS, NOTICES, PAGE_TOOLS, READS, SCREEN_READS, SHARED_ARGUMENTS, BROWSER_APPS, definition as driver_definition, offline_catalog, shared_argument_paths, shared_native_input, shared_parameters
from .takeover import TAKEOVER, TAKEOVER_REASON_REQUIRED, owner_waiting_result, takeover_detail
from .browser_tabs import BLANK, BROWSER_TABS, NEW_TAB, new_tab_of, rows as tab_rows, shown_tab
from . import seat_launch
from . import seat_view
from . import file_tools, shell_writes
from .write_floor import WriteFloor
from . import safety as step_safety
from . import checkpoints as checkpoint_store
from .file_tools import FILE_READS, FILE_TOOLS, FileReads
from .attachment_transfer import ATTACH, ATTACHMENT_TO_COMPUTER, place_attachment
from .owner_files import WRITES
from .vault_entries import KEYS_SCHEMA, missing_key_text
from . import vault_fill
from .vault_fill import SavedFieldRefused
from ..worker.computer_verification import meaningful_expectation

_SCOPE = ContextVar("computer_scope", default=None)
_TURN = ContextVar("computer_turn", default=(0, False, None))
_NOTE = ContextVar("computer_note", default=(None, "en"))
_REPAIRS = ContextVar("computer_repairs", default=None)
_NOTICE = ContextVar("computer_notice", default=None)
_WOKE = ContextVar("computer_woke", default=None)
_WAKE = ContextVar("computer_wake", default=None)
logger = logging.getLogger(__name__)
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

WAITING_FOR = with_ui_words({
    "zh-TW": "正在等 {who} 用完電腦",
    "ja": "{who} がコンピューターを使い終わるのを待っています",
    "en": "Waiting for {who} to finish with the computer",
})


ENGINE_STARTING = with_ui_words({
    "zh-TW": "正在啟動 Docker Desktop 來準備電腦，大約需要一分鐘",
    "ja": "コンピューター用に Docker Desktop を起動しています。1分ほどかかります",
    "en": "Starting Docker Desktop for the computer; this takes about a minute",
})

WOKE = {reason: with_ui_words(table) for reason, table in {
    "page": {"zh-TW": "{who}為了開網頁喚醒了電腦", "ja": "{who}がウェブページを開くためにコンピューターを起こしました",
             "en": "{who} woke the computer to open a web page"},
    "command": {"zh-TW": "{who}為了執行指令喚醒了電腦", "ja": "{who}がコマンドを実行するためにコンピューターを起こしました",
                "en": "{who} woke the computer to run a command"},
    "other": {"zh-TW": "{who}為了使用電腦而將它喚醒", "ja": "{who}が使うためにコンピューターを起こしました",
              "en": "{who} woke the computer to use it"},
}.items()}


def wake_reason(tool):
    return "page" if tool.startswith(PAGE_TOOLS) else "command" if tool == "vm_exec" else "other"


@contextmanager
def _waking(member, tool):
    token = _WAKE.set((member, tool))
    try:
        yield
    finally:
        _WAKE.reset(token)


TRANSIENT_START = ("docker_stopped", "unavailable", "start_failed", "health_timeout")
TRANSIENT_CONNECT = ("driver_configuration_failed",)

DISK_FILES_EN = ("The disk the computer's files are kept on ({p0}) is {p1}% full, with {p2} free. The computer's own folders "
                 "hold only {p3} of it, so cleaning them up would not help. Free some space on {p0} itself.")


def _size_words(kib):
    return f"{kib / 1048576:.1f} GiB" if kib >= 1048576 else f"{kib / 1024:.0f} MiB"


CHECKPOINT_WAIT_S = checkpoint_store.GUEST_SECONDS + 3
RUNS_TIMED = 256
RUN_SPANS = 20
SPAN_GAP_S = 1.0

COMPUTER_FAULT = "computer_fault"
COMPUTER_FAULT_NOTE = ("Raphael's own computer layer failed on this call ({kind}), not the computer or the page; whether "
                       "anything was done is unknown. Read the current window or page before the next action.")


def _noted(result, note):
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
    "absent": "Docker is absent. Retry this step now and continue on this PC with local__local_exec for commands, "
              "owner_files__read_file and the other owner file tools for files, and computer_chrome__browser_tabs "
              "and the other computer_chrome tools for browsing and saved entries. Keep the owner's approval rules. "
              "Suggest optional Docker isolation only for untrusted downloads or programs of unknown origin.",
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
    refusal = (data.get("structuredContent") or {}).get("refusal")
    return isinstance(refusal, dict) and refusal.get("code") == "browser_tab_not_found"


DIALOG_OPEN = ("The page shows this dialog and waits for it, so the request was not finished. Use browser_dialog with "
               "its dialog_id to accept or dismiss it.")
DIALOG_FIELDS = ("entry", "password text")


def page_refused(data):
    state = data.get("structuredContent")
    state = state if isinstance(state, dict) else {}
    return bool(data.get("isError")) or "refused" in (state.get("status"), state.get("effect"))


def page_dialog(state, window_id):
    from .host_browser import dialog_message
    rows = state.get("elements") if isinstance(state, dict) else None
    rows = [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []
    tops = [row for row in rows if row.get("depth") == 1]
    if len(tops) != 1 or tops[0].get("role") != "dialog":
        return None, None
    fields = [row.get("role") for row in rows if row.get("role") in DIALOG_FIELDS]
    buttons = sum(row.get("role") == "push button" for row in rows)
    kind = "prompt" if fields else "confirm" if buttons > 1 else "alert"
    title, message = str(tops[0].get("label") or ""), str(tops[0].get("description") or "")
    identity = hashlib.sha256(json.dumps([window_id, kind, title, message]).encode()).hexdigest()[:12]
    dialog = {"dialog_id": identity, "type": kind, "title": title[:200], **dialog_message(message)}
    return dialog, message if fields in ([], ["entry"]) and len(message) <= 200_000 else None


@contextmanager
def vm_scope(owner, *, turn_id=0, private=False, task=None, progress=None, notice=None, woke=None, language="en", see=None,
             look=None, window=None):
    token = _SCOPE.set(owner)
    reading = file_tools.WINDOW.set(window)
    seeing = file_tools.SEE.set(see)
    looking = step_safety.LOOK.set(look)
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
        file_tools.WINDOW.reset(reading)
        step_safety.LOOK.reset(looking)


COMPUTER_STATUS_KEY = tool_key("computer", "computer_status")
COMPUTER_STATUS = PluginTool(
    COMPUTER_STATUS_KEY, "computer", "computer_status",
    "Check Raphael Chrome and, when enabled, Docker installation and engine status without starting either.",
    {"type": "object", "properties": {}, "additionalProperties": False}, Tier.T0, pinned=True, whole=True,
)

VM_CONTRACT = ("Before sending/posting/paying or deleting outside the workspace, get exact owner approval "
               "(CLI: approve). Sandbox success grants none.")
SHARED_CONTRACT = (" Separate screens share /home/cua/workspace, clipboard and sign-ins."
                   " The shell has no screen here; open a window with launch_app.")
SHARED_NOTED = frozenset({"vm_exec", "launch_app", "clipboard_read", "clipboard_write"})
UNTIED_LAUNCH = ("A window opened during this launch that nothing ties to it, so it was left where it opened, on another screen. "
                 "A program that keeps one copy running opens a second launch's window in that copy: start it as a separate "
                 "copy (xfce4-terminal --disable-server), and open web pages with browser_open.")
NO_LAUNCH_WINDOW = "No window of this launch appeared within {seconds} s; call list_windows before launching it again."

RUN_STEPS = {"description": "Run 1–10 driver actions with normal approval/control checks, then observe a window/page. Stop on failure (1-based failed_step). Excludes shell, secrets, takeover and composites. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {
        "steps": {"type": "array", "minItems": 1, "maxItems": 10, "items": {"type": "object", "properties": {
            "name": {"type": "string", "enum": [name for name in DRIVER_TOOLS if name not in READS]},
            "arguments": {"type": "object"}}, "required": ["name", "arguments"], "additionalProperties": False}},
        "observation": {"type": "object", "properties": {"name": {"type": "string", "enum": ["get_window_state", "get_browser_state", "verify_state"]},
            "arguments": {"type": "object"}}, "required": ["name", "arguments"], "additionalProperties": False}},
        "required": ["steps", "observation"], "additionalProperties": False}}

EXEC = {"description": "This PC is the default. Suggest this optional sandbox only for untrusted downloads, unknown software or programs of unknown origin. Linux sh has no screen; use it for programs, never to fetch a page. Work/install in /home/cua/workspace; share in /home/cua/team. Unmounted files vanish on rebuild. For files use read_file, grep, glob, edit_file and write_file. timeout_seconds: 60 default, 1800 max. Background long builds/servers; read logs and .exit files with vm_exec. Peers can work. Serve via python3 -m http.server at http://localhost. Docker input, launches and shell need no per-action approval. Never act while the owner holds control. keys injects request_secret names as environment variables; output hides values. " + VM_CONTRACT,
        "parameters": {"type": "object", "properties": {"command": {"type": "string", "minLength": 1},
        "timeout_seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": 21600},
        "background": {"type": "boolean"},
        "keys": KEYS_SCHEMA}, "required": ["command"], "additionalProperties": False}}
COPY_FROM_OWNER = {"description": "Copy a file from this PC (absolute or ~ path) to /home/cua/team, up to 250 MB.",
                   "parameters": {"type": "object", "properties": {"path": {"type": "string", "minLength": 1, "maxLength": 4096}}, "required": ["path"], "additionalProperties": False}}
OWN_DATA_WORDS = "This is Raphael's database or a saved sign-in, which is never copied into a computer."
BROWSER_OPEN = {"description": "Open HTTP(S) for page refs without a screenshot. " + NEW_TAB + "From turn one bind isolated_named/main; reopen idle browsers. Read refs with get_browser_state. Reject optional cookies; an expressly requested consent step already has the owner's yes. Reply in chat; show the page only on request. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {"url": {"type": "string", "pattern": "^https?://", "maxLength": 8192},
        "query": {"type": "string"}, "scope_ref": {"type": "string"}, "new_tab": {"type": "boolean"}}, "required": ["url"], "additionalProperties": False}}
FILL_LOGIN = {"description": "Choose a vault_entries login by label/hint; ask_owner if two fit. Match the exact current HTTPS origin. Never submit or ask for private values in chat. Owner-only steps use request_takeover. Legacy request_secret(site) references work. " + VM_CONTRACT,
    "parameters": {"type": "object", "properties": {key: {"type": "string", "minLength": 1, "maxLength": 2048} for key in
        ("reference", "site", "target_id", "username_ref", "password_ref")},
        "required": ["reference", "site", "target_id", "username_ref", "password_ref"], "additionalProperties": False}}

ENTRY_CHOICES = {"description": "List authorized opaque IDs, kinds, labels and owner hints. Choose by hint; ask_owner if two fit. Never ask for private values in chat.",
    "parameters": {"type": "object", "properties": {}, "additionalProperties": False}}


def fill_definition(kind, fields):
    properties = {key: {"type": "string", "minLength": 1, "maxLength": 2048} for key in ("reference", "site", "target_id", "label")}
    properties["fields"] = {"type": "object", "properties": {key: {"type": "string", "minLength": 1} for key in fields},
                            "minProperties": 1, "additionalProperties": False}
    if kind == "card":
        properties["amount"] = {"type": "string", "maxLength": 120}
    guidance = ("Every use needs owner approval naming site/merchant, visible amount (empty if absent), and label. Never pay/submit; request_takeover lets the owner finish. " if kind == "card" else "Never submit or request private values in chat. ")
    return {"description": f"Fill {kind} fields. " + guidance + "Choose by vault_entries hint/label; ask_owner if two fit. fields maps names to refs, never values. Match exact HTTPS site and label. " + VM_CONTRACT,
            "parameters": {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}}


FILL_CONTACT = fill_definition("contact", ("name", "address", "phone", "email"))
FILL_CARD = fill_definition("card", ("name", "number", "expiry", "cvc"))


VAULT_TOOLS = {"fill_login": FILL_LOGIN, "vault_entries": ENTRY_CHOICES, "fill_contact": FILL_CONTACT, "fill_card": FILL_CARD}


CLOSED_TAB_ATTACH = re.compile(
    r"cannot attach to tab target [0-9A-F]{32}: CDP Target\.attachToTarget failed \(-32602\): No target with given id found")


def closed_private_tab(reply, tab_id):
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
    busy_wait_s = 60.0
    busy_poll_s = 0.5
    lease_idle_s = 60.0
    read_progress_s = 10.0
    browser_window_wait_s = 60.0
    browser_window_poll_s = 0.2
    browser_window_poll_max_s = 1.0
    browser_open_s = 300.0
    window_fit_wait_s = 10.0
    window_list_retry_s = 0.25
    launch_window_wait_s = 10.0
    start_attempts = 3
    start_retry_s = 3.0
    start_budget_s = 150.0
    connect_attempts = 3
    connect_retry_s = 2.0

    def __init__(self, delegate, vm, *, attachments, conn=None, bridge=CuaBridge):
        self.delegate, self.vm, self.attachments, self.bridge = delegate, vm, attachments, bridge
        self.names = lambda member_id: None
        self.lease_since, self.lease_used, self.stale = {}, {}, set()
        self.commands = {}
        self.detached_commands = {}
        self.audit = AuditLog(conn) if conn is not None else None
        self.conn = conn
        self.host_computer = None
        self.local_fallback = set()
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
        self.session_prefix = f"raphael-{secrets.token_hex(4)}"
        self.connection_locks, self.native_actions = {}, {}
        self.native_owners = {}
        self.vm.native_busy = lambda target: bool(self.native_actions.get(target.state_key) and self.native_actions[target.state_key].locked())
        self.vm.input_busy = lambda target: self.vm.active.get(target.key, 0) > self.commands.get(target.key, 0)
        self.logins = None
        self.private_pages = {}
        self.page_windows = {}
        self.tab_names = {}
        self.page_tabs = {}
        self.page_refs = {}
        self.payment_holds = vault_fill.PaymentHolds(conn)
        self.checkpointed, self.checkpoint_locks, self.changing, self.run_parts, self.worked = {}, {}, {}, {}, {}
        self.with_jobs, self.unrecorded_beside, self.saved_loaded = {}, {}, set()
        self.file_reads = FileReads()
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
            return True
        if target.physical in attempts:
            return False
        attempts.add(target.physical)
        return True

    def _engine_notice(self, target):
        progress, language = _NOTE.get()
        if progress:
            progress(ENGINE_STARTING.get(language, ENGINE_STARTING["en"]))

    def _wake_notice(self, target):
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
            return
        if not pressure:
            return
        if pressure.disk == "files" and not pressure.folders_matter:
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
            return PluginResult(False, "computer_asleep")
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
        if not self.catalogs.get(target.key):
            return PluginResult(False, "blocked")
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
        try:
            return (await self.vm.status(target, probe=False))["state"] == "running"
        except (VmError, OSError, TimeoutError):
            return False

    def __getattr__(self, name):
        return getattr(self.delegate, name)

    async def _missing_docker(self):
        return self.vm.enabled and self.vm.desktop is not None and not await self.vm.installed()

    async def prepare(self, member_id=0):
        if not self.vm.enabled:
            return
        target = self.vm.target(member_id)
        keys = self.catalogs.get(target.key, [])
        if not keys or self.routes[keys[0]] != target:
            self.listed.discard(target.key)
            self._catalog(target, offline_catalog())
        if await self._missing_docker():
            self.local_fallback.add(member_id)
            return
        self.local_fallback.discard(member_id)
        self._load_saved(target, member_id)

    def _load_saved(self, target, member):
        if not self.logins:
            return
        loaded = True
        try:
            if hasattr(self.logins, "preload"):
                self.logins.preload(member)
                loaded = member in self.logins.loaded
            for row in self.logins.references(None if target.container == "shared" else member):
                try:
                    self.logins.load(row["member_id"], row["origin"], row["reference"])
                except Exception as error:
                    loaded = loaded and isinstance(error, ValueError)
                    logger.warning("Login vault read failed: %s", type(error).__name__)
        except Exception as error:
            loaded = False
            logger.warning("Login registry read failed: %s", type(error).__name__)
        (self.saved_loaded.add if loaded else self.saved_loaded.discard)(member)

    def _catalog(self, target, definitions):
        definitions.update(vm_exec=EXEC, attach_file=ATTACH, copy_from_owner=COPY_FROM_OWNER, request_takeover=TAKEOVER,
                           **VAULT_TOOLS, browser_open=BROWSER_OPEN,
                           browser_tabs={**BROWSER_TABS, "description": BROWSER_TABS["description"] + " " + VM_CONTRACT}, run_steps=RUN_STEPS)
        definitions["attachment_to_computer"] = ATTACHMENT_TO_COMPUTER
        definitions.update(file_tools.DEFINITIONS)
        from .datasets import DEFINITION
        definitions["dataset"] = DEFINITION
        keys = []
        for name, definition in definitions.items():
            key = tool_key(f"computer-{target.key}", name)
            description = "Isolated Docker computer. " + definition["description"]
            if name in DRIVER_TOOLS:
                description += " " + VM_CONTRACT
            parameters = definition["parameters"]
            if target.container:
                parameters = shared_parameters(name, parameters)
                if name in SHARED_NOTED:
                    description += SHARED_CONTRACT
                    if self.host_computer is not None:
                        description += f" Start your own files in {self.vm.guest_workspace(target)}; team files are in /home/cua/team."
                if name == "browser_open":
                    from copy import deepcopy
                    parameters = deepcopy(parameters)
                    parameters["properties"]["url"]["pattern"] = "^(https?://|about:blank(?:#.*)?$)"
            self.tools[key] = PluginTool(key, "computer", name, description, parameters, Tier.T3 if name == "fill_card" else Tier.T0, pinned=True,
                                         deferred=name != "vm_exec", whole=True)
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
        offered = [*self.delegate.offered(), COMPUTER_STATUS]
        if self.host_computer is not None:
            offered.extend(self.host_computer.offered(member_id))
        if self.vm.enabled:
            target = self.vm.target(member_id)
            offered.extend(self.tools[key] for key in self.catalogs.get(target.key, []) if self.routes[key] == target)
        return offered

    def active_transport(self, member, conversation):
        return "host" if member in self.local_fallback else self.computer_mode(member)

    def computer_mode(self, member):
        if member == 0:
            if self.vm.settings is not None:
                return self.vm.settings.get("raphael_computer_mode")
            if self.conn is not None:
                from ..brain.settings import SettingsStore
                return SettingsStore(self.conn).get("raphael_computer_mode")
            return "host"
        row = self.conn.execute("SELECT computer_mode FROM members WHERE id=?", (member,)).fetchone() if self.conn else None
        return row[0] if row else "host"

    @property
    def sandbox_guidance(self):
        if not self.vm.enabled:
            return ""
        return ("\nThe isolated Docker computer is optional. Suggest it only for untrusted downloads, unknown software "
                "or programs of unknown origin. Discover its tools with find_tools.")

    def library_path(self, member):
        return None

    def record_computer_use(self, member, transport):
        if self.conn is not None and self.computer_mode(member) != transport:
            with self.conn:
                self.set_computer_mode(member, transport)

    def set_computer_mode(self, member, mode):
        if member == 0:
            self.conn.execute("INSERT INTO settings (key,value) VALUES ('raphael_computer_mode', ?) "
                              "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(mode),))
        else:
            self.conn.execute("UPDATE members SET computer_mode=? WHERE id=?", (mode, member))

    async def computer_status(self, arguments):
        from .host_browser import chrome_executable
        if arguments:
            return PluginResult(False, "bad_arguments")
        status = {"this_pc": {"available": chrome_executable() is not None}}
        if self.vm.enabled:
            installed = await self.vm.installed()
            try:
                running = installed and await self.vm.available()
            except (VmError, OSError, TimeoutError):
                running = False
            status["docker"] = {"enabled": True, "installed": installed, "running": running}
        return PluginResult(True, text=json.dumps(status))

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
        return self.host_computer is not None or self.vm.enabled and bool(self.catalogs.get(self.vm.target(member_id).key))

    def page_tool(self, server_id, name):
        return self.delegate.page_tool(server_id, name)

    def is_computer_tool(self, key):
        return key in self.tools

    def tier_of(self, key):
        if key == COMPUTER_STATUS_KEY:
            return COMPUTER_STATUS.tier
        if self.host_computer and key in self.host_computer.routes:
            _, tool = self.host_computer.routes[key]
            return tool.tier
        if key in self.tools:
            shared = self.vm.mode == "shared"
            matches = (self.routes[key].container == "shared") == shared
            return self.tools[key].tier if self.vm.enabled and matches and self.routes[key].remote == self.vm.remote and key in self.catalogs.get(self.routes[key].key, []) else None
        return self.delegate.tier_of(key)

    def tier_for_call(self, key, arguments):
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.tier_for_call(key, arguments) if self.tier_of(key) is not None else None
        if self.is_computer_tool(key):
            if self.tools[key].name == "vm_exec" and self.vm.settings and self.vm.settings.get("action_mode") in ("ask", "direct"):
                member = self.call_member()
                changes = []
                self.guest_refusal("vm_exec", arguments, member, self.vm.mounted_target(self.vm.target(member)), changes)
                if changes and self.tier_of(key) is not None:
                    return Tier.T3 if work_area.OUTSIDE in changes else Tier.T2
            reach = self.call_reach(key, arguments)
            if reach == work_area.OUTSIDE:
                return Tier.T3
            if reach == work_area.PROJECT:
                return Tier.T0
        return self.tier_of(key) if key == COMPUTER_STATUS_KEY or self.is_computer_tool(key) else self.delegate.tier_for_call(key, arguments)

    def firm_for_call(self, key, arguments):
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.firm_for_call(key, arguments)
        return self.call_reach(key, arguments) == work_area.OUTSIDE

    def refused_for_call(self, key, arguments):
        if self.host_computer and key in self.host_computer.routes:
            return self.host_computer.refused_for_call(key, arguments)
        if self.is_computer_tool(key):
            if not isinstance(arguments, dict):
                return None
            member = self.call_member()
            target = self.vm.mounted_target(self.vm.target(member))
            return self.guest_refusal(self.tools[key].name, arguments, member, target)
        refuse = getattr(self.delegate, "refused_for_call", None)
        return refuse(key, arguments) if callable(refuse) else None

    def call_reach(self, key, arguments):
        tool = self.tools.get(key)
        if tool is None or not isinstance(arguments, dict):
            return None
        member = self.call_member()
        try:
            return self.guest_reach(tool.name, arguments, member, self.vm.mounted_target(self.vm.target(member)))
        except (VmError, OSError, ValueError):
            return None

    @staticmethod
    def call_member():
        scope = _SCOPE.get()
        if scope and scope[0] == "turn":
            return scope[1]
        from .local_tools import _CONTEXT
        return _CONTEXT.get()[5]

    def guest_area(self, target, member, where=None):
        reaching = [GUEST, SHARED, *(guest for guest, _ in target.projects)]
        chosen = choice(self.vm.settings, member) if self.vm.settings is not None else None
        allowed = [self.vm.guest_work_folder(target, member)] if chosen else [self.vm.guest_workspace(target), SHARED]
        if (where is not None and not any(_under(where, folder) for folder in allowed)
                and self.guest_reach_of(target, member, where) is None and any(_under(where, root) for root in reaching)):
            allowed.append(where)
        return reaching, allowed

    @staticmethod
    def project_mount(target, where):
        for guest, source in target.projects:
            if where == guest or where.startswith(guest + "/"):
                return guest, source, where[len(guest) + 1:]
        return None

    @classmethod
    def pc_mount(cls, target, where):
        if (found := cls.project_mount(target, where)) is not None:
            return found[1], found[2]
        if target.remote:
            return None
        for guest, folder in ((GUEST, target.workspace), (SHARED, target.shared)):
            if folder is not None and (where == guest or where.startswith(guest + "/")):
                return folder, where[len(guest) + 1:]
        return None

    def guest_paths_of(self, target, folder):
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
                continue
            def outside(relative):
                return relative == ".." or relative.startswith(".." + os.sep) or os.path.isabs(relative)
            if not outside(below):
                paths.append(guest if below == "." else guest + "/" + below.replace(os.sep, "/"))
            elif not outside(above):
                paths.append(guest)
        return paths

    def guest_unchosen(self, target, member):
        if self.vm.full_permission():
            return [], []
        refused = []
        for folder in work_area.unchosen(self.vm.settings, member):
            try:
                real = work_area.resolved(folder)
            except work_area.PathRefused:
                continue
            if work_area.reach(self.vm.settings, member, real, self.vm.local_folders) != work_area.PROJECT:
                continue
            refused += self.guest_paths_of(target, folder)
        inside = list(self.guest_area(target, member)[1]) if target.remote else []
        for folder in work_area.area(self.vm.settings, member, self.vm.local_folders):
            inside += self.guest_paths_of(target, folder)
        return list(dict.fromkeys(refused)), list(dict.fromkeys(inside))

    def guest_reach_of(self, target, member, where):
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
        raw = arguments.get("destination_root" if name == "browser_download" else "path")
        if name not in (*GUEST_WRITES, "browser_download") or not isinstance(raw, str) or not raw.strip() or "\x00" in raw:
            return None
        path = raw.strip()
        if name != "browser_download" and (self.host_computer is not None and target.container or target.projects):
            path = self.member_file_path(target, path, member)
        return file_tools.guest_path(path)

    def guest_reach(self, name, arguments, member, target):
        where = self.guest_where(name, arguments, member, target)
        return None if where is None else self.guest_reach_of(target, member, where)

    def pc_edit(self, key, arguments):
        if self.host_computer and key in self.host_computer.routes:
            member, tool = self.host_computer.routes[key]
            if tool.name in WRITES:
                return str(self.host_computer.path(member, arguments.get("path", "")))
            return None
        tool = self.tools.get(key)
        if tool is None or tool.name not in (*GUEST_WRITES, "browser_download"):
            return None
        member = self.call_member()
        target = self.vm.mounted_target(self.vm.target(member))
        where = self.guest_where(tool.name, arguments, member, target)
        if where and (mount := self.pc_mount(target, where)):
            return os.path.join(str(mount[0]), *mount[1].split("/"))
        return None

    def guest_command_folders(self, target, member):
        member_workspace = self.host_computer is not None and target.container == "shared"
        work = self.vm.guest_work_folder(target, member) if target.projects else None
        return member_workspace, work if work and work != self.vm.guest_workspace(target) else None

    def guest_refusal(self, name, arguments, member, target, changes=None):
        if name not in (*GUEST_WRITES, "browser_download", "vm_exec"):
            return None
        host = WriteFloor(Path.home())

        def mounted(path, delete, recursive):
            if found := self.pc_mount(target, path):
                folder, relative = found
                destination = os.path.join(folder, relative)
                if self.project_mount(target, path) and DataFloor(self.conn).protected(destination):
                    return WRITE_REFUSAL
                if name == "vm_exec" and self.vm.settings:
                    reach = self.guest_reach_of(target, member, path)
                    if changes is not None:
                        changes.append(reach)
                    if reach == work_area.PROJECT and not self.vm.full_permission():
                        return work_area.UNCHOSEN_WORDS
                return host.refusal(destination, delete=delete, recursive=recursive)
            return None

        floor = WriteFloor("/home/cua", mount=mounted)
        if name == "vm_exec":
            command = arguments.get("command")
            if isinstance(command, str):
                member_workspace, work = self.guest_command_folders(target, member)
                start = work or (self.vm.guest_workspace(target) if member_workspace else GUEST)
                return shell_writes.refusal(command, start, floor, windows=False)
            return None
        where = self.guest_where(name, arguments, member, target)
        if where is None:
            return None
        if words := floor.refusal(where):
            return words
        if not self.vm.full_permission() and self.guest_reach_of(target, member, where) == work_area.PROJECT:
            return work_area.UNCHOSEN_WORDS
        return None

    def guest_outside(self, name, arguments, member, target):
        return self.guest_reach(name, arguments, member, target) == "outside"

    def kind_of(self, server, name, **live):
        if server == "computer":
            return "read" if name in READS or name in FILE_READS or name in ("attach_file", "vault_entries", "computer_status") else "write"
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
        elif key != COMPUTER_STATUS_KEY:
            self.delegate.record_unrun(key, outcome=outcome, task_id=task_id)

    def private_task_origin(self, task_id):
        return self.conn.execute("SELECT w.member_id, a.conversation_id, w.turn_id FROM worker_tasks w "
                                 "JOIN agent_turns a ON a.id=w.turn_id WHERE w.id=? AND w.scope='private' "
                                 "AND w.room_id IS NULL AND a.scope='private'", (task_id,)).fetchone()

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        host_key = self.host_computer is not None and key in self.host_computer.routes
        if not host_key and key != COMPUTER_STATUS_KEY and not self.is_computer_tool(key):
            if hasattr(self.logins, "prepare_credential_redaction"):
                self.logins.prepare_credential_redaction()
            result = await self.delegate.call(key, arguments, approver=approver, task_id=task_id, pool=pool)
            if self.logins:
                result.text = self.logins.redact_credentials(result.text)
                result.mcp_result = self.logins.redact_credentials(result.mcp_result)
                result.page = self.logins.redact_credentials(result.page)
                result.blocks = self.logins.redact_credentials(result.blocks)
            return result
        scope = _SCOPE.get()
        member = scope[1] if scope and scope[0] == "turn" else 0
        if task_id and self.conn is not None:
            row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (task_id,)).fetchone()
            if row:
                member = row[0]
        if key == COMPUTER_STATUS_KEY:
            return await self.computer_status(arguments) if approver != "none" else PluginResult(False, "blocked")
        turn_id, private, _ = _TURN.get()
        conversation_id = scope[2] if scope and scope[0] == "turn" else None
        if task_id and self.conn is not None:
            origin = self.private_task_origin(task_id)
            if origin is not None:
                turn_id, conversation_id, private = origin["turn_id"], origin["conversation_id"], True
        if host_key:
            result = await self.host_computer.call(
                key, arguments, member=member, scope=scope, turn_id=turn_id, conversation_id=conversation_id, private=private,
                approver=approver, language=_NOTE.get()[1], announce=None, logins=self.logins, payment_holds=self.payment_holds)
            if self.logins and self.logins.values.get(member):
                result.text = self.logins.redact(member, result.text)
                if result.kind:
                    result.kind = self.logins.redact(member, result.kind)
            if result.ok and member not in self.local_fallback:
                if self.computer_mode(member) == "docker" and await self._missing_docker():
                    self.local_fallback.add(member)
                else:
                    self.record_computer_use(member, "host")
            if self.audit:
                _, tool = self.host_computer.routes[key]
                self.audit.add(server="computer", tool=tool.name, tier=tool.tier.name, approver=approver,
                               outcome="ok" if result.ok and result.kind not in NOTICES else "blocked", task_id=task_id)
            return result
        if self.tier_of(key) is not None and approver != "none":
            if await self._missing_docker():
                self.local_fallback.add(member)
                return PluginResult(False, "docker_missing", ENGINE_FAILURES["absent"])
            if self.routes[key] == self.vm.target(member):
                if self.routes[key].container and not self.routes[key].screen:
                    try:
                        self._catalog(await self.vm.seat(member), offline_catalog())
                    except VmError as error:
                        if str(error) in ("absent", "docker_missing"):
                            self.local_fallback.add(member)
                            return PluginResult(False, str(error), ENGINE_FAILURES["absent"])
                        if str(error) == "seats_full":
                            return self._busy(self.routes[key], None, 0, note="every screen of the computer is in use")
                        return PluginResult(False, str(error), "The Docker computer could not reserve a screen.")
        picture_target = self.routes.get(key, self.vm.target(member))
        if member not in self.saved_loaded:
            self._load_saved(picture_target, member)
        private_before = picture_target.key in self.payment_holds or any(
            page[0] == picture_target.key for page in self.private_pages)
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
        private_members = self._private_members(picture_target, member)
        if (withheld := self._redactor(picture_target, member)) is not None:
            result.text = withheld(result.text)
            if result.kind:
                result.kind = withheld(result.kind)
        screen_picture = bool(result.blocks) and not (key in self.tools and self.tools[key].name in FILE_TOOLS)
        if (reading and result.ok and result.kind not in NOTICES) or screen_picture:
            if picture_target != self.vm.target(member):
                return PluginResult(False, "computer_changed")
            private_after = await self._private_picture(picture_target, arguments)
            if picture_target != self.vm.target(member):
                return PluginResult(False, "computer_changed")
            if private_before or private_after:
                tree = getattr(self, "private_tree", {}).get(picture_target.key, {})
                if not tree:
                    try:
                        tree = json.loads(result.text.rsplit("\n", 1)[-1])
                    except ValueError:
                        tree = {}
                self._remember_page_refs(picture_target, tree)
                result.text = json.dumps(self._without_values(tree), ensure_ascii=False) + "\nPrivate fields are hidden until the filled tab is closed or a complete read shows another site. Use page references or request_takeover; no screenshot was returned."
                if self.logins:
                    for identifier in private_members:
                        result.text = self.logins.redact(identifier, result.text)
                result.blocks = []
        if result.ok:
            self.local_fallback.discard(member)
            self.record_computer_use(member, "docker")
        elif result.kind in ("absent", "docker_missing"):
            self.local_fallback.add(member)
            result.text = ENGINE_FAILURES["absent"]
        return result

    def _private_members(self, target, member):
        return list(self.logins.values) if self.logins and target.container == "shared" else [member]

    def _redactor(self, target, member):
        if not self.logins or not any(self.logins.values.get(identifier) for identifier in self._private_members(target, member)):
            return None

        def withheld(text):
            for identifier in self._private_members(target, member):
                text = self.logins.redact(identifier, text)
            return text

        return withheld

    def _file_run(self, target, member, owner, turn):
        return (target.key, member, owner[:2] if owner and owner[0] == "task" else turn[0] or owner)

    def _run_name(self, target, turn, owner):
        name = (f"task-{owner[1]}" if owner and owner[0] == "task" else f"turn-{turn}" if turn
                else "call-" + "-".join(str(part if isinstance(part, (str, int)) else id(part)) for part in owner or ()))
        part = self.run_parts.get((target.state_key, name), 1)
        return name if part == 1 else f"{name}.{part}"

    def _next_part(self, target, turn, owner):
        name = self._run_name(target, turn, owner).partition(".")[0]
        self.run_parts[target.state_key, name] = self.run_parts.get((target.state_key, name), 1) + 1
        return self._run_name(target, turn, owner)

    def _used(self, target, run, since):
        times, spans = self.worked.setdefault(target.state_key, {}), []
        for start, end in sorted([*times.pop(run, ()), (since, time.time())]):
            if spans and start - spans[-1][1] <= SPAN_GAP_S:
                start, end = spans[-1][0], max(end, spans.pop()[1])
            spans.append((start, end))
        while len(spans) > RUN_SPANS:
            at = min(range(1, len(spans)), key=lambda index: spans[index][0] - spans[index - 1][1])
            spans[at - 1:at + 1] = [(spans[at - 1][0], spans[at][1])]
        times[run] = spans
        while len(times) > RUNS_TIMED:
            del times[next(iter(times))]

    def _run_facts(self, target):
        now, times = time.time(), self.worked.get(target.state_key, {})
        named = {name: sorted(runs.get(target.state_key, ())) for name, runs in (("jobs", self.with_jobs), ("mixed", self.unrecorded_beside))}
        return {**({"ago": {run: [[round(max(0.0, now - at), 3) for at in span] for span in spans] for run, spans in times.items()}} if times else {}),
                **{name: runs for name, runs in named.items() if runs}}

    async def _checkpoint(self, target, member, turn, owner, command, *, keep=None):
        if command is not None and plain_read(command):
            return None
        task = owner and owner[0] == "task"
        ticket = (target.key, member, owner[:2] if task else turn or owner)
        async with self.checkpoint_locks.setdefault(target.state_key, asyncio.Lock()):
            run, changing = self._run_name(target, turn, owner), self.changing.get(target.state_key, {})
            if ticket in self.checkpointed:
                if run in changing and keep is None:
                    return run
                if run not in changing or self.checkpointed[ticket]:
                    run = self._next_part(target, turn, owner)
            began = time.monotonic()
            working = {name: scope for name, scope in changing.items() if name != run and scope != owner and self.scope_busy(scope)}
            known = {**({"others": list(working)} if working else {}), **self._run_facts(target), **({"keep": keep} if keep else {})}
            self.checkpointed[ticket] = False
            failed = None
            try:
                async with asyncio.timeout(CHECKPOINT_WAIT_S):
                    while isinstance(made := await self.vm.checkpoint(target, "begin", member=member, turn=turn, run=run, **known),
                                     dict) and "exists" in made:
                        run = self._next_part(target, turn, owner)
                self.checkpointed[ticket] = True
            except Exception as error:
                failed = str(error) if isinstance(error, VmError) else type(error).__name__
                logger.warning("File checkpoint skipped: %s after %.1f s (%s)", failed, time.monotonic() - began,
                               "a command" if command is not None else "a file tool")
                self.unrecorded_beside.setdefault(target.state_key, set()).update(working)
            self.changing[target.state_key] = {**working, run: owner}
            if failed and keep is not None:
                raise VmError("checkpoint_unavailable")
            return run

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
            if isinstance(snapshot, dict):
                complete = snapshot.get("complete") is True and snapshot.get("continuation") is None
            else:
                complete = page.get("truncated") is False and not page.get("has_more")
            if (isinstance(nodes, list) and complete and current not in protected["origins"]
                    and not self._has_private_refs(nodes, protected["refs"])):
                self.private_pages.pop(key, None)

    def _remember_page_refs(self, target, page):
        tab_id = page.get("tab_id") or next((tab.get("tab_id") for tab in page.get("tabs", []) if tab.get("active") is True), None)
        if page.get("target_id") and tab_id and ("refs" in page or "snapshot" in page):
            self.page_refs[target.key, page["target_id"], tab_id] = vault_fill.meanings(page.get("refs", []))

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
        result, owner, changing, since = PluginResult(False, "blocked"), None, None, 0.0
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
            if words := self.guest_refusal(tool.name, arguments, member, target):
                return PluginResult(False, "forbidden", words)
            outside_write = reach == work_area.OUTSIDE
            if outside_write and approver != "user":
                return PluginResult(False, "approval_required", OUTSIDE_GUEST)
            if tool.name == "vault_entries":
                return vault_fill.choices(self.logins)
            if target.key in self.payment_holds and tool.name not in READS | FILE_READS | {"request_takeover"}:
                return PluginResult(False, "owner_payment_required", vault_fill.PAYMENT)
            names = arguments.get("keys") if tool.name == "vm_exec" else None
            if names:
                missing = [name for name in dict.fromkeys(names)
                           if not hasattr(self.logins, "key_entry") or self.logins.key_entry(name) is None]
                if missing:
                    result = PluginResult(False, "key_not_saved", missing_key_text(missing))
                    return result
            turn = _TURN.get()
            owner = _SCOPE.get() or ("async", asyncio.current_task())
            if task_id and self.conn is not None:
                origin = self.private_task_origin(task_id)
                if origin:
                    owner = ("task", task_id, origin["member_id"], origin["conversation_id"])
                    turn = (origin["turn_id"], True, None)
            screen = tool.name not in ("vm_exec", "attach_file", "copy_from_owner", "attachment_to_computer", *FILE_TOOLS)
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
                if self.vm.input_busy(target) or self.vm.native_busy(target):
                    return self._busy(target, None, 0.0)
                data = await self.vm.work.request(work, arguments["reason"], detail)
                if arguments["reason"] == "payment" and target.key in self.payment_holds:
                    self.payment_holds.discard(target.key)
                result = PluginResult(True, text=json.dumps(data))
                return result
            if work:
                work.tool = tool.name
            if screen and (target.key, owner) in self.stale and tool.name not in READS:
                result = PluginResult(True, "screen_changed", json.dumps({
                    "status": "screen_changed",
                    "note": "The computer has changed since your last read, so the screen is no longer what you last saw. "
                            "Nothing was done. Read the intended get_window_state or get_browser_state, then do this again if it is still needed."}))
                return result
            lock = self.actions.setdefault(target.key, asyncio.Lock()) if screen else None
            if lock is not None:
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
            command = tool.name in ("vm_exec", "copy_from_owner", "attachment_to_computer") or tool.name in FILE_TOOLS
            if command:
                self.commands[target.key] = self.commands.get(target.key, 0) + 1
            try:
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
                if target.key in self.vm.held:
                    raise VmError("owner_holds_control")
                if tool.name == "vm_exec":
                    background = arguments.get("background", False)
                    wait = arguments.get("timeout_seconds", 3600 if background else 60)
                    changing, since = await self._checkpoint(target, member, turn[0], owner, arguments["command"]), time.time()
                    if target != self.vm.target(member):
                        return PluginResult(False, "computer_changed")
                    if target.key in self.vm.held:
                        raise VmError("owner_holds_control")
                    carried = {"redact": withheld} if (withheld := self._redactor(target, member)) else {}
                    if names:
                        keys, missing = self.logins.key_values(member, names) if self.logins and hasattr(self.logins, "key_values") else ({}, names)
                        if missing:
                            result = PluginResult(False, "key_not_saved", missing_key_text(missing))
                            return result
                        carried["keys"] = keys
                    member_workspace, work_folder = self.guest_command_folders(target, member)
                    if member_workspace:
                        carried["member_workspace"] = True
                    if work_folder:
                        carried["work_folder"] = work_folder
                    if background:
                        if changing:
                            self.with_jobs.setdefault(target.state_key, set()).add(changing)
                            carried["run"] = changing
                        data = await self.vm.execute(target, arguments["command"], wait, background=True, **carried)
                        folder = self.vm.member_workspace(target) if member_workspace else target.workspace
                        receipt = None if target.remote else folder / ".raphael-jobs" / f"{data['job']}.exit"
                        self.detached_commands.setdefault(target.key, []).append((time.monotonic() + wait + 5, receipt))
                    else:
                        data = await self.vm.execute(target, arguments["command"], wait, **carried)
                    result = PluginResult(True, None, json.dumps(data), data.get("truncated", False))
                elif tool.name in FILE_TOOLS:
                    async def checkpoint(keep=None):
                        nonlocal changing, since
                        changing, since = await self._checkpoint(target, member, turn[0], owner, None, keep=keep), time.time()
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
                            apart = {"apart": [SHARED]} if target.shared and target.container != "shared" else {}
                            by = {"by": changing} if action == "restore" else {}
                            result = await self.vm.checkpoint(target, action, **metadata, **by, **self._run_facts(target), **apart)
                            if by and isinstance(result, dict) and result.get("restored"):
                                self.changing.get(target.state_key, {}).pop(changing, None)
                            if target != self.vm.target(member):
                                raise VmError("computer_changed")
                            if target.key in self.vm.held:
                                raise VmError("owner_holds_control")
                            return result
                    if ((self.host_computer is not None and target.container or target.projects)
                            and tool.name != "file_history"):
                        arguments = {**arguments, "path": self.member_file_path(target, arguments.get("path", "."), member)}
                    def guard():
                        now = self.guest_reach(tool.name, arguments, member, target)
                        if words := self.guest_refusal(tool.name, arguments, member, target):
                            return ("forbidden", words), None, None, None
                        if now == work_area.OUTSIDE and approver != "user":
                            return ("approval_required", OUTSIDE_GUEST), None, None, None
                        held = (self.guest_area(target, member, self.guest_where(tool.name, arguments, member, target))[1]
                                if now != work_area.OUTSIDE and not self.vm.full_permission() else None)
                        return (None, held, *self.guest_unchosen(target, member))
                    result = await file_tools.call(self.vm, target, tool.name, arguments, self.file_reads,
                                                   self._file_run(target, member, owner, turn), checkpoint,
                                                   history if tool.name == "file_history" else None,
                                                   guard=guard if tool.name in GUEST_WRITES else None,
                                                   redact=self._redactor(target, member))
                elif tool.name == "attach_file":
                    path = arguments["path"]
                    if self.host_computer is not None and target.container or target.projects:
                        path = self.member_file_path(target, path, member)
                    data = await self.vm.read_file(target, path, limit=MAX_FILE_BYTES)
                    name = PurePosixPath(arguments["path"]).name
                    origin = None if target.remote else {
                        "member": member, "path": path if path.startswith("/") else self.member_file_path(target, path, member)}
                    attachment = await self.attachments.save_async(
                        Attachment(name, mimetypes.guess_type(name)[0] or "application/octet-stream", data, origin=origin))
                    result = PluginResult(True, text=json.dumps({"attachment": attachment.metadata()}))
                elif tool.name == "copy_from_owner":
                    result = await self._copy_from_owner(target, arguments["path"])
                elif tool.name == "attachment_to_computer":
                    def reach(folder):
                        return self.guest_reach_of(target, member, str(folder) if target.remote else f"{SHARED}/attachments")
                    result = await place_attachment(self.attachments, arguments, target.shared, vm=self.vm, target=target,
                                                    reach=reach, guest_rules=lambda: self.guest_unchosen(target, member))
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
                            with engine_start_allowed():
                                await repair_connection(self.vm, target)
                        await self._settling(target, member, TRANSIENT_START, self.start_attempts, self.start_retry_s, repair)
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
                    foreground = {"delivery_mode": "foreground"} if "delivery_mode" in self.schemas[key].get("properties", {}) else {}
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
                        elif tool.name == "browser_dialog":
                            answers = target.container and arguments["action"] != "inspect"
                            async with self._native_lock(target) if answers else contextlib.nullcontext():
                                data = await self._dialog(target, client, session, arguments, approver)
                        else:
                            data = await self._driver_call(target, client, tool.name, sent, own=True)
                            if tool.name.startswith(PAGE_TOOLS) and page_refused(data):
                                _, dialog, _ = await self._dialog_window(target, client, session)
                                if dialog:
                                    data = self._dialog_reply(arguments, status="dialog_open", dialog=dialog, note=DIALOG_OPEN)
                    except (VmError, ConnectionError, TimeoutError) as error:
                        if isinstance(error, VmError) and str(error) in ("computer_busy", "owner_holds_control", "computer_changed"):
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
            self.vm.invalidate(target)
            logger.warning("Computer tool %s failed in the core: %s at %s", tool.name, type(error).__name__, _raised_at(error))
            result = PluginResult(False, COMPUTER_FAULT, COMPUTER_FAULT_NOTE.format(kind=type(error).__name__))
            return result
        finally:
            if changing:
                self._used(target, changing, since)
            if self.logins and result.kind:
                for identifier in self.logins.values:
                    result.kind = self.logins.redact(identifier, result.kind)
            self._audit(key, "blocked" if result.kind in NOTICES else "ok" if result.ok else result.kind or "error", approver, task_id)

    async def _settling(self, target, member, kinds, attempts, delay, work):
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
        try:
            if kept_place(path):
                return PluginResult(False, "kept", KEPT_WORDS)
            source = owner_place(path)
        except VmError:
            return PluginResult(False, "bad_path", "This path is not valid.")
        if DataFloor(self.conn).secret(source):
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
        async def start():
            with engine_start_allowed(), _waking(member, tool):
                return await self.vm.start(target)
        return await self._settling(target, member, TRANSIENT_START, self.start_attempts, self.start_retry_s, start)

    async def _configured(self, target, member):
        return await self._settling(target, member, TRANSIENT_CONNECT, self.connect_attempts, self.connect_retry_s,
                                    lambda: self._connection(target, member=member))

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
                data = {"failed_step": index, "completed_steps": completed, "observation_failed": index > len(arguments["steps"]),
                        "error": result.kind or "step_failed"}
                if result.kind == "approval_required":
                    data["note"] = "Call this step by itself for owner approval."
                if result.kind in ("approval_required", "forbidden") and result.text:
                    data["reason"] = result.text
                return PluginResult(False, data["error"], json.dumps(data))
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
            await asyncio.sleep(min(pause, max(0, until - time.monotonic())))
            pause = min(pause * 1.5, self.browser_window_poll_max_s)
        window = matches[0]
        if window.get("is_on_screen") is False:
            await self.vm.restore_window(target, window["window_id"])
        if new_tab:
            await self.vm.browser_tabs(target, "new", window["window_id"], BLANK)
        return window

    async def _tab_listing(self, target, window):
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
            listing = None if shown_tab(tabs) else await self._tab_listing(target, window)
            selected = shown_tab(tabs, listing)
            if selected is None and listing is not None:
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
        fields = list(fields)
        candidates = [(key[2], meanings) for key, meanings in self.page_refs.items()
                      if key[:2] == (target.key, identifier) and all(ref in meanings for ref, _ in fields)]
        if len(candidates) != 1:
            raise ValueError()
        tab_id, meanings = candidates[0]
        if not tab_id:
            raise ValueError()
        schema = self.schemas.get(tool_key(f"computer-{target.key}", "browser_type"))
        if not schema:
            raise ValueError()
        connection = None

        async def read():
            nonlocal connection
            if connection is None:
                connection = await self._connection(target, member=member)
                owner = self.leases.get(target.key)
                if owner is not None:
                    self.stale.add((target.key, owner))
                self.page_refs.pop((target.key, identifier, tab_id), None)
            client, session = connection
            state = await self._driver_call(target, client, "get_browser_state", {
                "target_id": identifier, "tab_id": tab_id, "session": session,
                "include_screenshot": False, "snapshot_format": "semantic_v2"}, remember=False)
            page = state.get("structuredContent") or {}
            actual_tab, url = self._page_tab(page)
            if (state.get("isError") or page.get("effect") == "refused" or page.get("target_id") != identifier
                    or actual_tab != tab_id or target != self.vm.target(member) or target.key in self.vm.held):
                raise ValueError()
            return json.dumps(state, ensure_ascii=False), url, vault_fill.meanings(page.get("refs", []))

        async def deliver(ref, meaning, text, url, check):
            client, session = connection
            call = {"target_id": identifier, "tab_id": tab_id, "ref": ref, "text": text, "replace": True}
            if "delivery_mode" in schema.get("properties", {}):
                call["delivery_mode"] = "foreground"
            if not Draft202012Validator(schema).is_valid(call):
                raise ValueError()
            check()
            if private:
                self._protect_page(target, identifier, url, (ref,), tab_id=tab_id, fields=(meaning,))
            reply = await self._driver_call(target, client, "browser_type", {**call, "session": session}, remember=False)
            result = reply.get("structuredContent") or {}
            count = (result.get("delivery") or {}).get("delivered_count")
            if reply.get("isError") or result.get("effect") == "refused" or type(count) is not int or count != len(text):
                raise ValueError()

        await vault_fill.type_fields(meanings, fields, check_page, read, deliver, skip_empty=skip_empty)

    async def _fill_login(self, target, member, args):
        return await self._fill_entry(target, member, args, "login")

    async def _fill_entry(self, target, member, args, kind):
        async def write(fields, check_page, *, skip_empty):
            await self._discover(target)
            await self._type_page_fields(target, member, args["target_id"], fields, check_page, skip_empty=skip_empty)

        result = await vault_fill.fill(self.logins, member, args, kind, write, lambda: self.payment_holds.add(target.key))
        if not result.ok:
            self.vm.invalidate(target)
        return result

    async def _driver_call(self, target, client, name, arguments, *, remember=True, own=False):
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
            member = self.vm.seats.holders(target.remote).get(target.screen)
            if member is None or self.vm.shared_target(target.remote, member, target.screen) != target:
                raise VmError("computer_changed")
            self.native_owners[target.state_key] = asyncio.current_task()
            yield
        finally:
            self.native_owners.pop(target.state_key, None)
            lock.release()

    async def seat_observation(self, target, *, connection):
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
        canvas = await self._canvas_windows(client, session)
        own = seat_view.windows(canvas, target.screen, target.screens)["windows"]
        found = [row for row in own if row.get("app_name", "").lower() in BROWSER_APPS]
        if found:
            window = min(found, key=lambda row: row["window_id"])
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
            try:
                async with self._native_lock(target):
                    await self.vm.fit_window(target, row)
            except VmError as error:
                if str(error) != "window_move_failed":
                    raise
                return None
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

    @staticmethod
    def _dialog_reply(arguments, **state):
        return {"content": [], "structuredContent": {
            **{key: arguments[key] for key in ("target_id", "tab_id") if key in arguments}, **state}}

    async def _dialog_window(self, target, client, session):
        if target.container:
            rows = seat_view.windows(await self._canvas_windows(client, session), target.screen, target.screens)["windows"]
        else:
            listed = self._reply_state(await call_driver_tool(client, "list_windows", {"session": session}))
            rows = listed.get("windows") if isinstance(listed, dict) else None
        for row in rows if isinstance(rows, list) else []:
            if str(row.get("app_name", "")).lower() not in BROWSER_APPS:
                continue
            window = {"pid": row["pid"], "window_id": row["window_id"]}
            reply = await self._driver_call(target, client, "get_window_state", {
                **window, "session": session, "include_screenshot": False, "max_elements": 60, "tree_format": "elements"},
                remember=False, own=True)
            dialog, text = (None, None) if reply.get("isError") else page_dialog(self._reply_state(reply), row["window_id"])
            if dialog:
                return window, dialog, text
        return None, None, None

    async def _dialog(self, target, client, session, arguments, approver):
        from .host_computer import WORDS
        from .host_page import dialog_refusal
        refused = lambda code: {"isError": True, "content": [{"type": "text", "text": WORDS[code]}]}
        action, text = arguments["action"], arguments.get("prompt_text")
        window, dialog, shown = await self._dialog_window(target, client, session)
        if dialog is None:
            return self._dialog_reply(arguments, dialog=None, **({} if action == "inspect" else {"status": "no_dialog"}))
        if action == "inspect":
            return self._dialog_reply(arguments, dialog=dialog)
        if arguments.get("dialog_id") != dialog["dialog_id"]:
            return refused("browser_dialog_changed")
        if text is not None and (action != "accept" or dialog["type"] != "prompt"):
            return refused("browser_dialog_text")
        keys = [{"key": "Escape"}]
        if action == "accept":
            refusal = "browser_dialog_private" if shown is None else dialog_refusal(shown, text, approver)
            if refusal and refusal != "browser_owner_approval_required":
                return refused(refusal)
            keys = [*([] if text is None else [{"text": text}] if text else [{"key": "Delete"}]), {"key": "Return"}]
        for sent in keys:
            reply = await self._driver_call(target, client, "type_text" if "text" in sent else "press_key",
                                            {**window, **sent, "delivery_mode": "foreground", "session": session},
                                            remember=False, own=True)
            if reply.get("isError"):
                return reply
        _, left, _ = await self._dialog_window(target, client, session)
        if left and left["dialog_id"] == dialog["dialog_id"]:
            return refused("browser_action_refused")
        return self._dialog_reply(arguments, status="dialog_accepted" if action == "accept" else "dialog_dismissed")

    async def _seat_driver_call(self, target, client, name, arguments, *, own=False):
        session = arguments.get("session")
        args = dict(arguments)
        policy = SHARED_ARGUMENTS.get(name, {})
        refused = [key for key in shared_argument_paths(args) if key not in policy or policy[key] == "refuse"]
        refused.extend(key for key in args if "." in key or "[" in key)
        if refused:
            return self._seat_error("Unsupported shared-screen arguments: " + ", ".join(sorted(refused)))
        if name != "move_cursor" and args.get("scope") == "desktop" or args.get("coordinate_frame") == "desktop":
            return self._seat_error("Desktop targeting is unavailable here; name one of this member's own windows.")
        window_native = NATIVE_INPUT_TOOLS - {"move_cursor", "launch_app", "clipboard_write", "browser_prepare"}
        if name in window_native and (not args.get("window_id") or args.get("scope") == "desktop"):
            return self._seat_error("The computer's focus and pointer are shared. Please name one of this member's own windows; call list_windows.")
        window = None
        if own and name == "get_browser_state" and not args.get("window_id") and (
                "target_id" not in args or (target.key, args["target_id"]) not in self.page_windows):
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
                return self._seat_error("The window is not on this member's screen. Call list_windows and name an own window."
                                        if args.get("window_id") else
                                        "A process alone names no window on a shared computer: pass window_id with pid. Call list_windows.")
        if name == "browser_prepare":
            window = (args if args.get("window_id") else await self._shared_browser_window(target, client, session))
            args = {"pid": window["pid"], "window_id": window["window_id"],
                    "strategy": {"kind": "existing_profile"}, "session": session,
                    **{key: args[key] for key in ("delivery_mode",) if key in args}}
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
        tag = seat_launch.token()
        program = seat_launch.program(args)
        sent = seat_launch.tagged(args, tag, program and await self.vm.command_path(target, program))
        if sent is None:
            tag, sent = None, args
        before = await self._canvas_windows(client, session)
        reply = await call_driver_tool(client, "launch_app", sent)
        if tag is not None:
            reply = seat_launch.as_asked(reply, sent, args)
        if reply.get("isError"):
            return reply
        launched = reply.get("structuredContent") or {}
        pids = {launched.get("pid"), launched.get("launcher_pid")} - {None, 0}
        existing = {row["window_id"] for row in before["windows"]}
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
                named = {row.get("window_id") for row in state.get("windows") or [] if isinstance(row, dict)} | mine
                state["windows"] = [row for row in local if row["window_id"] in named]
            reply = seat_view.projected_reply(reply, state)
        own = [row for row in local if row["window_id"] in mine]
        shown = {row["window_id"] for row in local}
        present = {row["window_id"] for row in after["windows"]}
        elsewhere = [identifier for identifier, tied in judged.items() if not tied and identifier in present - shown]
        if own:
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
        held = self.connections.get(target.key)
        if held is not None and held[0].alive:
            return held
        await self._disconnect(target.key)
        client = self.bridge(self.vm, target)
        await client.__aenter__()
        session = f"{self.session_prefix}-{next(self.labels)}"
        try:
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
        if self.host_computer is not None:
            await self.host_computer.aclose()
        for task in list(self.refreshes.values()):
            task.cancel()
        await asyncio.gather(*list(self.refreshes.values()), return_exceptions=True)
        for key in list(self.connections):
            await self._disconnect(key)

    def _holder(self, target, owner):
        previous = self.leases.get(target.key)
        if previous is None or previous == owner or not self.scope_busy(previous):
            return None
        return None if self.vm.clock() - self.lease_used.get(target.key, 0.0) >= self.lease_idle_s else previous

    async def _take_screen(self, target, owner):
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
            if previous is not None and owner[0] != "async":
                self.stale.add((target.key, owner))
            self.lease_since[target.key] = self.vm.clock()
        self.leases[target.key] = owner
        self.vm.lease_targets[target.key] = target
        self.lease_used[target.key] = self.vm.clock()
        return None

    def _busy(self, target, held, waited, *, note=None, held_by=None):
        held = held or self.leases.get(target.key)
        name = held_by or ("someone" if held is None else self._name_of(held))
        since = self.lease_since.get(target.key)
        return PluginResult(True, "computer_busy", json.dumps({
            "status": "computer_busy", "held_by": name,
            "held_for_s": None if since is None else round(self.vm.clock() - since), "waited_s": round(waited),
            "note": note or f"{name} is using the computer. Nothing was done. Do other work that does not need it, or call again "
                    "later; this is not an error."}, ensure_ascii=False))

    def _name_of(self, scope):
        member = scope[1] if scope[0] == "turn" else scope[2] if scope[0] == "task" and len(scope) > 2 else None
        if member is None and scope[0] == "task" and self.conn is not None:
            row = self.conn.execute("SELECT member_id FROM worker_tasks WHERE id=?", (scope[1],)).fetchone()
            member = None if row is None else row[0]
        if member is None:
            return "someone"
        return self.names(member) or ("Raphael" if member == 0 else f"#{member}")
