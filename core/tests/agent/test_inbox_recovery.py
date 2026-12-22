import asyncio
import json
import sqlite3
import threading
from unittest.mock import AsyncMock
from contextlib import closing
from types import SimpleNamespace

import pytest

from harness_kit import CrashPoint, InjectedCrash, ScriptedModel, Wait, provider_error, reply
from raphael_core.agent.persona import PREFIXES, phrase
from raphael_core.agent.service import _Ask
from raphael_core.brain.db import connect
from raphael_core.members.store import MemberStore
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.attachments import Attachment
from second_conversation import another_conversation

from .test_service import Rig, make_rig, until  # noqa: F401
from .test_narration import chat, typed
from .test_inbox import blocked_cli


@pytest.mark.parametrize("retry", [False, True], ids=["first-send", "retry"])
async def test_steer_survives_exit_before_provider_send(tmp_path, client, actions, monkeypatch, retry):
    path = tmp_path / "conversation.sqlite3"
    correction = "Use the revised delivery date."
    initial = Wait(chat("Checking the time", ("local_time", {})))
    model = ScriptedModel(initial, *([provider_error(429, "rate_limit", "Try again")] if retry else []))
    crash = CrashPoint("before_provider_send")

    async def send(**kwargs):
        if len(model.chat_calls) == 1 + retry:
            crash("before_provider_send")
        return await model.chat_tools(**kwargs)

    monkeypatch.setattr(client, "chat_tools", send)
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (0,))
    with closing(connect(path)) as conn:
        rig = Rig(conn, client, actions)
        first = asyncio.create_task(typed(rig, "Plan the delivery."))
        try:
            await asyncio.wait_for(initial.entered.wait(), 2)
            added = await typed(rig, correction)
            assert added["steered"]
            [drain] = rig.service._drains.values()
            initial.release()
            with pytest.raises(InjectedCrash, match="before_provider_send"):
                await asyncio.wait_for(drain, 3)
            assert rig.service._inbox.get(added["turn_id"])["outcome"] == "steered"
        finally:
            first.cancel()
            await asyncio.gather(first, return_exceptions=True)
            await rig.aclose()

    recovered = ScriptedModel(reply("The revised date is confirmed."))
    monkeypatch.setattr(client, "chat_tools", recovered.chat_tools)
    with closing(connect(path)) as conn:
        restarted = Rig(conn, client, actions)
        try:
            restarted.service.start()
            await until(lambda: not restarted.service._drains)
            assert len(recovered.chat_calls) == 1
            assert sum(str(message.get("content")).count(correction) for message in recovered.chat_calls[0]["messages"]) == 1
            assert restarted.history.get(added["turn_id"]).text == "The revised date is confirmed."
            assert restarted.service._inbox.get(added["turn_id"])["steered_into"] is None
        finally:
            await restarted.aclose()
    with closing(connect(path)) as conn:
        restarted = Rig(conn, client, actions)
        try:
            restarted.service.start()
            assert not restarted.service._drains
            assert len(recovered.chat_calls) == 1
        finally:
            await restarted.aclose()


