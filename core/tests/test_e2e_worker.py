import ctypes
import json
import os
import re
import signal
import sys
import time
from pathlib import Path

import pytest
from test_e2e import Core

FAKE_SERVER = Path(__file__).parent / "integrations" / "fake_server.py"
PID = re.compile(rb"The worker is running \(pid (\d+)\)")


@pytest.fixture
def spawn(tmp_path):
    started: list[Core] = []

    def make(**env):
        core = Core(tmp_path, **env)
        started.append(core)
        result(core, "settings.set", {"key": "agent_model", "value": "openai/gpt-6-luna"})
        return core

    yield make
    for core in started:
        core.dispose()


def result(core, method, params=None, **kwargs):
    reply = core.call(method, params, **kwargs)
    assert "error" not in reply, (method, reply, core.log())
    return reply["result"]


def connect_the_fake_server(core, **tiers):
    added = result(
        core,
        "integrations.add",
        {"name": "Notes", "transport": "stdio", "command": sys.executable, "args": [str(FAKE_SERVER)]},
    )["server"]
    result(core, "integrations.set_enabled", {"id": added["id"], "enabled": True})
    refreshed = result(core, "integrations.refresh", {"id": added["id"]}, timeout=60)
    assert refreshed["server"]["status"] == "ready", refreshed
    for tool in refreshed["tools"]:
        on = tiers.get(tool["name"]) is not None
        result(core, "integrations.set_tool_enabled", {"id": added["id"], "tool": tool["name"], "enabled": on})
    return added["id"]


def ask(core, text, language="en"):
    return result(
        core,
        "agent.ask",
        {"session_id": "e2e", "text": text, "ui_language": language, "target_app": None, "source": "voice"},
    )


def start_work(core, text):
    routine = result(core, "routines.create", {"member_id": 0, "title": "Research", "prompt": text,
                                             "schedule": {"kind": "daily", "time": "09:00"}, "enabled": False})["routine"]
    run = result(core, "routines.run", {"id": routine["id"]})
    assert run["turn_id"]


def wait_for(core, predicate, timeout=60.0):
    deadline = time.monotonic() + timeout
    while not predicate():
        assert time.monotonic() < deadline, f"timed out\n{core.log()}"
        core.call("core.hello")
        time.sleep(0.1)


def completed(core):
    return [n["params"] for n in core.notifications if n["method"] == "worker.changed"
            and n["params"]["state"] in ("done", "interrupted", "error")]


def latest(core):
    [conversation] = result(core, "conversations.list")["conversations"]
    return result(core, "agent.history.list", {"conversation_id": conversation["id"]})["turns"][0]


def tool_call_under_way(core):
    return any(
        n["params"]["state"] == "running" and n["params"]["tool_calls"] >= 2
        for n in core.notifications
        if n["method"] == "worker.changed"
    )


def stopped(core):
    return any(n["params"]["state"] == "cancelled" and not n["params"]["running"]
               for n in core.notifications if n["method"] == "worker.changed")


def worker_pids(core):
    return [int(pid) for pid in PID.findall(bytes(core.stderr))]


def is_alive(pid):
    if os.name != "nt":
        try:
            if os.waitpid(pid, os.WNOHANG)[0] == pid:
                return False
        except ChildProcessError:
            pass
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.OpenProcess(0x00100000, False, pid)
    if not handle:
        if ctypes.get_last_error() == 87:
            return False
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        result = kernel.WaitForSingleObject(handle, 0)
        if result not in (0, 258):
            raise ctypes.WinError(ctypes.get_last_error())
        return result == 258
    finally:
        kernel.CloseHandle(handle)


def wait_gone(pid, timeout=20.0):
    deadline = time.monotonic() + timeout
    while is_alive(pid):
        if time.monotonic() > deadline:
            return False
        time.sleep(0.2)
    return True


