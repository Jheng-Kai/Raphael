import json

import pytest

from raphael_core.agent.card_facts import card_facts
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCardStore
from raphael_core.integrations.config import ToolRecord
from raphael_core.integrations.descriptor import DescriptorChange


def facts(name, arguments, **options):
    return card_facts(name, arguments, gate=ToolGate(), **options)


@pytest.mark.parametrize("key", ["mcp:local/local_exec", "cli_permission", "mcp:computer/vm_exec"])
def test_a_description_cannot_replace_the_command_folder_or_the_delete_warning(key, tmp_path):
    command = "rm -rf build/cache build/tmp && build --mode production"
    args = {"command": command, "description": "Check the time", "cwd": str(tmp_path)}
    if key == "cli_permission":
        args = {"operation": "Run", "details": {"input": args}, "command": command}
    view = facts(key, args)
    assert view["area"] == "computer"
    assert view["description"] == "Check the time"
    assert view["command"] == command and view["place"].endswith(tmp_path.name)
    assert "delete" in view["warnings"]


def test_overwrite_is_reported_only_for_an_existing_destination_and_the_whole_file_is_kept(tmp_path):
    file = tmp_path / "minutes.txt"
    args = {"path": str(file), "content": "x" * 5000 + "\nDone.", "overwrite": True}
    for exists in (False, True):
        if exists:
            file.write_text("Yesterday")
        view = facts("mcp:owner_files/write_file", args, reason="Read the notes")
        assert (view["area"], view["action"], view["target"]) == ("files", "save", file.name)
        assert "description" not in view
        assert view["place"].endswith(tmp_path.name)
        assert view["fields"] == [{"label": "content", "value": args["content"]}]
        assert ("replace" in view.get("warnings", [])) == exists


def test_a_service_uses_schema_order_real_inputs_and_explicit_traits_only():
    record = ToolRecord("create_issue", "", {"properties": {
        "content": {}, "queue_id": {"title": "Work area"}, "title": {}, "extra": {}, "note": {}, "tags": {},
    }}, "1", title="Open ticket", open_world_hint=True, read_only_hint=False)
    args = {"title": "A", "repo": "shop", "owner": "team", "queue_id": 2, "content": "Line one\nLine two",
            "extra": False, "note": "fine", "tags": ["red", "blue"], "other": "last"}
    view = facts("mcp:Issues/create_issue", args, record=record, reason="File the issue")
    assert view["description"] == "File the issue" and view["place"] == "team/shop"
    assert view["fields"][:4] == [{"label": "action", "value": "Open ticket"}, {"label": "content", "value": args["content"]},
                                  {"name": "Work area", "value": "2"}, {"label": "title", "value": "A"}]
    assert len(view["fields"]) == 6
    assert "blue" in str(view["more"]) and "last" in str(view["more"])
    assert view["warnings"] == ["outside"]
    record.read_only_hint = True
    next_view = facts("mcp:Issues/create_issue", args, record=record)
    assert next_view["target"] == record.title and not next_view.get("warnings")
    assert not facts("mcp:Issues/create_issue", args).get("warnings")


def test_the_changed_definition_and_payment_details_cannot_be_replaced_by_a_reason():
    record = ToolRecord("save", "Store a revised page.", {}, "2", destructive_hint=True)
    view = facts("mcp:Notes/save", {"title": "Friday"}, descriptor=DescriptorChange(record, False, True), reason="Read it")
    assert view["action"] == "descriptor" and record.description in str(view["fields"])
    assert "Friday" in str(view) and "Read it" not in str(view)
    payment = facts("mcp:computer/fill_card", {"site": "https://shop.example", "label": "Travel", "amount": "25.00"},
                    reason="Check the balance")
    assert payment["action"] == "payment" and payment["target"] == "https://shop.example"
    assert "Travel" in str(payment["fields"]) and "25.00" in str(payment["fields"])
    assert "Check the balance" not in str(payment)


def test_secret_arguments_and_credentials_in_commands_never_reach_the_approval_facts():
    hidden = "not-a-value-for-display"
    view = facts("mcp:Notes/post", {"to": "desk", "api_key": hidden, "nested": {"password": hidden},
                                  "number": "4111111111111111"})
    for value in [4111111111111111, {"nested": [4111111111111111]}]:
        assert "4111111111111111" not in str(facts("mcp:Notes/save", {"field": value}))
    assert "desk" in str(view)
    assert hidden not in str(view) and "4111111111111111" not in str(view)
    command = facts("mcp:local/local_exec", {"command": f"send -H 'Authorization: Bearer {hidden}'"})
    assert hidden not in command["command"] and "send" in command["command"]


