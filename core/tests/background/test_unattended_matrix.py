import pytest

from raphael_core.agent.policy import Tier
from raphael_core.background.snapshot import SNAPSHOT_MAX_TIER, take_snapshot
from raphael_core.brain.settings import SettingsStore
from raphael_core.protocol import WORKER_STOPPED, RpcError
from raphael_core.worker.loop import WAITING

from .test_run import Rig

OUTCOMES = {
    ("direct", "T1"): ("made", "made"),
    ("direct", "T2"): ("paused", "refused"),
    ("direct", "T3"): ("refused", "refused"),
    ("ask", "T1"): ("paused", "refused"),
    ("ask", "T2"): ("paused", "refused"),
    ("ask", "T3"): ("refused", "refused"),
    ("plan", "T1"): ("paused", "refused"),
    ("plan", "T2"): ("paused", "refused"),
    ("plan", "T3"): ("refused", "refused"),
    ("bypass", "T1"): ("made", "made"),
    ("bypass", "T2"): ("made", "made"),
    ("bypass", "T3"): ("made", "made"),
}


@pytest.mark.parametrize("can_wait", [True, False], ids=["owner_awaited", "nobody_to_ask"])
@pytest.mark.parametrize("tier", ["T1", "T2", "T3"])
@pytest.mark.parametrize("mode", ["ask", "plan", "direct", "bypass"])
async def test_unattended_scope_policy_has_one_outcome(conn, plugins, calls, mode, tier, can_wait):
    SettingsStore(conn).set("action_mode", mode)
    await plugins.connect(note=tier)
    rig = Rig(conn, plugins, can_wait=can_wait)
    rig.run.snapshot = take_snapshot(plugins.hub, max_tier=Tier.T3 if rig.gate.full_permission else SNAPSHOT_MAX_TIER)
    reply = None
    try:
        reply = await rig.tool("Notes__note", {"text": "sample"}, "c1")
    except RpcError as error:
        assert error.code == WORKER_STOPPED and error.data["stop"] == WAITING
    finally:
        await rig.meteo.http.aclose()
    made = calls == ["note"]
    paused = rig.run.waiting is not None
    refused = reply is not None and not reply["ok"]
    assert [made, paused, refused].count(True) == 1 and not (paused and calls)
    outcome = "made" if made else "paused" if paused else "refused"
    assert outcome == OUTCOMES[mode, tier][0 if can_wait else 1]
