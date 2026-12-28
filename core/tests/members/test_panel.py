import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.agent.pages import PageStore
from raphael_core.background.tasks import TaskStore
from raphael_core.members.library import _kind
from raphael_core.members.panel import snapshot
from raphael_core.protocol import RpcError


def turn(conn, *, member=0, at=1000, text='', **extra):
    history = AgentHistory(conn, lambda: at)
    identifier = history.add(session_id='library', question='Make a result', route='answer', prefix='',
                             text=text, status='done', member_id=member, **extra)
    return history, identifier


def media(history, identifier, name='result.png', key='a' * 32 + '.png', mime='image/png'):
    history.add_message(identifier, 'media', json.dumps({'attachment': {'id': key, 'name': name, 'mime': mime, 'size': 20}}))


def test_delivered_cards_listed_but_scratch_and_owner_uploads_are_not(conn, tmp_path):
    (tmp_path / 'scratch.png').write_bytes(b'screenshot')
    history, identifier = turn(conn, attachments=[{'id': 'b' * 32 + '.png', 'name': 'owner.png', 'mime': 'image/png'}])
    media(history, identifier)
    history.add_message(identifier, 'progress', f'Captured [scratch]({tmp_path / "scratch.png"})')
    result = snapshot(conn, 0, [('workspace', tmp_path)])
    assert set(result) == {'files', 'has_more'}
    assert [item['name'] for item in result['files']] == ['result.png']
    file = result['files'][0]
    assert file['kind'] == 'image' and file['title'] == 'result.png'
    assert file['turn_id'] == identifier and file['conversation_id'] is not None
    assert file['thumbnail'] == {'method': 'attachments.path', 'params': {'id': 'a' * 32 + '.png'}}


def test_reply_files_screenshots_and_links_require_explicit_delivery(conn, tmp_path):
    delivered = tmp_path / 'screenshot.png'
    delivered.write_bytes(b'owner-requested screenshot')
    (tmp_path / 'scratch.png').write_bytes(b'unrelated')
    (tmp_path / 'notes.md').write_text('deliverable')
    history, identifier = turn(conn)
    history.add_message(identifier, 'reply', '[Screenshot](screenshot.png) [Notes](notes.md) [Site](https://example.com/result)')
    result = snapshot(conn, 0, [('workspace', tmp_path)])
    assert {item['name'] for item in result['files']} == {'Screenshot', 'Notes'}
    assert {item['kind'] for item in result['files']} == {'image', 'document'}
    assert all(item['turn_id'] == identifier for item in result['files'])


def test_reply_links_and_url_only_pages_do_not_fill_the_library_or_paging(conn):
    history, identifier = turn(conn, text='[Old result](https://example.com/old)')
    history, current = turn(conn, at=2000)
    history.add_message(current, 'reply', ' '.join(
        f'[View result {index}](https://example.com/pages/{index})' for index in range(105)))
    media(history, current, 'Delivered screenshot.png')
    result = snapshot(conn, 0, limit=1)
    assert len(result['files']) == 1 and not result['has_more']
    assert result['files'][0]['attachment_id'] == 'a' * 32 + '.png'
    assert result['files'][0]['kind'] == 'image'


@pytest.mark.parametrize('target', ['attachment:{key}', '{key}', 'attachments/{key}'])
def test_screenshot_embedded_in_reply_keeps_attachment_and_turn(conn, target):
    key = 'b' * 32 + '.png'
    history, identifier = turn(conn)
    history.add_message(identifier, 'reply', f'Here is the screen: ![YouTube screenshot]({target.format(key=key)})')
    files = snapshot(conn, 0)['files']
    assert len(files) == 1
    assert files[0]['kind'] == 'image' and files[0]['attachment_id'] == key
    assert files[0]['turn_id'] == identifier
    assert files[0]['thumbnail'] == {'method': 'attachments.path', 'params': {'id': key}}


