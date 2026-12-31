import logging

from ..computer.local_tools import command_of, owner_file_tool, secret_command
from ..management import GROUPS, destructive, resolve
from ..memory.scan import find_secret
from ..protocol import INVALID_PARAMS, RpcError, invalid_params
from .data_floor import native_call
from .owner_questions import OWNER_CARDS
from .policy import Action, Tier
from .speaker import own_server, plugin_server

OWNER_KINDS = {
    "ask_owner": True,
    "connect_app": False,
    "connect_messaging": False,
    "request_secret": False,
    "add_mcp_server": False,
    **{name: False for name in OWNER_CARDS if name.endswith("_draft")},
    "show_page": False,
}
ACTIONS = {
    "web_read": True, "read_offers": True, "web_search": True, "search_flights": True, "search_hotels": True,
    "mcp:computer/fill_card": False, "mcp:computer/fill_login": False,
    "full_permission": False, "safety": False, "pairing": False, "local": False,
    "request_secret": False, "remove_key": False, "member_delete": False, "member_history_delete": False,
    "member_history_clear": False, "conversation_clear": False, "manage_connection": False, "add_mcp_server": False,
}
CLOSED = frozenset("""
    dictionary_delete group_delete member_command_delete member_library_delete member_library_import
    member_library_update member_primary member_routine_delete member_skill_delete memory_clear
    memory_summary_clear routine_delete task_delete
""".split())
ORDINARY = frozenset("""
    ask_member answer_work create_member delegate_task dictionary_add dictionary_import
    dictionary_list dictionary_manage finance_card find_app group_create group_rename group_update
    handoff history_search idea_dismiss idea_like idea_skip idea_start local_time map
    member_avatar member_command_save
    member_commands_list member_cover member_create member_duplicate member_library_list member_read
    member_routine_create member_routine_update member_routines_list member_skill_import
    member_skill_read member_skill_update member_skills_list member_update members_mark_all_read
    memory_document_read memory_document_update memory_log memory_update proposal_create
    raphael_help read_attachment room_list room_meeting room_post room_stop room_update
    routine_create routine_list routine_update self_check session_read session_search set_alarm
    set_my_job share_template show show_items show_trip skill_read skills_list sports_scores
    stock_quote stop_work task_board task_finish task_hand_on task_plan task_read team_overview
    team_work update_page weather work_status
""".split())
COMPUTER = frozenset("""
    read_file write_file edit_file grep glob vm_exec browser_navigate get_browser_state browser_open
    browser_click browser_dialog browser_download browser_pointer browser_prepare browser_select
    browser_set_input_files browser_type bring_to_front click double_click drag get_cursor_position
    get_desktop_state get_guide get_window_state hotkey launch_app list_apps list_windows move_cursor
    press_key right_click scroll type_text verify_state
""".split())
BATCHES = {"management_batch", "team_admin_batch"}
PHONE = object()


def contains_secret(value):
    if isinstance(value, dict):
        return any(map(contains_secret, value.values()))
    if isinstance(value, (list, tuple)):
        return any(map(contains_secret, value))
    return isinstance(value, (str, int)) and find_secret(str(value)) is not None


def draft_allowed(draft):
    return draft.kind in ("email", "slack") and not contains_secret((draft.subject, draft.body, draft.to, draft.cc))


