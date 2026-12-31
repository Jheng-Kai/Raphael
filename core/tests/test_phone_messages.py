import asyncio
import json

import pytest

from agent.test_service import until
from raphael_core.agent.inbox import AgentInbox
from raphael_core.agent.ledger import Ledger
from raphael_core.app import App
from raphael_core.phone_messages import stamp
from raphael_core.protocol import RpcError


@pytest.fixture
async def session(tmp_path, monkeypatch):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)

    async def call(method, *, peer="phone", **params):
        return await app.call("remote.call", {"method": method, "params": params, "peer": peer})

    async def answer(ask):
        return app.agent._finish(ask, "answer", "", "At noon.", Ledger(app.agent._spend))

    monkeypatch.setattr(app.agent, "_answer", answer)
    try:
        yield app, call, dict(member_id=0, conversation_id=app.agent.conversations.main())
    finally:
        await app.aclose()


async def latest(call, scope):
    if "chat_id" in scope:
        return (await call("agent.history.side.read", **scope))["messages"][-1]
    return (await call("agent.history.list", **scope))["turns"][0]


def reference(scope, view):
    return dict(scope, turn_id=view.get("turn_id", view["id"]), revision=view["revision"])


async def sent(app, call, scope):
    result = await call("agent_ask_text", **scope, request_id="first", text="Friday?", quote={"author": "Guide", "text": "Visit"})
    await until(lambda: app.agent.turn(result["turn_id"]).status == "done")
    return reference(scope, await latest(call, scope))


async def test_edit_reuses_the_receipt_and_never_takes_a_path_or_a_stale_revision(session):
    app, call, scope = session
    subject = await sent(app, call, scope)
    request = dict(subject, action="edit", text="Saturday?", request_id="edit")
    for change in [dict(member_id=87), dict(conversation_id=122), dict(chat_id="1"*32), dict(turn_id=True),
                   dict(revision="0"*64), dict(text=" "), dict(keep=[0]), dict(quote={"text": "Other"}),
                   dict(path="file"), dict(source="app"), dict(session_id="other")]:
        with pytest.raises(RpcError):
            await call("messages.revise", **dict(request, **change))
    one, two = await asyncio.gather(*(call("messages.revise", **request) for _ in range(2)))
    assert one["turn_id"] == two["turn_id"] == subject["turn_id"]
    await until(lambda: app.agent.turn(one["turn_id"]).status == "done")
    current = await latest(call, scope)
    assert current["question"] == "Saturday?" and current["quote"]["text"] == "Visit"
    assert current["revision"] != subject["revision"]
    old, = current["previous"]
    assert old["question"] == "Friday?" and "revision" not in old
    app.agent._inbox = AgentInbox(app._conn, app.agent._history, app.agent._now_ms)
    assert (await call("messages.revise", **request))["redelivered"]
    for newer in [dict(request_id="different"), dict(peer="different")]:
        with pytest.raises(RpcError):
            await call("messages.revise", **dict(request, **newer))
    retried = await call("messages.revise", **reference(scope, current), action="regenerate", request_id="retry")
    await until(lambda: app.agent.turn(retried["turn_id"]).status == "done")
    assert (await latest(call, scope))["versions"] == 3


async def test_actions_reject_other_sources_and_completed_messages(session):
    app, call, scope = session
    request = await sent(app, call, scope)
    for action in ["delete", "approve", "take_back", "send_now", "stop"]:
        with pytest.raises(RpcError):
            await call("messages.control", **request, action=action)
    with pytest.raises(RpcError):
        await call("messages.revise", **request, action="continue", request_id="not-interrupted")
    for source in ("member", "worker", "routine", "connector"):
        key = app.agent._history.add(session_id=source, source=source, route="answer", question="Private", prefix="",
                                    text="", status="running", **scope)
        with pytest.raises(RpcError):
            await call("messages.control", **scope, turn_id=key, revision=stamp(key, source), action="take_back")
        assert app.agent.turn(key).status == "running"