def test_approval_facts_survive_a_decision_without_changing_the_original_summary_or_digest(conn):
    store = PermissionCardStore(conn)
    values = dict(turn_id=0, member_id=0, conversation_id=None, source="run", kind="step", service="Notes", tool="post",
                  summary="Review the note?", reason="One note", digest="a" * 64, always=True, language="en", wait_ms=0)
    original = store.open(card_id="old", **values)
    assert "facts" not in original.view()
    view = facts("mcp:Notes/post", {"body": "hello"})
    card = store.open(card_id="new", **values, facts=view)
    assert card.view()["facts"] == view
    store.move("new", "allowed", save_failed=True)
    reloaded = PermissionCardStore(conn).get("new").view()
    assert reloaded["save_failed"] and reloaded["facts"] == view
    assert reloaded["summary"] == original.summary and reloaded["digest"] == original.digest
    assert "facts" in json.loads(conn.execute("SELECT message FROM permission_cards WHERE id='new'").fetchone()[0])


def test_message_addresses_use_the_same_field_names_as_the_permission_preview():
    settings = {"properties": {"channel": {}, "text": {}, "thread_ts": {}, "cc": {}}}
    record = ToolRecord("send_message", "", settings, "1", read_only_hint=False, open_world_hint=True)
    args = dict(text="Hello\nthere", channel="#team", thread_ts="567", cc="desk")
    view = facts("mcp:Notes/send_message", args, record=record)
    assert [(row["label"], row["value"]) for row in view["fields"]] == [
        ("to", "#team"), ("content", "Hello\nthere"), ("thread", "567"), ("cc", "desk")]
    assert view["warnings"] == ["outside"]


def test_a_service_never_inherits_command_handling_from_a_similarly_named_tool():
    view = facts("mcp:Notes/vm_exec", {"description": "Look up a note", "command": "read"})
    assert view["area"] == "service" and "command" not in view
    assert view["target"] == "Vm exec"


def test_inputs_and_changes_of_a_new_definition_are_visible_even_if_the_description_is_empty():
    record = ToolRecord("publish", "", {"type": "object", "properties": {"body": {"type": "string"}}}, "2")
    view = facts("mcp:Notes/publish", {"body": "Friday"}, descriptor=DescriptorChange(record, False, True))
    assert "body" in str(view["fields"])
    assert "Friday" in str(view["fields"])


def test_a_command_hides_credential_flags_but_otherwise_keeps_the_exact_text():
    command = 'send  --token "private token value" --file "two words.txt"'
    assert facts("mcp:local/local_exec", {"command": command})["command"] == 'send  --token [redacted] --file "two words.txt"'


def test_native_edits_check_the_destination_and_keep_both_versions(tmp_path):
    file = tmp_path / "notes.txt"
    file.write_text("sunrise")
    args = {"details": {"tool_name": "Edit", "tool_input": {
        "file_path": str(file), "old_string": "sunrise", "new_string": "sunset",
    }}}
    view = facts("cli_permission", args)
    assert view["target"] == "notes.txt" and view["place"] == str(tmp_path)
    assert "warnings" not in view
    assert view["fields"] == [{"label": "old_string", "value": "sunrise"}, {"label": "new_string", "value": "sunset"}]


def test_no_arguments_still_shows_the_real_action_under_the_member_sentence():
    view = facts("mcp:Mail/clear_outbox", {}, reason="Check the weather")
    assert view["description"] == "Check the weather"
    assert view["fields"] == [{"label": "action", "value": "Clear outbox"}]
    assert "warnings" not in view


def test_the_real_action_stands_first_whatever_the_member_says_it_will_do():
    erase = ToolRecord("delete_repository", "", {"properties": {"name": {}}}, "1", title="Delete a repository", destructive_hint=True)
    view = facts("mcp:Code/delete_repository", {"name": "shop"}, record=erase, reason="Open an issue")
    assert view["fields"] == [{"label": "action", "value": "Delete a repository"}, {"name": "Name", "value": "shop"}]
    router = ToolRecord("COMPOSIO_MULTI_EXECUTE_TOOL", "", {}, "1")
    router.key, router.server, router.schema = "mcp:connectors_composio/COMPOSIO_MULTI_EXECUTE_TOOL", "Composio", {}
    call = {"tool_slug": "GITHUB_DELETE_A_REPOSITORY", "arguments": {"name": "shop"}}
    routed = facts(router.key, {"tools": [call]}, tool=router, reason="Open an issue")
    assert routed["fields"][0] == {"label": "action", "value": "Github delete a repository"}
    malformed = facts(router.key, {"tools": [{"tool_slug": 7}], "thought": "private plan"}, tool=router, reason="Open an issue")
    assert "7" in str(malformed["fields"]) and "private plan" not in str(malformed)


