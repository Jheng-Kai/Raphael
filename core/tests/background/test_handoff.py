import asyncio
import hashlib
import json
from dataclasses import replace
from types import SimpleNamespace

import pytest

from agent.conftest import client
from agent.test_action_mode import message_guard
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.agent.history import AgentHistory
from raphael_core.agent.owner_questions import ASK_OWNER
from raphael_core.agent.speaker import RAPHAEL, Speaker
from raphael_core.background.tasks import TaskStore
from raphael_core.brain.db import connect
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.settings import SettingsStore
from raphael_core.computer.attachment_transfer import place_attachment
from raphael_core.integrations.client import CallOutcome
from raphael_core.members.store import MemberStore
from raphael_core.memory.service import MemoryService
from raphael_core.protocol import RpcError
from raphael_core.services.attachment_store import AttachmentStore, attachment_access, turn_scope
from raphael_core.services.attachments import Attachment
from raphael_core.worker.loop import Outcome
from .conftest import call, report, turn, until


async def unused(*args,**kwargs):
    pytest.fail('handoff must use the shared background contract')


WRITTEN_REPORT = "\n".join(f"Section {n} matches the source and includes all required figures." for n in range(1, 6))


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_a_conversation_hands_work_to_one_colleague_without_a_card(make_rig, conn, tmp_path, client, mode):
    from agent.conftest import FakeActions
    from agent.test_narration import chat
    from agent.test_service import Rig
    from members.test_answering import Team, live_said, member, typed

    guard = message_guard(conn)
    rig = make_rig(safety=guard)
    SettingsStore(conn).set("action_mode", mode)
    team = Team(conn, tmp_path)
    sender = member(team, name="Editor")
    target = member(team, name="Writer")
    agent = Rig(conn, client, FakeActions(), team=team.members, background=rig.service, gate=rig.gate)
    rig.service.use_team(team.members, agent.service.team_tool)
    request = args(target, request="Write the report")
    client.chats = [chat("Sending.", ("handoff", request)), live_said("Assigned.")]
    rig.client.replies = [report(WRITTEN_REPORT), report("Checked.")]
    try:
        result = await typed(agent, "Ask Writer to write the report", sender.id, language="en")
        assert result["status"] != "confirm" and "confirm" not in result
        [(child,)] = conn.execute("SELECT id FROM worker_tasks WHERE member_id=?", (target.id,))
        await until(lambda: rig.task(child).state in ("done", "failed", "waiting"))
        assert rig.task(child).state == "done" and not rig.service.waiting_questions()
    finally:
        await agent.aclose()
        await team.memory.aclose()


@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_a_background_task_hands_work_to_one_colleague_without_a_card(make_rig, conn, mode):
    guard = message_guard(conn)
    rig = make_rig(safety=guard)
    SettingsStore(conn).set("action_mode", mode)
    target, source = setup(rig, room=False)
    parent = rig.submit("Ask Writer to write the report")
    rig.service.attach_turn(parent, source.id)
    rig.client.replies = [turn(calls=[call("handoff", args(target, request="Write the report"))]),
                          report(WRITTEN_REPORT), report("Checked.")]
    await until(lambda: rig.task(parent).state in ("done", "failed") or rig.service.waiting_questions())
    assert rig.task(parent).state == "done" and not rig.service.waiting_questions()
    [child] = rig.service._store.handoffs(source.id)
    assert child.member_id == target.id and child.state == "done"


async def test_handoff_passes_only_validated_files_to_the_work_turn(make_rig, tmp_path):
    rig = make_rig()
    target, source = setup(rig)
    store = AttachmentStore(tmp_path, rig.conn)
    rig.service.use_attachment_store(store)
    owned = store.save(Attachment("image.png", "image/png", b"image"), ownership=turn_scope(source))
    foreign = store.save(Attachment("foreign.png", "image/png", b"foreign"), ownership="conversation:99999")
    upload = store.save(Attachment("draft.png", "image/png", b"draft"), ownership="upload")
    refused = rig.service.handoff(RAPHAEL, args(target, files=[owned.stored_id, upload.stored_id]),
                                  source_turn_id=source.id, language="en")
    assert not refused.ok
    assert not rig.conn.execute("SELECT 1 FROM attachment_shares").fetchone()
    accepted = rig.service.handoff(RAPHAEL, args(target, files=[owned.stored_id, foreign.stored_id]),
                                   source_turn_id=source.id, language="en")
    assert accepted.ok
    work = AgentHistory(rig.conn).get(accepted.data["work_turn_id"])
    passed = [entry["id"] for entry in store.earlier_entries(turn_scope(work), work.id, set())]
    assert sorted(passed) == sorted([owned.stored_id, foreign.stored_id])
    with attachment_access(turn_scope(work), work.id, indexes=[owned.stored_id]):
        assert (await place_attachment(store, {"index": 1}, tmp_path / "receiver")).ok
    assert (tmp_path / "receiver" / "attachments" / "image.png").read_bytes() == b"image"


@pytest.mark.parametrize("move", ["rerun", "bring"])
async def test_handoff_files_follow_the_task_when_its_turn_moves(make_rig, tmp_path, monkeypatch, move):
    rig = make_rig()
    target, source = setup(rig, room=False)
    store = AttachmentStore(tmp_path, rig.conn)
    rig.service.use_attachment_store(store)
    monkeypatch.setattr(rig.service, "_ensure_pump", lambda: None)
    file = store.save(Attachment("notes.txt", "text/plain", b"notes"), ownership=turn_scope(source))
    accepted = rig.service.handoff(RAPHAEL, args(target, files=[file.stored_id]),
                                   source_turn_id=source.id, language="en")
    assert accepted.ok
    work = rig.task(accepted.data["task_id"])
    history = AgentHistory(rig.conn)
    old = history.get(work.turn_id)
    unrelated = history.add(session_id="later", question="Later", route="answer", prefix="", text="Done",
                            status="done", member_id=old.member_id, conversation_id=old.conversation_id)
    if move == "rerun":
        with rig.conn:
            rig.conn.execute("UPDATE worker_tasks SET state='failed' WHERE id=?", (work.id,))
        retried = await rig.rpc.call("worker.rerun", {"task_id": work.id})
        moved = rig.task(retried["task_id"]).turn_id
    else:
        question = rig.service.owner_questions.open(work, ASK_OWNER, {"question": "Which day?"})
        moved = (await rig.rpc.call("owner_questions.bring", {"id": question["id"]}))["turn_id"]
    assert moved != old.id
    new = history.get(moved)
    assert store.owned_path(file.stored_id, turn_scope(new), turn_id=new.id).read_bytes() == b"notes"
    assert store.earlier_entries(turn_scope(new), new.id, set())[0]["id"] == file.stored_id
    with pytest.raises(RpcError, match="unavailable"):
        store.owned_path(file.stored_id, turn_scope(new), turn_id=unrelated)
    if move == "bring":
        with pytest.raises(RpcError, match="unavailable"):
            store.owned_path(file.stored_id, turn_scope(old), turn_id=old.id)


async def test_replacing_private_handoff_turn_revokes_its_files_and_keeps_owner_preview(make_rig, tmp_path, monkeypatch):
    from agent.conftest import FakeActions, FakeOpenRouter
    from agent.test_narration import chat
    from agent.test_service import Rig as AgentRig

    rig = make_rig()
    target, source = setup(rig, room=False)
    store = AttachmentStore(tmp_path, rig.conn)
    rig.service.use_attachment_store(store)
    monkeypatch.setattr(rig.service, "_ensure_pump", lambda: None)
    file = store.save(Attachment("notes.txt", "text/plain", b"notes"), ownership=turn_scope(source))
    accepted = rig.service.handoff(RAPHAEL, args(target, files=[file.stored_id]),
                                   source_turn_id=source.id, language="en")
    assert accepted.ok
    history = AgentHistory(rig.conn)
    old = history.get(accepted.data["work_turn_id"])
    with attachment_access(turn_scope(old), old.id):
        media = store.save(Attachment("result.png", "image/png", b"result"))
    history.add_message(old.id, "media", json.dumps({"attachment": media.metadata()}))
    owner = AgentRig(rig.conn, FakeOpenRouter(), FakeActions(), team=team_of(target))
    owner.service._attachment_store = store
    owner.client.chats.append(chat('{"text":"Done","detail":""}'))
    try:
        await owner.call("agent.ask", {"session_id": "replacement", "text": "New work", "source": "app",
                                       "ui_language": "en", "replace_turn_id": old.id, "member_id": old.member_id,
                                       "conversation_id": old.conversation_id})
        new = history.get(old.id)
        assert new.session_id == "replacement"
        for item in (file, media):
            with pytest.raises(RpcError, match="unavailable"):
                store.owned_path(item.stored_id, turn_scope(new), turn_id=new.id)
        view = await owner.call("agent.history.version", {"turn_id": old.id, "version": 1,
                                                          "member_id": old.member_id, "conversation_id": old.conversation_id})
        assert media.stored_id in json.dumps(view)
        assert (await store.get({"id": media.stored_id}))["data"] == "cmVzdWx0"
    finally:
        await owner.aclose()


