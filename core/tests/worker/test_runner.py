import asyncio
import json
import os

import pytest

from raphael_core.protocol import BUSY, INVALID_PARAMS, WORKER_STOPPED, RpcError
from raphael_core.worker.runner import Worker

from .test_channel import Wire

TOOLS = [
    {
        "type": "function",
        "function": {"name": "Notes__look", "description": "Look.", "parameters": {"type": "object"}},
    }
]


@pytest.fixture
async def core():
    wire = Wire()
    Worker(wire.b)
    wire.chats = []
    wire.tools = []
    wire.chat_requests = []
    wire.tool_requests = []
    wire.answered, wire.cut_off = [], []

    async def answered(params):
        wire.answered.append(params["text"])
        wire.cut_off.append(params.get("incomplete", False))
        return {}

    async def chat(params):
        wire.chat_requests.append(params)
        answer = wire.chats.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        if callable(answer):
            answer = await answer()
        return answer

    async def tool(params):
        wire.tool_requests.append(params)
        answer = wire.tools.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        if callable(answer):
            answer = await answer()
        return answer

    wire.a.register("host.chat", chat)
    wire.a.register("host.tool", tool)
    wire.a.register("host.answered", answered)
    yield wire
    await wire.end()


def spec(**overrides):
    return {"task_id": 7, "system": "SYSTEM", "user": "USER", "tools": TOOLS, **overrides}


def final(text="Done."):
    return {"content": json.dumps({"prefix": "告", "text": text, "detail": ""}), "calls": []}


def calling(name="Notes__look", arguments=None, id="c1"):
    arguments = {"topic": "tea"} if arguments is None else arguments
    return {
        "content": "",
        "calls": [{"id": id, "name": name, "arguments": arguments, "raw": json.dumps(arguments)}],
    }


async def test_the_worker_says_hello_with_the_protocol_version_and_its_process_id(core):
    hello = await core.a.request("worker.hello", {})
    assert hello == {"protocol": 1, "pid": os.getpid()}


async def test_host_can_replace_the_worker_catalog_after_discovery(core):
    replacement = [{"type": "function", "function": {"name": "computer__click", "parameters": {"type": "object"}}}]
    core.chats = [calling(), final()]
    core.tools = [{"ok": True, "content": "Discovered controls.", "tools": replacement, "replace_tools": True}]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done"
    assert core.chat_requests[1]["tools"] == replacement


async def test_a_task_is_carried_out_by_asking_the_core_for_every_model_reply_and_tool_result(core):
    core.chats = [calling(), final("Tea is green.")]
    core.tools = [{"ok": True, "kind": None, "content": "green", "truncated": False}]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done" and result["kind"] is None
    assert json.loads(result["final"])["text"] == "Tea is green."
    assert (result["model_calls"], result["tool_calls"]) == (2, 1)
    assert [r["task_id"] for r in core.chat_requests + core.tool_requests] == [7, 7, 7]
    first = core.chat_requests[0]
    assert [m["role"] for m in first["messages"]] == ["system", "user"]
    assert first["tools"] == TOOLS
    assert core.tool_requests[0] == {
        "task_id": 7,
        "call_id": "c1",
        "name": "Notes__look",
        "arguments": {"topic": "tea"},
    }
    sent_back = core.chat_requests[1]["messages"][-1]
    assert sent_back["role"] == "tool" and "green" in sent_back["content"]


@pytest.mark.parametrize("field,continuation", [
    ("responses_output", [{"type": "reasoning", "id": "rs", "encrypted_content": "opaque-reasoning"}]),
    ("reasoning_output", {"route": "https://models.test/v1 thinker", "reasoning_content": "opaque-reasoning"}),
])
async def test_responses_continuation_survives_the_worker_ipc_boundary(core, field, continuation):
    core.chats = [{**calling(), field: continuation}, final()]
    core.tools = [{"ok": True, "content": "green"}]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done"
    assistant = next(message for message in core.chat_requests[1]["messages"] if message["role"] == "assistant")
    assert assistant[field] == continuation
    assert "opaque-reasoning" not in result["final"]


