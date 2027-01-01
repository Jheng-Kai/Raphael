from raphael_core.agent.history import AgentHistory

from .test_exchanges import exchange, finish, history, send, team  # noqa: F401


async def answer_last(rig, exchange, text):
    task, turn = rig.background.attached[-1]
    AgentHistory(rig.conn).resolve(turn, prefix="", text=text, status="done")
    rig.background.store.finish(task, "done", prefix="", text=text, detail=None, reason=None)
    exchange.turn_arrived(turn)
    await exchange.wait_idle()


async def read_reference(rig, exchange, late):
    room, (alice, bob) = await team(rig)
    reference = "REFERENCE-721"
    await send(rig, room, "@Alice find the reference")
    if not late:
        await finish(rig, exchange, reference)
    await send(rig, room, "@Bob check the date", "two")
    assert [task["member_id"] for task in rig.background.submitted] == [alice, bob]
    await answer_last(rig, exchange, "Monday")
    if late:
        await finish(rig, exchange, reference)
    assert any(m["text"] == reference for m in (await history(rig, room))["messages"])
    await send(rig, room, "@Bob what number did Alice supply?", "three")
    await finish(rig, exchange, "Checking.")
    await send(rig, room, "@Bob any update?", "four")
    counts = [t["text"].count(reference) for t in rig.background.submitted if t["member_id"] == bob]
    assert counts == ([0, 1, 0] if late else [1, 0, 0])


async def test_a_reply_that_finishes_after_the_snapshot_is_read_once(rig, exchange):
    await read_reference(rig, exchange, True)


async def test_a_reply_that_finishes_before_the_snapshot_is_read_once(rig, exchange):
    await read_reference(rig, exchange, False)


async def check_late_reply(rig, exchange, overlap):
    room, (_, bob) = await team(rig)
    alice_request = "@Alice choose a day."
    if overlap:
        await send(rig, room, alice_request, "alice")
    await send(rig, room, "@Bob check the venue.", "bob")
    assert rig.background.submitted[-1]["member_id"] == bob
    venue = "The hall is available."
    await answer_last(rig, exchange, venue)
    if not overlap:
        await send(rig, room, alice_request, "alice")
    decision = "We meet on Thursday."
    await finish(rig, exchange, decision)
    await send(rig, room, "@Bob what day was chosen?", "followup")
    request = rig.background.submitted[-1]
    assert request["member_id"] == bob
    visible = [m["text"] for m in (await history(rig, room))["messages"]]
    assert visible.index(venue) < visible.index(decision)
    assert request["text"].count(decision) == 1
    assert request["text"].index(venue) < request["text"].index(decision)


async def test_a_pending_reply_is_read_in_the_order_it_arrives(rig, exchange):
    await check_late_reply(rig, exchange, True)


async def test_a_later_reply_is_read_in_the_order_it_arrives(rig, exchange):
    await check_late_reply(rig, exchange, False)


async def test_a_reply_arriving_during_a_turn_is_still_new_when_the_turn_finishes(rig, exchange):
    room, _ = await team(rig)
    await send(rig, room, "@Alice find the price")
    await send(rig, room, "@Bob check stock", "stock")
    await finish(rig, exchange, "The quote is 85.")
    await finish(rig, exchange, "In stock.")
    await send(rig, room, "@Bob total?", "total")
    prompt = rig.background.submitted[-1]["text"]
    assert prompt.index("The quote is 85.") < prompt.index("In stock.")
    assert "check stock" not in prompt


async def test_an_older_turn_finishing_last_cannot_move_a_members_mark_back(rig, exchange):
    room, _ = await team(rig)
    await send(rig, room, "@Bob first question")
    await send(rig, room, "@Bob second question", "second")
    await answer_last(rig, exchange, "Second answer.")
    await finish(rig, exchange, "First answer.")
    await send(rig, room, "@Bob ready?", "third")
    prompt = rig.background.submitted[-1]["text"]
    assert "first question" not in prompt and "second question" not in prompt
    assert prompt.index("Second answer.") < prompt.index("First answer.")


async def test_a_side_thread_keeps_its_root_for_speech_but_folds_it_only_once(rig, exchange):
    room, _ = await team(rig)
    await send(rig, room, "@Alice pick a venue")
    await finish(rig, exchange, "The hall.")
    root = (await history(rig, room))["messages"][-1]
    thread = (await rig.call("rooms.thread_open", {"room_id": room["id"], "message_id": root["id"]}))["thread_id"]
    await send(rig, room, "@Bob check capacity", "side", thread_id=thread)
    await finish(rig, exchange, "Fifty seats.")
    messages = exchange._exchanges
    position = root["arrival_id"]
    assert [m["text"] for m in messages.transcript(room, thread, since=position)] == [
        "The hall.", "@Bob check capacity", "Fifty seats."]
    assert [m["text"] for m in messages.summary_records(room["id"], thread, position)] == [
        "@Bob check capacity", "Fifty seats."]
    assert [m["text"] for m in messages.transcript(room, thread, newest=1)] == ["The hall.", "Fifty seats."]