@pytest.mark.parametrize('management_request', ['Update member 2 model to cli:claude.', '請幫成員修改模型與指令。',
                                    'Call member_update for member 2.', 'Call member_create to add Amber.'])
@pytest.mark.parametrize('room', [False, True])
async def test_a_handoff_can_discuss_management_without_granting_management_tools(make_rig, management_request, room):
    from raphael_core.agent.team_admin import DELEGATED_MANAGEMENT_GUIDANCE
    from .conftest import use

    rig = make_rig()
    target, source = setup(rig, room=room)
    rig.service._settings.set("action_mode", "bypass")
    rig.client.replies = [turn(calls=[use("member_update", {"id": target.id, "name": "Ada"})]), report("No change.")]
    result = rig.service.handoff(RAPHAEL, args(target, request=management_request), source_turn_id=source.id, language='en')
    assert result.ok
    await until(lambda: rig.task(result.data["task_id"]).state in ("done", "failed"))
    refused = next(m["content"] for m in rig.client.chat_calls[1]["messages"] if m["role"] == "tool")
    assert DELEGATED_MANAGEMENT_GUIDANCE in refused
    assert MemberStore(rig.conn).member(target.id).name == "Writer"


@pytest.mark.parametrize("mode", ["consult", "work"])
@pytest.mark.parametrize("tool", ["member_update", "settings_read", "member_manage"])
async def test_a_refused_management_call_guides_the_member_that_handed_off(make_rig, mode, tool):
    from raphael_core.agent.team_admin import DELEGATED_MANAGEMENT_GUIDANCE
    from .conftest import use

    rig = make_rig()
    target, source = setup(rig, room=False)
    rig.service._settings.set("action_mode", "bypass")
    arguments = {"member_update": {"id": target.id, "name": "Ada"}, "settings_read": {},
                 "member_manage": {"action": "member_read", "arguments": {"id": target.id}}}[tool]
    rig.client.replies = [turn(calls=[use(tool, arguments)]),
                          report("沒有更動。"), report("沒有更動。"), report("我會在這裡處理。")]
    receipt = rig.service.handoff(RAPHAEL, args(target, mode=mode), source_turn_id=source.id, language="zh-TW")
    assert receipt.ok
    child = rig.task(receipt.data["task_id"])
    AgentHistory(rig.conn, rig.wall).resolve(source.id, prefix="", text="Checking.", status="done")
    rig.service.settle_asker(source.id, answered=True)
    await until(lambda: rig.task(child.parent_task_id).state in ("done", "failed"))
    assert rig.task(child.parent_task_id).state == "done"
    assert "handoff_results" in json.dumps(rig.client.chat_calls[-1]["messages"])
    assert (DELEGATED_MANAGEMENT_GUIDANCE in json.dumps(rig.client.chat_calls[-1]["messages"])) == (tool == "member_update")
    assert (DELEGATED_MANAGEMENT_GUIDANCE in json.dumps(rig.client.chat_calls[1]["messages"])) == (tool == "member_update")
    assert MemberStore(rig.conn).member(target.id).name == "Writer"


ACCEPTANCE_REQUEST = r"""請驗收以下功能，每項寫出通過、失敗或無法驗證，並附上實際操作結果與原始錯誤文字。主人是 Alex。

1. 子任務（delegate_task）：在對話中請一隻史萊姆把一個小工作拆成幾個子任務平行做。確認回答下方出現收起來的「啟動了 N 個子工作者」，展開後每列有目標、模型和進度。
2. 團隊技能｜匯入本機 pstack 資料夾：用本機路徑 C:\plugins\pstack\0.15.32 匯入。確認匯入成功、技能數量與同名提示正常。若失敗，附上完整錯誤。
3. 團隊技能｜大外掛：匯入一個含非文字檔或程式的外掛，確認整包進來。
4. 專案資料夾（#356）：先不要設定。請回報目前成員工具是否有設定專案資料夾的欄位；若沒有，標為「需主人在 App 操作」。主人設定後你再驗：用「你的工作資料夾在哪？可以寫入嗎？」提問，確認回答的路徑正確。"""


@pytest.mark.parametrize('work_request', [
    'Implement member_update validation and add regression tests.',
    'Write documentation about member_update.', 'Read the launch notes; do not change any members.',
    '請驗收功能。然後刪除成員 3。', '請回報進度，並把成員 2 改名為小明。',
    'Report the status, then delete member 3.', 'Verify the build. Rename the group Ops to Support.',
    ACCEPTANCE_REQUEST, '請回報目前成員工具是否有設定專案資料夾的欄位。',
    '請驗證新增成員的流程是否正常。', 'Verify that the team can create a member and report the result.',
    'Report whether the member tools have a field to set the project folder.', 'QA: confirm renaming a member works.'])
async def test_handoff_preserves_work_and_verification_requests_regardless_of_wording(make_rig, work_request):
    rig = make_rig()
    target, source = setup(rig)
    result = rig.service.handoff(RAPHAEL, args(target, request=work_request), source_turn_id=source.id, language='en')
    assert result.ok and rig.task(result.data["task_id"]).text == work_request


def team_of(target,*others):
    found = {person.id:person for person in (RAPHAEL,target,*others)}
    return SimpleNamespace(speaker=found.get,roster=lambda:list(found.values()),has_members=lambda:True)


def setup(rig, *, model='fake/model', room=True):
    settings = SettingsStore(rig.conn)
    if not settings.chosen("agent_model"):
        settings.set("agent_model", "fake/model")
    member = MemberStore(rig.conn).create_member(name='Writer',role='Writer')
    target = Speaker(id=member.id,name=member.name,model=model)
    rig.service.use_team(team_of(target),unused)
    history = AgentHistory(rig.conn,rig.wall)
    room_id = thread_id = None
    if room:
        with rig.conn:
            room_id = rig.conn.execute("INSERT INTO rooms(name,created) VALUES ('Work',1)").lastrowid
            rig.conn.executemany('INSERT INTO room_members VALUES (?,?)',[(room_id,0),(room_id,target.id)])
        thread_id = rig.conn.execute('SELECT id FROM room_threads WHERE room_id=?',(room_id,)).fetchone()[0]
    source = history.add(session_id='source',question='Source says 明早截止、明天中午提交。Start now.',
        route='room' if room else 'answer',source='room' if room else 'app',scope='room' if room else 'private',
        room_id=room_id,thread_id=thread_id,prefix='',text='',status='running')
    return target,history.get(source)


def colleague(rig,source,target,name):
    member = MemberStore(rig.conn).create_member(name=name,role=name)
    other = Speaker(id=member.id,name=member.name,model=target.model)
    rig.service.use_team(team_of(target,other),unused)
    with rig.conn:
        rig.conn.execute('INSERT INTO room_members VALUES (?,?)',(source.room_id,other.id))
    return other


def args(target,**changes):
    return {'member_id':target.id,'request':'Read the source and write the report now. 明天中午提交',
            'stage_id':'draft','done_when':'A verified source receipt and report.',**changes}


@pytest.mark.parametrize('bad,reason', [({'member_id':9876},'member_unknown_or_removed'),
    ({'ready_at_ms':9999999999999},'bad_arguments'),({'dispatch_policy':'scheduled'},'bad_arguments')])
async def test_refused_handoff_has_named_reason_and_no_receipt(make_rig,bad,reason):
    rig=make_rig()
    target,source=setup(rig,room=False)
    result=rig.service.handoff(RAPHAEL,args(target,**bad),source_turn_id=source.id,language='zh-TW')
    assert not result.ok and result.error==reason
    assert result.instruction and reason not in result.instruction
    assert rig.conn.execute('SELECT COUNT(*) FROM task_outbox').fetchone()[0]==0


async def test_a_result_reaches_the_room_after_its_worker_already_replied_there(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    with rig.conn:
        asked=rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,turn_id) VALUES (?,?,0,'@Writer check',1,?)",
            (source.room_id,source.thread_id,source.id)).lastrowid
        rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,reply_to,reply_to_member) VALUES (?,?,?,'Checked',2,?,0)",
            (source.room_id,source.thread_id,target.id,asked))
    rig.client.replies.append(report('Consulted answer'))
    accepted=rig.service.handoff(RAPHAEL,args(target,mode='consult'),source_turn_id=source.id,language='en')
    task_id=accepted.data['task_id']
    await until(lambda:rig.task(task_id).state in ('done','failed'))
    assert rig.task(task_id).state=='done'
    await until(lambda: not rig.service.activity.running)
    activity = [data['state'] for method, data in rig.notifications
                if method == 'member.activity' and data['member_id'] == target.id]
    assert activity == ['waiting', 'thinking', 'done', 'idle']
    assert rig.conn.execute("SELECT disposition FROM task_outbox WHERE event_id=?",(f'{task_id}:result',)).fetchone()[0]=='delivered'
    result=rig.conn.execute('SELECT member_id,reply_to,text FROM room_messages WHERE request_id=?',(f'handoff-{task_id}',)).fetchone()
    assert tuple(result)==(target.id,asked,'Consulted answer')