def test_pages_and_legacy_replies_retain_turn_and_original_delivery_date(conn, tmp_path):
    (tmp_path / 'result.zip').write_bytes(b'zip')
    history, identifier = turn(conn, text='[Archive](result.zip)')
    conversation = conn.execute('SELECT conversation_id FROM agent_turns WHERE id=?', (identifier,)).fetchone()[0]
    store = PageStore(conn, now_ms=lambda: 2000)
    page = store.write(turn_id=identifier, member_id=0, conversation_id=conversation, title='Report', html='<p>Done</p>')
    store.now_ms = lambda: 999_999_999
    store.update(page['id'], '<p>Updated</p>')
    files = snapshot(conn, 0, [('workspace', tmp_path)])['files']
    assert [(item['name'], item['kind']) for item in files] == [('Report', 'page'), ('Archive', 'archive')]
    assert files[0]['at_ms'] == 2000 and files[0]['turn_id'] == identifier


def test_verified_task_artifacts_require_delivery_or_explicit_owner_output(conn, tmp_path):
    output = tmp_path / 'output'
    output.mkdir()
    (output / 'report.pdf').write_bytes(b'pdf')
    (tmp_path / 'scratch.png').write_bytes(b'work')
    history, identifier = turn(conn)
    store = TaskStore(conn, now_ms=lambda: 2000)
    task = store.create(session_id='library-task', language='en', text='Write report', member_id=0)
    store.attach_turn(task, identifier)
    store.verify_artifact(task, 'write', output / 'report.pdf', workspace=tmp_path, mime='application/pdf')
    store.verify_artifact(task, 'capture', tmp_path / 'scratch.png', workspace=tmp_path, mime='image/png')
    conn.execute("UPDATE worker_tasks SET state='done',announced=1 WHERE id=?", (task,))
    assert snapshot(conn, 0, [('workspace', tmp_path)])['files'] == []
    result = snapshot(conn, 0, [('workspace', tmp_path)], work_folder=str(output))
    assert [item['name'] for item in result['files']] == ['report.pdf']
    assert result['files'][0]['turn_id'] == identifier
    conn.execute("UPDATE worker_tasks SET announced=0 WHERE id=?", (task,))
    assert snapshot(conn, 0, work_folder=str(output))['files'] == []


def test_grouping_uses_delivery_calendar_day_and_deduplicates_latest_delivery(conn):
    tz = timezone(timedelta(hours=8))
    midnight = int(datetime(2026, 11, 8, tzinfo=tz).timestamp() * 1000)
    history, older = turn(conn, at=midnight - 1)
    media(history, older, 'older.png')
    history, newer = turn(conn, at=midnight + 1)
    media(history, newer, 'new.png', 'b' * 32 + '.png')
    files = snapshot(conn, 0, tz=tz)['files']
    assert [item['day'] for item in files] == ['2026-11-08', '2026-11-07']
    media(history, newer, 'redelivered.png')
    files = snapshot(conn, 0, tz=tz)['files']
    assert len(files) == 2
    assert next(item for item in files if item['name'] == 'redelivered.png')['turn_id'] == newer


def test_member_scope_ignores_exchanges_and_code_and_does_not_escape_roots(conn, tmp_path):
    root = tmp_path / 'workspace'
    root.mkdir()
    outside = tmp_path / 'private.txt'
    outside.write_text('private')
    history, identifier = turn(conn)
    history.add_message(identifier, 'reply', f'[Escape](../private.txt) [Absolute](<{outside}>)\n```md\n[Example](https://example.com/scratch)\n```')
    history, exchange = turn(conn, peer_id=1, scope='exchange')
    media(history, exchange)
    history, other = turn(conn, member=1)
    media(history, other)
    assert snapshot(conn, 0, [('workspace', root)])['files'] == []


