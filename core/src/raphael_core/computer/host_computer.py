import asyncio
import json
import shutil
from collections import Counter
from contextlib import suppress
from pathlib import Path

from jsonschema import Draft202012Validator

from ..agent.data_floor import DataFloor, WRITE_REFUSAL
from ..agent.plugins import PluginResult, PluginTool, tool_key
from ..agent.policy import Tier
from .. import work_area
from ..protocol import RpcError
from .attachment_transfer import ATTACH, ATTACHMENT_TO_COMPUTER, attach_local, attached, place_attachment
from ..services.attachment_store import active_scope, attachment_access
from .host_downloads import DownloadBatch
from . import host_page, vault_fill
from .browser_tabs import BROWSER_TABS
from .file_tools import Refused, _refusal
from .host_browser import BrowserError, HostBrowser
from .owner_files import OwnerFiles, OwnerFileTools, READS, WRITES, DEFINITIONS, kept_place, place, write_refusal
from .takeover import REASONS, TAKEOVER, TAKEOVER_REASON_REQUIRED, owner_waiting_result, takeover_detail
from .vm import VmError
from .vm_catalog import offline_catalog
from .vm_tools import VAULT_TOOLS


BROWSER_TOOLS = {
    "get_browser_state": "Read your tab or a tab from browser_tabs. Request include_screenshot for viewport pixels.",
    "browser_navigate": "Navigate your tab or a named tab to an HTTP or HTTPS page.",
    "browser_click": "Click a stable ref or use x,y from a screenshot when the page keeps changing. Verify the result.",
    "browser_type": "Fill a field by its current ref. Never type passwords, verification codes, keys or payment details.",
    "browser_select": "Choose an option in an HTML select by its current ref.",
}
VIEWPORT_TOOLS = {
    "get_desktop_state": ("Capture your tab's 1280 × 900 page as a screenshot.", "", ""),
    "click": ("Click at x,y from your tab's screenshot.", "x y button count modifier", "x y"),
    "double_click": ("Double-click at x,y from your tab's screenshot.", "x y", "x y"),
    "type_text": ("Type into the page's focused field. Leave credentials, codes and payment to the owner.", "text", "text"),
    "press_key": ("Press a named page key or a chord (Enter, Tab, arrows, Ctrl+A, Alt+Left to go back); use type_text for letters and digits.", "key modifiers", "key"),
    "scroll": ("Scroll the page at x,y from the screenshot.", "x y direction amount by", "x y direction"),
    "drag": ("Press, move and release the pointer from a ref or from_x,from_y to a ref or to_x,to_y: a slider, a reordered "
             "list, an HTML5 drop. Read the page after.",
             "ref destination_ref from_x from_y to_x to_y modifier steps duration_ms", ""),
}
PAGE_ACTIONS = {"browser_click", "browser_type", "browser_select"}
PAGE_READS = {"get_browser_state", "get_desktop_state"}
INPUT_ACTIONS = (VIEWPORT_TOOLS.keys() - PAGE_READS) | PAGE_ACTIONS | {"browser_dialog", "browser_upload"}
BROWSER_DIALOG = {
    "description": "Inspect, accept or dismiss the JavaScript dialog (alert, confirm, prompt or leave page) that blocks a "
                   "tab. Accept or dismiss needs the dialog_id a result reported.",
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["inspect", "accept", "dismiss"]},
        "dialog_id": {"type": "string", "maxLength": 64},
        "prompt_text": {"type": "string", "maxLength": 2000, "description": "The answer, only to accept a prompt."},
        "tab_id": {"type": "string", "description": "Tab ID from browser_tabs. Omit to use the tab you last read or used."},
    }, "required": ["action"], "additionalProperties": False},
}
BROWSER_UPLOAD = {
    "description": "Give a page's open file chooser files from your work folder, as choosing them in Chrome's dialog "
                   "would. A result reports the chooser and its chooser_id once the page opens one. The owner approves "
                   "each upload.",
    "parameters": {"type": "object", "properties": {
        "chooser_id": {"type": "string", "maxLength": 64},
        "paths": {"type": "array", "items": {"type": "string", "maxLength": 4096}, "minItems": 1, "maxItems": 20,
                  "description": "Work folder paths of the files."},
        "tab_id": {"type": "string", "description": "Tab ID from browser_tabs. Omit to use the tab you last read or used."},
    }, "required": ["chooser_id", "paths"], "additionalProperties": False},
}
UPLOAD_MAX_BYTES = 512 * 1024 * 1024
HOST_TAKEOVER = {**TAKEOVER["parameters"], "properties": {
    **TAKEOVER["parameters"]["properties"],
    "reason": {"type": "string", "enum": [*REASONS, "certificate"]},
    "target_id": {"type": "string"}, "tab_id": {"type": "string"},
}}
HOST_CONTRACT = ("Raphael Chrome runs on this computer in the background. Its shared profile keeps members' sign-ins, "
                 "separately from Docker. It can browse and use work files. ")