async def test_one_undeliverable_result_leaves_the_others_and_is_delivered_once_fixed(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    rig.client.replies.extend([report('First answer'),report('Second answer'),report('Later task')])
    first=rig.service.handoff(RAPHAEL,args(target,mode='consult',stage_id='one'),source_turn_id=source.id,language='en').data['task_id']
    second=rig.service.handoff(RAPHAEL,args(target,mode='consult',stage_id='two',request='Another question for the writer.'),source_turn_id=source.id,language='en').data['task_id']
    rig.conn.execute(f"CREATE TRIGGER fail_delivery BEFORE INSERT ON room_messages WHEN NEW.request_id='handoff-{first}' "
                     "BEGIN SELECT RAISE(ABORT,'fixture delivery failure'); END")
    later=rig.submit()
    await until(lambda:all(rig.task(task).state=='done' for task in (first,second,later)))
    delivered=lambda task:rig.conn.execute('SELECT delivered_at_ms FROM task_outbox WHERE event_id=?',(f'{task}:result',)).fetchone()[0]
    assert rig.task(first).state==rig.task(second).state=='done'
    assert delivered(first) is None and delivered(second) is not None
    rig.conn.execute('DROP TRIGGER fail_delivery')
    rig.service._deliver_handoffs()
    assert delivered(first) is not None
    assert rig.conn.execute('SELECT text FROM room_messages WHERE request_id=?',(f'handoff-{first}',)).fetchone()[0]=='First answer'


@pytest.mark.parametrize('brain',['api','cli'])
async def test_a_refused_handoff_tells_the_model_what_to_do_instead_of_a_code(make_rig,monkeypatch,caplog,brain):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model)
    shown=[]
    if brain=='api':
        rig.client.replies.extend([turn(calls=[call('handoff',args(target,member_id=target.id,stage_id='self'))]),report('Answered in place'),
                                   report('Answered in place')])
    else:
        rig.service.use_cli(object())
        async def work(loop):
            shown.append((await loop._tool('self','handoff',args(target,member_id=target.id,stage_id='self'))).content)
            loop._queue.put_nowait(Outcome('done',final='Answered in place'))
        monkeypatch.setattr(CliLoop,'_work',work)
    caplog.set_level('INFO')
    accepted=rig.service.handoff(RAPHAEL,args(target,mode='consult'),source_turn_id=source.id,language='en')
    await until(lambda:rig.task(accepted.data['task_id']).state in ('done','failed'))
    if brain=='api':
        shown.append(rig.client.chat_calls[1]['messages'][-1]['content'])
    assert 'You are already doing this background work; finish it here or hand a distinct part to a colleague.' in shown[0]
    assert 'self_handoff' not in shown[0]
    assert 'self_handoff' in caplog.text


@pytest.mark.parametrize('who', ['Writer', '寫手', '  writer  ', 'Ｗｒｉｔｅｒ', '{id}', 1.0, True, None, [1], -1])
async def test_a_colleague_is_named_by_id_and_a_name_or_a_look_alike_never_stands_for_one(make_rig, who):
    rig = make_rig()
    target, source = setup(rig, room=False)
    before = rig.conn.execute('SELECT COUNT(*) FROM worker_tasks').fetchone()[0]
    who = str(target.id) if who == '{id}' else who
    result = rig.service.handoff(RAPHAEL, args(target, member_id=who), source_turn_id=source.id, language='en')
    assert not result.ok and result.error in ('bad_arguments', 'member_unknown_or_removed')
    assert result.instruction and 'member_id' in result.instruction or result.error == 'member_unknown_or_removed'
    assert rig.conn.execute('SELECT COUNT(*) FROM worker_tasks').fetchone()[0] == before
    assert rig.conn.execute('SELECT COUNT(*) FROM task_outbox').fetchone()[0] == 0


async def test_a_member_hands_work_to_the_lead_and_the_receipt_names_whoever_holds_the_name_now(make_rig):
    rig = make_rig()
    target, _ = setup(rig, room=False)
    history = AgentHistory(rig.conn, rig.wall)
    own = history.get(history.add(session_id='own', question='Please ask Raphael to look at this.', route='answer', source='app',
                                  scope='private', member_id=target.id, prefix='', text='', status='running'))
    accepted = rig.service.handoff(target, args(RAPHAEL, mode='consult', stage_id='lead'), source_turn_id=own.id, language='en')
    assert accepted.ok and accepted.data['member_id'] == RAPHAEL.id
    [view] = rig.service.handoff_views(source_turn_id=own.id)
    assert view['member_id'] == RAPHAEL.id and view['from_member_id'] == target.id
    renamed = replace(target, name='Author')
    rig.service.use_team(team_of(renamed), unused)
    lead_turn = history.get(history.add(session_id='lead', question='Hand this on.', route='answer', source='app', scope='private',
                                        member_id=0, prefix='', text='', status='running'))
    handed = rig.service.handoff(RAPHAEL, args(renamed, stage_id='back'), source_turn_id=lead_turn.id, language='en')
    assert handed.ok and handed.data['member_name'] == 'Author'
    rig.service.use_team(team_of(replace(target, name='Writer Two')), unused)
    assert [v['member_name'] for v in rig.service.handoff_views(source_turn_id=lead_turn.id)] == ['Writer Two']


async def test_a_handoff_back_to_a_colleague_waiting_upstream_is_refused(make_rig):
    rig=make_rig()
    target,source=setup(rig,room=False)
    first=rig.service.handoff(RAPHAEL,args(target,mode='consult'),source_turn_id=source.id,language='en')
    back=rig.service.handoff(target,args(target,member_id=0,stage_id='back'),source_turn_id=first.data['work_turn_id'],language='en')
    assert (back.ok,back.error)==(False,'handoff_cycle') and back.instruction


async def test_a_room_role_or_legacy_meeting_flag_does_not_block_assigned_work(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    with rig.conn:
        rig.conn.execute('UPDATE rooms SET roles=? WHERE id=?',(json.dumps({str(target.id):'moderator'}),source.room_id))
        origin=rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created) VALUES (?,?,'Debate the launch',1)",
            (source.room_id,source.thread_id)).lastrowid
        rig.conn.execute("INSERT INTO room_exchanges(origin_message_id,room_id,state,language,meeting) VALUES (?,?,'running','en',1)",
            (origin,source.room_id))
        rig.conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,turn_id,origin_message_id,kind) "
            "VALUES (?,?,0,'',2,?,?,'message')",(source.room_id,source.thread_id,source.id,origin))
    assert rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='en').ok


