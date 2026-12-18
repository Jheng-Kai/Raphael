import asyncio

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.persona import phrase
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.attachments import checked

from .conftest import report
from .test_questions import note_then_report, paused


def replacement(rig, old):
    rows = rig.conn.execute("SELECT id FROM worker_tasks WHERE rerun_of=?", (old,)).fetchall()
    assert len(rows) == 1
    return rig.task(rows[0][0])


async def test_a_task_cut_by_a_restart_resumes_once_with_its_earlier_steps(make_rig, conn, tmp_path):
    first = make_rig()
    files = AttachmentStore(tmp_path / "files", conn=conn)
    saved = files.save(checked("summary.txt", "text/plain", b"Checked total 427"), ownership="upload")
    shared = files.save(checked("notes.txt", "text/plain", b"Reference number 583"))
    other = files.save(checked("other.txt", "text/plain", b"Separate work"))
    history = AgentHistory(conn, first.wall)
    turn = history.add(session_id="review", question="Review the summary.", route="delegate", prefix="",
                       text="", status="running", source="app", attachments=[saved.metadata(), shared.metadata()])
    original = history.get(turn)
    with conn:
        files.claim_inputs([saved], f"conversation:{original.conversation_id}", turn)
        files.share([shared.metadata(), other.metadata()], f"turn:{turn}")
    store = first.service._store
    old = store.create(session_id="review", text=original.question, language="en", turn_id=turn)
    store.start(old)
    store.add_step(old, kind="tool", tool="write", server="Notes", outcome="ok")
    store.add_step(old, kind="tool", tool="send", server="Mail", outcome="in_progress")

    later = make_rig()
    new = replacement(later, old)
    assert new.state == "queued" and new.session_id == "review"
    assert history.get(turn) is None and history.get(new.turn_id).conversation_id == original.conversation_id
    assert [entry["id"] for entry in files.shared_entries(f"turn:{new.turn_id}")] == [shared.stored_id]
    assert later.task(old).announced and not later.task(old).report_text
    later.service.use_attachment_store(files)
    later.client.replies = [report("Reviewed.")]
    later.service.start()
    [done] = await later.wait_for_reports()
    assert (done["task_id"], done["text"]) == (new.id, "Reviewed.")
    prompt = later.client.chat_calls[0]["messages"][1]["content"]
    earlier = prompt.split("<previous_attempt>")[1].split("</previous_attempt>")[0]
    assert "restart" in earlier and "check" in earlier.lower()
    assert "Notes / write: ok" in earlier and "Mail / send: cut off, may have run" in earlier
    assert "Checked total 427" in prompt
    assert "Reference number 583" in prompt


async def test_a_resumed_task_cut_by_a_second_restart_ends_interrupted(make_rig):
    first = make_rig()
    old = first.service._store.create(session_id="review", text="Review.", language="en")
    first.service._store.start(old)
    second = make_rig()
    resumed = replacement(second, old)
    second.service._store.start(resumed.id)

    third = make_rig()
    third.service.announce_pending()
    [ended] = third.reports()
    assert (ended["task_id"], ended["state"], ended["text"]) == (
        resumed.id, "interrupted", phrase("en", "worker_interrupted", steps="0"))
    assert third.conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 2


async def test_a_stopped_task_is_not_resumed_after_a_restart(make_rig):
    first = make_rig()
    old = first.service._store.create(session_id="review", text="Review.", language="en")
    first.service._store.start(old)
    first.service.mark_stopping("review")
    later = make_rig()
    assert later.task(old).state == "cancelled"
    assert later.conn.execute("SELECT COUNT(*) FROM worker_tasks").fetchone()[0] == 1


async def test_a_delegate_child_cut_by_a_restart_is_not_resumed(make_rig):
    from .test_delegate import member_turn

    first = make_rig()
    member, turn = member_turn(first)
    store = first.service._store
    [child] = store.accept_delegates(source=turn, parent=None, member_id=member.id, language="en",
                                     pieces=[("Review.", "", "fake/model")])
    store.start(child)
    later = make_rig()
    assert later.task(child).state == "interrupted"
    assert later.conn.execute("SELECT COUNT(*) FROM worker_tasks WHERE rerun_of=?", (child,)).fetchone()[0] == 0


async def test_a_permission_card_from_before_the_restart_is_asked_again(make_rig, plugins, calls):
    first = make_rig()
    first.service._settings.set("action_mode", "ask")
    await plugins.connect(note="T2")
    note_then_report(first)
    old = first.submit()
    original = await paused(first, old)

    later = make_rig()
    assert later.service._store.question(original["question_id"]).state == "cancelled"
    new = replacement(later, old)
    note_then_report(later)
    later.service.start()
    fresh = await paused(later, new.id)
    assert fresh["question_id"] != original["question_id"]
    answer = {"task_id": old, "question_id": original["question_id"], "approved": True}
    assert (await later.rpc.call("background.answer", answer))["status"] == "cancelled"
    assert calls == [] and later.task(new.id).state == "waiting"
    answer.update(task_id=new.id, question_id=fresh["question_id"])
    assert (await later.rpc.call("background.answer", answer))["status"] == "approved"
    await later.wait_for_reports()
    assert calls == ["note"]

async def test_stopping_the_conversation_cancels_a_queued_resume_before_it_runs(make_rig):
    first = make_rig()
    old = first.service._store.create(session_id="review", text="Review.", language="en")
    first.service._store.start(old)
    later = make_rig()
    new = replacement(later, old)
    assert await later.service.cancel_session("review")
    later.service.start()
    await asyncio.sleep(0.1)
    assert later.task(new.id).state == "cancelled" and later.client.chat_calls == []