async def test_a_live_message_can_be_taken_back_without_removing_an_answer(session, monkeypatch):
    app, call, scope = session
    running = asyncio.Event()

    async def hold(ask):
        app.agent._record(ask, "answer", "", "", "running", None, Ledger(app.agent._spend))
        running.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(app.agent, "_answer", hold)
    await call("agent_ask_text", **scope, request_id="live", text="Which way?")
    await asyncio.wait_for(running.wait(), 3)
    ref = reference(scope, await latest(call, scope))
    with pytest.raises(RpcError):
        await call("messages.control", **dict(ref, revision="a"*64), action="stop")
    result = await call("messages.control", **ref, action="take_back")
    assert result == {"taken": True, "read": False}
    assert not (await call("agent.history.list", **scope))["turns"]


async def test_suggestions_are_bounded_for_this_turn_only(session, monkeypatch):
    app, call, scope = session
    ref = await sent(app, call, scope)
    agent = app.agent
    monkeypatch.setattr(agent, "_blocked", lambda settings: False)
    await app.call("settings.set", {"key": "next_message_prediction", "value": True})
    for words, expected in [("Tomorrow?", "Tomorrow?"), ("a\nb", ""), ("x"*81, "")]:
        task = asyncio.create_task(asyncio.sleep(0, result=words))
        agent._predictions[ref["turn_id"]] = (agent.turn(ref["turn_id"]), task)
        assert (await call("messages.suggest", **ref))["text"] == expected
        assert (await call("messages.suggest", **ref))["text"] == ""
    with pytest.raises(RpcError):
        await call("messages.suggest", **dict(ref, conversation_id=123))
    await app.call("settings.set", {"key":"next_message_prediction", "value":False})
    assert await call("messages.suggest", **ref) == {"text": ""}


async def test_side_files_need_the_uploading_phone_and_the_exact_visible_chat(session):
    app, call, scope = session
    token = (await call("attachments.upload", action="begin", mime="text/plain", name="Note.txt", size=3))["token"]
    await call("attachments.upload", action="append", offset=0, token=token, data="YWJj")
    stored = await call("attachments.upload", action="finish", token=token)
    request = dict(scope, request_id="side-file", question="Read it", attachments=[stored])
    with pytest.raises(RpcError):
        await call("agent.history.side.ask", peer="other", **request)
    result = await call("agent.history.side.ask", **request)
    chat = dict(scope, chat_id=result["chat_id"])
    assert await call("agent.history.side.ask", **request) == result
    first = await latest(call, chat)
    await until(lambda: app.agent.turn(first["turn_id"]).status == "done")
    file = dict(id=stored["stored_id"], offset=0, length=3)
    assert (await call("attachments.get", **file, **chat))["data"] == "YWJj"
    for other in [scope, dict(chat, chat_id="8"*32), dict(chat, conversation_id=233)]:
        with pytest.raises(RpcError):
            await call("attachments.get", **file, **other)
    ref = reference(chat, first)
    with pytest.raises(RpcError):
        await call("messages.revise", **dict(ref, chat_id="9"*32), action="edit", text="Not here", request_id="wrong")
    await call("messages.revise", **ref, action="edit", text="Read again", request_id="edit-side")
    await until(lambda: app.agent.turn(ref["turn_id"]).status == "done")
    current = await latest(call, chat)
    assert current["versions"] == 2 and current["previous"][0]["question"] == "Read it"
    assert "revision" not in current["previous"][0] and "session_id" not in current["previous"][0]
    assert current["question"] == "Read again" and current["attachments"][0]["id"] == file["id"]
    assert not (await call("agent.history.list", **scope))["turns"]


async def test_edit_stays_on_the_last_owner_message_even_after_a_routine(session):
    app, call, scope = session
    ref = await sent(app, call, scope)
    app.agent._history.add(session_id="routine", source="routine", route="routine", question="Check",
                           prefix="", text="Result", status="done", **scope)
    result = await call("messages.revise", **ref, action="edit", text="Wednesday?", request_id="wednesday")
    await until(lambda: app.agent.turn(result["turn_id"]).status == "done")
    current = app.agent.turn(result["turn_id"])
    assert current.question == "Wednesday?"
    other = await call("agent_ask_text", **scope, request_id="other", text="Other words")
    await until(lambda: app.agent.turn(other["turn_id"]).status == "done")
    with pytest.raises(RpcError):
        await call("messages.revise", **scope, turn_id=current.id, revision=stamp(current.id, current.session_id),
                   action="edit", text="Thursday?", request_id="thursday")


