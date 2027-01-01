import asyncio

import pytest

from raphael_core.computer.vm import Result

from .test_vm import desktop


async def monitor(desktop, monkeypatch, hang):
    vm, target, runtime = desktop
    original, failed = vm.run, []

    async def run(args, **kwargs):
        if hang and args[0] == ("info" if hang == "engine" else "ps") and not failed:
            failed.append(True)
            if hang == "error":
                return Result(1)
            raise TimeoutError
        return await original(args, **kwargs)

    vm.run = run
    slept = asyncio.sleep
    now = [0]
    vm.clock = lambda: now[0]

    async def fast(seconds):
        now[0] += 901
        await slept(0)

    monkeypatch.setattr("raphael_core.computer.vm.asyncio.sleep", fast)
    vm.start_monitor()
    try:
        for _ in range(100):
            await slept(0)
            if vm.task.done() or not runtime.raw["State"]["Running"]:
                break
        return not vm.task.done() and not runtime.raw["State"]["Running"]
    finally:
        await vm.aclose(stop=False)


@pytest.mark.parametrize("failure", ["error", "timeout", "engine"])
async def test_one_slow_answer_from_docker_does_not_end_the_watch(desktop, monkeypatch, failure):
    assert await monitor(desktop, monkeypatch, failure)


async def test_the_watch_goes_on(desktop, monkeypatch):
    assert await monitor(desktop, monkeypatch, False)


async def test_a_failed_sweep_does_not_cancel_the_next_one(desktop, monkeypatch):
    vm, _, _ = desktop
    sweep = vm.sweep
    attempts = []

    async def fail_once():
        attempts.append(True)
        if len(attempts) == 1:
            raise OSError
        await sweep()

    monkeypatch.setattr(vm, "sweep", fail_once)
    assert await monitor(desktop, monkeypatch, False)
    assert len(attempts) >= 2