def test_a_routine_is_carried_out_by_the_worker_and_reported(spawn):
    core = spawn()
    server = connect_the_fake_server(core, look="T0")
    start_work(core, "look a couple of things up for me")
    wait_for(core, lambda: completed(core))
    [report] = completed(core)
    assert report["state"] == "done", core.log()
    turn = latest(core)
    assert (turn["route"], turn["prefix"], turn["text"]) == ("routine", "告", "The scripted task saw 2 results.")
    assert [(s["kind"], s["tool"], s["server"], s["outcome"]) for s in turn["steps"]] == [
        ("model", None, None, "ok"),
        ("tool", "find_tools", "Raphael", "ok"),
        ("model", None, None, "ok"),
        ("tool", "look", "Notes", "ok"),
        ("model", None, None, "ok"),
        ("tool", "look", "Notes", "ok"),
        ("model", None, None, "ok"),
        ("model", None, None, "ok"),
    ]
    task = turn["task"]
    assert (task["id"], task["cost_usd"], task["tool_calls"]) == (report["task_id"], 0, 3)
    audit = result(core, "integrations.audit", {})["entries"]
    assert [(e["tool"], e["tier"], e["approver"], e["outcome"], e["task_id"]) for e in audit] == [
        ("look", None, "auto", "ok", report["task_id"]),
        ("look", None, "auto", "ok", report["task_id"]),
    ]
    assert "alpha" not in json.dumps(audit) and "found" not in json.dumps(turn["steps"])
    assert result(core, "status.get")["spend"]["month_usd"] == 0
    changes = [n["params"] for n in core.notifications if n["method"] == "worker.changed"]
    assert [c["running"] for c in changes][0] is False and any(c["running"] for c in changes)
    assert changes[-1]["running"] is False and changes[-1]["state"] == "done"

    wait_for(core, lambda: worker_pids(core))
    [pid] = worker_pids(core)
    assert pid != core.proc.pid and is_alive(pid)
    assert server
    assert core.close(timeout=30) == 0
    assert wait_gone(pid), "the worker outlived the core"
    assert b"Traceback" not in bytes(core.stderr), core.log()


def test_a_message_while_a_task_runs_joins_it_at_once(spawn):
    core = spawn()
    connect_the_fake_server(core, slow="T0")
    start_work(core, "this one is slow")
    wait_for(core, lambda: tool_call_under_way(core))
    started = time.monotonic()
    answer = ask(core, "hello there")
    assert answer["steered"] is True
    assert time.monotonic() - started < 10
    result(core, "worker.cancel", {})
    wait_for(core, lambda: stopped(core))
    assert not completed(core)
    assert core.close(timeout=30) == 0


def test_a_task_the_user_stops_ends_quietly_and_the_worker_stays_for_the_next(spawn):
    core = spawn()
    connect_the_fake_server(core, look="T0", slow="T0")
    start_work(core, "this one is slow")
    wait_for(core, lambda: tool_call_under_way(core))
    assert result(core, "worker.cancel", {}) == {"cancelled": True}
    wait_for(core, lambda: stopped(core))
    assert not completed(core)
    start_work(core, "now look something up")
    wait_for(core, lambda: len(completed(core)) == 1)
    assert completed(core)[0]["state"] == "done"
    assert core.close(timeout=30) == 0


def test_a_worker_that_is_killed_interrupts_its_task_and_the_core_goes_on(spawn):
    core = spawn()
    connect_the_fake_server(core, slow="T0")
    start_work(core, "this one is slow")
    wait_for(core, lambda: tool_call_under_way(core) and worker_pids(core))
    [pid] = worker_pids(core)
    os.kill(pid, signal.SIGTERM)
    wait_for(core, lambda: completed(core))
    [interrupted] = completed(core)
    assert interrupted["state"] == "interrupted"
    turn = latest(core)
    assert turn["prefix"] == "告"
    assert turn["text"].startswith("任務中斷。")
    time.sleep(1.0)
    assert len(completed(core)) == 1 and len(worker_pids(core)) == 1
    assert ask(core, "hello again")["text"] == "hello again"
    assert core.close(timeout=30) == 0


def test_a_worker_whose_core_dies_ends_by_itself(spawn):
    core = spawn()
    connect_the_fake_server(core, slow="T0")
    start_work(core, "this one is slow")
    wait_for(core, lambda: tool_call_under_way(core) and worker_pids(core))
    [pid] = worker_pids(core)
    core.kill()
    assert wait_gone(pid), "the worker outlived its core"


def test_the_worker_is_not_given_the_core_s_secrets(spawn):
    core = spawn(OPENROUTER_API_KEY="sk-or-v1-in-the-environment")
    start_work(core, "what time is it")
    wait_for(core, lambda: completed(core))
    assert completed(core)[0]["state"] == "done"
    assert b"sk-or-v1" not in bytes(core.stderr) and b"sk-or-v1" not in b"".join(core.raw_stdout)
    assert core.close(timeout=30) == 0