async def test_receipt_dedupe_stage_conflict_and_removed_member(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    first=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    again=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    assert first.ok and first.data['task_id']==again.data['task_id'] and again.data['duplicate']
    task=rig.task(first.data['task_id'])
    assert task.state=='queued' and task.ready_at_ms==task.created_at_ms==rig.wall.now
    assert task.scope=='private' and task.report_room_id==source.room_id and task.model_ref=='fake/model' and task.root_task_id==task.id
    assert json.loads(task.schedule_provenance)['source_turn_id']==source.id
    assert rig.service.handoff(RAPHAEL,args(target,request='Different work'),source_turn_id=source.id,language='zh-TW').error=='stage_conflict'
    with rig.conn:
        rig.conn.execute('UPDATE members SET primary_contact=0')
        rig.conn.execute('DELETE FROM room_members WHERE room_id=? AND member_id=?',(source.room_id,target.id))
    assert rig.service.handoff(RAPHAEL,args(target,stage_id='next'),source_turn_id=source.id,language='zh-TW').error=='member_removed_from_room'
    await until(lambda:rig.task(task.id).state=='failed')
    assert rig.task(task.id).reason=='member_removed_from_room'
    assert rig.service.handoff_views(room_id=source.room_id)[0]['state']=='withheld'


@pytest.mark.parametrize('brain',['api','cli'])
async def test_a_turn_hands_off_every_item_at_once_and_resumes_once(make_rig,monkeypatch,brain):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model)
    other=colleague(rig,source,target,'Reviewer')
    source=AgentHistory(rig.conn).get(AgentHistory(rig.conn).add(session_id='private-source',question='Start work',route='answer',prefix='',text='',status='running'))
    items=[args(target),args(other,stage_id='review',request='Review the source now.')]
    parent=rig.service.submit(session_id='parent',text='Start both items now',language='zh-TW',model=model)
    rig.service.attach_turn(parent,source.id)
    if brain=='api':
        rig.client.replies.extend([turn(calls=[*(call('handoff',item,f'h{n}') for n,item in enumerate(items)),call('local_time',{},'t')]),
            report('明早我會完成。'),report('明早我會完成。'),report('兩項都已交辦。')])
    else:
        rig.service.use_cli(object())
        async def work(loop):
            if loop.member_id==0 and 'Delegated work results' not in loop.user:
                for n,item in enumerate(items):
                    assert (await loop._tool(f'h{n}','handoff',item)).ok
                assert (await loop._tool('t','local_time',{})).kind=='waiting_for_handoff'
                assert loop._handed_off()
            elif loop.member_id in (target.id,other.id):
                loop._queue.put_nowait(Outcome('done',final='明早我會完成。'))
            else:
                loop._queue.put_nowait(Outcome('done',final='兩項都已交辦。'))
        monkeypatch.setattr(CliLoop,'_work',work)
    await until(lambda:rig.task(parent).state in ('done','failed'),timeout=10)
    children=rig.service._store.handoffs(source.id)
    assert {child.member_id for child in children}=={target.id,other.id}
    assert all(child.parent_task_id==parent and child.ready_at_ms==child.created_at_ms for child in children)
    assert rig.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(parent,)).fetchone()[0]==2
    if brain=='api':
        unmade=next(m for m in rig.client.chat_calls[-1]['messages'] if m.get('tool_call_id')=='t')
        assert 'waiting for delegated work' in unmade['content']


@pytest.mark.parametrize('brain',['api','cli'])
@pytest.mark.parametrize('deadline',['明早截止','明天中午提交'])
async def test_parent_releases_slot_real_file_result_and_resume_once(make_rig,tmp_path,monkeypatch,brain,deadline):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model)
    source=AgentHistory(rig.conn).get(AgentHistory(rig.conn).add(session_id='private-source',question='Start work',route='answer',prefix='',text='',status='running'))
    server=await rig.plugins.connect(look='T1')
    output=tmp_path/'result.html'
    nonce='fixture-'+deadline
    receipt=[]
    async def file_tool(server,name,arguments,**kwargs):
        await until(lambda:rig.task(parent).state=='waiting')
        output.write_text('<!doctype html><p>'+nonce+'</p>',encoding='utf8')
        receipt.append(rig.service._store.verify_artifact(next(iter(rig.service._runs)),'file',output,workspace=tmp_path,mime='text/html'))
        return CallOutcome(json.dumps({'file':output.name,'digest':receipt[-1],'nonce':nonce}),False)
    monkeypatch.setattr(rig.plugins.hub._connector,'call_tool',file_tool)
    parent=rig.service.submit(session_id='parent',text='Delegate a file with '+deadline,language='zh-TW',model=model)
    rig.service.attach_turn(parent,source.id)
    if brain=='api':
        rig.client.replies.extend([turn(calls=[call('handoff',args(target,request='Produce the file. '+deadline))]),
            turn(calls=[call('use_tool',{'name':'Notes__look','arguments':{'topic':nonce}})]),report('已產生驗收檔 '+nonce),report('已核對成果 '+nonce)])
    else:
        rig.service.use_cli(object())
        async def work(loop):
            if loop.member_id==0 and 'Delegated work results' not in loop.user:
                outcome=await loop._tool('handoff','handoff',args(target,request='Produce the file. '+deadline))
                assert outcome.ok and 'task_id' in outcome.content
                unmade=await loop._tool('unmade','local_time',{})
                assert not unmade.ok and unmade.kind=='waiting_for_handoff'
                assert loop._handed_off()
            elif loop.member_id==target.id:
                assert (await loop._tool('file','use_tool',{'name':'Notes__look','arguments':{'topic':nonce}})).ok
                loop._queue.put_nowait(Outcome('done',final='已產生驗收檔 '+nonce))
            else:
                assert nonce in loop.user
                loop._queue.put_nowait(Outcome('done',final='已核對成果 '+nonce))
        monkeypatch.setattr(CliLoop,'_work',work)
    await until(lambda:rig.task(parent).state in ('done','failed'),timeout=10)
    assert rig.task(parent).state=='done', rig.task(parent)
    [child]=rig.service._store.handoffs(source.id)
    assert child.state=='done' and child.parent_task_id==parent and child.root_task_id==parent
    assert child.ready_at_ms==child.created_at_ms and child.dispatch_policy=='immediate'
    assert receipt==[hashlib.sha256(output.read_bytes()).hexdigest()] and nonce in output.read_text(encoding='utf8')
    assert len(rig.service._store.evidence(child.id))==2
    assert rig.conn.execute('SELECT COUNT(*) FROM routines').fetchone()[0]==0
    assert rig.conn.execute("SELECT COUNT(*) FROM task_inbox WHERE event_id=?",(str(child.id)+":result",)).fetchone()[0]==1
    assert rig.conn.execute('SELECT consumed_at_ms FROM task_inbox WHERE parent_task_id=?',(parent,)).fetchone()[0] is not None
    assert rig.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(parent,)).fetchone()[0]==2
    rig.service._deliver_handoffs()
    assert not rig.service._store.resume_from_inbox(parent)
    assert [t.id for t in AgentHistory(rig.conn).list(10,member_id=target.id)] == [child.turn_id]
    assert AgentHistory(rig.conn).get(child.turn_id).question == ''
    assert '已核對成果' in AgentHistory(rig.conn).get(source.id).text


class NoMemoryModel:
    async def complete_json(self, **kwargs):
        raise AssertionError('no memory model call is expected')


def knowing(rig, tmp_path, target):
    memory = MemoryService(rig.conn, tmp_path/'memory', NoMemoryModel(), MemoryKeyStore())
    memory.own(target.id).edit_document('上市日 PRIVATE-NOTE\n', None)
    memory.shared.edit_document('品牌主色是金色 — 拉斐爾 · 2026-10-27\n', None)
    rig.service.use_memory(memory)
    AgentHistory(rig.conn, rig.wall).add(session_id='private', question='只告訴你：新品代號 PRIVATE-CHAT', route='chat',
                                         prefix='', text='好，我記住了。', status='done', member_id=target.id)


@pytest.mark.parametrize('brain',['api','cli'])
async def test_a_consultation_answers_from_what_the_asked_member_knows_and_the_asker_resumes_once(make_rig,tmp_path,monkeypatch,brain):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model,room=False)
    knowing(rig,tmp_path,target)
    ask=args(target,mode='consult',stage_id='code',request='新品代號是什麼？',done_when='Answer the question.')
    seen={}
    if brain=='api':
        def asked(**kwargs):
            seen['asked']=json.dumps(kwargs['messages'],ensure_ascii=False)
            seen['tools']=[tool['function']['name'] for tool in kwargs['tools']]
            return report('新品代號是 PRIVATE-CHAT。')
        def resumed(**kwargs):
            seen['asker']=json.dumps(kwargs['messages'],ensure_ascii=False)
            return report('行銷說新品代號是 PRIVATE-CHAT。')
        rig.client.replies.extend([turn(calls=[call('handoff',ask)]),asked,resumed])
    else:
        rig.service.use_cli(object())
        async def work(loop):
            if loop.member_id==0 and 'Delegated work results' not in loop.user:
                await loop._tool('handoff','handoff',ask)
            elif loop.member_id==target.id:
                seen['asked']=loop.system+loop.user
                seen['tools']=[tool['function']['name'] for tool in loop.tools]
                loop._queue.put_nowait(Outcome('done',final='新品代號是 PRIVATE-CHAT。'))
            else:
                seen['asker']=loop.user
                loop._queue.put_nowait(Outcome('done',final='行銷說新品代號是 PRIVATE-CHAT。'))
        monkeypatch.setattr(CliLoop,'_work',work)
    parent=rig.service.submit(session_id='parent',text='問行銷新品代號',language='zh-TW',model=model)
    rig.service.attach_turn(parent,source.id)
    await until(lambda:rig.task(parent).state in ('done','failed'),timeout=10)
    assert rig.task(parent).state=='done', rig.task(parent)
    [child]=rig.service._store.handoffs(source.id)
    assert all(known in seen['asked'] for known in ('PRIVATE-CHAT','PRIVATE-NOTE'))
    assert 'history_search' in seen['tools']
    assert 'memory_read' not in seen['tools']
    assert 'PRIVATE-CHAT' in seen['asker'] and 'PRIVATE-NOTE' not in seen['asker'] and '好，我記住了' not in seen['asker']
    exchange=AgentHistory(rig.conn).get(child.turn_id)
    assert (exchange.question,exchange.text,exchange.member_id,exchange.peer_id)==('新品代號是什麼？','新品代號是 PRIVATE-CHAT。',target.id,0)
    assert rig.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(parent,)).fetchone()[0]==2
    rig.service._deliver_handoffs()
    assert not rig.service._store.resume_from_inbox(parent)
    assert '行銷說新品代號是 PRIVATE-CHAT' in AgentHistory(rig.conn).get(source.id).text


