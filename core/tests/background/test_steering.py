import asyncio

from raphael_core.agent.history import AgentHistory
from .conftest import report, until


async def test_a_background_turn_receives_the_addition_in_its_loop_messages(make_rig, conn):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def finishing(**kwargs):
        started.set()
        await release.wait()
        return report("Old answer")

    rig.client.replies = [finishing, report("Answer with the owner's condition")]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s1", question="Work", route="delegate", prefix="", text="Working", status="running", cost_usd=0)
    task_id = rig.submit()
    rig.service.attach_turn(task_id, turn_id)
    await asyncio.wait_for(started.wait(), 2)
    conversation_id = history.get(turn_id).conversation_id
    assert not await rig.service.steer(1, conversation_id, "Wrong member")
    assert await rig.service.steer(0, conversation_id, "Include this condition")
    release.set()
    await rig.wait_for_reports()
    assert rig.client.chat_calls[-1]["messages"][-1] == {"role": "user", "content": "Include this condition"}
    assert not await rig.service.steer(0, conversation_id, "After completion")
    from .test_live_replies import bodies
    assert bodies(rig, turn_id) == [
        "Old answer", "Answer with the owner's condition"]



async def test_room_input_reaches_only_the_active_room_thread(make_rig, conn):
    rig = make_rig()
    with conn:
        room = conn.execute("INSERT INTO rooms(name,created) VALUES ('Room',1)").lastrowid
    thread = conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room,)).fetchone()[0]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="room:1:1:0", question="Work", route="room", prefix="", text="", status="running",
                          source="room", scope="room", room_id=room, thread_id=thread)
    started, release = asyncio.Event(), asyncio.Event()

    async def working(**kwargs):
        started.set()
        await release.wait()
        return report("Old answer")

    rig.client.replies = [working, report("Answer including prices")]
    task_id = rig.submit()
    rig.service.attach_turn(task_id, turn_id)
    await asyncio.wait_for(started.wait(), 2)
    assert not await rig.service.steer_room(room, thread + 1, "Wrong thread", [])
    assert not await rig.service.steer_room(room, thread, "Wrong member", [999])
    assert await rig.service.steer_room(room, thread, "Include the prices", [])
    release.set()
    await until(lambda: rig.task(task_id).state == "done")
    assert rig.client.chat_calls[-1]["messages"][-1] == {"role": "user", "content": "Include the prices"}
    assert not await rig.service.steer_room(room, thread, "After completion", [])


async def test_stopped_steer_not_read_after_late_forget(make_rig, conn):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def working(**kwargs):
        started.set()
        await release.wait()
        return report("Old answer")

    rig.client.replies = [working, report("Answer without the words")]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s1", question="Work", route="delegate", prefix="", text="Working", status="running", cost_usd=0)
    task_id = rig.submit()
    rig.service.attach_turn(task_id, turn_id)
    await asyncio.wait_for(started.wait(), 2)
    conversation_id = history.get(turn_id).conversation_id
    held = []
    original_forget = rig.host.forget
    rig.host.forget = lambda run, ticket: held.append((run, ticket))
    settled = []
    rig.service.owner_read = lambda *args: settled.append(args)
    words = "Take the other route."
    assert await rig.service.steer(0, conversation_id, words, ticket=77)
    rig.service.drop_words(77)
    assert len(held) == 1
    release.set()
    await rig.wait_for_reports()
    for run, ticket in held:
        original_forget(run, ticket)
    assert all(words not in str(call["messages"]) for call in rig.client.chat_calls)
    assert settled == []


async def test_words_taken_back_from_a_task_are_forgotten_when_it_ends(make_rig, conn):
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def working(**kwargs):
        started.set()
        await release.wait()
        return report("Answer without the words")

    rig.client.replies = [working]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s1", question="Work", route="delegate", prefix="", text="Working", status="running", cost_usd=0)
    task_id = rig.submit()
    rig.service.attach_turn(task_id, turn_id)
    await asyncio.wait_for(started.wait(), 2)
    assert await rig.service.steer(0, history.get(turn_id).conversation_id, "Take the other route.", ticket=78)
    rig.service.drop_words(78)
    assert 78 in rig.service._withdrawn
    release.set()
    await rig.wait_for_reports()
    assert not rig.service._withdrawn


async def test_a_background_tool_reminds_once_after_an_unanswered_handover(make_rig, conn):
    from raphael_core.agent.progress_updates import HANDOVER, UNANSWERED
    from .conftest import call, turn
    rig = make_rig()
    started, release = asyncio.Event(), asyncio.Event()

    async def first(**kwargs):
        started.set()
        await release.wait()
        return turn("", [call("local_time", {}, "first")])

    rig.client.replies = [first, turn("", [call("local_time", {}, "second")]),
                          turn("", [call("send_message", {"message": "Yes, until nine."}), call("local_time", {}, "third")]),
                          turn("", [call("send_message", {"message": "Ready."})]), report("Private.")]
    history = AgentHistory(conn)
    base = history.add(session_id="s1", question="Check", route="delegate", prefix="", text="", status="running")
    ticket = history.add(session_id="s2", question="Should I wait?", route="owner_input", prefix="", text="", status="done")
    task = rig.submit()
    rig.service.attach_turn(task, base)
    await asyncio.wait_for(started.wait(), 2)
    assert await rig.service.steer(0, history.get(base).conversation_id, "Should I wait?", ticket=ticket)
    release.set()
    await rig.wait_for_reports()
    messages = [request["messages"] for request in rig.client.chat_calls]
    assert HANDOVER in messages[1][-2]["content"]
    assert [UNANSWERED in request[-1]["content"] for request in messages[2:]] == [True, False, False]
    assert any(row["text"] == "Yes, until nine." for row in history.messages([base])[base] if row["kind"] == "reply")
