import asyncio
import json

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.public_events import COMPACTED_EVENT
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.usage import tool_group
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.services.attachment_store import AttachmentStore, task_scope
from raphael_core.services.attachments import checked

from .conftest import ARGUMENT, report, turn, until, use
from .test_delegate import Gate, children, delegate, member_turn


def read(rig, source, task_id, **changes):
    params = {"conversation_id": source.conversation_id, "turn_id": source.id, "task_id": task_id}
    return rig.rpc.call("agent.history.subagent", {**params, **changes})


async def test_only_a_subagent_of_this_conversation_and_turn_can_be_read(make_rig):
    rig = make_rig()
    member, source = member_turn(rig)
    store = rig.service._store
    child, = store.accept_delegates(source=source, parent=None, member_id=member.id, language="en",
                                    pieces=[("Check this", "Entire context", "sample")])
    ordinary = store.create(session_id="own", member_id=member.id, language="en", text="Other work")
    other = AgentHistory(rig.conn, rig.wall).add(session_id="other", question="Another turn", route="answer",
                                                member_id=member.id, source="app", prefix="", text="", status="running")
    before = rig.conn.total_changes
    assert (await read(rig, source, child))["context"] == "Entire context"
    for params in ({"turn_id": other}, {"conversation_id": source.conversation_id + 1}, {"turn_id": True},
                   {"task_id": ordinary}, {"task_id": 2**70}, {"task_id": None}):
        with pytest.raises(RpcError) as refused:
            await read(rig, source, **{"task_id": child, **params})
        assert refused.value.code == INVALID_PARAMS
    assert rig.conn.total_changes == before
    rig.conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id=?", (source.id,))
    with pytest.raises(RpcError):
        await read(rig, source, child)


async def test_public_words_and_actions_survive_in_order_without_enlarging_the_turn(make_rig, plugins):
    rig = make_rig()
    member, source = member_turn(rig)
    await plugins.connect(note="T1")
    goal = "Check these items. " * 24
    gate = Gate()
    from .conftest import call
    rig.client.replies.extend([turn("Private.", [call("send_message", {"message": "I found two entries."}, "opening"),
                                                use("Notes__note", {"text": ARGUMENT}, "c1")]), gate.hold])
    pending = asyncio.create_task(delegate(rig, member, source, goal=goal.strip(), context="Use the whole list."))
    await until(lambda: gate.active)
    try:
        task_id = children(rig)[0]["id"]
        task = rig.task(task_id)
        rig.service._progress(task, COMPACTED_EVENT)
        rig.service._progress(task, "Both entries match.")
        view = await read(rig, source, task_id)
        assert (view["goal"], view["context"], view["state"]) == (goal.strip(), "Use the whole list.", "running")
        assert [row.get("text", row.get("tool")) for row in view["steps"]] == ["I found two entries.", "note", "Both entries match."]
        assert ARGUMENT not in json.dumps(view)
        assert not any("detail" in row for row in view["steps"])
        assert not AgentHistory(rig.conn).messages([source.id]).get(source.id)
    finally:
        gate.release.set()
        await pending
    rig.service._store = TaskStore(rig.conn)
    result = await read(rig, source, task_id)
    assert result["steps"] == view["steps"]
    assert result["report"] == "Part done and written up in full."
    assert not {"steps", "goal", "context", "report"} & rig.service.delegate_views_for_turns([source.id])[source.id][0].keys()
    assert rig.service._store.tool_steps(task_id) == 1
    assert all(tool_group(kind, None, None) is None for kind in ("progress", "reply"))


async def test_the_full_report_is_read_only_for_the_selected_task(make_rig):
    rig = make_rig()
    member, source = member_turn(rig)
    text = "A detailed finding. " * 60 + "Last finding."
    rig.client.replies.extend([report(text), report("Other finding.")])
    await delegate(rig, member, source, goal="First")
    await delegate(rig, member, source, goal="Second")
    a, b = rig.service.delegate_views_for_turns([source.id])[source.id]
    assert a["task_id"] < b["task_id"]
    assert (await read(rig, source, a["task_id"]))["report"] == text
    assert (await read(rig, source, b["task_id"]))["report"] == "Other finding."