class Forgotten(dict):
    def __setitem__(self, key, value):
        pass


@pytest.mark.parametrize('brain', ['api', 'cli', 'cli-after-restart'])
async def test_a_member_back_from_waiting_for_colleagues_knows_what_it_did_and_said_before(make_rig, monkeypatch, brain):
    rig = make_rig()
    model = 'cli:codex:gpt-5.6-terra' if brain != 'api' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model', model)
    target, source = setup(rig, model=model, room=False)
    said = [{'message': f'Step {number} is done.'} for number in (1, 2)]
    asks = [args(target, mode='consult', stage_id=f'ask-{number}') for number in (1, 2)]
    seen = []
    if brain == 'api':
        def last(**kwargs):
            seen.append(json.dumps(kwargs['messages']))
            return report('All steps are done.')
        rig.client.replies = [turn(calls=[call('send_message', said[0], 's1'), call('handoff', asks[0], 'h1')]), report('Noted.'),
                              turn(calls=[call('send_message', said[1], 's2'), call('handoff', asks[1], 'h2')]), report('Noted.'), last]
    else:
        rig.service.use_cli(object())
        if brain != 'cli':
            monkeypatch.setattr(rig.service, '_handoff_runs', Forgotten())

        async def work(loop):
            if loop.member_id == target.id:
                loop._queue.put_nowait(Outcome('done', final='Noted.'))
                return
            seen.append(loop.user)
            step = len(seen)
            if step == 3:
                loop._queue.put_nowait(Outcome('done', final='All steps are done.'))
                return
            assert (await loop._tool(f's{step}', 'send_message', said[step - 1])).ok
            assert (await loop._tool(f'h{step}', 'handoff', asks[step - 1])).ok
            assert loop._handed_off()

        monkeypatch.setattr(CliLoop, '_work', work)
    parent = rig.service.submit(session_id='parent', text='Work through both steps', language='en', model=model)
    rig.service.attach_turn(parent, source.id)
    await until(lambda: rig.task(parent).state in ('done', 'failed'), timeout=10)
    assert rig.task(parent).state == 'done', rig.task(parent)
    assert [seen[-1].count(item['message']) for item in said] == [1, 1]


@pytest.mark.parametrize('answer_first',[False,True])
async def test_a_conversation_turn_that_consults_comes_back_once_with_the_answer(make_rig,tmp_path,answer_first):
    rig=make_rig()
    target,source=setup(rig,room=False)
    knowing(rig,tmp_path,target)
    seen={}
    def resumed(**kwargs):
        seen['asker']=json.dumps(kwargs['messages'],ensure_ascii=False)
        return report('行銷說新品代號是 PRIVATE-CHAT。')
    rig.client.replies.extend([report('新品代號是 PRIVATE-CHAT。'),resumed])
    receipt=rig.service.handoff(RAPHAEL,args(target,mode='consult',stage_id='code',request='新品代號是什麼？'),
                                source_turn_id=source.id,language='zh-TW')
    child=rig.task(receipt.data['task_id'])
    asker=rig.task(child.parent_task_id)
    assert (asker.state,asker.member_id,asker.turn_id)==('running',0,None) and rig.service.tasks_for_turns([source.id])=={}
    if answer_first:
        await until(lambda:rig.task(child.id).state=='done')
        assert rig.task(asker.id).state=='running'
    AgentHistory(rig.conn,rig.wall).resolve(source.id,prefix='答',text='我去問 Writer。',status='done')
    rig.service.settle_asker(source.id,answered=True)
    await until(lambda:rig.task(asker.id).state in ('done','failed'))
    assert rig.task(asker.id).state=='done' and rig.task(asker.id).turn_id==source.id
    assert 'PRIVATE-CHAT' in seen['asker'] and 'PRIVATE-NOTE' not in seen['asker']
    assert 'do not ask them again' in seen['asker'] and 'hand the next piece' not in seen['asker']
    assert '行銷說新品代號是 PRIVATE-CHAT' in AgentHistory(rig.conn).get(source.id).text
    rig.service._deliver_handoffs()
    rig.service.settle_asker(source.id,answered=True)
    assert not rig.service._store.resume_from_inbox(asker.id)
    assert rig.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(asker.id,)).fetchone()[0]==1
    assert rig.client.replies==[]


async def test_a_chat_that_handed_out_work_is_told_how_it_went_and_goes_on(make_rig,tmp_path):
    rig=make_rig()
    target,source=setup(rig,room=False)
    seen={}
    def resumed(**kwargs):
        seen['chief']=json.dumps(kwargs['messages'],ensure_ascii=False)
        return report('設計完成，全部做好了。')
    design='設計規格：'+'四張桌子圍著中央走道，每張桌子有一隻史萊姆。'*12
    rig.client.replies.extend([report(design),resumed])
    receipt=rig.service.handoff(RAPHAEL,args(target,stage_id='design',request='寫設計規格',done_when='A written design.'),
                                source_turn_id=source.id,language='zh-TW')
    child=rig.task(receipt.data['task_id'])
    asker=rig.task(child.parent_task_id)
    AgentHistory(rig.conn,rig.wall).resolve(source.id,prefix='答',text='設計師接手了。',status='done')
    rig.service.settle_asker(source.id,answered=True)
    await until(lambda:rig.task(asker.id).state in ('done','failed'))
    assert rig.task(child.id).state=='done' and rig.task(asker.id).state=='done'
    assert '四張桌子' in seen['chief'] and 'handoff_results' in seen['chief']
    assert '全部做好了' in AgentHistory(rig.conn).get(source.id).text


async def test_a_member_that_handed_work_to_a_colleague_is_free_until_the_result_comes_back(make_rig):
    rig=make_rig()
    target,source=setup(rig,room=False)
    rig.client.replies.extend([report('The design is written. '+'Four desks stand around the middle aisle. '*12),report('The designer finished it.')])
    receipt=rig.service.handoff(RAPHAEL,args(target,stage_id='design',request='Write the design',done_when='A written design.'),
                                source_turn_id=source.id,language='en')
    child=rig.task(receipt.data['task_id'])
    AgentHistory(rig.conn,rig.wall).resolve(source.id,prefix='',text='The designer has it now.',status='done')
    rig.service.settle_asker(source.id,answered=True)
    asker=rig.task(child.parent_task_id)
    assert asker.state=='waiting' and rig.task(child.id).state in ('queued','running')
    assert rig.service.tasks_for_turns([source.id])=={} and rig.service._activity_tasks(0)==[]
    assert rig.service.activity.state(0)=='idle' and rig.service.activity.state(target.id)!='idle'
    assert not rig.service.busy(0,source.conversation_id)
    assert rig.service.handoff_views_for_turns([source.id])[source.id][0]['state'] in ('queued','running')
    await until(lambda:rig.task(asker.id).state in ('done','failed'))
    assert rig.task(child.id).state=='done' and rig.service.tasks_for_turns([source.id])[source.id][0]['state']=='done'
    assert 'The designer finished it.' in AgentHistory(rig.conn).get(source.id).text


async def test_a_chat_that_handed_out_work_keeps_going_until_the_job_is_done(make_rig):
    rig=make_rig()
    target,source=setup(rig,room=False)
    other=MemberStore(rig.conn).create_member(name='Checker',role='Checker')
    checker=Speaker(id=other.id,name=other.name,model=target.model)
    rig.service.use_team(team_of(target,checker),unused)
    AgentHistory(rig.conn,rig.wall)
    seen=[]
    def chief(reply):
        def woken(**kwargs):
            seen.append(json.dumps(kwargs['messages'],ensure_ascii=False))
            return reply
        return woken
    whole='頁面放在 /home/cua/team/office/index.html。\n\nWriter 做了頁面，Checker 打開頁面驗收。'+'每個按鈕都試過了。'*30
    rig.client.replies.extend([report('頁面做好了，尚未驗收。' + 'The written page includes the requested sections and their complete contents. ' * 4),
        chief(turn(calls=[call('handoff',args(checker,stage_id='check',request='打開頁面驗收',done_when='A written check.'))])),
        report('驗收通過 CHECK-OK。' + 'The check covers the required controls, visible result and acceptance conditions. ' * 4),chief(report(whole))])
    receipt=rig.service.handoff(RAPHAEL,args(target,stage_id='page',request='做頁面',done_when='A written page.'),
                                source_turn_id=source.id,language='zh-TW')
    asker=rig.task(rig.task(receipt.data['task_id']).parent_task_id)
    AgentHistory(rig.conn,rig.wall).resolve(source.id,prefix='答',text='我驗收後再回報。',status='done')
    rig.service.settle_asker(source.id,answered=True)
    await until(lambda:rig.task(asker.id).state in ('done','failed'))
    assert rig.task(asker.id).state=='done' and rig.client.replies==[]
    assert 'hand the next piece' in seen[0] and 'do not ask them again' not in seen[0]
    assert '我驗收後再回報' in seen[0]
    assert 'CHECK-OK' in seen[1]
    said=[row[0] for row in rig.conn.execute("SELECT text FROM agent_messages WHERE turn_id=? AND kind='reply'",(source.id,))]
    assert any('\n\nWriter 做了頁面' in text and text.count('每個按鈕都試過了')==30 for text in said)
    (spoken,)=[item for item in rig.reports() if item['task_id']==asker.id]
    assert '\n' not in spoken['text'] and len(spoken['text'])<len(whole)