async def test_a_background_task_that_repeats_the_same_call_for_ever_still_ends(core):
    core.chats = [calling() for _ in range(10)]
    core.tools = [{"ok": True, "kind": None, "content": "green", "truncated": False} for _ in range(10)]
    result = await core.a.request("task.run", spec())
    assert (result["status"], result["kind"], result["detail"]) == ("stopped", "failed", "tool_loop")
    assert result["tool_calls"] == 5 and len(core.tool_requests) == 5


async def test_a_reply_the_core_says_was_cut_off_is_asked_for_again_with_more_room(core):
    cut = {"content": "", "calls": [{"id": "c1", "name": "Notes__look", "arguments": None, "raw": '{"top'}],
           "finish_reason": "length"}
    core.chats = [cut, calling(), final()]
    core.tools = [{"ok": True, "content": "green"}]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done" and len(core.tool_requests) == 1
    assert ["room" in request for request in core.chat_requests] == [False, True, False]
    assert core.chat_requests[1]["room"] == 2


async def test_a_reply_the_core_says_was_paused_is_sent_again_as_it_stands(core):
    blocks = [{"type": "server_tool_use", "id": "srvtoolu_1", "name": "web_search", "input": {"query": "tea"}}]
    core.chats = [{"content": "", "calls": [], "finish_reason": "pause", "anthropic_output": blocks}, final("Green tea.")]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done" and json.loads(result["final"])["text"] == "Green tea."
    assert core.chat_requests[1]["messages"][-1] == {"role": "assistant", "content": None, "anthropic_output": blocks}


async def test_the_window_and_the_real_usage_shrink_the_conversation_across_the_worker_boundary(core):
    summaries = []

    async def summarize(params):
        summaries.append(params)
        return {"text": "## Goal\nGo on.\n## Completed actions\n1. READ tea — green"}

    core.a.register("host.summarize", summarize)
    answer = {"ok": True, "content": "tea " * 3000}
    core.tools = [dict(answer) for _ in range(12)]
    core.chats = [{**calling(id=f"c{n}", arguments={"topic": f"t{n}"}), "prompt_tokens": min(13_500, 2000 + n * 3000)}
                  for n in range(12)] + [final()]
    result = await core.a.request("task.run", spec(context_window=20_000))
    assert result["status"] == "done"
    assert summaries and summaries[0]["task_id"] == 7 and summaries[0]["max_tokens"] >= 2000
    last = core.chat_requests[-1]["messages"]
    assert last[1]["role"] == "user" and last[1]["content"].startswith("USER") and "READ tea" in last[1]["content"]


async def test_the_worker_passes_the_remaining_reply_budget_to_the_host(core):
    core.tools = [{"ok": True, "content": "A short receipt."}]
    core.chats = [{**calling(), "prompt_tokens": 19_000}, final()]

    result = await core.a.request("task.run", spec(context_window=20_000))

    assert result["status"] == "done"
    assert 0 < core.chat_requests[1]["max_tokens"] < 1_000


async def test_measured_room_reaches_the_host_when_only_the_reasoning_would_exceed_it(core):
    core.tools = [{"ok": True, "content": "A short receipt."}]
    core.chats = [{**calling(), "prompt_tokens": 22_000}, final()]
    result = await core.a.request("task.run", spec(context_window=32_000))
    assert result["status"] == "done"
    assert 8192 < core.chat_requests[1]["max_tokens"] < 10_240


async def test_an_overflow_told_by_the_core_is_shrunk_and_sent_again(core):
    core.tools = [{"ok": True, "content": "tea " * 3000}]
    core.chats = [calling(), RpcError(WORKER_STOPPED, "no", {"stop": "failed", "detail": "context_overflow", "window": 2000}), final()]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "done" and len(core.chat_requests) == 3
    assert len(json.dumps(core.chat_requests[2]["messages"])) < len(json.dumps(core.chat_requests[1]["messages"]))


async def test_a_refusal_of_the_core_ends_the_task_with_what_it_said(core):
    core.chats = [RpcError(WORKER_STOPPED, "no", {"stop": "limit_cost"})]
    result = await core.a.request("task.run", spec())
    assert (result["status"], result["kind"]) == ("stopped", "limit_cost")
    core.chats = [RpcError(WORKER_STOPPED, "no", {"stop": "failed", "detail": "offline"})]
    result = await core.a.request("task.run", spec())
    assert (result["kind"], result["detail"]) == ("failed", "offline")