@pytest.mark.parametrize("action", ["take_back", "send_now", "stop"])
async def test_queue_actions_do_not_transfer_to_other_messages(session, monkeypatch, action):
    app, call, scope = session
    running = asyncio.Event()
    done = asyncio.Event()

    async def hold(ask):
        app.agent._record(ask, "answer", "", "", "running", None, Ledger(app.agent._spend))
        if ask.text == "First":
            running.set()
            await done.wait()
        return app.agent._finish(ask, "answer", "", "Reply", Ledger(app.agent._spend))

    monkeypatch.setattr(app.agent, "_answer", hold)
    await call("agent_ask_text", **scope, request_id="in-progress", text="First")
    await asyncio.wait_for(running.wait(), 3)
    first = reference(scope, await latest(call, scope))
    second = await call("agent_ask_text", **scope, request_id="next", text="Second")
    view = next(row for row in (await call("agent.history.list", **scope))["turns"] if row["id"] == second["turn_id"])
    assert view["status"] == "queued" or view.get("steering")
    waiting = reference(scope, view)
    with pytest.raises(RpcError):
        await call("messages.control", **dict(waiting, revision=first["revision"]), action=action)
    result = await call("messages.control", **(first if action == "stop" else waiting), action=action)
    done.set()
    if action == "send_now":
        assert result == {"sent": True}
        await until(lambda: app.agent.turn(second["turn_id"]).status == "done")
    elif action == "take_back":
        assert result["taken"]
        await until(lambda: app.agent.turn(first["turn_id"]).status == "done")
    else:
        assert result["stopped"] and second["turn_id"] in result["returned"]


async def test_recalling_text_only_returns_visible_owner_messages(session, monkeypatch):
    app, call, scope = session
    await sent(app, call, scope)
    for i, source in enumerate(("panel", "worker", "proactive", "app", "phone")):
        app.agent._history.add(session_id=str(i), source=source, route="answer", question="Repeat" if i >= 3 else "Hidden",
                               prefix="", text="Reply", status="done", **scope)
    task = app.agent.conversations.create_task("Plan")
    app.agent._history.add(session_id="task", source="app", route="answer", question="Task", prefix="", text="",
                           status="done", member_id=0, conversation_id=task)
    assert (await call("composer.history", member_id=0))["texts"] == ["Repeat", "Friday?"]
    for bad in [dict(member_id=True), dict(member_id=86547), dict(room_id=99), scope, dict(room_id=5, member_id=0)]:
        with pytest.raises(RpcError):
            await call("composer.history", **bad)
    ids = [app.members.primary_id(), (await app.call("members.create", {"name": "River"}))["member"]["id"]]
    room = (await call("rooms.create", name="Plan", member_ids=ids, request_id="plan"))["room"]

    async def quiet(*args):
        pass

    monkeypatch.setattr(app.rooms._exchanges, "start", quiet)
    await call("rooms.send", room_id=room["id"], thread_id=app.rooms._thread(room), request_id="date", text="Monday")
    assert await call("composer.history", room_id=room["id"]) == {"texts": ["Monday"]}
    await call("rooms.update", room_id=room["id"], hidden=True)
    with pytest.raises(RpcError):
        await call("composer.history", room_id=room["id"])