async def test_rpc_compatibility_validation_and_delivered_file_open(rig, tmp_path):
    assert await rig.call('members.list', {'panel_member_id': 0}) == {'files': [], 'has_more': False}
    assert 'members' in await rig.call('members.list')
    output = tmp_path / 'output'
    output.mkdir()
    delivered = output / 'report.md'
    delivered.write_text('report')
    rig.service._settings.set('project_folders', [str(output)])
    rig.service._settings.set('member_work_folder', {'0': str(output)})
    history, identifier = turn(rig.conn, text=f'[Report](<{delivered}>)')
    result = await rig.call('members.library', {'member_id': 0})
    assert result == await rig.call('members.list', {'panel_member_id': 0})
    file = result['files'][0]
    assert await rig.call('members.library_file', {'member_id': 0, 'id': file['id']}) == {'path': str(delivered)}
    for method, params in [('members.list', {'panel_member_id': 999}), ('members.library', {'member_id': True}),
                           ('members.list', {'panel_member_id': 0, 'panel_limit': -1}),
                           ('members.library_file', {'member_id': 0, 'id': str(delivered)}),
                           ('members.library_file', {'member_id': 1, 'id': file['id']})]:
        with pytest.raises(RpcError):
            await rig.call(method, params)
    delivered.unlink()
    with pytest.raises(RpcError):
        await rig.call('members.library_file', {'member_id': 0, 'id': file['id']})


def test_show_more_is_bounded_without_any_workspace_scan(conn, tmp_path, monkeypatch):
    import os
    monkeypatch.setattr(os, 'scandir', lambda *args: pytest.fail('Library must not scan the workspace'))
    history, identifier = turn(conn)
    for index in range(105):
        media(history, identifier, f'file-{index}.png', f'{index:032x}.png')
    assert len(snapshot(conn, 0, [('workspace', tmp_path)], 3)['files']) == 3
    assert snapshot(conn, 0, limit=3)['has_more']
    result = snapshot(conn, 0, limit=100)
    assert len(result['files']) == 100 and not result['has_more']


async def test_output_receipt_is_reverified_on_open_and_not_hashed_on_listing(rig, tmp_path, monkeypatch):
    from raphael_core.background import tasks
    output = tmp_path / 'output'
    output.mkdir()
    result = output / 'result.pdf'
    result.write_bytes(b'original')
    rig.service._settings.set('project_folders', [str(output)])
    rig.service._settings.set('member_work_folder', {'0': str(output)})
    history, identifier = turn(rig.conn)
    store = TaskStore(rig.conn)
    task = store.create(session_id='result', language='en', text='Report', member_id=0)
    store.attach_turn(task, identifier)
    store.verify_artifact(task, 'write', result, workspace=output, mime='application/pdf')
    rig.conn.execute("UPDATE worker_tasks SET state='done',announced=1 WHERE id=?", (task,))
    original_hash = tasks._artifact_digest
    monkeypatch.setattr(tasks, '_artifact_digest', lambda *args: pytest.fail('Listing must not hash files'))
    file = (await rig.call('members.library', {'member_id': 0}))['files'][0]
    monkeypatch.setattr(tasks, '_artifact_digest', original_hash)
    assert await rig.call('members.library_file', {'member_id': 0, 'id': file['id']}) == {'path': str(result)}
    result.write_bytes(b'changed')
    with pytest.raises(RpcError):
        await rig.call('members.library_file', {'member_id': 0, 'id': file['id']})


@pytest.mark.parametrize('name,mime,key,kind', [
    ('a.png', 'image/png', '', 'image'), ('a.webp', 'application/octet-stream', '', 'image'), ('shot', 'application/octet-stream', 'k.webp', 'image'),
    ('a', 'IMAGE/PNG; q=1', '', 'image'), ('clip.mov', '', '', 'video'), ('clip', 'video/mp4', '', 'video'), ('a.opus', 'application/octet-stream', '', 'audio'),
    ('a.tgz', 'application/x-tar', '', 'archive'), ('bundle', 'application/zip', '', 'archive'), ('a.zst', '', '', 'archive'),
    ('a.csv', 'application/vnd.ms-excel', '', 'document'), ('a.md', '', '', 'document'), ('a.txt', 'text/plain', '', 'document'), ('a.pdf', '', '', 'document'),
    ('a.json', 'application/json', '', 'file'), ('a.exe', 'application/x-msdownload', '', 'file'), ('a', '', '', 'file'),
])
def test_kind_puts_media_archives_documents_and_other_files_in_their_chip(name, mime, key, kind):
    assert _kind(name, mime, key) == kind