async def test_a_refusal_of_a_tool_call_ends_the_task_too(core):
    core.chats = [calling()]
    core.tools = [RpcError(WORKER_STOPPED, "no", {"stop": "cancelled"})]
    result = await core.a.request("task.run", spec())
    assert result["status"] == "cancelled"


async def test_an_error_of_the_core_that_is_not_a_refusal_fails_the_run_instead_of_hanging(core):
    core.chats = [RpcError(-32603, "the core broke")]
    with pytest.raises(RpcError):
        await asyncio.wait_for(core.a.request("task.run", spec()), 2)
    core.chats = [final()]
    assert (await core.a.request("task.run", spec()))["status"] == "done"


@pytest.mark.parametrize(
    "bad",
    [
        {"task_id": "7"},
        {"task_id": True},
        {"system": 1},
        {"user": None},
        {"tools": "none"},
        {"tools": [{"type": "function"}]},
        {"tools": [1]},
    ],
)
async def test_a_task_that_is_not_well_formed_is_refused(core, bad):
    with pytest.raises(RpcError) as error:
        await core.a.request("task.run", spec(**bad))
    assert error.value.code == INVALID_PARAMS


async def test_tasks_run_side_by_side_and_a_task_runs_once(core):
    started = []
    release = asyncio.Event()

    async def hold():
        started.append(1)
        await release.wait()
        return final()

    core.chats = [hold, hold]
    one = asyncio.ensure_future(core.a.request("task.run", spec()))
    two = asyncio.ensure_future(core.a.request("task.run", spec(task_id=8)))
    await asyncio.wait_for(_both(started), 2)
    with pytest.raises(RpcError) as error:
        await core.a.request("task.run", spec(task_id=8))
    assert error.value.code == BUSY
    release.set()
    assert [(await one)["status"], (await two)["status"]] == ["done", "done"]


async def _both(started):
    while len(started) < 2:
        await asyncio.sleep(0.01)


async def test_cancelling_one_of_two_tasks_leaves_the_other_running(core):
    started = []
    release = asyncio.Event()

    async def hold():
        started.append(1)
        await asyncio.sleep(30)

    async def finish():
        started.append(1)
        await release.wait()
        return final()

    core.chats = [hold, finish]
    one = asyncio.ensure_future(core.a.request("task.run", spec()))
    while not started:
        await asyncio.sleep(0.01)
    two = asyncio.ensure_future(core.a.request("task.run", spec(task_id=8)))
    await asyncio.wait_for(_both(started), 2)
    core.a.notify("task.cancel", {"task_id": 7})
    assert (await asyncio.wait_for(one, 2))["status"] == "cancelled"
    assert not two.done()
    release.set()
    assert (await two)["status"] == "done"


async def test_cancel_stops_the_task_that_runs_and_only_that_one(core):
    started = asyncio.Event()

    async def hold():
        started.set()
        await asyncio.sleep(30)

    core.chats = [hold]
    running = asyncio.ensure_future(core.a.request("task.run", spec()))
    await asyncio.wait_for(started.wait(), 2)
    core.a.notify("task.cancel", {"task_id": 999})
    await asyncio.sleep(0.05)
    assert not running.done()
    core.a.notify("task.cancel", {"task_id": 7})
    result = await asyncio.wait_for(running, 2)
    assert result["status"] == "cancelled"


async def test_a_cancel_with_no_task_running_does_nothing_and_does_not_stop_the_next(core):
    core.a.notify("task.cancel", {"task_id": 7})
    await asyncio.sleep(0.02)
    core.chats = [final()]
    assert (await core.a.request("task.run", spec()))["status"] == "done"


async def test_the_limits_of_the_core_are_the_limits_of_the_loop(core):
    core.chats = [calling(arguments={"topic": str(n)}, id=f"c{n}") for n in range(5)]
    core.tools = [{"ok": True, "content": "r"}] * 5
    result = await core.a.request("task.run", spec(limits={"model_calls": 2, "tool_calls": 9}))
    assert (result["status"], result["kind"]) == ("stopped", "limit_model")


@pytest.mark.parametrize("limits", ["fast", None, {"model_calls": -1, "seconds": "x"}, {"tool_calls": True}])
async def test_limits_that_make_no_sense_are_the_defaults(core, limits):
    core.chats = [final()]
    result = await core.a.request("task.run", spec(limits=limits))
    assert result["status"] == "done"
