import json

import pytest

from test_chat_setup_share import rig, public_draft, public_recipe  # noqa: F401
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.ledger import Ledger
from raphael_core.brain.openrouter import TextCompletion
from raphael_core.brain.providers.chatgpt import ChatGPTProvider
from raphael_core.members.template_author import public_findings
from raphael_core.protocol import RpcError
from raphael_core.worker.loop import Outcome


@pytest.mark.parametrize("reference", ["cli:codex:chosen?effort=high", "cli:claude:chosen", "cli:gemini:chosen", "@chatgpt:gpt-6-luna?effort=high"])
async def test_subscription_author_uses_the_member_brain_and_records_once(rig, monkeypatch, reference):
    service = rig.team.members
    service.store.update_member(rig.member.id, model=reference)
    turn = service._history.add(session_id="share", question="Share", route="answer", prefix="", text="", status="running", member_id=rig.member.id)
    ledger = Ledger(rig.team.memory._spend)
    rig.team.memory._cli_brains = object()
    calls = []
    async def answer(loop):
        assert loop.model == reference and loop.ledger is not ledger
        assert loop.tools == [] and loop.no_tools and loop.structured
        assert not loop.resume_session and loop.rate_limit_waits == ()
        calls.append(loop.model)
        loop.ledger.add(model=loop.model, cost_usd=0, prompt_tokens=12, completion_tokens=6, billing_source="subscription")
        loop._queue.put_nowait(Outcome("done", final=json.dumps(public_draft())))
    monkeypatch.setattr(CliLoop, "_work", answer)
    provider = ChatGPTProvider(None)
    async def chat(**kwargs):
        calls.append(kwargs["model"])
        return TextCompletion(json.dumps(public_draft()), kwargs["model"], 0, 12, 6, 1, [])
    monkeypatch.setattr(provider, "chat_text", chat)
    rig.team.memory._base_client = provider
    card = await service.template_cards.show(turn, rig.member.id, "Share", ledger=ledger)
    assert calls == [reference] and len(ledger.calls) == 1
    assert ledger.calls[0]["billing_source"] == "subscription" and ledger.calls[0]["cost_usd"] is None
    assert ledger.calls[0]["tokens"] == 18
    assert not (await service.template_cards.review({"id": card["id"]}))["findings"]


@pytest.mark.parametrize("text", ["owner@private.example", "account_id: ACCOUNT-123", "C:\\Users\\Owner\\private.txt", "C:/Users/Owner/private.txt",
                                  "Run /Users/owner/check.py", "file:///home/owner/check.py", "https://localhost/private"])
def test_gate_reasons_never_contain_the_matched_private_identifier(text):
    assert public_findings(public_recipe(instructions=text)) == [{"kind": "secret", "path": "template.instructions"}]


def test_public_documentation_links_are_not_private_addresses():
    assert public_findings(public_recipe(instructions="Check https://docs.example.org/home/guide and GET /users/me for public documentation.")) == []


async def test_private_second_draft_is_blocked_with_the_existing_card_reason(rig):
    from agent.conftest import completion
    service = rig.team.members
    turn = service._history.add(session_id="share", question="Share", route="answer", prefix="", text="", status="running", member_id=rig.member.id)
    rig.brain.replies = [completion(public_draft(instructions="Email owner@private.example")) for _ in range(2)]
    card = await service.template_cards.show(turn, rig.member.id, "Share")
    assert len(rig.brain.json_calls) == 2
    assert (await service.template_cards.review({"id": card["id"]}))["findings"] == [{"kind": "secret", "path": "template.instructions"}]
    with pytest.raises(RpcError):
        await service.template_cards.publish({"id": card["id"]})
    with pytest.raises(RpcError):
        await service.template_cards.save({"id": card["id"]})


async def shared(rig, *drafts):
    from agent.conftest import completion
    cards = rig.team.members.template_cards
    turn = rig.team.members._history.add(session_id="share", question="Share", route="answer", prefix="", text="", status="running", member_id=rig.member.id)
    rig.brain.replies = [completion(draft) for draft in drafts]
    card = await cards.show(turn, rig.member.id, "Share")
    [view] = cards.views([turn])[turn]
    return card, view, (await cards.review({"id": card["id"]}))["template"]


EVENT = {"app": "composio:gmail", "event": {"tool": "mcp:composio-gmail/GMAIL_FETCH_EMAILS", "arguments": {"max_results": 5}, "items": "messages", "id": "id"},
         "filter": {"field": "subject", "equals": "Weekly guide", "operator": "contains"}}


@pytest.mark.parametrize("schedule,when", [
    ({"kind": "every", "hours": 7}, None),
    ({"kind": "every", "minutes": 30, "from": "09:00", "to": "18:00"}, None),
    ({"kind": "every", "days": [1, 3], "hours": 2, "from": "09:00", "to": "18:00"}, None),
    ({"kind": "weekly", "days": [1, 4], "time": "08:15"}, None),
    ({"kind": "monthly", "day": 31, "time": "18:00"}, None),
    ({"kind": "daily", "timezone": "Asia/Taipei", "time": "07:13"}, None),
    (None, {"webhook": True}),
    (None, EVENT),
])
async def test_a_shared_routine_keeps_its_own_schedule_and_trigger(rig, schedule, when):
    rig.team.members.store.create_routine(member_id=rig.member.id, title="Guide check for Alice", prompt="Tell Alice which guides changed.",
                                          schedule=schedule, when=when, next_run_ms=None)
    _, view, template = await shared(rig, public_draft(private=[{"text": "Alice", "instead": "the editor"}]))
    assert template["routines"] == [{"title": "Guide check for the editor", "prompt": "Tell the editor which guides changed.", "schedule": schedule, "when": when}]
    assert view["routines"] == [{"title": "Guide check for the editor", "schedule": schedule, "when": when}] and view["findings"] == view["left_out"] == []