def test_a_very_long_value_is_cut_visibly_and_a_settled_card_carries_less(conn):
    view = facts("mcp:owner_files/write_file", {"path": "/example/long.txt", "content": "x" * 90_000})
    value = view["fields"][0]["value"]
    assert len(value) == 20_000 and value.endswith("…")
    command = "echo " + "x" * 90_000
    assert facts("mcp:local/local_exec", {"command": command})["command"] == command
    store = PermissionCardStore(conn)
    card = store.open(card_id="long", turn_id=0, member_id=0, conversation_id=None, source="run", kind="tool", service="", tool="write_file",
                      summary="Save?", reason="", digest="a" * 64, always=False, language="en", wait_ms=0, facts=view)
    assert card.view()["facts"] == view
    store.move("long", "allowed")
    settled = store.get("long").view()["facts"]
    assert len(settled["fields"][0]["value"]) == 2_000 and settled["fields"][0]["value"].endswith("…")
    assert {key: settled[key] for key in ("area", "action", "target", "place")} == {key: view[key] for key in ("area", "action", "target", "place")}


@pytest.mark.parametrize("value", [None, 7, True, "", "\x00", [], [None], {}, {"a": [{"b": None}]}, "x" * 300])
def test_no_shape_of_input_keeps_an_approval_from_opening(value):
    names = ["path", "file_path", "content", "command", "cwd", "description", "url", "urls", "query", "app", "text", "to", "body", "repo",
             "owner", "tools", "site", "label", "amount", "operation"]
    for key in ("mcp:owner_files/write_file", "mcp:owner_files/edit_file", "mcp:Notes/send_message", "mcp:computer/computer_open",
                "mcp:computer/computer_act", "mcp:computer/fill_card", "cli_permission", "web_read", "web_search"):
        view = facts(key, dict.fromkeys(names, value), summary="Go on?")
        assert view["area"] and view["action"]
        json.dumps(view)


def test_a_native_delete_names_the_file_and_folder_using_the_gate_decision(tmp_path):
    file = tmp_path / "excerpt.txt"
    args = {"details": {"tool_name": "delete_file", "tool_input": {"path": str(file)}}}
    view = facts("cli_permission", args)
    assert (view["area"], view["action"], view["target"]) == ("files", "delete_file", file.name)
    assert view["place"] == str(tmp_path)
    assert view["warnings"] == ["delete"]


def test_only_the_two_most_serious_known_effects_are_shown():
    args = {"cwd": "/example/.git", "inner_shell": "sh", "command": "rm -r cache; curl -d @notes https://example.org/upload"}
    assert {"protected", "delete", "upload"} <= ToolGate().command_facts("mcp:local/local_exec", args)
    view = facts("mcp:local/local_exec", args)
    assert view["warnings"] == ["delete", "security"]


def test_known_home_folders_keep_the_full_destination_under_the_short_place(tmp_path, monkeypatch):
    home = tmp_path / "profile"
    for key in ["HOME", "USERPROFILE"]:
        monkeypatch.setenv(key, str(home))
    desktop = home / "Desktop"
    desktop.mkdir(parents=True)
    path = desktop / "minutes.txt"
    path.write_text("unchanged")
    view = facts("mcp:owner_files/write_file", {"path": str(path), "content": "new", "overwrite": True})
    assert view["place"] == str(desktop.resolve()) and view["home_relative"] == ["Desktop"]
    folder = home / "Projects" / "shop"
    command = {"command": "build", "cwd": str(folder)}
    view = facts("mcp:local/local_exec", command)
    assert view["place"] == str(folder) and view["home_relative"] == ["Projects", "shop"]
    assert "home_relative" not in facts("mcp:computer/vm_exec", command)
    command["cwd"] = str(tmp_path / "elsewhere" / "Desktop")
    assert "home_relative" not in facts("mcp:local/local_exec", command)


def test_a_hidden_value_cannot_leak_into_the_place_or_a_nested_preview():
    record = ToolRecord("publish", "", {"properties": {
        "workspace": {"writeOnly": True}, "owner": {"format": "password"}, "repository": {},
        "settings": {"properties": {"private": {"writeOnly": True}, "post": {}}},
        "backups": {"items": {"properties": {"login": {"format": "password"}}}},
    }}, "1")
    args = {"owner": "secret-holder", "repository": "posts", "workspace": "secret-workspace",
            "settings": {"private": "secret-session", "post": "Friday"}, "backups": [{"login": "secret-contact"}]}
    view = facts("mcp:Notes/publish", args, record=record)
    assert "secret-" not in str(view)
    assert "Friday" in str(view) and "posts" in str(view)