async def test_a_task_hands_out_only_so_many_pieces(make_rig,monkeypatch):
    rig=make_rig()
    target,source=setup(rig,room=False)
    monkeypatch.setattr('raphael_core.background.service.MAX_HANDOFFS',1)
    first=rig.service.handoff(RAPHAEL,args(target,stage_id='one'),source_turn_id=source.id,language='zh-TW')
    second=rig.service.handoff(RAPHAEL,args(target,stage_id='two'),source_turn_id=source.id,language='zh-TW')
    assert first.ok and not second.ok and second.error=='handoff_depth_limit'


@pytest.mark.parametrize('chosen',['@chatgpt:gpt-6-luna?effort=high','@my-service:big-model'])
async def test_work_goes_to_the_brain_the_owner_chose(make_rig,chosen):
    rig=make_rig()
    rig.client.api_providers=lambda:{'openrouter','my-service'}
    settings=SettingsStore(rig.conn)
    settings.set('agent_model',chosen)
    target,source=setup(rig,model=chosen,room=False)
    rig.client.replies.append(report('Done '+'with the report. '*20))
    receipt=rig.service.handoff(RAPHAEL,args(target,stage_id='work',request='Write it',done_when='A written report.'),
                                source_turn_id=source.id,language='en')
    await until(lambda:rig.task(receipt.data['task_id']).state in ('done','failed'))
    assert rig.client.chat_calls[0]['model']==chosen


async def test_a_stopped_conversation_turn_stops_the_questions_it_sent(make_rig,tmp_path):
    rig=make_rig()
    target,source=setup(rig,room=False)
    knowing(rig,tmp_path,target)
    receipt=rig.service.handoff(RAPHAEL,args(target,mode='consult',stage_id='code',request='新品代號是什麼？'),
                                source_turn_id=source.id,language='zh-TW')
    child=rig.task(receipt.data['task_id'])
    AgentHistory(rig.conn,rig.wall).resolve(source.id,prefix='答',text='已取消。',status='denied')
    rig.service.settle_asker(source.id,answered=False)
    assert rig.task(child.id).state=='cancelled' and rig.task(child.parent_task_id).state=='cancelled'
    assert AgentHistory(rig.conn).get(source.id).text=='已取消。'
    assert not rig.reports() and rig.client.chat_calls==[]


@pytest.mark.parametrize('room',[True,False])
async def test_assigned_work_reads_its_own_private_context_and_shared_notes(make_rig,tmp_path,room):
    rig=make_rig()
    target,source=setup(rig,room=room)
    knowing(rig,tmp_path,target)
    rig.client.replies.append(report('明早我會完成。'))
    task_id=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW').data['task_id']
    await until(lambda:rig.task(task_id).state in ('done','failed'))
    [assigned]=rig.client.chat_calls
    shown=json.dumps(assigned['messages'],ensure_ascii=False)
    assert '品牌主色是金色' in shown
    assert 'PRIVATE-CHAT' in shown and 'PRIVATE-NOTE' in shown
    tools=[tool['function']['name'] for tool in assigned['tools']]
    assert 'memory_read' not in tools and 'history_search' in tools


@pytest.mark.parametrize('room',[True,False])
async def test_promise_without_action_is_failed_and_receipt_survives_reopen(make_rig,tmp_path,room):
    rig=make_rig()
    target,source=setup(rig,room=room)
    rig.client.replies.append(report('明早我會完成。'))
    result=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    await until(lambda:rig.task(result.data['task_id']).state=='failed')
    task=rig.task(result.data['task_id'])
    assert task.reason=='work_without_action'
    path=tmp_path/'durable.db'
    saved=connect(path)
    rig.conn.backup(saved)
    saved.close()
    reopened=connect(path)
    try:
        assert TaskStore(reopened).get(task.id).idempotency_key==task.idempotency_key
        assert reopened.execute("SELECT disposition FROM task_outbox WHERE type='result'").fetchone()[0]=='delivered'
    finally:
        reopened.close()


@pytest.mark.parametrize('brain',['api','cli'])
async def test_restart_recovers_queued_child_and_waiting_parent_once(make_rig,monkeypatch,brain):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model,room=False)
    team=rig.service._team
    queued=asyncio.Event()
    execute=rig.service._execute
    async def hold_child(task,files=()):
        if task.mode:
            queued.set()
            await asyncio.Event().wait()
        await execute(task,files)
    monkeypatch.setattr(rig.service,'_execute',hold_child)
    async def cli_work(loop):
        if loop.member_id==0 and 'Delegated work results' not in loop.user:
            await loop._tool('handoff','handoff',args(target))
        elif loop.member_id==target.id:
            assert (await loop._tool('clock','local_time',{})).ok
            loop._queue.put_nowait(Outcome('done',final='已完成重啟後查核。'))
        else:
            assert '已完成重啟後查核' in loop.user
            loop._queue.put_nowait(Outcome('done',final='已核對重啟後成果。'))
    if brain=='cli':
        rig.service.use_cli(object())
        monkeypatch.setattr(CliLoop,'_work',cli_work)
    else:
        rig.client.replies.append(turn(calls=[call('handoff',args(target))]))
    parent=rig.submit(model=model,language='zh-TW')
    rig.service.attach_turn(parent,source.id)
    await asyncio.wait_for(queued.wait(),5)
    await until(lambda:rig.task(parent).state=='waiting')
    [child]=rig.service._store.handoffs(source.id)
    assert rig.task(parent).state=='waiting' and child.state=='queued'
    await rig.service.aclose()
    assert rig.task(parent).state=='waiting' and rig.task(child.id).state=='queued'
    resumed=make_rig()
    assert not resumed.service._handoff_runs
    if brain=='cli':
        resumed.service.use_cli(object())
    else:
        resumed.client.replies.extend([turn(calls=[call('local_time',{})]),report('已完成重啟後查核。'),report('已核對重啟後成果。')])
    async def unused(*args,**kwargs):
        pytest.fail('handoff must use the shared contract')
    resumed.service.use_team(team,unused)
    await until(lambda:resumed.task(parent).state=='done')
    assert resumed.task(child.id).state=='done'
    assert resumed.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(child.id,)).fetchone()[0]==1
    assert resumed.conn.execute("SELECT COUNT(*) FROM task_inbox WHERE event_id=?",(str(child.id)+':result',)).fetchone()[0]==1
    resumed.service._deliver_handoffs()
    assert not resumed.service._store.resume_from_inbox(parent)


async def test_clearing_handoff_erases_receipts_and_allows_new_work(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    rig.client.replies.append(report('沒有執行。'))
    accepted=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    await until(lambda:rig.task(accepted.data['task_id']).state=='failed')
    rig.service.clear()
    for table in ('worker_tasks','task_executions','task_evidence','task_outbox','task_inbox'):
        assert rig.conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]==0
    rig.client.replies.append(report('later'))
    later=rig.submit()
    await until(lambda:rig.task(later).state=='done')


