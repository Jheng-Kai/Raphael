import json
import re

PREVIOUS_NOTE = ("Before finishing computer work, check the result with verify_state and an expectation, "
                 "or read the intended get_window_state/get_browser_state. Do not claim success without that check.")
NOTE = (PREVIOUS_NOTE + " If you cannot check it, say plainly what you did and what you could not check, "
        "and do not claim it is done.")
READS = {"get_window_state", "get_browser_state", "get_desktop_state", "verify_state"}
OPENED = {"browser_open"}
NON_ACTION_RESULTS = ("waiting_for_owner", "tab_closed")
CHANGES = {"click", "double_click", "right_click", "type_text", "press_key", "hotkey", "scroll", "drag",
           "launch_app", "bring_to_front", "clipboard_write", "browser_open", "browser_navigate", "browser_click",
           "browser_type", "browser_select", "browser_pointer", "browser_dialog", "browser_set_input_files", "fill_login", "fill_contact", "fill_card"}


def meaningful_expectation(expect):
    if not isinstance(expect, list):
        return False
    for predicate in expect:
        if not isinstance(predicate, dict):
            continue
        window, element = predicate.get("window"), predicate.get("element")
        if isinstance(window, dict) and (type(window.get("exists")) is bool or
                isinstance(window.get("bounds"), dict) and all(type(window['bounds'].get(key)) in (int, float)
                    for key in ('x', 'y', 'width', 'height'))):
            return True
        if isinstance(element, dict) and isinstance(element.get("selector"), dict) and any(
                isinstance(value, str) and bool(value.strip()) for value in element["selector"].values()):
            return True
    return False


class ComputerVerification:
    def __init__(self, nudges=0):
        self.required = False
        self.nudges = nudges
        self.owner_has_screen = False

    def restore(self, messages):
        calls = {}
        for message in messages:
            for call in message.get('tool_calls') or []:
                function = call.get('function', {})
                try:
                    args = json.loads(function.get('arguments', '{}'))
                except (ValueError, TypeError):
                    args = {}
                if not isinstance(args, dict):
                    args = {}
                calls[call.get('id')] = (function.get('name', ''), args)
            if message.get('role') == 'tool' and message.get('tool_call_id') in calls:
                name, args = calls[message['tool_call_id']]
                content = str(message.get('content', ''))
                header = content.split('\n', 1)[0]
                ok = header.startswith('<tool_result ') and ' status="ok"' in header
                kind = None
                if ok:
                    try:
                        data = json.loads(content.split("\n", 1)[1].split("\n</tool_result>", 1)[0])
                    except (ValueError, IndexError):
                        data = None
                    if isinstance(data, dict):
                        kind = data.get("status")
                self.after(name, args, ok, kind)

    def after(self, name, arguments, ok, kind=None):
        if not re.search(r"(?:computer[^/:]*[/_:]|computer__)", name):
            return
        if kind in NON_ACTION_RESULTS:
            self.owner_has_screen = self.owner_has_screen or kind == "waiting_for_owner"
            return
        verb = re.split(r"/|__", name)[-1]
        if verb == "run_steps":
            self.required = not ok
            self.owner_has_screen = False
        elif ok and kind not in ("computer_busy", "screen_changed"):
            if verb in OPENED:
                self.required = False
            elif verb in CHANGES:
                self.required = True
                self.owner_has_screen = False
            elif verb == 'verify_state':
                legacy = arguments.get('predicates')
                flat = [{'window': item} for item in legacy if isinstance(item, dict)] if isinstance(legacy, list) else None
                if meaningful_expectation(arguments.get('expect')) or meaningful_expectation(legacy) or meaningful_expectation(flat):
                    self.required = False
            elif verb in READS:
                self.required = False

    def finishing(self):
        if not self.required or self.owner_has_screen or self.nudges >= 2:
            return None
        self.nudges += 1
        return NOTE
