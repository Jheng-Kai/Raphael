import asyncio

from cli_signin_kit import command

from raphael_core.agent.cli import loop as cli_loop
from raphael_core.agent.cli.drivers import Event
from .conftest import until
from .test_alarm import pair  # noqa: F401
from .test_room_cli import scripted_cli


class HeldRetry:
    def __init__(self):
        self.entered, self.released = asyncio.Event(), asyncio.Event()

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def sleep(self, seconds):
        if seconds < 20:
            return await asyncio.sleep(seconds)
        self.entered.set()
        await self.released.wait()


async def ask_alice(pair, monkeypatch):
    rig, agent, members, rooms = pair
    rooms.register(rig.rpc)
    brains = agent.service._cli_brains
    brains.home.mkdir(parents=True, exist_ok=True)
    brains.commands, brains.environ = {"claude": command(brains.home, "claude")}, {}
    signed_in = brains.home / ".claude" / ".credentials.json"
    signed_in.parent.mkdir(parents=True, exist_ok=True)
    signed_in.write_text("{}")
    rig.service.use_cli(brains, agent.service.quotas.record)
    launches = scripted_cli(monkeypatch, [Event("error", "rate_limited")], [Event("final", "The plan is ready.")],
                            waits=cli_loop.ROOM_RATE_LIMIT_WAITS_S)
    held = HeldRetry()
    monkeypatch.setattr(cli_loop, "asyncio", held)
    alice = members.store.create_member(name="Alice", role="Engineer", model="cli:claude")
    room = (await rig.rpc.call("rooms.create", {"name": "Plans", "member_ids": [0, alice.id]}))["room"]

    async def ask():
        await rig.rpc.call("rooms.send", {"room_id": room["id"], "text": "@Alice write the plan", "request_id": "plan", "ui_language": "en"})

    async def disconnect():
        assert await agent.call("brains.cli_disconnect", {"id": "claude"}) == {"disconnected": True}
        assert not brains.available("claude") and signed_in.exists()

    return rig, launches, held, ask, disconnect


async def retried(pair, monkeypatch, disconnected):
    rig, launches, held, ask, disconnect = await ask_alice(pair, monkeypatch)
    await ask()
    await asyncio.wait_for(held.entered.wait(), 5)
    assert len(launches) == 1
    [(task, (carrying, _))] = rig.service._active.items()
    if disconnected:
        await disconnect()
    held.released.set()
    await asyncio.wait({carrying}, timeout=5)
    assert carrying.done() and "write the plan" in launches[-1]["user"]
    return len(launches), rig.task(task).state


async def test_disconnecting_a_cli_ends_a_room_reply_that_waits_to_retry(pair, monkeypatch):
    launches, state = await retried(pair, monkeypatch, True)
    assert launches == 1 and state in ("failed", "cancelled")


async def test_a_connected_cli_answers_the_room_after_the_wait(pair, monkeypatch):
    assert await retried(pair, monkeypatch, False) == (2, "done")


async def test_a_room_reply_asked_for_after_the_disconnect_starts_nothing(pair, monkeypatch):
    rig, launches, _, ask, disconnect = await ask_alice(pair, monkeypatch)
    await disconnect()
    await ask()
    await until(lambda: rig.conn.execute("SELECT 1 FROM worker_tasks WHERE state='failed'").fetchone())
    assert not launches