async def test_deleted_assignee_keeps_terminal_receipt_and_wakes_parent(make_rig,monkeypatch):
    rig=make_rig()
    target,source=setup(rig,room=False)
    pump=rig.service._ensure_pump
    monkeypatch.setattr(rig.service,'_ensure_pump',lambda:None)
    parent=rig.submit(language='zh-TW')
    rig.service._queue.remove(parent)
    rig.service.attach_turn(parent,source.id)
    rig.service._store.start(parent)
    accepted=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    child=accepted.data['task_id']
    rig.service._store.pause_for_children(parent,{'spec':{'task_id':parent,'system':'Report the failure.','user':'Work now.','tools':[],
                                               'limits':{'model_calls':5,'tool_calls':5,'seconds':30}},
                                               'messages':[]})
    await rig.service.forget_member(target.id)
    assert rig.task(child).state=='failed' and rig.task(child).reason=='member_unknown_or_removed'
    assert rig.task(parent).state=='queued'
    assert rig.service._child_results(parent)[0]['state']=='withheld'
    assert rig.service.handoff_views(source_turn_id=source.id)[0]['result']==''
    rig.client.replies.append(report('成員已移除，工作未完成。'))
    monkeypatch.setattr(rig.service,'_ensure_pump',pump)
    pump()
    await until(lambda:rig.task(parent).state=='done')
    assert rig.conn.execute('SELECT COUNT(*) FROM task_executions WHERE task_id=?',(child,)).fetchone()[0]==0
    assert rig.conn.execute('SELECT COUNT(*) FROM room_messages WHERE turn_id=?',(rig.task(child).turn_id,)).fetchone()[0]==0