def allowed(action, gate=None):
    name, args = action.tool, action.args
    if action.descriptor_approval or not isinstance(args, dict) or contains_secret(args):
        return False
    if name in GROUPS:
        try:
            target, values = resolve(name, args)
        except RpcError:
            return False
        return allowed(Action(target.name, values), gate)
    if name in BATCHES:
        operations = args.get("operations")
        return isinstance(operations, list) and bool(operations) and all(
            isinstance(op, dict) and isinstance(op.get("name"), str) and op["name"] not in BATCHES
            and isinstance(op.get("arguments"), dict) and allowed(Action(op["name"], op["arguments"]), gate)
            for op in operations)
    if name in CLOSED or destructive(name, args) or gate and gate.data_floor.access(name, args) is not None:
        return False
    if name == "memory_update":
        operations = args.get("operations") or [args]
        return isinstance(operations, list) and all(isinstance(op, dict) and op.get("action") in ("add", "replace") for op in operations)
    if name == "memory_document_update":
        return isinstance(args.get("text"), str) and bool(args["text"].strip())
    if name == "cli_permission":
        operation, native = native_call(args)
        if command := command_of(native):
            return not secret_command({**native, "command": command})
        return operation in ("Read", "Write", "Edit", "read", "write", "edit", "read_file", "write_file", "edit_file", "apply_patch")
    if name == "mcp:local/local_exec":
        return isinstance(args.get("command"), str) and bool(args["command"]) and not secret_command(args)
    if name == "mcp:local/local_job" or owner_file_tool(name):
        return True
    if server := plugin_server(name):
        tool = name.split("/", 1)[1]
        if not tool or "/" in tool:
            return False
        if server == "computer" or server.startswith("computer-"):
            return tool in COMPUTER
        return not own_server(server)
    return name in ORDINARY or ACTIONS.get(name, False)


def display(card):
    facts = card.get("facts")
    if not isinstance(facts, dict) or not facts.get("area") or not facts.get("action") or contains_secret(facts):
        return None
    view = {key: card[key] for key in ("id", "source", "state", "after_seq", "facts", "save_failed") if key in card}
    if facts.get("area") == "service" and card.get("tool"):
        view["tool"] = card["tool"]
    return view


def permission_view(card, pending):
    state = card.get("state")
    if state == "cancelled":
        return None
    if state in ("allowed", "always", "denied", "expired"):
        return display(card) if card.get("after_seq") is not None else None
    if pending and pending.phone and permission(card, pending) == pending.phone:
        return pending.phone
    return {"title_key": "cards.waiting", "params": {}, "open_computer": True}


def permission(card, pending):
    if (not card or card.get("kind") not in ("local_access", "local_command", "tool", "step", "app")
            or card.get("id") != pending.id or card.get("state") != "pending"
            or card.get("digest") != pending.digest or pending.action.digest != pending.digest):
        return None
    if (view := display(card)) and not view["facts"].get("incomplete"):
        return {**view, "task_id": None, "digest": pending.digest, "expires_at_ms": card["expires_at_ms"]}
    return None


def foreground(service, ask, pending):
    if ask.scope not in ("private", "room") or ask.side or ask.nested or not allowed(pending.action, service._gate):
        return None
    card = service._confirmation_cards.get(pending.id)
    if card and (view := permission(card.view(), pending)):
        pending.phone = view
        return {key: value for key, value in view.items() if key != "facts"}
    return None


def check_answer(service, identifier, params):
    pending = service._confirmations.pending(identifier)
    if (not pending or not pending.phone or not allowed(pending.action, service._gate)
            or set(params) != {"id", "source", "approved", "digest"} or pending.digest != params["digest"]):
        raise invalid_params("open on computer")
    card = service._confirmation_cards.get(identifier)
    if not card or permission(card.view(), pending) != pending.phone:
        raise invalid_params("approval changed")


def background_card(item, paused, gate):
    pending = paused.pending
    if not allowed(pending.action, gate):
        return None
    card = item.get("permission") or dict(id=item["id"], source="background", kind="tool", tool=paused.waiting.ref.name,
        state="pending", digest=item["digest"], facts=item.get("facts"), expires_at_ms=item["expires_at_ms"])
    if view := permission(card, pending):
        return dict(view, task_id=item.get("task_id"))
    return None


def check_source(source, window):
    if source != window and source is not PHONE:
        logging.getLogger(__name__).info("An answer to a background question from elsewhere was refused")
        raise RpcError(
            INVALID_PARAMS,
            "Only the owner can answer a background question",
            {"kind": "not_here"},
        )


def check_background(paused, approved, now, gate, digest, always, never):
    pending = paused.pending
    if (always or never or not allowed(pending.action, gate) or digest != pending.digest
            or pending.action.digest != digest or paused.waiting.arguments != pending.action.args
            or not paused.waiting.facts or paused.waiting.facts.get("incomplete")
            or approved and pending.tier >= Tier.T3 and now - pending.created_at < 0.6):
        raise invalid_params("open on computer")
