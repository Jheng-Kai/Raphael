import asyncio
import json

import pytest

from raphael_core.agent.gate import ToolGate
from raphael_core.agent.permissions import PermissionCards
from raphael_core.agent.policy import Tier
from raphael_core.agent.cli.loop import CliLoop
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.worker.loop import Outcome
from .test_local_commands import local_hub
from .test_narration import chat, send, typed
from .test_service import make_rig  # noqa: F401


COMMAND = "Get-Process | Select-Object -First 3\nWrite-Output 'synthetic'"


def rig_with_command(make_rig, conn):
    hub, host = local_hub(conn)
    hub.settings.set('local_commands_seen', True)
    rig = make_rig(plugins=hub, gate=ToolGate(hub, conn=conn), permissions=PermissionCards(conn))
    return rig, hub, host


@pytest.mark.parametrize('native', [False, True])
async def test_cli_local_question_contains_the_exact_command_even_at_t3(make_rig, conn, tmp_path, monkeypatch, native):
    from members.test_cli_brains import fake_mcp
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('agent_model', 'cli:claude')
    if native:
        rig.settings.set("action_mode", "ask")
        calls = [('approve', {'tool_name': 'Bash', 'input': {'command': COMMAND, 'description': 'List three  processes'}, 'reason': 'Inspect synthetic processes'})]
    else:
        original = rig.service._gate.tier
        monkeypatch.setattr(rig.service._gate, 'tier', lambda name, args: Tier.T3 if name == 'mcp:local/local_exec' else original(name, args))
        calls = [('local__local_exec', {'command': COMMAND, 'description': 'List three  processes'})]
    fake_mcp(rig, tmp_path, calls)
    asked = await typed(rig, 'Inspect synthetic processes')
    identifier = asked['confirm']['id']
    card = rig.service._confirmation_cards.get(identifier)
    assert card.view()['kind'] == 'local_command'
    assert card.summary == COMMAND and not card.context_only
    assert card.view()['explain'] == 'List three processes'
    assert asked['confirm']['text'] == 'Local commands\n' + COMMAND
    assert asked['confirm']['timeout_ms'] == 0
    if native:
        assert card.reason == 'Inspect synthetic processes'
        assert rig.service._followups[identifier].loop.approval_wait_s == float('inf')
        from raphael_core.protocol import RpcError
        with pytest.raises(RpcError):
            await rig.call('agent.confirm', {'id': identifier, 'approved': True, 'source': 'telegram'})
    await rig.confirm(identifier)
    assert host.execute.await_count == (0 if native else 1)


@pytest.mark.parametrize('mode', ['ask', 'bypass'])
async def test_a_cli_native_command_that_opens_something_here_follows_the_permission_mode(make_rig, conn, tmp_path, mode):
    from members.test_cli_brains import fake_mcp
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('agent_model', 'cli:claude')
    rig.settings.set('action_mode', mode)
    command = 'start "Visual Studio Code" .'
    fake_mcp(rig, tmp_path, [('approve', {'tool_name': 'Bash', 'input': {'command': command}, 'reason': 'Open the project'})])
    result = await typed(rig, 'Open the project in VS Code')
    if mode == 'ask':
        assert result['status'] == 'confirm' and command in result['confirm']['text']
        result = await rig.confirm(result['confirm']['id'])
    assert result['status'] == 'done' and 'confirm' not in result
    host.execute.assert_not_awaited()


def quick_ask(rig, text='Inspect synthetic processes'):
    return rig.call('agent.ask', {'session_id': 'live', 'text': text, 'ui_language': 'en', 'source': 'app', 'member_id': 0,
                                  'destination': 'quick', 'conversation_id': rig.service.conversations.main(0)})