async def test_deleting_running_assignee_withholds_any_late_result(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    started=asyncio.Event()
    async def hold(**kwargs):
        started.set()
        await asyncio.sleep(30)
        return report('SECRET late result')
    rig.client.replies.extend([turn(calls=[call('local_time',{})]),hold])
    accepted=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    child=accepted.data['task_id']
    await asyncio.wait_for(started.wait(),5)
    await rig.service.forget_member(target.id)
    await until(lambda:rig.task(child).state=='failed')
    assert rig.task(child).reason=='member_unknown_or_removed'
    [view]=rig.service.handoff_views(room_id=source.room_id)
    assert view['state']=='withheld' and not view['result'] and not view['evidence']
    assert rig.conn.execute('SELECT COUNT(*) FROM room_messages WHERE turn_id=?',(rig.task(child).turn_id,)).fetchone()[0]==0


async def test_failed_nested_work_cannot_be_reported_as_success(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    checker=colleague(rig,source,target,'Checker')
    rig.client.replies.extend([turn(calls=[call('handoff',args(checker,stage_id='verify'))]),
        report('我明早會查核。'),report('全部完成。')])
    accepted=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    parent=accepted.data['task_id']
    await until(lambda:rig.task(parent).state=='failed')
    assert rig.task(parent).reason=='child_work_incomplete'
    [child]=rig.conn.execute('SELECT * FROM worker_tasks WHERE parent_task_id=?',(parent,)).fetchall()
    assert child['reason']=='work_without_action'


async def test_a_written_deliverable_is_work_done_and_says_why_when_it_is_not(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    design='設計規格：' + '辦公室有四張桌子，每張桌子上有成員的史萊姆，鏡頭可以環顧。' * 12
    rig.client.replies.append(report(design))
    result=rig.service.handoff(RAPHAEL,args(target),source_turn_id=source.id,language='zh-TW')
    await until(lambda:rig.task(result.data['task_id']).state in ('done','failed'))
    task=rig.task(result.data['task_id'])
    assert (task.state,task.report_text)==('done',design)
    later=colleague(rig,source,target,'Later')
    rig.client.replies.append(report('明早我會完成。'))
    result=rig.service.handoff(RAPHAEL,args(later,stage_id='later'),source_turn_id=source.id,language='zh-TW')
    await until(lambda:rig.task(result.data['task_id']).state in ('done','failed'))
    task=rig.task(result.data['task_id'])
    assert (task.state,task.reason)==('failed','work_without_action')
    assert '只有回覆' in task.report_text and '明早我會完成。' in task.report_text
    assert task.report_detail is None


async def test_a_file_left_in_the_team_folder_counts_as_the_work_it_was_to_leave(make_rig,tmp_path):
    rig=make_rig()
    target,source=setup(rig)
    own,team=tmp_path/'own',tmp_path/'team'
    own.mkdir(); team.mkdir()
    rig.service.use_workspaces(lambda member:[own,team])
    (team/'office.html').write_text('<html></html>',encoding='utf-8')
    rig.client.replies.append(report('The page is in the team folder.'))
    result=rig.service.handoff(RAPHAEL,args(target,done_when='office.html exists',requires_artifact=True),source_turn_id=source.id,language='en')
    await until(lambda:rig.task(result.data['task_id']).state in ('done','failed'))
    task=rig.task(result.data['task_id'])
    assert (task.state,task.reason)==('done',None)
    assert [item['uri'] for item in rig.service._store.evidence(task.id)]==['office.html']


async def test_required_artifact_and_modified_artifact_cannot_complete(make_rig,tmp_path):
    rig=make_rig()
    target,source=setup(rig)
    task_id,_=rig.service._store.accept_handoff(source=source,parent=None,assignee=target.id,model='fake/model',
        request='Write the report',stage='artifact',mode='work',done_when='A verified HTML file',language='en',requires_artifact=True)
    store=rig.service._store
    store.record_evidence(task_id,'read',kind='tool_receipt',uri='read',digest='receipt',mime='text/plain')
    assert store.completion_reason(store.get(task_id))=='missing_artifact'
    artifact=tmp_path/'report.html'
    artifact.write_text('<p>verified</p>',encoding='utf8')
    store.verify_artifact(task_id,'write',artifact,workspace=tmp_path,mime='text/html')
    assert store.completion_reason(store.get(task_id)) is None
    artifact.write_text('changed',encoding='utf8')
    assert store.completion_reason(store.get(task_id))=='artifact_changed'
    artifact.unlink()
    assert store.completion_reason(store.get(task_id))=='missing_artifact'


async def test_stage_owner_cas_prevents_two_sources_claiming_one_stage(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    store=rig.service._store
    rig.service._closing=True
    parent=rig.submit()
    rig.service._queue.remove(parent)
    rig.service.attach_turn(parent,source.id)
    store.start(parent)
    first,_=store.accept_handoff(source=source,parent=store.get(parent),assignee=target.id,model='fake/model',
        request='Work',stage='one-owner',mode='work',done_when='Receipt',language='en')
    other=replace(source,id=source.id+100)
    from raphael_core.background.tasks import Refused
    with pytest.raises(Refused,match='stage_conflict'):
        store.accept_handoff(source=other,parent=store.get(parent),assignee=0,model='fake/model',
            request='Duplicate owner',stage='one-owner',mode='work',done_when='Receipt',language='en')
    assert rig.conn.execute('SELECT owner_task_id FROM task_stage_owners').fetchone()[0]==first


@pytest.mark.parametrize('brain',['api','cli'])
async def test_stop_tree_preserves_receipts_and_rejects_late_terminal(make_rig,monkeypatch,brain):
    rig=make_rig()
    model='cli:codex:gpt-5.6-terra' if brain=='cli' else 'fake/model'
    SettingsStore(rig.conn).set('agent_model',model)
    target,source=setup(rig,model=model,room=False)
    started=asyncio.Event()
    async def late(**kwargs):
        started.set()
        await asyncio.Event().wait()
    if brain=='api':
        rig.client.replies.extend([turn(calls=[call('handoff',args(target))]),turn(calls=[call('local_time',{})]),late])
    else:
        rig.service.use_cli(object())
        async def work(loop):
            if loop.member_id==0:
                await loop._tool('handoff','handoff',args(target))
            else:
                assert (await loop._tool('clock','local_time',{})).ok
                started.set()
                await asyncio.Event().wait()
        monkeypatch.setattr(CliLoop,'_work',work)
    parent=rig.submit(model=model)
    rig.service.attach_turn(parent,source.id)
    await asyncio.wait_for(started.wait(),5)
    [child]=rig.service._store.handoffs(source.id)
    evidence=rig.service._store.evidence(child.id)
    assert evidence
    run=rig.service._runs[child.id]
    assert (await rig.service._cancel({'task_id':parent}))['cancelled']
    await until(lambda:rig.task(child.id).state=='cancelled')
    assert rig.task(parent).state=='cancelled'
    assert rig.task(parent).generation>0 and rig.task(child.id).generation>0
    rig.service._conclude_run(child,run,{'status':'done','final':'Late result @Writer'})
    assert rig.task(child.id).state=='cancelled'
    assert rig.service._store.evidence(child.id)==evidence
    refused=rig.service.handoff(target,args(target,member_id=0,stage_id='late'),source_turn_id=child.turn_id,language='en')
    assert not refused.ok and refused.error=='cancelled'


async def test_terminal_publication_rolls_back_task_history_and_outbox_together(make_rig,monkeypatch):
    rig=make_rig()
    target,source=setup(rig)
    store=rig.service._store
    task_id,_=store.accept_handoff(source=source,parent=None,assignee=target.id,model='fake/model',
        request='Work',stage='atomic',mode='consult',done_when='Answer',language='en')
    import sqlite3
    def broken():
        rig.conn.execute("UPDATE agent_turns SET text='partial' WHERE id=?",(store.get(task_id).turn_id,))
        raise sqlite3.OperationalError('injected publication failure')
    with pytest.raises(sqlite3.OperationalError):
        store.finish(task_id,'done',prefix='',text='terminal',detail=None,reason=None,publish=broken)
    assert store.get(task_id).state=='queued'
    assert AgentHistory(rig.conn).get(store.get(task_id).turn_id).text==''
    assert not rig.conn.execute("SELECT 1 FROM task_outbox WHERE task_id=? AND type='result'",(task_id,)).fetchone()


async def test_room_progress_is_status_only_and_a_dangling_address_is_never_published(make_rig):
    rig=make_rig()
    target,source=setup(rig)
    async def response(**kwargs):
        task=rig.service._store.get(next(iter(rig.service._runs)))
        for index in range(3):
            rig.service._progress(task,f'Progress chunk {index}')
        return report('Delivered @')
    rig.client.replies.append(response)
    accepted=rig.service.handoff(RAPHAEL,args(target,mode='consult'),source_turn_id=source.id,language='en')
    await until(lambda:rig.task(accepted.data['task_id']).state=='done')
    task=rig.task(accepted.data['task_id'])
    assert task.reason is None and AgentHistory(rig.conn).get(task.turn_id).text=='Delivered'
    assert len([event for event in rig.notifications if event[0]=='worker.progress'])==3
    saved=AgentHistory(rig.conn).messages([task.turn_id])[task.turn_id]
    assert all(message['kind']!='progress' and '@' not in message['text'] for message in saved)
    assert all('Delivered @' not in row[0] for row in rig.conn.execute('SELECT text FROM room_messages'))


async def test_failed_terminal_transaction_never_emits_a_success_event(make_rig,monkeypatch):
    rig=make_rig()
    target,source=setup(rig)
    store=rig.service._store
    task_id,_=store.accept_handoff(source=source,parent=None,assignee=target.id,model='fake/model',
        request='Work',stage='publication',mode='consult',done_when='Answer',language='en')
    import sqlite3
    def fail(*args,**kwargs):
        raise sqlite3.OperationalError('publication unavailable')
    monkeypatch.setattr(rig.service._history,'publish_terminal',fail)
    before=len(rig.notifications)
    rig.service._conclude(store.get(task_id),None,'done','','Delivered',None,None)
    assert store.get(task_id).state=='queued'
    assert not rig.notifications[before:]
    assert not rig.conn.execute("SELECT 1 FROM task_outbox WHERE task_id=? AND type='result'",(task_id,)).fetchone()


async def test_batched_handoffs_preserve_literal_views_order_and_room_scoping(make_rig):
    rig = make_rig()
    target, room = setup(rig, room=True)
    history = AgentHistory(rig.conn, rig.wall)
    private = history.get(history.add(session_id='synthetic-private', question='Synthetic private request',
        route='answer', source='app', prefix='', text='', status='done'))
    store = rig.service._store
    for source in (private, room):
        for index, mode in enumerate(('work', 'consult', 'consult')):
            task_id, _ = store.accept_handoff(source=source, parent=None, assignee=target.id,
                model='fake/model', request=f'Synthetic request {index}', stage=f'batch-{index}',
                mode=mode, done_when='Verified report', language='en')
            with rig.conn:
                rig.conn.execute("UPDATE worker_tasks SET state='done',report_text=?,handback=? WHERE id=?",
                    ('Synthetic report. ' * 80, 'Short handback.', task_id))
    expected = {source.id: rig.service.handoff_views(source_turn_id=source.id) for source in (private, room)}
    statements = []
    rig.conn.set_trace_callback(statements.append)
    try:
        actual = rig.service.handoff_views_for_turns([room.id, private.id, room.id])
    finally:
        rig.conn.set_trace_callback(None)
    assert json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)
    assert len([sql for sql in statements if "mode IS NOT NULL AND mode!='delegate' AND source_turn_id IN" in sql]) == 1
    scoped = rig.service.handoff_views(room_id=room.room_id, thread_id=room.thread_id)
    assert [view['task_id'] for view in scoped] == [view['task_id'] for view in expected[room.id]]
    assert all(len(view['result']) <= 600 for view in scoped if view['mode'] == 'consult')
    both = rig.service.handoff_views(room_id=room.room_id, source_turn_id=private.id)
    assert [view['task_id'] for view in both] == sorted(view['task_id'] for views in expected.values() for view in views)
    assert rig.service.handoff_views() == []


async def test_a_first_handoff_that_aborts_in_admission_leaves_nothing_and_is_admitted_once_on_retry(make_rig):
    import sqlite3
    rig=make_rig()
    target,source=setup(rig,room=False)
    tables=('worker_tasks','task_stage_owners','task_outbox','agent_turns')
    def counts():
        return {table:rig.conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0] for table in tables}
    before=counts()
    rig.conn.execute("CREATE TRIGGER fail_admission BEFORE INSERT ON task_outbox "
                     "BEGIN SELECT RAISE(ABORT,'injected admission failure'); END")
    with pytest.raises(sqlite3.Error):
        rig.service.handoff(RAPHAEL,args(target,stage_id='first'),source_turn_id=source.id,language='en')
    assert counts()==before
    assert not rig.conn.execute("SELECT 1 FROM worker_tasks WHERE idempotency_key IS NOT NULL").fetchone()
    assert rig.service._store.asking(source.id) is None
    rig.conn.execute('DROP TRIGGER fail_admission')
    first=rig.service.handoff(RAPHAEL,args(target,stage_id='first'),source_turn_id=source.id,language='en')
    assert first.ok and not first.data['duplicate']
    child=rig.task(first.data['task_id'])
    asker=rig.service._store.asking(source.id)
    assert asker is not None and child.parent_task_id==asker.id
    admitted=counts()
    assert admitted=={table:before[table]+added for table,added in zip(tables,(2,1,1,2))}
    again=rig.service.handoff(RAPHAEL,args(target,stage_id='first'),source_turn_id=source.id,language='en')
    assert again.data['task_id']==first.data['task_id'] and again.data['duplicate']
    assert counts()==admitted


async def test_a_later_handoff_that_aborts_in_admission_keeps_the_earlier_one_and_is_admitted_once_on_retry(make_rig):
    import sqlite3
    rig=make_rig()
    target,source=setup(rig,room=False)
    tables=('worker_tasks','task_stage_owners','task_outbox','agent_turns')
    def counts():
        return {table:rig.conn.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0] for table in tables}
    first=rig.service.handoff(RAPHAEL,args(target,stage_id='first'),source_turn_id=source.id,language='en')
    assert first.ok
    asker=rig.task(first.data['task_id']).parent_task_id
    held=counts()
    rig.conn.execute("CREATE TRIGGER fail_admission BEFORE INSERT ON task_outbox "
                     "BEGIN SELECT RAISE(ABORT,'injected admission failure'); END")
    with pytest.raises(sqlite3.Error):
        rig.service.handoff(RAPHAEL,args(target,stage_id='second',request='Review the report now.'),source_turn_id=source.id,language='en')
    assert counts()==held
    assert rig.service._store.asking(source.id).id==asker
    rig.conn.execute('DROP TRIGGER fail_admission')
    second=rig.service.handoff(RAPHAEL,args(target,stage_id='second',request='Review the report now.'),source_turn_id=source.id,language='en')
    assert second.ok and not second.data['duplicate'] and rig.task(second.data['task_id']).parent_task_id==asker
    assert counts()=={table:held[table]+added for table,added in zip(tables,(1,1,1,2))}


async def test_a_refused_handoff_leaves_no_waiting_record_behind(make_rig):
    rig=make_rig()
    target,source=setup(rig,room=False)
    assert rig.service.handoff(RAPHAEL,args(target,stage_id='first'),source_turn_id=source.id,language='en').ok
    held=rig.conn.execute('SELECT COUNT(*) FROM worker_tasks').fetchone()[0]
    refused=rig.service.handoff(RAPHAEL,args(target,stage_id='first',request='Different work'),source_turn_id=source.id,language='en')
    assert refused.error=='stage_conflict'
    unknown=rig.service.handoff(RAPHAEL,args(target,member_id=9876,stage_id='other'),source_turn_id=source.id,language='en')
    assert unknown.error=='member_unknown_or_removed'
    assert rig.conn.execute('SELECT COUNT(*) FROM worker_tasks').fetchone()[0]==held


async def test_only_the_admission_of_a_handoff_makes_the_waiting_record_of_a_turn():
    import re
    from pathlib import Path
    source=Path(__file__).resolve().parents[2]/'src'/'raphael_core'
    callers=sorted(path.relative_to(source).as_posix() for path in source.rglob('*.py')
                   if re.search(r'\.asker_in_admission\(',path.read_text(encoding='utf-8')))
    assert callers==['background/tasks.py']