ARRIVED = ("These finished after an earlier step. A file marked attached is already in this conversation: read it by its id, and "
           "do not attach or download it again. Report any failed download.")
WORDS = {
    "chrome_missing": "Raphael Chrome is unavailable because Google Chrome is not installed.",
    "chrome_start_failed": "Raphael Chrome could not start.",
    "chrome_profile": "Raphael Chrome could not open its shared profile.",
    "chrome_disconnected": "Raphael Chrome disconnected. Open the page again if the request still needs it.",
    "chrome_command_failed": "Chrome rejected the browser command. Read the tab again before retrying.",
    "browser_url": "Chrome can only open a valid HTTP or HTTPS page, except its own control address.",
    "browser_navigation_failed": "Chrome could not load the requested page.",
    "browser_tab_required": "Use browser_tabs for your current tabs, or open one if the list is empty.",
    "browser_tab_changed": "The Chrome tab closed or changed. Use browser_tabs to find a live tab.",
    "browser_tab_busy": "Another turn or task is using this tab. Try it again shortly or use another tab from browser_tabs.",
    "browser_page_changed": "The page changed after the last read. Read it again for current controls.",
    "browser_ref_changed": "That element is gone or changed. Read the page again for current references.",
    "browser_drag_points": "Start the drag with one ref or from_x and from_y, and end it with one destination_ref or to_x and to_y.",
    "browser_drag_offscreen": "That element is outside the visible page. Scroll it into view, then read the page again.",
    "browser_action_refused": "Chrome could not perform this action on the selected page element.",
    "browser_key_is_text": "press_key does not type letters or digits, with or without Shift. Use type_text with the text, capitals included.",
    "browser_field_refused": "Chrome could not type into or select a value in that field.",
    "browser_dialog_changed": "The dialog changed. Use browser_dialog with action inspect for the current one.",
    "browser_dialog_text": "prompt_text only answers a prompt dialog that is being accepted.",
    "browser_dialog_private": "This dialog asks for a sign-in, code or payment, which only the owner gives. Dismiss it "
                              "and ask the owner.",
    "browser_chooser_changed": "No file chooser with this chooser_id is open. Open the page's file control again and "
                               "use the chooser_id the result reports.",
    "browser_upload_count": "This file chooser takes one file.",
    "browser_upload_path": "Upload only files inside your work folder, never a private or system place.",
    "bad_path": "The requested work file path is invalid.",
    "browser_navigation_waiting": "Chrome is still waiting for this page. If it asks for a client certificate, use request_takeover with reason: certificate; Chrome then chooses the certificate by itself, and only if it cannot opens a window on the owner's screen to choose it.",
    "browser_owner_approval_required": "The owner must approve the exact outward action before it can run.",
    "owner_payment_required": vault_fill.PAYMENT,
    "browser_handback_stopped": "The owner stopped the handback. End this task without retrying the action.",
    "browser_handback_expired": "The owner did not return this tab in time. End this task without retrying the action.",
    "own_conversation_required": "The owner can take over this tab only from your own conversation with them. Ask them to open it at this computer (your name in the sidebar).",
    "browser_current_ref_required": "Read the tab again for current references or use screenshot coordinates for a click.",
    "browser_dom_input_required": "Use screenshot coordinates for native page input or omit input_route for a ref click.",
    "browser_coordinates": "Use x and y inside the current 1280 × 900 tab screenshot.",
    "browser_background_only": "Raphael Chrome works in the background; leave delivery_mode out.",
    "host_tool_unavailable": "Use local_exec, the owner's file tools or Raphael Chrome on this PC.",
}


