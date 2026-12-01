"""Startup grace and phase telemetry never require a live model or owner database."""

import asyncio
import logging
import threading
import time

import pytest

from raphael_core import app as app_module
from raphael_core.app import App
from raphael_core.paths import db_path


@pytest.mark.parametrize('close_first', [False, True])
async def test_hello_keeps_ingress_immediate_and_defers_maintenance(tmp_path, monkeypatch, close_first):
    assert app_module.STARTUP_GRACE_S == 8
    app = App(data_dir=tmp_path, fake_llm=True)
    monkeypatch.setattr(app_module, 'STARTUP_GRACE_S', 0.03)
    started, ready = [], asyncio.Event()
    for component, method, label in (
        (app.messaging, 'start', 'messaging'), (app.agent, 'start', 'agent'), (app.members, 'start_ingress', 'webhooks'),
        (app.vm, 'start_monitor', 'vm'), (app.agent, 'prewarm', 'prewarm'),
        (app.memory, 'start', 'memory'), (app.members, 'start', 'members'), (app.rooms, 'start', 'rooms'),
        (app, '_check_database', 'database'),
    ):
        def start(label=label):
            started.append(label)
            if label == 'rooms':
                ready.set()
        monkeypatch.setattr(component, method, start)
    try:
        await app.call('core.hello')
        handle = app._startup_handle
        assert started == ['messaging', 'agent', 'webhooks']
        assert handle is not None
        await app.call('core.hello')
        assert app._startup_handle is handle
        assert started == ['messaging', 'agent', 'webhooks'] * 2
        if close_first:
            await app.aclose()
            assert handle.cancelled() and app._startup_handle is None
            await asyncio.sleep(0.06)
            app._start_deferred()  # A callback already taken from the timer queue must also be harmless.
            await app.call('core.hello')
            assert started == ['messaging', 'agent', 'webhooks'] * 2
        else:
            await asyncio.wait_for(ready.wait(), 2)
            assert started == ['messaging', 'agent', 'webhooks'] * 2 + ['vm', 'prewarm', 'memory', 'members', 'rooms',
                                                                        'database']
            await app.call('core.hello')
            assert app._startup_handle is None
            assert started.count('rooms') == 1
    finally:
        await app.aclose()


async def test_the_whole_database_is_checked_off_the_loop_and_stops_with_the_core(tmp_path, monkeypatch):
    app = App(data_dir=tmp_path, fake_llm=True)
    checked, began = [], threading.Event()

    def check(path, stopping):
        checked.append((path, threading.current_thread() is threading.main_thread(), stopping()))
        began.set()
        while not stopping():
            time.sleep(0.01)
        checked.append(stopping())

    monkeypatch.setattr(app_module, 'check_integrity_later', check)
    try:
        app._check_database()
        assert await asyncio.to_thread(began.wait, 2)
        assert checked == [(db_path(tmp_path), False, False)]
    finally:
        await app.aclose()
    assert checked[-1] is True
    assert not app.startup_running


async def test_existing_member_homes_are_brought_up_to_date_after_the_startup_grace(tmp_path):
    first = App(data_dir=tmp_path, fake_llm=True)
    await first.aclose()
    soul = first.members.capabilities.homes.home(0) / 'SOUL.md'
    made = soul.read_text(encoding='utf-8')
    soul.write_text('# Stale\n', encoding='utf-8')
    app = App(data_dir=tmp_path, fake_llm=True)
    try:
        assert soul.read_text(encoding='utf-8') == '# Stale\n'
        app.members.start()
        await asyncio.wait_for(app.members._homes_task, 5)
        assert soul.read_text(encoding='utf-8') == made
    finally:
        await app.aclose()


async def test_database_and_services_have_separate_startup_phases(tmp_path, caplog):
    with caplog.at_level(logging.INFO, logger=app_module.__name__):
        app = App(data_dir=tmp_path, fake_llm=True)
    try:
        phases = [record for record in caplog.records if record.msg.startswith('Startup phase=')]
        assert [record.msg.split()[1] for record in phases] == ['phase=database', 'phase=services']
        assert all(record.args[0] >= 0 for record in phases)
        assert str(tmp_path) not in '\n'.join(record.getMessage() for record in phases)
    finally:
        await app.aclose()


async def test_webhook_ingress_runs_without_scheduler_and_is_owned_by_shutdown(tmp_path, monkeypatch):
    app = App(data_dir=tmp_path, fake_llm=True)
    ready = asyncio.Event()
    async def sync():
        ready.set()
        await asyncio.Event().wait()
    monkeypatch.setattr(app.members.webhooks, 'sync', sync)
    try:
        await app.call('core.hello')
        ingress = app.members._ingress_start
        await asyncio.wait_for(ready.wait(), 2)
        await app.call('core.hello')
        assert ingress is app.members._ingress_start
        assert app.members._ticking is None and app.members._event_poll_task is None
        await app.aclose()
        assert ingress.cancelled()
        assert app.members._ingress_start is None and app._startup_handle is None
    finally:
        await app.aclose()