@pytest.mark.parametrize('brain', ['api', 'claude', 'codex', 'gemini'])
@pytest.mark.parametrize('cancel', [False, True])
async def test_a_quick_question_publishes_running_action_before_completion_and_stop_ends_the_command(make_rig, client, conn, monkeypatch, brain, cancel):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'bypass')
    started, release, stopped = asyncio.Event(), asyncio.Event(), asyncio.Event()
    async def execute(command, **kwargs):
        started.set()
        try:
            await release.wait()
            return {'exit_code': 0, 'stdout': 'synthetic result', 'stderr': '', 'timed_out': False, 'truncated': False}
        finally:
            stopped.set()
    host.execute.side_effect = execute
    if brain == 'api':
        client.chats = [chat('Inspecting.', ('local__local_exec', {'command': COMMAND})), chat('Finished.')]
    else:
        rig.settings.set('quick_model', 'cli:' + brain)
        async def work(loop):
            result = await loop._tool('command', 'local__local_exec', {'command': COMMAND})
            loop._queue.put_nowait(Outcome('done', final='Finished.' if result.ok else result.content))
        monkeypatch.setattr(CliLoop, '_work', work)
    task = asyncio.create_task(quick_ask(rig))
    try:
        await asyncio.wait_for(started.wait(), 5)
        [turn] = rig.history.list(5, conversation_id=rig.service.conversations.main(0))
        assert turn.status == 'running'
        actions = [json.loads(item['text']) for item in rig.history.messages([turn.id])[turn.id] if item['kind'] == 'event']
        assert actions[-1]['state'] == 'running'
        assert COMMAND.splitlines()[0] in actions[-1]['present']
        if cancel:
            await rig.call('agent.cancel', {'session_id': 'live'})
            result = await asyncio.wait_for(task, 5)
            assert result['status'] == 'done' and result['turn_id'] in (0, turn.id)
            assert rig.history.get(turn.id).status == 'cancelled'
            assert stopped.is_set()
        else:
            release.set()
            assert (await task)['status'] == 'done'
            actions = [json.loads(item['text']) for item in rig.history.messages([turn.id])[turn.id] if item['kind'] == 'event']
            assert actions[-1]['state'] == 'done' and actions[-1]['outcome'] == 'ok'
            assert rig.history.get(turn.id).status == 'done'
    finally:
        release.set()
        if not task.done():
            await rig.call('agent.cancel', {'session_id': 'live'})
        await asyncio.gather(task, return_exceptions=True)


async def test_foreground_commands_can_request_up_to_one_hour(make_rig, conn):
    from raphael_core.computer.local_tools import _CONTEXT
    rig, hub, host = rig_with_command(make_rig, conn)
    token = _CONTEXT.set((('chat', 0, 1), False, True, 'synthetic', True, 0))
    try:
        host.execute.return_value = {'exit_code': None, 'stdout': '', 'stderr': '', 'timed_out': True, 'truncated': False}
        result = await hub.call('mcp:local/local_exec', {'command': COMMAND, 'timeout_seconds': 3600}, approver='user')
        assert host.execute.await_args.kwargs['timeout_seconds'] == 3600
        assert not result.ok and result.kind == 'timeout'
        assert 'stopped' in json.loads(result.text)['message']
        refused = await hub.call('mcp:local/local_exec', {'command': COMMAND, 'timeout_seconds': 3601}, approver='user')
        assert refused.kind == 'bad_arguments' and host.execute.await_count == 1
    finally:
        _CONTEXT.reset(token)


@pytest.mark.parametrize('brain', ['api', 'claude', 'codex', 'gemini'])
async def test_the_member_calls_self_check_before_answering_without_a_shell(make_rig, client, conn, tmp_path, monkeypatch, brain):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.service._attachment_store = AttachmentStore(tmp_path / 'synthetic-data')
    def offered(user, tools):
        assert 'self_check' in {item['function']['name'] for item in tools}
        assert '<self_check>' not in user
        assert 'whole-profile' in next(item['function']['description'] for item in tools if item['function']['name'] == 'self_check')
    path = json.dumps(str(tmp_path / 'synthetic-data' / 'logs' / 'raphael.log'))
    if brain == 'api':
        def check(**kwargs):
            offered(kwargs['messages'][-1]['content'], kwargs['tools'])
            return chat('', ('self_check', {}))
        def answer(**kwargs):
            assert path in next(m['content'] for m in kwargs['messages'] if m['role'] == 'tool')
            return chat('Checked the recent diagnostics.')
        client.chats = [check, answer]
    else:
        rig.settings.set('agent_model', 'cli:' + brain)
        async def work(loop):
            offered(loop.user, loop.tools)
            diagnostics = await loop._tool('check', 'self_check', {})
            assert diagnostics.ok and path in diagnostics.content
            loop._queue.put_nowait(Outcome('done', final='Checked the recent diagnostics.'))
        monkeypatch.setattr(CliLoop, '_work', work)
    result = await typed(rig, '\u53ef\u4ee5\u5e6b\u6211\u67e5\u4e00\u4e0b\u662f\u767c\u751f\u751a\u9ebc\u4e8b\u60c5\u4e86\u55ce?')
    assert result['status'] == 'done' and result['text'] == 'Checked the recent diagnostics.'
    assert [step.tool for step in rig.history.steps([result['turn_id']])[result['turn_id']]].count('self_check') == 1
    host.execute.assert_not_awaited()