class HostComputerTools:
    def __init__(self, vm, conn, open_definition, attachments=None):
        self.vm = vm
        self.attachments = attachments
        self.browser = HostBrowser(vm.machine / "browser")
        self.browser.download_to = self.download_folder
        self.browser.late_download = self.late_download
        self.cards = None
        self.payment_tabs = {}
        self.arrived = {}
        self.catalog, self.routes = {}, {}
        self.active = Counter()
        self.files = OwnerFileTools(vm.settings, DataFloor(conn))
        definitions = offline_catalog()
        tab_id = {"type": "string", "description": "Tab ID from browser_tabs. Omit to use the tab you last read or used."}
        self.definitions = {}
        for name, description in BROWSER_TOOLS.items():
            definition = definitions[name]
            self.definitions[name] = {"description": description, **{
                key: {**definition[key],
                      "properties": {arg: tab_id if arg in {"target_id", "tab_id"} else prop
                                     for arg, prop in definition[key]["properties"].items()},
                      "required": [arg for arg in definition[key].get("required", []) if arg not in {"target_id", "tab_id"}]}
                for key in ("parameters", "validation")
            }}
        for name, (description, fields, required) in VIEWPORT_TOOLS.items():
            source = {**definitions["browser_pointer"]["parameters"]["properties"],
                      **definitions[name]["parameters"]["properties"]}
            properties = {field: {**source[field]} for field in fields.split()}
            for field in properties.keys() & {"x", "y", "from_x", "from_y", "to_x", "to_y"}:
                properties[field]["description"] = (
                    f"{field.replace('_', ' ').capitalize()} in the 1280 × 900 Chrome page screenshot.")
            if name == "drag":
                properties["ref"]["description"] = "Page ref to start the drag at. Alternative to from_x and from_y."
                properties["destination_ref"]["description"] = "Page ref to end the drag at. Alternative to to_x and to_y."
                properties["steps"]["description"] = "Pointer moves between press and release. Default: 20."
            self.definitions[name] = {"description": description, "parameters": {
                "type": "object", "properties": {**properties, "tab_id": tab_id}, "required": required.split(),
                "additionalProperties": False,
            }}
        self.definitions.update({
            **VAULT_TOOLS,
            "browser_open": {**open_definition, "description": "Open an HTTP or HTTPS URL in your own background Chrome tab. "
                             "Always answer in your reply. Only when the owner asked to see a page, open it for them. "
                             "Check browser_tabs first. Reject non-essential cookies. An expressly requested consent step already has the owner's yes. Use new_tab to keep the current page. " + HOST_CONTRACT},
            "browser_tabs": {"description": "List your Chrome tabs across turns and tasks, including tabs the owner opened "
                             "and popups. Check before opening a duplicate. Your tab is the one you last read or used, and "
                             "a read without a tab_id follows the owner to the tab they opened since. Pass show or close "
                             "with a listed tab_id to select or close it.", "parameters": {
                                 **BROWSER_TABS["parameters"], "properties": {
                                     **BROWSER_TABS["parameters"]["properties"],
                                     "close": {**BROWSER_TABS["parameters"]["properties"]["show"]},
                                 }, "not": {"required": ["show", "close"]},
                             }},
            "browser_dialog": BROWSER_DIALOG,
            "browser_upload": BROWSER_UPLOAD,
            "attach_file": ATTACH,
            "attachment_to_computer": ATTACHMENT_TO_COMPUTER,
            "request_takeover": {"parameters": HOST_TAKEOVER, "description": TAKEOVER["description"] + " Use certificate when a page asks for a client certificate: Chrome chooses it by itself, and only when it cannot opens a window on the owner's screen, where they choose it and then press Done."},
            **{name: {**DEFINITIONS[name], "description": DEFINITION_WORDS[name]} for name in READS | WRITES},
        })

    def offered(self, member):
        keyspace = f"computer-host-{member}"
        if member not in self.catalog:
            tools = []
            for name, definition in self.definitions.items():
                key = tool_key(keyspace, name)
                tool = PluginTool(key, "computer", name, "Raphael Chrome. " + definition["description"], definition["parameters"],
                                  self.base_tier(name), pinned=True, whole=True, alias_group="computer_chrome")
                self.routes[key] = (member, tool)
                tools.append(tool)
            self.catalog[member] = tools
        return self.catalog[member]

    @staticmethod
    def base_tier(name):
        if name == "fill_card":
            return Tier.T3
        return Tier.T2 if name in WRITES or name in INPUT_ACTIONS else Tier.T0

    def local_target(self, member):
        return (self.vm.shared_target("", member, 0) if self.vm.mode == "shared" and not self.vm.remote
                else self.vm.target_for("", self.vm.key_for("", member)))

    def folders(self, member):
        return self.vm.local_folders(member)

    def finish_work(self, *, turn_id=None, task_id=None):
        self.browser.jobs.seen.pop(("task", task_id), None)
        for tab in self.browser.tabs.values():
            if tab.work is None:
                continue
            scope, turn = tab.work
            if (task_id is not None and scope == ("task", task_id)
                    or turn_id is not None and scope[0] == "turn" and turn == turn_id):
                tab.finished = True

    async def aclose(self):
        await self.browser.aclose()

    def path(self, member, raw):
        workspace, team = self.folders(member)
        raw = raw.replace("\\", "/").strip()
        if not raw or "\x00" in raw:
            raise VmError("bad_path")
        guest_workspace = self.vm.guest_workspace(self.local_target(member))
        for alias, folder in ((guest_workspace, workspace), ("/home/cua/workspace", workspace),
                              ("/home/cua/team", team), ("team:", team)):
            if raw == alias or raw.startswith(alias + "/"):
                return (folder / raw[len(alias):].lstrip("/")).resolve()
        path = Path(raw)
        from ..folders import work_folder
        work = work_folder(self.vm.settings, member, self.vm.local_folders) if self.vm.settings else workspace
        return (work / path).resolve() if not path.is_absolute() and not raw.startswith("~") else Path(place(raw))

    def inside_work(self, path, member, *, folders=None, projects=None, guard=None):
        folders = self.folders(member) if folders is None else folders
        if any(path.is_relative_to(folder) and folder.resolve() == folder for folder in folders):
            return True
        if projects is None:
            projects = self.vm.settings.get("project_folders") if self.vm.settings else ()
        return (any(path.is_relative_to(folder) and folder.resolve() == folder for folder in map(Path, projects or ()))
                and not (self.files.guard() if guard is None else guard)(str(path)))

    def private_path(self, path, member, *, folders=None):
        if path.is_relative_to(self.browser.profile.resolve()):
            return True
        for root in self.folders(member) if folders is None else folders:
            if path.is_relative_to(root) and any(part.casefold().startswith((".browser-profiles", ".raphael-"))
                                                 for part in path.relative_to(root).parts):
                return True
        return False

    def write_reach(self, path, member):
        return work_area.reach(self.vm.settings, member, str(path), self.vm.local_folders)

    async def late_download(self, member, batch, result):
        cards = self.cards
        if not batch.scope or not batch.turn_id or not hasattr(cards, "download_turn"):
            return False
        if cards.download_turn(member, batch) is not None:
            with attachment_access(batch.scope, batch.turn_id):
                file, = await self.attach_downloads([result])
            cards.download_finished(member, batch, file)
            self.arrived.setdefault((member, batch.scope), []).append((result, file))
        return True

    def arrivals(self, member):
        files = [file for _, file in self.arrived.pop((member, active_scope()), ())]
        return {"earlier_downloads": files, "earlier_downloads_note": ARRIVED} if files else {}

    async def attach_downloads(self, placed):
        told = []
        for path in placed:
            if isinstance(path, dict):
                told.append(path)
                continue
            try:
                if path.resolve() != path:
                    raise OSError
                saved = await attach_local(self.attachments, path)
                told.append({**saved.metadata(), "attached": True})
            except (OSError, RpcError, ValueError):
                told.append({"name": path.name, "attached": False, "error": "attachment_failed"})
        return told

    def download_folder(self, member):
        if self.vm.settings is None:
            return self.folders(member)[0]
        from ..folders import work_folder
        folder = work_folder(self.vm.settings, member, self.vm.local_folders)
        try:
            return Path(work_area.resolved(str(folder)))
        except work_area.PathRefused:
            return self.folders(member)[0]

    def work_file(self, key, arguments):
        route = self.routes.get(key)
        if route is None or route[1].name not in READS | WRITES | {"attach_file"}:
            return False
        member, tool = route
        if any(field not in tool.schema.get("properties", {}) for field in arguments):
            return False
        try:
            path = self.path(member, arguments.get("path", "."))
            return self.inside_work(path, member) and not self.private_path(path, member)
        except (VmError, OSError, AttributeError, ValueError):
            return False

    def tier_for_call(self, key, arguments):
        member, tool = self.routes[key]
        if tool.name == "browser_tabs" and "close" in arguments:
            return Tier.T2
        if tool.name in WRITES:
            try:
                path = self.path(member, arguments.get("path", ""))
                if (self.private_path(path, member) or kept_place(str(path))
                        or self.write_reach(path, member) in (work_area.INSIDE, work_area.PROJECT)):
                    return Tier.T0
                return Tier.T3
            except (VmError, OSError, AttributeError, ValueError):
                pass
        return tool.tier

    def refused_for_call(self, key, arguments):
        route = self.routes.get(key)
        if route is None or route[1].name not in WRITES or not isinstance(arguments, dict):
            return None
        member = route[0]
        try:
            path = self.path(member, arguments.get("path", ""))
            if words := write_refusal(str(path)):
                return words
            if self.vm.full_permission() or self.private_path(path, member) or kept_place(str(path)):
                return None
            return work_area.UNCHOSEN_WORDS if self.write_reach(path, member) == work_area.PROJECT else None
        except (VmError, OSError, AttributeError, ValueError):
            return None

    def firm_for_call(self, key, arguments):
        route = self.routes.get(key)
        return route is not None and route[1].name in WRITES and self.tier_for_call(key, arguments) == Tier.T3

    async def file_call(self, member, name, arguments, approver, scope):
        await self.vm.settled()
        path = self.path(member, arguments.get("path", "."))
        args = {**arguments, "path": str(path)}
        inside = self.inside_work(path, member)
        if self.private_path(path, member) or not inside and (self.files.guard() if name in WRITES else self.files.secrets())(str(path)):
            return PluginResult(False, "protected_data", WRITE_REFUSAL)
        if name in WRITES and (words := write_refusal(str(path))):
            return PluginResult(False, "kept", words)
        if kept_place(str(path)):
            return PluginResult(False, "kept", "This private system folder is unavailable.")
        if name in WRITES:
            reach = self.write_reach(path, member)
            if reach == work_area.PROJECT and not self.vm.full_permission():
                return PluginResult(False, "forbidden", work_area.UNCHOSEN_WORDS)
            if approver == "none" or reach == work_area.OUTSIDE and approver != "user":
                return PluginResult(False, "approval_required", "This write requires the owner's approval.")
        if name in ("glob", "grep"):
            from .owner_files import glob_files, grep_files
            guard = self.files.guard()
            folders = self.folders(member)
            projects = list(self.vm.settings.get("project_folders") or ()) if self.vm.settings else []

            def protected(item):
                return (self.private_path(Path(item), member, folders=folders)
                        or (not inside or not self.inside_work(Path(item), member, folders=folders, projects=projects, guard=guard))
                        and guard(item))
            return await asyncio.to_thread(glob_files if name == "glob" else grep_files, args, protected)
        if inside and name in WRITES:
            path.parent.mkdir(parents=True, exist_ok=True)
        files = OwnerFiles(self.files.reads, scope)
        return await getattr(files, name)(args)

    async def release_closed_payment(self, member, payment_holds, *, can_start):
        browser = self.browser
        target = f"host-{member}"
        if any(tab.member == member for tab in browser.tabs.values()):
            return
        async with browser.lock:
            filled = self.payment_tabs.get(member)
            if target not in payment_holds or any(tab.member == member for tab in browser.tabs.values()):
                return
            try:
                if browser.cdp is None or browser.cdp.reader.done():
                    if not can_start:
                        return
                    await browser.start()
                cdp = browser.cdp
                if cdp is None or cdp.reader.done() or member in browser.owned_targets.values():
                    return
                async with asyncio.timeout(2):
                    listing = await cdp.call("Target.getTargets")
                if (cdp is browser.cdp and not cdp.reader.done() and self.payment_tabs.get(member) is filled
                        and vault_fill.payment_pages_gone(browser, member, filled, listing)):
                    payment_holds.discard(target)
                    self.payment_tabs.pop(member, None)
            except (BrowserError, OSError, TimeoutError, TypeError, KeyError):
                return

    async def call(self, key, arguments, *, member, scope, turn_id, conversation_id, private, approver, language, announce,
                   logins=None, payment_holds=None):
        owner, tool = self.routes[key]
        if owner != member or scope is None:
            return PluginResult(False, "computer_changed")
        name = tool.name
        schema = self.definitions[name].get("validation", tool.schema)
        if not Draft202012Validator(schema).is_valid(arguments) or set(arguments) - set(schema.get("properties", {})):
            if name == "request_takeover" and not arguments.get("reason"):
                return PluginResult(False, "takeover_reason_required", TAKEOVER_REASON_REQUIRED)
            return PluginResult(False, "bad_arguments")
        if name == "request_takeover" and takeover_detail(arguments) is None:
            return PluginResult(False, "takeover_reason_required", TAKEOVER_REASON_REQUIRED)
        if approver == "none" or name == "fill_card" and approver != "user":
            return PluginResult(False, "approval_required")
        if name == "vault_entries":
            return vault_fill.choices(logins)
        target = f"host-{member}"
        if payment_holds is not None and target in payment_holds:
            await self.release_closed_payment(member, payment_holds, can_start=name in ("browser_open", "request_takeover"))
        payment = payment_holds is not None and target in payment_holds
        if payment:
            tabs = [tab for tab in self.browser.member_tabs(member) if self.browser.live(tab)]
            if name == "request_takeover" and arguments["reason"] == "payment":
                if not tabs:
                    return PluginResult(False, "owner_payment_required", vault_fill.PAYMENT_PAGE)
                filled = self.payment_tabs.get(member)
                pending = filled
                if filled is not None and not self.browser.live(filled):
                    pending = self.browser.handback_tab(filled) or next(
                        (tab for tab in tabs if self.browser.related_tabs(filled, tab)), None)
                if pending is None and not (arguments.get("target_id") or arguments.get("tab_id")):
                    pending = self.browser.selected(member)
                if pending is not None:
                    arguments = {**arguments, "target_id": pending.id, "tab_id": pending.id}
            elif name not in READS | PAGE_READS | {"browser_tabs"} or "close" in arguments:
                hint = vault_fill.PAYMENT if tabs else vault_fill.PAYMENT_PAGE
                return PluginResult(False, "owner_payment_required", hint)
        if name == "attachment_to_computer":
            return await place_attachment(self.attachments, arguments, self.folders(member)[1],
                                          reach=lambda folder: self.write_reach(folder, member))
        if name == "attach_file":
            try:
                path = self.path(member, arguments["path"])
                if not self.inside_work(path, member) or self.private_path(path, member) or kept_place(str(path)):
                    return PluginResult(False, "file_unavailable")
                if any(placed == path and file["attached"] for placed, file in self.arrived.get((member, active_scope()), ())):
                    return PluginResult(True, text=json.dumps(self.arrivals(member), ensure_ascii=False))
                saved = await attach_local(self.attachments, path, {"member": member, "path": str(path)})
            except (OSError, RpcError, ValueError, VmError):
                return PluginResult(False, "file_unavailable")
            return attached(saved)
        self.active[member] += 1
        batch = DownloadBatch(active_scope(), turn_id, language, scope[1] if scope[0] == "task" else None)
        try:
            if name in READS | WRITES:
                return await self.file_call(member, name, arguments, approver, scope)
            work = (scope, turn_id)
            browser = self.browser
            if name in VAULT_TOOLS:
                if member in browser.held:
                    return owner_waiting_result()
                tab = browser.tab(member, arguments["target_id"])
                async with browser.action_lock(tab):
                    if member in browser.held or browser.member_blocked(tab):
                        return owner_waiting_result()
                    if payment_holds is not None and target in payment_holds:
                        return PluginResult(False, "owner_payment_required", vault_fill.PAYMENT)
                    tab.work, tab.turn_id, tab.conversation, tab.finished = work, turn_id, conversation_id, False
                    browser.jobs.use(scope, tab)

                    def hold():
                        if target in payment_holds and self.payment_tabs.get(member) is not tab:
                            raise ValueError()
                        payment_holds.add(target)
                        self.payment_tabs[member] = tab

                    async def write(fields, check_page, *, skip_empty):
                        await host_page.type_saved_fields(browser, tab, fields, check_page, skip_empty=skip_empty)

                    return await vault_fill.fill(logins, member, arguments, name.removeprefix("fill_"), write, hold,
                                                 failure_hint=vault_fill.CHANGED)
            if batch.task_id is not None and not turn_id and hasattr(self.cards, "download_task_turn"):
                batch.turn_id = self.cards.download_task_turn(member, batch.task_id)
            can_hand_back = private and turn_id and conversation_id is not None and self.cards is not None
            data, blocks, tab, reason = await self.browser_call(
                name, arguments, approver, member, work, conversation_id, announce, can_hand_back=can_hand_back, batch=batch)
            if reason:
                signed_in = False
                try:
                    detail = data.get("detail", "")
                    if reason == "certificate":
                        why = await browser.sign_in_with_certificate(tab)
                        signed_in = why is None
                        if not signed_in:
                            detail = why or detail
                            await browser.show_for_owner(tab)
                    if signed_in:
                        returned = tab
                    else:
                        await self.cards.wait_for_browser(turn_id=turn_id, member_id=member, conversation_id=conversation_id,
                                                          language=language, reason=reason, tab=tab, detail=detail, browser=browser)
                        if payment and reason == "payment":
                            payment_holds.discard(target)
                            self.payment_tabs.pop(member, None)
                        await browser.wait_popups(member)
                        returned = browser.handback_tab(tab)
                    if returned is None:
                        raise BrowserError("browser_tab_changed")
                    async with browser.action_lock(returned):
                        data, blocks = await HostComputerTools.guarded(
                            returned, lambda: host_page.snapshot(browser, returned, {}))
                        browser.jobs.use(scope, returned, read=True)
                finally:
                    if browser.handback.get(member) is tab:
                        browser.handback.pop(member)
                    if reason == "certificate" and not signed_in:
                        with suppress(BrowserError, OSError, TimeoutError, KeyError):
                            await browser.tuck_away(tab)
                if data.get("owner_needed"):
                    data["status"] = "owner_step_still_needed"
                elif signed_in:
                    data["status"] = "certificate_chosen"
                else:
                    data["status"] = "owner_finished"
            await batch.wait(data.get("status") == "download_started")
            batch.collecting = False
            placed = browser.take_downloads(member, active_scope()) + batch.ready
            if placed:
                data = {**data, "downloads": await self.attach_downloads(placed)}
                if batch.ready and data.get("status") == "download_started" and not batch.pending:
                    success = all(item["attached"] for item in data["downloads"])
                    data.update(status="download_completed" if success else "download_failed",
                                note="Only files marked attached are in the conversation. Report any failed download.")
            if batch.pending:
                data = {**data, "download_pending": True}
            data = {**data, **self.arrivals(member)}
            batch.ready.clear()
            return PluginResult(True, "tab_closed" if data.get("status") == "tab_closed" else None,
                                text=json.dumps(data, ensure_ascii=False), blocks=blocks)
        except (BrowserError, VmError) as error:
            code = str(error)
            if code == "owner_holds_control":
                return owner_waiting_result()
            return PluginResult(False, code, WORDS.get(code, f"Raphael Chrome could not run {name} ({code})."))
        except (OSError, RuntimeError, KeyError, TimeoutError):
            place_name = "the work folder" if name in READS | WRITES else "the Chrome tab"
            return PluginResult(False, "host_computer_unavailable", f"Could not complete {name} in {place_name}.")
        except Refused as error:
            return _refusal(error)
        finally:
            batch.collecting = False
            self.active[member] -= 1
            if not self.active[member]:
                del self.active[member]

    async def browser_call(self, name, arguments, approver, member, work, conversation, announce, *, can_hand_back=False, batch=None):
        browser = self.browser
        if member in browser.held:
            raise BrowserError("owner_holds_control")
        if name != "browser_open":
            await browser.restart_if_disconnected()
        if not (arguments.get("target_id") or arguments.get("tab_id")):
            await browser.wait_popups(member)
        if name == "browser_tabs":
            identifier = arguments.get("show") or arguments.get("close")
            closed = identifier is not None and identifier not in browser.tabs and browser.owner_closed.get(identifier) == member
            if identifier and not closed:
                tab = browser.tab(member, identifier)
                async with browser.action_lock(tab):
                    if member in browser.held or browser.member_blocked(tab):
                        raise BrowserError("owner_holds_control")
                    if "close" in arguments:
                        await browser.close_tab(tab)
                    else:
                        current = browser.selected(member)
                        if current is not None and browser.member_blocked(current):
                            raise BrowserError("owner_holds_control")
                        browser.select(tab)
                        browser.jobs.use(work[0], tab)
            current = browser.selected(member)
            tabs = [{"tab_id": tab.id, "shown": tab is current, **(
                        {"url": host_page.frame_origin(tab.url)} if host_page.protected(browser, tab)
                        else {"title": tab.title, "url": tab.url})}
                    for tab in browser.member_tabs(member) if browser.live(tab)]
            if current is not None:
                browser.owner_closed_current.pop(member, None)
            return {"tabs": tabs, **({"status": "tab_closed"} if closed else {})}, [], None, None
        scope, turn_id = work
        ids = {arguments[key] for key in ("target_id", "tab_id") if key in arguments}
        identifier = next(iter(ids)) if len(ids) == 1 else None
        closed = identifier is not None and identifier not in browser.tabs and browser.owner_closed.get(identifier) == member
        reads = name in PAGE_READS
        recovering = name != "browser_open" and (closed or not ids and browser.lost_tab(member, scope, reads=reads))
        if recovering:
            tab = browser.selected(member)
            if tab is None:
                tab, _ = await browser.open_tab(member, self.folders(member)[0], conversation)
        elif name == "browser_open":
            if scope[0] == "turn" and not turn_id:
                raise BrowserError("own_conversation_required")
            await self.vm.settled()
            tab, _ = await browser.open_tab(member, self.folders(member)[0], conversation,
                                            new=bool(arguments.get("new_tab")), job=scope)
        else:
            own = None if ids else browser.job_tab(member, scope, reads=reads)
            tab = browser.tab(member, *ids, own.id if own else None)
        async with browser.action_lock(tab):
            if member in browser.held or browser.member_blocked(tab):
                raise BrowserError("owner_holds_control")
            if member in self.payment_tabs and name not in PAGE_READS | {"request_takeover"}:
                raise BrowserError("owner_payment_required")
            if approver == "user" and name in INPUT_ACTIONS and browser.jobs.changed(scope, tab):
                raise BrowserError("browser_page_changed")
            if name == "browser_open" and tab.work != work and announce:
                announce()
            tab.work, tab.turn_id, tab.conversation, tab.finished = work, turn_id, conversation, False
            browser.jobs.use(scope, tab)
            if recovering:
                data, blocks = await HostComputerTools.guarded(tab, lambda: host_page.snapshot(browser, tab, {}))
                browser.jobs.use(scope, tab, read=True)
                browser.owner_closed_current.pop(member, None)
                if data.get("status") == "dialog_open":
                    return data, blocks, tab, None
                data.update(status="tab_closed",
                            note="The previous tab is closed. Use the current tab below or open the page again. "
                                 "The requested action was not performed. Read the page before using a ref or coordinates.")
                return data, blocks, tab, None
            starts_download = name in INPUT_ACTIONS or name in ("browser_open", "browser_navigate")
            if starts_download and not (name == "browser_dialog" and arguments.get("action") == "inspect"):
                tab.download_batch = batch
            if name == "browser_upload":
                data, blocks = await self.upload(member, browser, tab, arguments, approver), []
            else:
                data, blocks = await self.page_call(browser, tab, name, arguments, approver)
            if (batch and data.get("status") == "download_started" and not batch.started.is_set()
                    and name in ("browser_open", "browser_navigate")):
                tab.pending_downloads.append((arguments["url"], batch))
            if name == "browser_open":
                browser.owner_closed_current.pop(member, None)
            if name not in VIEWPORT_TOOLS or reads:
                browser.jobs.use(scope, tab, read=True)
            reason = data.get("owner_needed") if name in INPUT_ACTIONS | {"request_takeover"} else None
            if reason:
                if not can_hand_back:
                    raise BrowserError("own_conversation_required")
                if member in browser.handback or member in browser.held:
                    raise BrowserError("owner_holds_control")
                browser.handback[member] = tab
                browser.select(tab)
        return data, blocks, tab, reason

    @staticmethod
    async def page_call(browser, tab, name, arguments, approver):
        if name == "browser_dialog":
            return await host_page.dialog_action(browser, tab, arguments, approver), []
        if name in ("browser_open", "browser_navigate") and tab.auth is not None:
            with suppress(BrowserError):
                await browser.answer_auth(tab, tab.auth, None)
        return await HostComputerTools.guarded(tab, lambda: HostComputerTools.page_work(browser, tab, name, arguments, approver))

    @staticmethod
    async def guarded(tab, start):
        if tab.dialog is not None:
            return host_page.dialog_blocked(tab, opened_now=False), []
        work = asyncio.ensure_future(start())
        events = {asyncio.ensure_future(tab.dialog_opened.wait())}
        if tab.auth is None:
            events.add(asyncio.ensure_future(tab.auth_opened.wait()))
        try:
            await asyncio.wait({work, *events}, return_when=asyncio.FIRST_COMPLETED)
            if tab.dialog is None and tab.auth is not None and not work.done():
                await asyncio.wait({work}, timeout=0.5)
        except BaseException:
            work.cancel()
            raise
        finally:
            for event in events:
                event.cancel()
        if tab.dialog is not None:
            if work.done():
                if work.exception() is None:
                    data, blocks = work.result()
                    return {**data, "dialog": tab.dialog}, blocks
            else:
                work.cancel()
            return host_page.dialog_blocked(tab, opened_now=True), []
        if not work.done():
            work.cancel()
            return host_page.auth_blocked(tab), []
        data, blocks = work.result()
        prompts = {**({"sign_in_prompt": tab.auth} if tab.auth is not None and "sign_in_prompt" not in data else {}),
                   **({"file_chooser": tab.chooser} if tab.chooser is not None else {})}
        return {**data, **prompts}, blocks

    async def upload(self, member, browser, tab, arguments, approver):
        if approver != "user":
            raise BrowserError("browser_owner_approval_required")
        chooser = tab.chooser
        if chooser is None or arguments["chooser_id"] != chooser["chooser_id"]:
            raise BrowserError("browser_chooser_changed")
        if chooser["mode"] == "single" and len(arguments["paths"]) != 1:
            raise BrowserError("browser_upload_count")
        def allowed(path):
            return self.inside_work(path, member) and not self.private_path(path, member) and not kept_place(str(path))

        paths = []
        for raw in arguments["paths"]:
            try:
                path = self.path(member, raw)
            except (VmError, OSError, ValueError):
                raise BrowserError("browser_upload_path") from None
            if not allowed(path) or not path.is_file() or path.stat().st_size > UPLOAD_MAX_BYTES:
                raise BrowserError("browser_upload_path")
            paths.append(path)
        files = []
        try:
            for path in paths:
                files.append(await browser.member_upload(path, allowed, UPLOAD_MAX_BYTES))
            if tab.chooser is not chooser:
                raise BrowserError("browser_chooser_changed")
        except BaseException:
            for file in files:
                shutil.rmtree(file.parent, ignore_errors=True)
            raise
        await browser.choose_files(tab, chooser, files)
        return {**host_page.tab_ids(tab), "status": "files_chosen", "files": [path.name for path in files]}

    @staticmethod
    async def page_work(browser, tab, name, arguments, approver):
        if name == "request_takeover":
            return {"owner_needed": arguments["reason"], "detail": takeover_detail(arguments)}, []
        if name in ("browser_open", "browser_navigate"):
            try:
                navigated = await host_page.navigate(browser, tab, arguments["url"])
            except BrowserError as error:
                if str(error) != "browser_certificate_needed":
                    raise
                return {"target_id": tab.id, "tab_id": tab.id, "owner_needed": "certificate"}, []
            if not navigated:
                return {"status": "download_started", "target_id": tab.id, "tab_id": tab.id,
                        "note": "The download started. It is not yet confirmed as attached. A file card appears in this conversation only after the download is saved."}, []
        if name == "browser_click" and ("x" in arguments or "y" in arguments):
            return await host_page.viewport_action(browser, tab, "click", arguments, approver), []
        if name in PAGE_ACTIONS:
            return await host_page.act(browser, tab, name, arguments, approver)
        if name == "get_desktop_state":
            return await host_page.screenshot(browser, tab)
        if name == "drag":
            return await host_page.drag(browser, tab, arguments, approver), []
        if name in VIEWPORT_TOOLS:
            return await host_page.viewport_action(browser, tab, name, arguments, approver), []
        data, blocks = await host_page.snapshot(browser, tab, arguments)
        data["view"] = "The Computer panel shows this page, but your reply is the answer."
        return data, blocks


DEFINITION_WORDS = {
    "read_file": "Read a file. Relative paths start in your work folder; team:/ selects the team folder. Read before overwriting.",
    "write_file": "Write a file in your work folder by default. Allow all also permits other projects." + work_area.TEAM_FILE_GUIDANCE,
    "edit_file": "Edit a file you read in this turn. Relative paths start in your work folder; team:/ selects the team folder." + work_area.TEAM_FILE_GUIDANCE,
    "glob": "List files under a folder by glob pattern. The default is your work folder; team:/ selects the team folder.",
    "grep": "Search files by regular expression. The default is your work folder; team:/ selects the team folder.",
}
