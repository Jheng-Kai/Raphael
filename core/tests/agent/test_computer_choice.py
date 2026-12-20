from types import SimpleNamespace

from raphael_core.computer.vm_catalog import DRIVER_TOOLS
from raphael_core.agent.policy import Tier
from raphael_core.background.snapshot import take_snapshot
from raphael_core.computer.vm_tools import BROWSER_OPEN, EXEC


class Plugins:
    def __init__(self, *granted):
        self.granted = granted

    def offered_for(self, member_id):
        return []

    def has_own_computer(self, member_id):
        return member_id in self.granted


def speaker(member_id):
    return SimpleNamespace(id=member_id, is_chief=member_id == 0, depth=0, has_no_job=False, draft_first=True, uses_plugin=lambda key: True, uses=lambda name: True)


def offered(member_id, plugins, **more):
    snapshot = take_snapshot(plugins, memory=False, speaker=speaker(member_id), max_tier=Tier.T3, interactive=True, **more)
    return set(snapshot.refs) | set(snapshot.work)


def test_a_quick_question_offers_the_owners_desktop_beside_a_computer_of_the_speakers_own():
    assert "computer" in offered(1, Plugins(1), owner_screen=True)
    assert "computer" in offered(0, Plugins(0), owner_screen=True)


def test_only_a_quick_question_keeps_the_guarded_desktop():
    assert "computer" in offered(1, Plugins(), owner_screen=True)
    assert "computer" in offered(0, Plugins(), owner_screen=True)
    for member, plugins in ((1, Plugins()), (0, Plugins()), (1, Plugins(2)), (1, Plugins(1))):
        assert "computer" not in offered(member, plugins)


def test_a_model_is_told_to_work_where_the_owner_can_see():
    assert "browser_navigate" in DRIVER_TOOLS["get_browser_state"] and "no screen" in EXEC["description"]
    assert "isolated_named" in BROWSER_OPEN["description"] and "get_browser_state" in BROWSER_OPEN["description"]
    assert "http.server" in EXEC["description"] and "already has the owner's yes" in BROWSER_OPEN["description"]
    assert "never to fetch a page" in EXEC["description"]