async def test_subagent_reads_only_public_work_for_the_current_visible_turn(session):
    app, call, scope = session
    source = app.agent.turn((await sent(app, call, scope))["turn_id"])
    store = app.background._store
    child, = store.accept_delegates(source=source, parent=None, member_id=source.member_id, language="en",
                                    pieces=[("Check dates", "This week", "sample?effort=medium")])
    store.add_step(child, kind="progress", outcome="ok", detail="Checking")
    store.add_step(child, kind="model", outcome="ok", detail="hidden")
    store.add_step(child, kind="tool", tool="find_tools", server="Raphael", outcome="ok", detail="hidden")
    store.add_step(child, kind="command", tool="run", outcome="ok", detail="hidden")
    store.finish(child, "done", prefix="", text="Friday", detail=None, reason=None)
    row = await latest(call, scope)
    ref = row["delegates"][0]["work_ref"]
    params = dict(scope, turn_id=source.id, work_ref=ref)
    result = await call("agent.history.subagent", **params)
    assert result["goal"] == "Check dates" and result["context"] == "This week" and result["report"] == "Friday"
    assert result["effort"] == "medium"
    assert result["steps"][0] == {"kind": "progress", "text": "Checking"}
    assert len(result["steps"]) == 2 and "title_key" in result["steps"][1]
    assert not {"model", "session_id", "key", "files", "task_id", "reason"}.intersection(result)
    assert "hidden" not in str(result)
    for bad in (dict(member_id=78), dict(conversation_id=999), dict(turn_id=True), dict(work_ref="a"*64),
                dict(key="other"), dict(task_id=child), dict(path="here"), dict(channel="other")):
        with pytest.raises(RpcError):
            await call("agent.history.subagent", **{**params, **bad})
    app._conn.execute("UPDATE worker_tasks SET session_id='prior' WHERE id=?", (child,))
    with pytest.raises(RpcError):
        await call("agent.history.subagent", **params)
    app._conn.execute("UPDATE worker_tasks SET session_id=? WHERE id=?", (source.session_id, child))
    app._conn.execute("UPDATE agent_turns SET status='withdrawn' WHERE id=?", (source.id,))
    with pytest.raises(RpcError):
        await call("agent.history.subagent", **params)


async def test_subagent_native_key_and_old_activity_are_not_phone_input(session):
    import json
    app, call, scope = session
    source = (await sent(app, call, scope))["turn_id"]
    def write(**item):
        app.agent._history.add_message(source, "event", json.dumps({"type": "subagent_item", "key": "internal", **item}))
    write(type="subagent", name="Scout", member_id=scope["member_id"], model="sample", state="running")
    write(kind="commentary", text="Reading")
    write(kind="final_answer", text="Finished")
    write(type="subagent", name="Scout", member_id=scope["member_id"], state="done")
    write(type="subagent", name="Earlier", key="earlier", state="done")
    work, old = (await latest(call, scope))["delegates"]
    assert "work_ref" not in old and "internal" not in str(work)
    result = await call("agent.history.subagent", **scope, turn_id=source, work_ref=work["work_ref"])
    assert result["report"] == "Finished" and result["steps"] == [{"kind": "reply", "text": "Reading"}]
    assert "internal" not in str(result) and "key" not in result


async def test_room_options_choose_only_existing_members_roles_and_groups(session):
    app, call, _ = session
    ids = [app.members.primary_id(), (await app.call("members.create", {"name": "River"}))["member"]["id"]]
    folder = app.members.store.create_group("Travel")
    request = dict(name="Trip", member_ids=ids, request_id="trip", group_id=folder.id, default_responder=f"member:{ids[1]}")
    room = (await call("rooms.create", **request))["room"]
    assert (await call("rooms.create", **request))["room"] == room
    where = {"room_id": room["id"]}
    entry = next(row for row in (await call("rooms.list"))["rooms"] if row["id"] == room["id"])
    assert entry["group_id"] == folder.id and entry["default_responder"] == request["default_responder"]
    roles = {str(ids[0]): "moderator", str(ids[1]): "pro"}
    for change in (dict(default_responder="everyone"), dict(roles=roles), dict(pinned=True), dict(hidden=True)):
        await call("rooms.update", **where, **change)
    picked = next(row for row in (await call("rooms.list"))["rooms"] if row["id"] == room["id"])
    assert picked["pinned"] is True and picked["hidden"] is True
    assert picked["roles"] == roles and picked["default_responder"] == "everyone"
    for bad in (dict(default_responder="member:9999"), dict(roles={"9999": "participant"}),
                dict(roles={str(i): "moderator" for i in ids}), dict(roles={str(ids[0]): "admin"}),
                dict(read=True, hidden=True), dict(group_id=1), dict(delete=True), dict(instructions="Other")):
        with pytest.raises(RpcError):
            await call("rooms.update", **where, **bad)
    for bad in (dict(group_id="directory"), dict(group_id=987654), dict(is_team=True)):
        with pytest.raises(RpcError):
            await call("rooms.create", **{**request, "request_id": "other", **bad})


