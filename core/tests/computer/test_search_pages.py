import asyncio

import pytest

from raphael_core.computer import file_tools
from raphael_core.computer.vm import Docker, GUEST

from .test_computer_keys import Process
from .test_file_search import answer
from .test_file_tools import computer, use


def stream(computer, monkeypatch, text, chunk=65536):
    hub, runtime = computer
    data = text.encode()
    chunks = [data[at:at + chunk] for at in range(0, len(data), chunk)]

    async def spawn(*args, **kwargs):
        assert args[1] == "exec" and "-d" not in args and "-t" not in args
        return Process(chunks)

    async def run(args, **kwargs):
        if args[0] == "exec" and file_tools.SEARCH in args:
            return await Docker()(args, **kwargs)
        return await runtime(args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr("raphael_core.computer.vm.docker_cli", lambda: "docker")
    monkeypatch.setattr(hub.vm, "run", run)
    return hub


async def pages(computer, monkeypatch, rows):
    lines = [f"./log.txt\x00{number}:" + f"row {number} ".ljust(1000, "x") for number in range(1, rows + 1)]
    whole = answer(*lines, separator="\n").stdout
    hub = stream(computer, monkeypatch, whole)
    seen, offset = [], 0
    for _ in range(60):
        result = await use(hub, "grep", pattern="row", output_mode="content", path="log.txt", offset=offset)
        assert result.ok
        found = [int(part.split("row ")[1].split()[0]) for part in result.text.splitlines() if "row " in part and part.split("row ")[1].split()[0].isdigit()]
        seen.extend(found)
        if "Call again with offset" not in result.text:
            break
        offset = int(result.text.rsplit("offset ", 1)[1].split()[0])
        if not found:
            return seen, "promised a page that is empty"
    return seen, ""


async def test_every_match_of_a_big_search_can_be_reached(computer, monkeypatch):
    seen, trouble = await pages(computer, monkeypatch, 3000)
    assert not trouble and seen == list(range(1, 3001)), (trouble, len(seen))


async def test_every_match_of_a_small_search_is_reached(computer, monkeypatch):
    seen, trouble = await pages(computer, monkeypatch, 600)
    assert not trouble and seen == list(range(1, 601))


@pytest.mark.parametrize("mode", ["count", "files_with_matches", "content"])
async def test_an_unlimited_page_stops_at_a_complete_row_and_keeps_totals(computer, monkeypatch, mode):
    monkeypatch.setattr(file_tools, "SEARCH_CHARS", 90)
    names = [f"./résult-{i}.txt" for i in range(12)]
    files = mode == "files_with_matches"
    rows = names if files else [name + ("\0" + str(i + 1) if mode == "count" else "\0" + "1:hit") for i, name in enumerate(names)]
    hub = stream(computer, monkeypatch, answer(*rows, separator="\0" if files else "\n").stdout, chunk=3)
    seen, offset = [], 0
    for _ in range(12):
        reply = await use(hub, "grep", pattern="hit", output_mode=mode, offset=offset, head_limit=0)
        assert reply.ok
        if mode == "count":
            assert "78 total occurrences across 12 files" in reply.text
        if files:
            assert "Found 12 files" in reply.text
        seen.extend(line.split(":")[0] for line in reply.text.splitlines() if line.startswith(GUEST))
        if "Call again with offset" not in reply.text:
            break
        offset = int(reply.text.rsplit("offset ", 1)[1].split()[0])
        assert offset == len(seen)
    assert seen == [GUEST + name[1:] for name in names]