async def test_report_links_only_resolve_files_available_to_the_selected_subagent(make_rig, tmp_path):
    rig = make_rig()
    member, source = member_turn(rig)
    files = AttachmentStore(tmp_path, rig.conn)
    rig.service.use_attachment_store(files)
    store = rig.service._store
    first, second = store.accept_delegates(source=source, parent=None, member_id=member.id, language="en",
                                            pieces=[("One", "", "sample"), ("Two", "", "sample")])

    def save(task_id, name):
        return files.save(checked(name, "text/plain", b"Details"), ownership=task_scope(task_id)).stored_id

    wanted = save(first, "schedule.txt")
    other = save(second, "another.txt")
    for number in range(9):
        save(first, f"other-{number}.txt")
    text = f"[Schedule](attachment:{wanted}) [Other](attachments/{other})"
    store.finish(first, "done", prefix="", text=text, detail=None, reason=None)
    view = await read(rig, source, first)
    assert view["files"] == [{"id": wanted, "name": "schedule.txt"}]


async def test_native_detail_is_private_ordered_and_survives_interruption(make_rig):
    rig = make_rig()
    member, source = member_turn(rig)
    history = AgentHistory(rig.conn, rig.wall)
    params = {"turn_id": source.id, "conversation_id": source.conversation_id, "key": "child"}
    def write(**item):
        history.add_message(source.id, "event", json.dumps({"type": "subagent_item", "key": "child", **item}))
    async def detail(**changes):
        return await rig.rpc.call("agent.history.subagent", {**params, **changes})
    write(type="subagent", name="part", state="running")
    assert (await detail())["steps"] == []
    write(kind="commentary", text="Starting")
    write(kind="tool", tool="map", outcome="in_progress", item="step")
    assert (await detail())["steps"][-1]["outcome"] == "in_progress"
    write(kind="tool", tool="map", outcome="ok", item="step")
    write(kind="final_answer", text="Finished")
    write(type="subagent", name="part", state="interrupted")
    assert (await detail())["steps"][-1]["text"] == "Finished"
    write(kind="tool", tool="weather", outcome="ok", item="late")
    write(type="subagent", name="part", state="done")
    result = await detail()
    assert result["report"] == "Finished" and not result["goal"]
    assert [s.get("text", s.get("tool")) for s in result["steps"]] == ["Starting", "map", "weather"]
    assert "Starting" not in str(history.messages([source.id])) and "Finished" not in str(history.messages([source.id]))
    for bad in [{"key": "other"}, {"conversation_id": source.conversation_id + 1}, {"task_id": 1}]:
        with pytest.raises(RpcError):
            await detail(**bad)
    write(type="subagent", name="part", state="done", member_id=member.id + 1)
    with pytest.raises(RpcError):
        await detail()


async def test_native_steps_carry_the_names_steps_have_elsewhere(make_rig):
    rig = make_rig()
    _, source = member_turn(rig)
    history = AgentHistory(rig.conn, rig.wall)
    named = {"commandExecution": "local_exec", "webSearch": "web_search", "fileChange": "edit_file",
             "owner_files__read_file": "read_file", "find_tools": "find_tools"}
    history.add_message(source.id, "event", json.dumps({"type": "subagent", "key": "child", "name": "part", "state": "running"}))
    for item, tool in enumerate(named):
        history.add_message(source.id, "event", json.dumps(
            {"type": "subagent_item", "key": "child", "kind": "tool", "item": item, "tool": tool, "outcome": "ok"}))
    view = await rig.rpc.call("agent.history.subagent", {"turn_id": source.id, "conversation_id": source.conversation_id, "key": "child"})
    assert [step["tool"] for step in view["steps"]] == list(named.values())
    assert [step["server"] for step in view["steps"]] == [None, None, None, None, "Raphael"]
