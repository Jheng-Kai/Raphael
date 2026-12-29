from raphael_core.computer.vm_catalog import DRIVER_TOOLS
from raphael_core.computer.vm_tools import BROWSER_OPEN, EXEC


def test_a_model_is_told_to_work_where_the_owner_can_see():
    assert "browser_navigate" in DRIVER_TOOLS["get_browser_state"] and "no screen" in EXEC["description"]
    assert "isolated_named" in BROWSER_OPEN["description"] and "get_browser_state" in BROWSER_OPEN["description"]
    assert "http.server" in EXEC["description"] and "already has the owner's yes" in BROWSER_OPEN["description"]
    assert "never to fetch a page" in EXEC["description"]