def test_room_board_includes_only_the_public_work_and_decisions():
    from raphael_core.phone_rooms import room_board

    board = room_board(dict(board=[dict(member_id=2, member_name="River", title="Check dates", state="running",
                                        evidence=[{"uri": "private"}], reason="private", last_report="private")],
                            handoffs=[{}, {}], decisions=[{"text": "Go Friday", "uri": "private"}]))
    assert board == {"work": [{"member_id": 2, "member_name": "River", "title": "Check dates", "state": "running"}],
                     "count": 2, "decisions": ["Go Friday"]}


async def test_only_verified_files_of_the_visible_report_can_be_read(session, tmp_path):
    app, call, scope = session
    ids = [app.members.primary_id(), (await app.call("members.create", {"name": "River"}))["member"]["id"]]
    room = (await call("rooms.create", name="Plan", member_ids=ids, request_id="plan"))["room"]
    address = dict(room_id=room["id"], thread_id=app.rooms._thread(room))
    source = app.agent.turn((await sent(app, call, scope))["turn_id"])
    store = app.background._store
    child, = store.accept_delegates(source=source, parent=None, member_id=source.member_id, language="en",
                                    pieces=[("Check dates", "This week", "sample")])
    with app._conn:
        app._conn.execute("UPDATE worker_tasks SET mode='work', report_room_id=?, report_thread_id=?, member_id=? WHERE id=?",
                          (room["id"], address["thread_id"], ids[-1], child))
    file = tmp_path / "results.txt"
    file.write_text("Sunday")
    digest = store.verify_artifact(child, "sample", file, workspace=tmp_path.resolve(), mime="text/plain")
    copy = tmp_path / "copies" / file.name
    copy.parent.mkdir()
    copy.write_text("Sunday")
    store.verify_artifact(child, "copied", copy, workspace=tmp_path.resolve(), mime="text/plain")
    store.finish(child, "done", prefix="", text="Details", detail=None, reason=None)
    with app._conn:
        message = app._conn.execute(
            "INSERT INTO room_messages(room_id,thread_id,member_id,text,created,kind,report_task_id) "
            "VALUES(?,?,?,'Ready',4,'report',?)", (room["id"], address["thread_id"], ids[-1], child)).lastrowid
    page = await call("rooms.messages", **address)
    report = next(m for m in page["messages"] if m["id"] == message)["report"]
    content, = report["files"]
    assert set(content) == {"id", "name", "mime"} and content["name"] == file.name
    assert digest not in str(report) and str(tmp_path) not in str(report)
    read = dict(address, message_id=message, id=content["id"], offset=1, length=3)
    assert await call("rooms.report_file", **read) == dict(offset=1, size=6, mime="text/plain", data="dW5k")
    for bad in (dict(offset=-1), dict(length=9 * 1024 * 1024), dict(message_id=True), dict(thread_id=12345),
                dict(room_id=666), dict(message_id=message+1), dict(task_id=child), dict(id=digest), dict(path="sample")):
        with pytest.raises(RpcError):
            await call("rooms.report_file", **{**read, **bad})
    file.write_text("Monday")
    with pytest.raises(RpcError):
        await call("rooms.report_file", **read)
    file.write_text("Sunday")
    await call("rooms.update", room_id=room["id"], hidden=True)
    with pytest.raises(RpcError):
        await call("rooms.report_file", **read)
    await call("rooms.update", room_id=room["id"], hidden=False)
    app._conn.execute("DELETE FROM room_messages WHERE id=?", (message,))
    with pytest.raises(RpcError):
        await call("rooms.report_file", **read)


async def test_a_side_answer_that_ended_early_says_why(session):
    app, call, scope = session
    asked = await call("agent.history.side.ask", **scope, question="Friday?", request_id="side")
    where = dict(scope, chat_id=asked["chat_id"])
    subject = await latest(call, where)
    await until(lambda: app.agent.turn(subject["turn_id"]).status == "done")
    assert "failure" not in await latest(call, where)
    with app._conn:
        app._conn.execute("UPDATE agent_turns SET status='error',text='internal',failure=? WHERE id=?",
                          (json.dumps({"kind": "timeout", "provider": "cli:codex", "detail": "internal"}), subject["turn_id"]))
    ended = await latest(call, where)
    assert ended["failure"]["kind"] == "timeout" and ended["failure"]["reason_key"].startswith("agent.reason.")
    assert ended["answer"] == "" and "internal" not in str(ended)