async def test_stopped_turn_is_not_resumed_after_restart(tmp_path, client, actions, monkeypatch):
    path = tmp_path / "conversation.sqlite3"
    initial = Wait(chat("Checking the time", ("local_time", {})))
    model = ScriptedModel(initial)
    crash = CrashPoint("after_stop_marker")
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    with closing(connect(path)) as conn, closing(connect(path)) as reopened:
        rig = Rig(conn, client, actions)
        original_cancel = rig.service._cancel

        async def cancel(params):
            crash("after_stop_marker")
            return await original_cancel(params)

        monkeypatch.setattr(rig.service, "_cancel", cancel)
        first = asyncio.create_task(typed(rig, "Plan the delivery."))
        try:
            await asyncio.wait_for(initial.entered.wait(), 2)
            turn_id = rig.service._inbox.find(0, rig.service.conversations.main(0), "live")["turn_id"]
            with pytest.raises(InjectedCrash, match="after_stop_marker"):
                await rig.call("agent.history.stop", {"session_id": "live"})
            assert rig.service._inbox.get(turn_id)["state"] == "started"
            recovered = ScriptedModel(reply("This must not be asked."))
            monkeypatch.setattr(client, "chat_tools", recovered.chat_tools)
            restarted = Rig(reopened, client, actions)
            try:
                restarted.service.start()
                await until(lambda: not restarted.service._drains)
                assert recovered.chat_calls == []
                assert restarted.service._inbox.get(turn_id)["outcome"] == "cancelled"
                assert restarted.history.get(turn_id).status == "cancelled"
            finally:
                await restarted.aclose()
        finally:
            first.cancel()
            await asyncio.gather(first, return_exceptions=True)
            await rig.aclose()


async def test_stop_hands_back_the_waiting_messages_even_when_stopping_background_work_fails(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        queued = await typed(rig, "Second request")

        async def unwritable(*args, **kwargs):
            raise sqlite3.OperationalError("disk I/O error")

        monkeypatch.setattr(rig.service._background, "cancel_session", unwritable)
        stopped = await rig.call("agent.history.stop", {"session_id": "live"})
        assert "Second request" in [item["text"] for item in stopped["returned"]]
        assert rig.service._inbox.get(queued["turn_id"])["outcome"] == "cancelled"
        release.set()
        await asyncio.gather(first, return_exceptions=True)
        await until(lambda: not rig.service._drains)
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_restart_does_not_replay_a_steer_from_a_failed_turn(make_rig, client, monkeypatch):
    rig = make_rig()
    correction = "Use the revised delivery date."
    initial = Wait(chat("Checking the time", ("local_time", {})))
    model = ScriptedModel(initial, provider_error(400, "bad_request", "Request refused"))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(initial.entered.wait(), 2)
        added = await typed(rig, correction)
        assert added["steered"]
        initial.release()
        result = await asyncio.wait_for(first, 3)
        assert rig.history.get(result["turn_id"]).status == "error"
        assert sum(message.get("content") == correction for message in model.chat_calls[1]["messages"]) == 1
        assert rig.service._inbox.get(added["turn_id"])["outcome"] == "steered"
        restarted = make_rig()
        assert restarted.service._inbox.get(added["turn_id"])["outcome"] == "steered"
        restarted.service.start()
        assert not restarted.service._drains
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)


async def test_restart_gives_back_a_steer_of_a_turn_its_task_lost_to_the_restart_once(make_rig, client, monkeypatch):
    rig = make_rig()
    correction = "Use the revised delivery date."
    initial = Wait(chat("Checking the time", ("local_time", {})))
    model = ScriptedModel(initial, provider_error(400, "bad_request", "Request refused"))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(initial.entered.wait(), 2)
        added = await typed(rig, correction)
        initial.release()
        result = await asyncio.wait_for(first, 3)
        assert rig.history.get(result["turn_id"]).status == "error"
        with rig.conn:
            rig.conn.execute(
                "INSERT INTO worker_tasks(created_at_ms,state,reason,session_id,turn_id,language,text)"
                " VALUES(1,'interrupted','restart','live',?,'en','Plan the delivery.')", (result["turn_id"],))
        recovered = ScriptedModel(reply("Confirmed."))
        monkeypatch.setattr(client, "chat_tools", recovered.chat_tools)
        restarted = make_rig()
        restarted.service.start()
        await until(lambda: not restarted.service._drains)
        assert len(recovered.chat_calls) == 1
        assert str(recovered.chat_calls[0]["messages"]).count(correction) == 1
        assert restarted.service._inbox.get(added["turn_id"])["outcome"] == "completed"
        assert restarted.history.get(added["turn_id"]).text == "Confirmed."
        again = make_rig()
        again.service.start()
        assert not again.service._drains
        assert len(recovered.chat_calls) == 1
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)