@pytest.mark.parametrize("prompt", ["Run `python3 /Users/owner/work/check.py --all` and report.", "python3 /home/owner/check.py", "Run C:\\Users\\Owner\\check.ps1", "Run ~/check.sh"])
async def test_a_routine_that_runs_a_file_of_this_computer_is_left_out_and_named(rig, prompt):
    rig.team.members.store.create_routine(member_id=rig.member.id, title="Check run", prompt=prompt, schedule={"kind": "every", "hours": 7}, next_run_ms=None)
    card, view, template = await shared(rig, public_draft(private=[{"text": prompt, "instead": "Write a weekly summary."}]))
    assert template["routines"] == [] and view["routines"] == []
    assert view["findings"] == [] and view["left_out"] == [{"kind": "local", "name": "Check run"}]
    assert '"Check run" was left out: it uses a file on this computer' in card["text"]
    assert await rig.team.members.template_cards.save({"id": view["id"]})


async def test_a_trigger_with_private_words_is_left_out_with_its_routine(rig):
    trigger = {**EVENT, "filter": {"field": "from", "equals": "alice@private.example"}}
    rig.team.members.store.create_routine(member_id=rig.member.id, title="Mail check", prompt="Sum up the mail.", schedule=None, when=trigger, next_run_ms=None)
    _, view, template = await shared(rig, public_draft(private=[{"text": "alice@private.example", "instead": "the sender"}]))
    assert template["routines"] == [] and view["left_out"] == [{"kind": "private", "name": "Mail check"}]


async def test_a_private_word_is_replaced_as_a_whole_word_only(rig):
    rig.team.members.capabilities.keep_recipe(rig.member.id, "---\nname: timing\ndescription: Time a guide\n---\nTim times it. 請小明看時間。C:\\Work\\Tim", {})
    _, _, template = await shared(rig, public_draft(private=[{"text": "Tim", "instead": "The editor"}, {"text": "小明", "instead": "同事"},
                                                             {"text": "C:\\\\Work\\\\Tim", "instead": "the work folder"}, {"text": "  ", "instead": "gap"}]))
    assert template["skills"] == [{"text": "---\nname: timing\ndescription: Time a guide\n---\nThe editor times it. 請同事看時間。the work folder"}]


async def test_what_stays_private_after_the_second_draft_is_left_out_and_the_rest_can_be_saved(rig):
    service = rig.team.members
    service.capabilities.keep_recipe(rig.member.id, "---\nname: clean\ndescription: Check a guide\n---\nRun the script.",
                                     {"scripts/check.py": "print('ok')\n", "references/people.md": "Ask alice@private.example"})
    service.capabilities.keep_recipe(rig.member.id, "---\nname: upload\ndescription: Upload a guide\n---\nRun the script.",
                                     {"scripts/upload.js": "const token = args[position];\n", "scripts/size.py": "print(3)\n"})
    service.capabilities.keep_recipe(rig.member.id, "---\nname: contacts\ndescription: Who to ask\n---\nAsk alice@private.example", {})
    service.store.create_routine(member_id=rig.member.id, title="Daily note", prompt="Write to alice@private.example", schedule={"kind": "daily", "time": "09:00"}, next_run_ms=None)
    _, view, template = await shared(rig, public_draft(), public_draft())
    assert '"path": "template.skills[0].files.references/people.md"' in rig.brain.json_calls[1]["user"]
    assert [skill["files"] for skill in template["skills"]] == [{"scripts/check.py": "print('ok')\n"}, {"scripts/size.py": "print(3)\n"}]
    assert template["routines"] == []
    assert view["findings"] == [] and sorted(item["name"] for item in view["left_out"]) == ["Daily note", "contacts", "references/people.md", "scripts/upload.js"]
    assert {item["kind"] for item in view["left_out"]} == {"private"}
    assert "alice" not in (await service.template_cards.save({"id": view["id"]}))["text"]


async def test_a_skills_text_files_come_back_the_same_after_export_and_import(rig):
    service = rig.team.members
    files = {"scripts/check.py": "import sys\nprint(sys.argv[1:])\n", "references/steps.md": "一、先看\n二、再改\n"}
    text = "---\nname: alice-check\ndescription: Check a guide\n---\nRun scripts/check.py."
    service.capabilities.keep_recipe(rig.member.id, text, files)
    _, _, template = await shared(rig, public_draft(private=[{"text": "alice", "instead": "the editor"}]))
    assert template["skills"] == [{"text": text.replace("alice", "the editor"), "files": files}]
    from members.test_answering import live_said
    rig.brain.chats = [live_said("Hello.")]
    made = (await rig.agent.call("members.template", {"action": "import", "name": "Copy", "template": template}))["member"]["id"]
    [skill] = service.capabilities.owned_skills(made)
    assert skill["name"] == "the-editor-check"
    folder = service.capabilities._path(made, skill["id"]).parent
    assert {name: (folder / name).read_bytes().decode() for name in files} == files
