from unittest.mock import AsyncMock

from raphael_core.agent.cli.drivers import Event
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.history import AgentHistory
from raphael_core.messaging.words import plain_replies
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import VmTools
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.worker.computer_verification import NOTE
from raphael_core.worker.loop import ToolOutcome
from computer.test_vm import Bridge, Runtime, container
from .conftest import call, report, turn, until
from .test_room_cli import Brains

ANSWER = "The team folder holds both files. I could not check the cut on screen."


async def test_a_background_cli_task_finishes_with_the_members_answer_after_two_screen_check_notes(make_rig, monkeypatch, tmp_path):
    rig = make_rig()
    rig.service.use_cli(Brains(tmp_path))
    history, task, linked = linked_task(rig, "cli:codex:test")
    runs = []

    async def computer(identifier, name, arguments):
        return ToolOutcome(True, content="ok")

    async def run(driver, **kwargs):
        loop = rig.service._cli_loops[task]
        loop.execute = computer
        runs.append(kwargs)
        yield Event("session", "native-1")
        if len(runs) == 1:
            await loop._tool("nav", "computer__browser_navigate", {"url": "file:///home/team/sheet.html"})
            await loop._tool("click", "computer__browser_click", {"index": 1})
            yield Event("final", "The cut is ready.")
        elif len(runs) == 2:
            await loop._tool("check", "computer__vm_exec", {"command": "ls /home/team"})
            yield Event("final", "The team folder holds both files.")
        else:
            await loop._tool("last", "send_message", {"message": ANSWER})
            yield Event("final", "Private.")

    monkeypatch.setattr("raphael_core.agent.cli.loop.Driver.run", run)
    await until(lambda: rig.task(task).state not in ("queued", "running"))
    assert len(runs) == 3
    assert all(run["session"] == "native-1" and run["user"].startswith(NOTE) for run in runs[1:])
    assert rig.task(task).state == "done" and rig.task(task).report_text == ANSWER
    assert_kept(history, linked)


def linked_task(rig, model):
    history = AgentHistory(rig.conn)
    linked = history.add(session_id="work", question="Make the cut", route="answer", prefix="", text="", status="running")
    task = rig.service.submit(session_id="work", text="Make the cut", language="en", model=model)
    rig.service.attach_turn(task, linked)
    return history, task, linked


def assert_kept(history, linked):
    said = plain_replies([item["text"] for item in history.messages([linked])[linked] if item["kind"] == "reply"])
    assert said.count(ANSWER) == 1 and said[-1] == ANSWER
    assert history.get(linked).status == "done" and history.get(linked).text == ANSWER


async def test_a_background_api_task_finishes_with_the_members_answer_after_two_screen_check_notes(make_rig, tmp_path):
    rig = make_rig()
    runtime = Runtime()
    vm = LocalVm(tmp_path, runner=runtime)

    async def start(target):
        runtime.raw = container(vm, target, runtime)
    vm.start = AsyncMock(side_effect=start)
    hub = VmTools(rig.plugins.hub, vm, attachments=AttachmentStore(tmp_path), conn=rig.conn, bridge=Bridge)
    rig.gate = rig.service._gate = ToolGate(hub, conn=rig.conn)
    rig.client.replies = [turn("Look.", [call("use_tool", {"name": "computer__get_desktop_state", "arguments": {}})]), turn("Click.", [call("use_tool", {"name": "computer__click", "arguments": {}})]),
                          report("The cut is ready.", prefix=""), report("The team folder holds both files.", prefix=""),
                          report(ANSWER, prefix="")]
    history, task, linked = linked_task(rig, "fake/model")
    await until(lambda: rig.task(task).state not in ("queued", "running"))
    assert rig.task(task).state == "done" and rig.task(task).report_text == ANSWER
    assert sum(message.get("content") == NOTE for message in rig.client.chat_calls[-1]["messages"]) == 2
    assert_kept(history, linked)
