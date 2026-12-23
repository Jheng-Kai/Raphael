import asyncio

import pytest

from members.test_cli_brains import fake_brain
from raphael_core.brain.settings import SettingsStore

from .conftest import calculator, windows
from .test_operate import operating, shell, windows_phrases  # noqa: F401

STEPS = [("computer_apps", {}), ("computer_look", {"window": 7}),
         ("computer_act", {"window": 7, "element": 3, "action": "click", "final": False})]
DRIVES = '''import json, sys, time, urllib.request
from pathlib import Path
server = json.loads(Path(sys.argv[sys.argv.index("--mcp-config") + 1]).read_text())["mcpServers"]["raphael"]
json.loads(sys.stdin.readline())
for number, (name, arguments) in enumerate(STEPS, 1):
    packet = {"jsonrpc": "2.0", "id": number, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
    request = urllib.request.Request(server["url"], data=json.dumps(packet).encode(),
                                     headers={**server["headers"], "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=15) as answer:
        answer.read()
Path(THINKS).write_text("thinking")
while not Path(GO).exists():
    time.sleep(0.01)
print(json.dumps({"type": "result", "subtype": "success", "result": "I pressed seven."}), flush=True)
'''
ANSWERS = '''import json, sys
json.loads(sys.stdin.readline())
print(json.dumps({"type": "result", "subtype": "success", "result": "It is Tuesday."}), flush=True)
'''


@pytest.fixture
def brain(operating, shell, conn, tmp_path):  # noqa: F811
    SettingsStore(conn).set("quick_model", "cli:claude")
    operating.service._settings.set("action_mode", "direct")
    shell.handlers["apps"] = windows(always=True)
    shell.bridge.register(operating.rpc)
    fake_brain(operating, tmp_path, DRIVES.replace("STEPS", repr(STEPS)).replace("THINKS", repr(str(tmp_path / "thinks")))
               .replace("GO", repr(str(tmp_path / "go"))))
    return tmp_path


async def ask(operating, session, text):  # noqa: F811
    return await operating.call("agent.ask", {
        "session_id": session, "text": text, "ui_language": "en", "target_app": "", "destination": "quick"})


@pytest.mark.parametrize("touched", [True, False], ids=["touched", "left alone"])
async def test_a_run_stopped_between_two_steps_ends_its_question_and_the_next_one_is_answered(
        operating, shell, brain, touched):  # noqa: F811
    first = asyncio.create_task(ask(operating, "s1", "Press seven in Calculator"))
    async with asyncio.timeout(20):
        while not (brain / "thinks").exists():
            await asyncio.sleep(0.01)
        assert shell.ops() == ["apps", "look", "act", "look"] and not first.done()
        if touched:
            await operating.call("computer.interrupt", {})
        else:
            (brain / "go").touch()
        ended = await first
        assert ended["text"] == ("Stopped." if touched else "I pressed seven.") == (await operating.turns())[0]["text"]
        (brain / "fake.py").write_text(ANSWERS)
        assert (await ask(operating, "s2", "What day is it?"))["text"] == "It is Tuesday."


async def test_a_run_stopped_during_a_step_ends_its_question(operating, shell, brain):  # noqa: F811
    looking = asyncio.Event()

    def look(args):
        if looking.is_set():
            return calculator()
        looking.set()
        return "stopped"

    shell.handlers["look"] = look
    (brain / "go").touch()
    first = asyncio.create_task(ask(operating, "s1", "Press seven in Calculator"))
    async with asyncio.timeout(20):
        await looking.wait()
        await operating.call("computer.interrupt", {})
        await first
    assert "act" not in shell.ops()