async def test_a_command_that_keeps_failing_is_noted_as_failed_in_the_members_own_turn(make_rig, client, conn):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'bypass')
    host.execute.side_effect = [{'exit_code': 2, 'stdout': f'attempt {n}', 'stderr': '', 'truncated': False} for n in range(2)]
    client.chats = [*[chat('Building.', ('local__local_exec', {'command': COMMAND})) for _ in range(2)], chat('It does not build.')]
    result = await quick_ask(rig)
    assert result['status'] == 'done' and host.execute.await_count == 2
    first, second = [m['content'] for m in client.chat_calls[-1]['messages'] if m['role'] == 'tool']
    assert 'with the same arguments' not in first and 'failed 2 times with the same arguments' in second
    steps = rig.history.steps([result['turn_id']])[result['turn_id']]
    assert [step.outcome for step in steps if step.tool == 'local_exec'] == ['ok', 'ok']


async def test_a_member_may_read_its_running_job_until_it_ends(make_rig, client, conn):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'bypass')
    release = asyncio.Event()

    async def execute(command, **kwargs):
        await release.wait()
        return {'exit_code': 0, 'stdout': 'Built.', 'stderr': '', 'truncated': False}

    def read(**kwargs):
        if len(client.chat_calls) == 12:
            release.set()
        [job] = hub.jobs
        return chat('Waiting.', ('local__local_job', {'job_id': job}))

    host.execute.side_effect = execute
    client.chats = [chat('Building.', ('local__local_exec', {'command': COMMAND, 'background': True})), *[read] * 12, chat('It is built.')]
    result = await quick_ask(rig)
    assert result['text'] == 'It is built.' and rig.history.get(result['turn_id']).status == 'done'
    told = [m['content'] for m in client.chat_calls[-1]['messages'] if m['role'] == 'tool']
    assert 'running' in told[1] and 'Built.' in told[-1] and host.execute.await_count == 1


async def test_a_command_that_timed_out_gives_the_member_its_partial_output_and_the_background_hint(make_rig, client, conn):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'bypass')
    waiting = 'Waiting for the database at /home/cua/workspace/db.sock'
    host.execute.return_value = {'exit_code': None, 'stdout': 'first line\n' + 'test line passed\n' * 400 + 'last line',
                                 'stderr': waiting, 'timed_out': True, 'truncated': False}
    client.chats = [chat('Testing.', ('local__local_exec', {'command': COMMAND})), chat('The database never answered.')]
    assert (await quick_ask(rig))['status'] == 'done'
    told = client.chat_calls[-1]['messages'][-1]['content']
    assert 'status="error"' in told
    for said in ('first line', 'last line', waiting, 'timed out and was stopped', 'Use background:true for long commands'):
        assert said in told, said


async def test_timeout_is_told_to_the_owner_even_if_the_model_says_nothing_about_it(make_rig, client, conn):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'bypass')
    host.execute.return_value = {'exit_code': None, 'stdout': 'partial', 'stderr': '', 'timed_out': True, 'truncated': False}
    client.chats = [chat('Inspecting.', ('local__local_exec', {'command': COMMAND})), chat('Finished checking.')]
    result = await quick_ask(rig)
    assert result['status'] == 'done'
    turn = rig.history.get(result['turn_id'])
    messages = rig.history.messages([turn.id])[turn.id]
    assert any(item['kind'] == 'reply' and 'was stopped' in item['text'] for item in messages)
    assert any(step.outcome == 'timeout' for step in rig.history.steps([turn.id])[turn.id])