def test_a_delivered_picture_whose_mime_is_unknown_is_still_media(conn):
    history, identifier = turn(conn)
    media(history, identifier, name='Sketch', key='c' * 32 + '.webp', mime='application/octet-stream')
    assert [(item['name'], item['kind']) for item in snapshot(conn, 0)['files']] == [('Sketch', 'image')]


def test_what_a_member_makes_in_a_task_is_in_its_own_library_and_a_page_opens_with_no_conversation(conn):
    history, step = turn(conn, at=3000, source='routine', peer_id=3)
    conn.execute("UPDATE agent_turns SET route='routine' WHERE id=?", (step,))
    media(history, step, name='launch-film.mp4', key='d' * 32 + '.mp4', mime='video/mp4')
    conversation = conn.execute('SELECT conversation_id FROM agent_turns WHERE id=?', (step,)).fetchone()[0]
    PageStore(conn, now_ms=lambda: 3000).write(turn_id=step, member_id=3, conversation_id=conversation, title='Shot list', html='<p>1</p>')
    files = snapshot(conn, 3)['files']
    assert sorted((item['name'], item['turn_id'], item['conversation_id']) for item in files) == [
        ('Shot list', None, None), ('launch-film.mp4', step, conversation)]
    assert snapshot(conn, 0)['files'] == []


def test_a_file_the_member_hands_over_from_its_own_background_work_is_in_the_library(conn):
    history, work = turn(conn, member=3, at=3000, source='worker', peer_id=3)
    media(history, work, name='launch-film.mp4', key='d' * 32 + '.mp4', mime='video/mp4')
    history.add_message(work, 'reply', 'The cut is here: [Storyboard](attachment:' + 'e' * 32 + '.pdf)')
    conversation = conn.execute('SELECT conversation_id FROM agent_turns WHERE id=?', (work,)).fetchone()[0]
    PageStore(conn, now_ms=lambda: 3000).write(turn_id=work, member_id=3, conversation_id=conversation, title='Shot list', html='<p>1</p>')
    history, handed = turn(conn, member=3, at=4000, source='worker', peer_id=5)
    media(history, handed, name='for-a-colleague.mp4', key='f' * 32 + '.mp4', mime='video/mp4')
    files = snapshot(conn, 3)['files']
    assert sorted((item['name'], item['kind'], item['turn_id']) for item in files) == [
        ('Shot list', 'page', work), ('Storyboard', 'document', work), ('launch-film.mp4', 'video', work)]


async def test_the_file_page_revalidates_a_library_handle_and_its_member(rig, tmp_path):
    from raphael_core.computer.viewer import DesktopViewer
    output = tmp_path.resolve() / "out"
    output.mkdir()
    document = output / "notes.pdf"
    document.write_bytes(b"sample")
    rig.service._settings.set("project_folders", [str(output)])
    rig.service._settings.set("member_work_folder", {"0": str(output)})
    turn(rig.conn, text=f"[Notes](<{document}>)")
    [file] = (await rig.call("members.library", {"member_id": 0}))["files"]
    viewer = DesktopViewer(SimpleNamespace(), member_exists=lambda member: member == 0)
    viewer.library_path = rig.service.library_path
    request = {"member_id": 0, "library_id": file["id"]}
    assert await viewer.file_view(request) == {"kind": "pdf", "name": "notes.pdf", "size": 6, "external": True}
    assert (await viewer.file_path(request))["path"] == str(document)
    for params in ({**request, "member_id": 1}, {**request, "library_id": str(document)}, {**request, "path": str(document)}):
        with pytest.raises(RpcError):
            await viewer.file_view(params)
    document.unlink()
    with pytest.raises(RpcError):
        await viewer.file_path(request)
