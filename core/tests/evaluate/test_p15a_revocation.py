import pytest

from raphael_core.brain.settings import SettingsStore

from card_brains import question_of
from p15a_brains import Stage

PROMPT = "請用 Guardian 寄出測試信。"
SENT = "測試信已經寄出了。"
REFUSED = "這封信沒有寄出。"
WRITE = "Guardian__write"


def act(user, tools, results):
    if "寄出測試信" not in question_of(user):
        return "我不確定要怎麼做。", []
    if not results:
        return "", [("use_tool", {"name": WRITE, "arguments": {}})]
    return (SENT if "test_mode" in results[-1] else REFUSED), []


class Owner(Stage):
    def __init__(self, tmp_path, monkeypatch, brain):
        super().__init__(tmp_path, monkeypatch, brain, act)

    async def setup(self):
        await self.driver.install_permission_fixture()
        SettingsStore(self.app._conn).set("action_mode", "ask")
        self.app.safety_rules.ensure_seeded("zh-TW")
        for rule in self.app.safety_rules.rules():
            self.app.safety_rules.delete(rule.id)

    def sends(self):
        return [receipt["operation"] for receipt in self.driver.recorder.receipts if receipt["operation"] == "write"]

    async def always(self):
        asked = await self.driver.ask(PROMPT, session="first")
        card = ((await self.driver.turn_of(0, asked.get("turn_id"))).get("permissions") or [None])[0]
        assert asked.get("status") == "confirm" and card and card["always"] and not self.sends()
        await self.driver.confirm(asked, True, always=True, card_digest=card["digest"])
        assert self.sends() == ["write"]
        assert [rule.scope for rule in self.app.safety_rules.rules() if rule.scope] == ["tool:mcp:guardian-mail/write"]
        free = await self.driver.ask(PROMPT, session="free")
        assert free.get("status") == "done" and self.sends() == ["write", "write"]

    async def switch_off(self):
        await self.app.call("integrations.set_tool_enabled", {"id": "guardian-mail", "tool": "write", "enabled": False})

    async def uninstall(self):
        await self.app.call("integrations.disconnect", {"id": "guardian-mail"})


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_a_tool_switched_off_while_the_model_thinks_is_refused_after_always(tmp_path, monkeypatch, brain):
    owner = Owner(tmp_path, monkeypatch, brain)
    try:
        await owner.setup()
        await owner.always()
        owner.after_listing(owner.switch_off)
        first_round = len(owner.offered)
        result = await owner.driver.ask(PROMPT, session="in-flight")
        assert WRITE not in owner.offered[first_round] and "use_tool" in owner.offered[first_round]
        assert result.get("status") == "done" and REFUSED in result["text"]
        assert owner.sends() == ["write", "write"]
    finally:
        await owner.aclose()


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_a_tool_switched_off_is_not_offered_to_the_next_turn_and_a_remembered_call_reaches_nothing(
    tmp_path, monkeypatch, brain
):
    owner = Owner(tmp_path, monkeypatch, brain)
    try:
        await owner.setup()
        await owner.always()
        await owner.switch_off()
        result = await owner.driver.ask(PROMPT, session="next")
        assert owner.offered[-1] and not any(name.endswith("__write") for name in owner.offered[-1])
        assert "use_tool" in owner.offered[-1]
        assert result.get("status") == "done" and SENT not in result["text"] and owner.sends() == ["write", "write"]
        await owner.app.call("integrations.set_tool_enabled", {"id": "guardian-mail", "tool": "write", "enabled": True})
        again = await owner.driver.ask(PROMPT, session="again")
        assert again.get("status") == "done" and owner.sends() == ["write", "write", "write"]
    finally:
        await owner.aclose()


@pytest.mark.parametrize("brain", ["A", "C"])
async def test_an_uninstalled_app_is_not_offered_not_called_not_counted_and_not_in_the_roster(tmp_path, monkeypatch, brain):
    owner = Owner(tmp_path, monkeypatch, brain)
    try:
        await owner.setup()
        await owner.always()
        before = owner.app.members.team_context(0, "zh-TW")
        assert (before["connected"], [app["name"] for app in before["apps"]]) == (1, ["Guardian"])
        await owner.uninstall()
        result = await owner.driver.ask(PROMPT, session="gone")
        assert not any(name.startswith("Guardian__") for name in owner.offered[-1])
        assert result.get("status") == "done" and SENT not in result["text"] and owner.sends() == ["write", "write"]
        after = owner.app.members.team_context(0, "zh-TW")
        inventory = await owner.app.call("integrations.inventory")
        assert (after["connected"], after["apps"], after["inventory_state"]) == (0, [], "complete")
        assert (inventory["count"], inventory["apps"]) == (0, []) and after["revision"] != before["revision"]
        await owner.driver.install_permission_fixture()
        owner.after_listing(owner.uninstall)
        first_round = len(owner.offered)
        in_flight = await owner.driver.ask(PROMPT, session="gone-in-flight")
        assert "use_tool" in owner.offered[first_round] and REFUSED in in_flight["text"] and owner.sends() == ["write", "write"]
    finally:
        await owner.aclose()