@pytest.mark.parametrize('text', [
    'What happened?', 'What went wrong with Raphael?', '幫我查一下發生什麼事',
    'Help me check Raphael', 'What happened to my CPU?',
    'What happened to the market?', 'Help me check this spreadsheet',
])
async def test_owner_words_do_not_prefetch_diagnostics(make_rig, client, text):
    rig = make_rig()
    client.chats = [chat('Which details should I check?')]
    result = await typed(rig, text)
    assert result['status'] == 'done'
    assert '<self_check>' not in client.chat_calls[0]['messages'][-1]['content']
    assert all(step.tool != 'self_check' for step in rig.history.steps([result['turn_id']]).get(result['turn_id'], []))


def test_diagnostics_read_only_the_configured_log_tail_and_redact_it(make_rig, tmp_path, monkeypatch):
    from raphael_core.agent.self_check import log_diagnostics
    rig = make_rig()
    path = tmp_path / 'synthetic.log'
    path.write_text('ERROR old outside the tail\n' + 'INFO padding\n' * 5000 +
                    '\n'.join('WARN synthetic failure at https://example.invalid/private' for _ in range(15)), encoding='utf-8')
    monkeypatch.setenv('RAPHAEL_LOG_PATH', str(path))
    before = path.read_bytes()
    data = log_diagnostics(rig.service)
    assert data['path'] == str(path) and len(data['recent_failures']) == 10
    assert all('[url]' in line and 'example.invalid' not in line and 'old outside' not in line for line in data['recent_failures'])
    assert path.read_bytes() == before


@pytest.mark.parametrize('envelope', [
    {'command': COMMAND, 'method': 'item/commandExecution/requestApproval'},
    {'tool_name': 'Bash', 'input': {'command': COMMAND}},
    {'toolCall': {'title': 'Run shell command', 'args': {'command': COMMAND}}},
])
def test_native_permission_envelopes_keep_the_literal_command(envelope):
    from raphael_core.computer.local_tools import command_of
    assert command_of(envelope) == COMMAND


@pytest.mark.parametrize('scope,nested', [('room', False), ('private', True)])
def test_log_tail_is_not_read_into_a_shared_or_nested_diagnosis(make_rig, monkeypatch, scope, nested):
    from types import SimpleNamespace
    from raphael_core.agent import self_check
    from raphael_core.agent.speaker import RAPHAEL
    rig = make_rig()
    def forbidden(service):
        raise AssertionError('Private native logs must not be read here')
    monkeypatch.setattr(self_check, 'log_diagnostics', forbidden)
    data = self_check.snapshot(rig.service, SimpleNamespace(speaker=RAPHAEL, conversation_id=None, scope=scope, nested=nested))
    assert data['logs'] == {'path': None, 'recent_failures': []}


@pytest.mark.parametrize('sent', [False, True])
@pytest.mark.parametrize('code', [0, 2])
async def test_a_command_the_owner_approved_that_fails_is_not_taken_for_done(make_rig, client, conn, code, sent):
    rig, hub, host = rig_with_command(make_rig, conn)
    rig.settings.set('action_mode', 'ask')
    host.execute.return_value = {'exit_code': code, 'stdout': '', 'stderr': 'made', 'truncated': False}
    answer = (lambda text: chat('', send(text))) if sent else chat
    client.chats = [chat('Building.', ('local__local_exec', {'command': COMMAND})), answer('It is built.'),
                    *([answer('It does not build.')] if code else []), chat('' if sent else 'It does not build.' if code else 'It is built.')]
    asked = await typed(rig, 'Build it')
    assert asked['status'] == 'confirm'
    done = await rig.confirm(asked['confirm']['id'])
    assert host.execute.await_count == 1
    assert done['text'] == ('It does not build.' if code else 'It is built.')
    assert ('local_exec (exit 2)' in str(client.chat_calls[-1]['messages'])) is bool(code)


async def test_a_member_that_keeps_asking_for_a_tool_that_does_not_exist_stops_and_says_so(make_rig, client, conn):
    rig, hub, host = rig_with_command(make_rig, conn)
    client.chats = [chat('Trying.', ('use_tool', {'name': 'nothing_like_it', 'arguments': {'try': n}})) for n in range(40)]
    result = await typed(rig, 'Try it')
    assert len(client.chat_calls) == 5 and 'repeated the same step' in result['text'].lower()