async def test_retried_request_carries_settled_steer_once(make_rig, client, monkeypatch):
    rig = make_rig()
    correction = "Use the revised delivery date."
    initial = Wait(chat("Checking the time", ("local_time", {})))
    model = ScriptedModel(initial, provider_error(429, "rate_limit", "Try again"), reply("Confirmed."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    monkeypatch.setattr("raphael_core.agent.narration.RETRY_WAITS", (0,))
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(initial.entered.wait(), 2)
        added = await typed(rig, correction)
        initial.release()
        answer = await asyncio.wait_for(first, 3)
        assert answer["text"] == "Confirmed."
        assert len(model.chat_calls) == 3
        for request in model.chat_calls[1:]:
            assert sum(message.get("content") == correction for message in request["messages"]) == 1
        row = rig.service._inbox.get(added["turn_id"])
        assert dict(row).get("steered_into") == answer["turn_id"]
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)


async def test_restart_drains_queued_with_attachments_but_never_replays_started(make_rig, client, tmp_path):
    store = AttachmentStore(tmp_path)
    rig = make_rig(attachment_store=store)
    conversation = rig.service.conversations.main(0)
    def admit(session, text, files=()):
        ask = _Ask(session_id=session, text=text, language='en', source='app', conversation_id=conversation, attachments=list(files))
        return rig.service._inbox.admit(ask, dict(text=text,language='en',source='app',attachments=[a.metadata() for a in files]))[0]
    started = admit('lost', 'Do not replay')
    rig.service._inbox.claim((0, conversation))
    saved = store.save(Attachment('sample.txt', 'text/plain', b'example'))
    queued = admit('queued', 'Read the stored example', [saved])
    await rig.service.aclose()
    restarted = make_rig(attachment_store=store)
    assert restarted.service.turn(started['turn_id']).status == 'expired'
    assert restarted.service._inbox.get(started['turn_id'])['outcome'] == 'lost'
    client.chats = [chat('Recovered queued request')]
    restarted.service.start()
    await until(lambda: restarted.service.turn(queued['turn_id']).status == 'done' and not restarted.service._drains)
    assert len(client.chat_calls) == 1
    assert 'Read the stored example' in str(client.chat_calls[0]['messages'])
    assert restarted.service._inbox.get(queued['turn_id'])['outcome'] == 'completed'


async def test_claim_then_cancel_never_reaches_the_model_or_start_side_effects(make_rig, client, monkeypatch):
    rig = make_rig()
    entered, release = asyncio.Event(), asyncio.Event()
    restore = rig.service._restore_queued_ask
    async def paused(row):
        ask = await restore(row)
        entered.set()
        await release.wait()
        return ask
    monkeypatch.setattr(rig.service, '_restore_queued_ask', paused)
    pending = asyncio.create_task(typed(rig, 'Withdraw after claim'))
    await entered.wait()
    await rig.call('agent.cancel', {'session_id':'live'})
    release.set()
    await pending
    assert not client.chat_calls
    turn = rig.service._history.for_session('live')[0]
    assert rig.service._inbox.get(turn.id)['outcome'] == 'cancelled'
    assert rig.service._inbox.find(0, turn.conversation_id, 'live') is None
    assert rig.service._history.for_session('live')[0].status == 'cancelled'


async def test_attachment_and_text_behind_it_keep_fifo_order(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        b = await typed(rig, 'Second')
        await rig.service.ask('file-third', 'Third with file', 'en', 'app', attachments=[Attachment('sample.txt','text/plain',b'example')])
        c = await typed(rig, 'Fourth')
        assert b['status'] == c['status'] == 'queued'
        release.set()
        await first
        await until(lambda: len(calls) == 3 and not rig.service._drains)
        assert 'Second' in calls[1]['user'] and 'Third with file' not in calls[1]['user']
        assert calls[2]['user'].index('Third with file') < calls[2]['user'].index('Fourth')
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_same_session_answers_three_sequential_messages(make_rig, client):
    rig = make_rig()
    client.chats = [chat(f'Answer {n}') for n in range(3)]
    replies = []
    for n in range(3):
        replies.append(await rig.service.ask('same-session', f'Question {n}', 'en', 'app'))
    assert [reply['text'] for reply in replies] == [f'Answer {n}' for n in range(3)]
    assert len({reply['turn_id'] for reply in replies}) == 3
    assert len(client.chat_calls) == 3
    for n, call in enumerate(client.chat_calls):
        assert f'Question {n}' in str(call['messages'])
    assert len(rig.service._history.list()) == 3
    for reply in replies:
        assert 'result' not in json.loads(rig.service._inbox.get(reply['turn_id'])['payload_json'])


async def test_lost_request_can_be_sent_again_after_restart(make_rig, client):
    rig = make_rig()
    conversation = rig.service.conversations.main(0)
    ask = _Ask(session_id='retry-lost', text='Recover this request', language='en', source='app', conversation_id=conversation)
    lost, _ = rig.service._inbox.admit(ask, dict(text=ask.text, language='en', source='app', attachments=[]))
    rig.service._inbox.claim((0, conversation))
    await rig.service.aclose()
    restarted = make_rig()
    restarted.service.start()
    await asyncio.sleep(0)
    assert not client.chat_calls
    assert restarted.service._inbox.get(lost['turn_id'])['outcome'] == 'lost'
    client.chats = [chat('Recovered answer')]
    reply = await restarted.service.ask('retry-lost', ask.text, 'en', 'app')
    assert reply['text'] == 'Recovered answer'
    assert reply['turn_id'] != lost['turn_id']
    assert len(client.chat_calls) == 1
    assert restarted.service._inbox.get(lost['turn_id'])['outcome'] == 'lost'


async def test_a_request_lost_to_a_restart_says_in_its_language_that_it_was_interrupted(make_rig, client):
    rig = make_rig()
    conversation = rig.service.conversations.main(0)
    ask = _Ask(session_id='lost-words', text='這個', language='zh-TW', source='app', conversation_id=conversation)
    lost, _ = rig.service._inbox.admit(ask, dict(text=ask.text, language='zh-TW', source='app', attachments=[]))
    rig.service._inbox.claim((0, conversation))
    await rig.service.aclose()
    restarted = make_rig()
    turn = restarted.history.get(lost['turn_id'])
    assert (turn.status, turn.prefix, turn.text) == (
        'expired', PREFIXES['zh-TW'].notice, phrase('zh-TW', 'worker_interrupted', steps='0'))


async def test_failed_request_can_be_sent_again(make_rig, client):
    rig = make_rig()
    client.chats = [ValueError('Synthetic failure'), chat('Retry answer')]
    first = await rig.service.ask('retry-failed', 'Try this request', 'en', 'app')
    assert rig.service._inbox.get(first['turn_id'])['outcome'] == 'failed'
    reply = await rig.service.ask('retry-failed', 'Try this request again', 'en', 'app')
    assert reply['text'] == 'Retry answer'
    assert reply['turn_id'] != first['turn_id']
    assert len(client.chat_calls) == 2


async def test_cancelled_request_can_be_sent_again(make_rig, client):
    rig = make_rig()
    entered, release = asyncio.Event(), asyncio.Event()
    async def slow(**kwargs):
        entered.set()
        await release.wait()
        return chat('Unsent answer')
    client.chats = [slow, chat('Retry after cancel')]
    first = asyncio.create_task(rig.service.ask('retry-cancelled', 'Cancel this request', 'en', 'app'))
    try:
        await asyncio.wait_for(entered.wait(), 2)
        await rig.call('agent.cancel', {'session_id': 'retry-cancelled'})
        await first
        old = rig.service._history.for_session('retry-cancelled')[0]
        assert rig.service._inbox.get(old.id)['outcome'] == 'cancelled'
        reply = await rig.service.ask('retry-cancelled', 'Try after cancellation', 'en', 'app')
        assert reply['text'] == 'Retry after cancel'
        assert reply['turn_id'] != old.id
        assert len(client.chat_calls) == 2
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_cancel_during_retry_attachment_save_still_prevents_delivery(make_rig, client, monkeypatch, tmp_path):
    store = AttachmentStore(tmp_path)
    rig = make_rig(attachment_store=store)
    client.chats = [chat('Original answer'), chat('Must not run')]
    await rig.service.ask('cancel-retry', 'Original request', 'en', 'app')
    entered, release = threading.Event(), threading.Event()
    save = store.save
    def paused(attachment):
        entered.set()
        assert release.wait(5)
        return save(attachment)
    monkeypatch.setattr(store, 'save', paused)
    retry = asyncio.create_task(rig.service.ask('cancel-retry', 'Retry with a file', 'en', 'app',
                                              attachments=[Attachment('sample.txt', 'text/plain', b'example')]))
    try:
        await until(entered.is_set)
        await rig.call('agent.cancel', {'session_id': 'cancel-retry'})
        release.set()
        reply = await retry
        assert reply['turn_id'] == 0
        assert len(client.chat_calls) == 1
        assert len(rig.service._history.for_session('cancel-retry')) == 1
    finally:
        release.set()
        await asyncio.gather(retry, return_exceptions=True)


@pytest.mark.parametrize('with_id', [True, False])
async def test_withdrawn_request_can_be_sent_again_at_the_back(make_rig, monkeypatch, tmp_path, with_id):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        params = dict(session_id='retry-withdrawn', text='Withdraw then retry', ui_language='en', source='app')
        withdrawn = await rig.service.ask(**params)
        await rig.call('agent.history.retract', {'session_id': params['session_id'], 'turn_id': withdrawn['turn_id']})
        ahead = await typed(rig, 'Already waiting')
        retried = await rig.service.ask(**params)
        assert retried['status'] == 'queued'
        assert retried['turn_id'] != withdrawn['turn_id']
        assert await rig.service.ask(**params) == retried
        await rig.call('agent.history.retract', {'session_id': params['session_id'], **({'turn_id': retried['turn_id']} if with_id else {})})
        assert rig.service._inbox.get(withdrawn['turn_id'])['outcome'] == 'cancelled'
        assert rig.service._inbox.get(retried['turn_id'])['outcome'] == 'cancelled'
        final = await rig.service.ask(**params)
        assert final['turn_id'] > ahead['turn_id']
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 2
        assert calls[1]['user'].index('Already waiting') < calls[1]['user'].index(params['text'])
        assert rig.service.turn(ahead['turn_id']).text == 'Answer 2'
        assert rig.service._inbox.get(final['turn_id'])['outcome'] == 'steered'
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_duplicate_queued_request_admits_one_turn_and_calls_model_once(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        params = dict(session_id='duplicate-queued', text='Run once', ui_language='en', source='app')
        queued = await rig.service.ask(**params)
        assert queued['status'] == 'queued'
        assert await rig.service.ask(**params) == queued
        assert len(rig.service._history.for_session(params['session_id'])) == 1
        release.set()
        await first
        await until(lambda: not rig.service._drains)
        assert len(calls) == 2
        assert params['text'] in calls[1]['user']
        assert rig.service.turn(queued['turn_id']).text == 'Answer 2'
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize('state', ['queued', 'steering', 'started'])
async def test_request_uniqueness_only_covers_inflight_rows(make_rig, client, state):
    rig = make_rig()
    conversation = rig.service.conversations.main(0)
    params = dict(session_id='reused', question='A request', route='answer', prefix='', text='', status='queued',
                  conversation_id=conversation, admission=json.dumps(dict(text='A request', language='en', source='app')))
    old = rig.service._history.add(**params)
    rig.service._inbox.settle(old, 'completed')
    current = rig.service._history.add(**params)
    with rig.conn:
        rig.conn.execute('UPDATE agent_inbox SET state=? WHERE turn_id=?', (state, current))
    assert rig.service._inbox.find(0, conversation, 'reused')['turn_id'] == current
    ask = _Ask(session_id='reused', text='Duplicate', language='en', source='app', conversation_id=conversation)
    row, admitted = rig.service._inbox.admit(ask, {})
    assert not admitted and row['turn_id'] == current
    assert await rig.service.ask('reused', 'Duplicate', 'en', 'app') == {'status': 'queued', 'turn_id': current}
    assert not client.chat_calls
    with pytest.raises(sqlite3.IntegrityError):
        rig.service._history.add(**params)


async def test_stop_selects_inflight_scope_instead_of_a_later_terminal_row(make_rig, monkeypatch, tmp_path):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    try:
        conversation = rig.service.conversations.main(0)
        queued = await typed(rig, 'Return this queued message')
        other = another_conversation(rig.conn)
        terminal = rig.service._history.add(
            session_id='live', question='Finished elsewhere', route='answer', prefix='', text='Old answer',
            status='done', source='app', conversation_id=other,
            admission=json.dumps(dict(text='Finished elsewhere', language='en', source='app')),
        )
        rig.service._inbox.settle(terminal, 'completed')
        other_ask = _Ask(session_id='other-queued', text='Keep waiting elsewhere', language='en', source='app', conversation_id=other)
        kept, _ = rig.service._inbox.admit(other_ask, dict(text=other_ask.text, language='en', source='app'))
        stopped = await rig.call('agent.history.stop', {'session_id': 'live'})
        assert [item['text'] for item in stopped['returned']] == ['Request A', 'Return this queued message']
        assert rig.service._inbox.get(queued['turn_id'])['outcome'] == 'cancelled'
        assert rig.service._inbox.get(kept['turn_id'])['state'] == 'queued'
        assert rig.service.turn(terminal).text == 'Old answer'
        assert rig.service._inbox.get(terminal)['outcome'] == 'completed'
        assert rig.service.turn(queued['turn_id']).conversation_id == conversation
        release.set()
        await first
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


async def test_stop_ignores_terminal_history_owned_by_another_member(make_rig, client):
    rig = make_rig()
    conversation = rig.service.conversations.main(0)
    ask = _Ask(session_id='shared-session', text='Return my draft', language='en', source='app', conversation_id=conversation)
    queued, _ = rig.service._inbox.admit(ask, dict(text=ask.text, language='en', source='app'))
    member = MemberStore(rig.conn).create_member(name='Example')
    other = rig.service.conversations.main(member.id)
    terminal = rig.service._history.add(
        session_id=ask.session_id, question='Finished for another member', route='answer', prefix='', text='Kept answer',
        status='done', source='app', member_id=member.id, conversation_id=other,
        admission=json.dumps(dict(text='Finished for another member', language='en', source='app')),
    )
    rig.service._inbox.settle(terminal, 'completed')
    stopped = await rig.call('agent.history.stop', {'session_id': ask.session_id})
    assert [item['text'] for item in stopped['returned']] == [ask.text]
    assert rig.service._inbox.get(queued['turn_id'])['outcome'] == 'cancelled'
    assert rig.service._inbox.get(terminal)['outcome'] == 'completed'
    assert rig.service.turn(terminal).text == 'Kept answer'
    assert not client.chat_calls


async def test_queued_and_steered_messages_have_no_card_or_computer_side_effects(make_rig, client, monkeypatch):
    rig = make_rig()
    starts, denied = [], []
    computer = SimpleNamespace(stop_scope=lambda *a,**k: starts.append(a), stop_session=lambda *a:None, aclose=lambda:asyncio.sleep(0))
    rig.service._computer = computer
    monkeypatch.setattr(rig.service._confirmations, 'cancel_where', lambda predicate: denied.append(predicate) or [])
    entered, release = asyncio.Event(), asyncio.Event()
    async def slow(**kwargs):
        entered.set()
        await release.wait()
        return chat('Done with additions')
    client.chats = [slow, chat('Read addition'), chat('File answer')]
    first = asyncio.create_task(typed(rig, 'First'))
    await entered.wait()
    assert len(starts) == len(denied) == 1
    assert (await typed(rig, 'Steered'))['steered']
    assert (await rig.service.ask('queued-file','File request','en','app',attachments=[Attachment('sample.txt','text/plain',b'example')]))['status'] == 'queued'
    assert len(starts) == len(denied) == 1
    release.set()
    await first
    await until(lambda: not rig.service._drains)
    assert len(starts) == len(denied) == 2
    assert all(scope[:2] == (0, rig.service.conversations.main(0)) for scope in starts)


def test_computer_scope_ownership_protects_other_members():
    from raphael_core.computer.run import ComputerRuns
    runs = ComputerRuns(SimpleNamespace())
    stopped = []
    runs.active = SimpleNamespace(member_id=4,conversation_id=12,done=False,owner_has_control=False,question_id='card',stop=stopped.append)
    runs.stop_scope(3,12,'replaced')
    runs.stop_scope(4,13,'replaced')
    assert stopped == []
    runs.stop_scope(4,12,'replaced')
    assert stopped == ['replaced']


def test_a_new_turn_stops_a_computer_run_of_its_conversation_only_while_it_waits_on_a_card():
    from raphael_core.computer.run import ComputerRuns
    runs = ComputerRuns(SimpleNamespace())
    stopped = []
    runs.active = SimpleNamespace(member_id=0,conversation_id=1,done=False,owner_has_control=False,question_id=None,stop=stopped.append)
    runs.stop_scope(0,1,'replaced')
    assert stopped == []
    runs.active.owner_has_control = True
    runs.stop_scope(0,1,'replaced')
    assert stopped == []
    runs.active.owner_has_control, runs.active.question_id = False, 'card'
    runs.stop_scope(0,1,'replaced')
    assert stopped == ['replaced']


@pytest.mark.parametrize('method,params', [
    ('conversations.clear', {'id': 1}),
    ('agent.history.clear', {'member_id': 0}),
])
async def test_clearing_running_conversation_removes_queued_rows_without_draining(make_rig, monkeypatch, tmp_path, method, params):
    rig, first, release, calls = await blocked_cli(make_rig, monkeypatch, tmp_path)
    await typed(rig, 'Queued draft to clear')
    rig.service._background.forget_member = AsyncMock()
    try:
        if method == 'conversations.clear':
            params = {'id': rig.service.conversations.main(0)}
        await rig.call(method, params)
        release.set()
        await asyncio.gather(first, return_exceptions=True)
        assert rig.conn.execute('SELECT COUNT(*) FROM agent_inbox').fetchone()[0] == 0
        assert not rig.service._drains
        assert len(calls) == 1
    finally:
        release.set()
        await asyncio.gather(first, return_exceptions=True)


@pytest.mark.parametrize(("status", "outcome"), [("done", "completed"), ("superseded", "cancelled")])
async def test_recovery_keeps_the_answer_committed_before_inbox_settlement(make_rig, client, status, outcome):
    rig = make_rig()
    client.chats = [chat("Persisted answer")]
    turn_id = (await typed(rig, "A question"))["turn_id"]
    with rig.conn:
        rig.conn.execute("UPDATE agent_turns SET status=? WHERE id=?", (status, turn_id))
        rig.conn.execute("UPDATE agent_inbox SET state='started',outcome=NULL,settled_at_ms=NULL WHERE turn_id=?", (turn_id,))
    restarted = make_rig()
    turn = restarted.history.get(turn_id)
    assert (turn.status, turn.text) == (status, "Persisted answer")
    assert restarted.service._inbox.get(turn_id)["outcome"] == outcome


async def test_stop_with_nothing_running_leaves_no_mark_on_the_next_message(make_rig, client, monkeypatch):
    rig = make_rig()
    model = ScriptedModel(reply("Hello there."), reply("Hello again."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = await asyncio.wait_for(typed(rig, "Say hello."), 3)
    assert rig.service._inbox.get(first["turn_id"])["outcome"] == "completed"
    await rig.call("agent.history.stop", {"session_id": "live"})
    assert rig.service._inbox.get(first["turn_id"])["outcome"] == "completed"
    second = await asyncio.wait_for(typed(rig, "Say it again."), 3)
    inbox = rig.service._inbox.get(second["turn_id"])
    assert (inbox["state"], inbox["outcome"]) == ("terminal", "completed")
    assert len(model.chat_calls) == 2


def shown_then_waiting():
    waiting = Wait(reply("Here is the answer."))
    return waiting, ScriptedModel(chat("Checking the time", ("local_time", {})), waiting)


async def test_a_stopped_turn_ends_cancelled_and_is_never_left_stopping(make_rig, client, monkeypatch):
    rig = make_rig()
    waiting, model = shown_then_waiting()
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(waiting.entered.wait(), 2)
        turn_id = rig.service._inbox.find(0, rig.service.conversations.main(0), "live")["turn_id"]
        rig.history.add_message(turn_id, "reply", "Looking at it now.")
        await rig.call("agent.history.stop", {"session_id": "live"})
        await until(lambda: rig.service._inbox.get(turn_id)["state"] == "terminal")
        assert rig.service._inbox.get(turn_id)["outcome"] == "cancelled"
        assert not rig.service._drains
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)


async def test_two_stops_in_a_row_leave_the_next_message_to_run(make_rig, client, monkeypatch):
    rig = make_rig()
    waiting, model = shown_then_waiting()
    model.replies.append(reply("Here is the next answer."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(waiting.entered.wait(), 2)
        turn_id = rig.service._inbox.find(0, rig.service.conversations.main(0), "live")["turn_id"]
        rig.history.add_message(turn_id, "reply", "Looking at it now.")
        await rig.call("agent.history.stop", {"session_id": "live"})
        await rig.call("agent.history.stop", {"session_id": "live"})
        await until(lambda: rig.service._inbox.get(turn_id)["state"] == "terminal")
        assert rig.service._inbox.get(turn_id)["outcome"] == "cancelled"
        result = await asyncio.wait_for(typed(rig, "Try again."), 3)
        assert rig.service._inbox.get(result["turn_id"])["outcome"] == "completed"
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)


async def test_a_cancel_that_reaches_the_drain_of_a_stopped_turn_settles_its_row(make_rig, client, monkeypatch):
    rig = make_rig()
    waiting, model = shown_then_waiting()
    model.replies.append(reply("Here is the next answer."))
    monkeypatch.setattr(client, "chat_tools", model.chat_tools)
    first = asyncio.create_task(typed(rig, "Plan the delivery."))
    try:
        await asyncio.wait_for(waiting.entered.wait(), 2)
        scope = (0, rig.service.conversations.main(0))
        turn_id = rig.service._inbox.find(*scope, "live")["turn_id"]
        rig.service._inbox.stopping("live")
        drain = rig.service._drains[scope]
        drain.cancel()
        await asyncio.gather(drain, return_exceptions=True)
        inbox = rig.service._inbox.get(turn_id)
        assert (inbox["state"], inbox["outcome"]) == ("terminal", "cancelled")
        result = await asyncio.wait_for(typed(rig, "Try again."), 3)
        assert rig.service._inbox.get(result["turn_id"])["outcome"] == "completed"
    finally:
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)
