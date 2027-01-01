import asyncio
from types import SimpleNamespace

import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import host_page
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools, vm_scope

from .test_host_computer import add_tab
from .test_host_vault import SITE, form_tools, read_fields
from .test_host_viewer import Cdp
from .test_vault_entries import CARD
from .test_vm import EmptyHub

TURN = {"scope": ("turn", 1, 3), "turn_id": 5, "private": True}


@pytest.fixture(autouse=True)
def pages_read_plainly(monkeypatch):
    async def snapshot(browser, tab, arguments):
        return {"tab_id": tab.id}, []

    yield lambda: monkeypatch.setattr(host_page, "snapshot", snapshot)


class BrowserPages(Cdp):
    targets = ()

    async def call(self, method, params=None, *, session=None):
        if method == "Target.getTargets":
            return {"targetInfos": list(self.targets)}
        return await super().call(method, params, session=session)


def fresh_chrome(browser):
    browser.owned_targets.clear()
    browser.cdp = BrowserPages(browser)
    browser.cdp.socket = SimpleNamespace(port=12345)


async def owner_finishes(**request):
    assert request["reason"] == "payment"


async def card_filled(tmp_path, conn):
    hub, form, tab, keys = form_tools(tmp_path, conn, CARD)
    reference = hub.logins.put({"kind": "card", "label": "Travel", "values": CARD})
    with vm_scope(TURN["scope"], turn_id=5, private=True):
        filled = await hub.call(keys["fill_card"], {
            "reference": reference, "label": "Travel", "site": SITE, "amount": "NT$ 1,280", "target_id": tab.id,
            "fields": await read_fields(hub, keys)}, approver="user")
    assert filled.ok and hub.payment_holds == {"host-1"}
    return hub, keys


def app_starts_again(hub, tmp_path, conn):
    vm = LocalVm(tmp_path, settings=SettingsStore(conn), enabled=False)
    again = VmTools(EmptyHub(), vm, conn=conn, attachments=None)
    again.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    fresh_chrome(again.host_computer.browser)
    return again, {tool.name: tool.key for tool in again.offered_for(1) if tool.key in again.host_computer.routes}


async def chrome_quits(hub, monkeypatch):
    browser = hub.host_computer.browser

    async def connection_ends():
        browser._event("Browser.disconnected", {}, None)

    async def start():
        if not browser.cdp.reader.done():
            return False
        fresh_chrome(browser)
        return True

    monkeypatch.setattr(browser, "start", start)
    browser.cdp.reader = asyncio.ensure_future(connection_ends())
    await browser.cdp.reader
    assert not browser.tabs


async def member_goes_on(hub, keys, *tools):
    hub.host_computer.cards = SimpleNamespace(wait_for_browser=owner_finishes)
    arguments = {"request_takeover": {"reason": "payment", "detail": "Finish the payment."},
                 "browser_open": {"url": "https://example.test/orders"}}
    with vm_scope(("turn", 1, 8), turn_id=6, private=True):
        return [await hub.call(keys[tool], arguments[tool], approver="user") for tool in tools]


@pytest.mark.parametrize("ended", ["app", "chrome"])
async def test_a_member_can_use_its_browser_again_when_the_page_with_the_filled_card_is_gone(
        tmp_path, conn, monkeypatch, pages_read_plainly, ended):
    hub, keys = await card_filled(tmp_path, conn)
    pages_read_plainly()
    if ended == "app":
        await hub.aclose()
        hub, keys = app_starts_again(hub, tmp_path, conn)
    else:
        await chrome_quits(hub, monkeypatch)
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.ok and not hub.payment_holds
        assert not conn.execute("SELECT target FROM computer_payment_holds").fetchall()
    finally:
        await hub.aclose()


async def test_the_hold_ends_when_the_owner_finishes_on_the_open_page(tmp_path, conn, pages_read_plainly):
    hub, keys = await card_filled(tmp_path, conn)
    pages_read_plainly()
    try:
        asked, = await member_goes_on(hub, keys, "request_takeover")
        assert asked.ok and not hub.payment_holds
    finally:
        await hub.aclose()


async def test_a_member_with_no_filled_card_opens_a_page_after_the_app_starts_again(tmp_path, conn, pages_read_plainly):
    hub, _, _, _ = form_tools(tmp_path, conn, CARD)
    await hub.aclose()
    pages_read_plainly()
    hub, keys = app_starts_again(hub, tmp_path, conn)
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.ok
    finally:
        await hub.aclose()


@pytest.mark.parametrize("remaining", ["filled", "second", "named", "related", "selected_popup", "opening", "detached", "popup"])
async def test_a_page_that_might_hold_the_card_keeps_the_payment_hold(tmp_path, conn, remaining, pages_read_plainly):
    hub, keys = await card_filled(tmp_path, conn)
    browser = hub.host_computer.browser
    tab = browser.tabs["tab"]
    if remaining == "detached":
        browser._event("Target.detachedFromTarget", {"sessionId": tab.session}, None)
    elif remaining != "filled":
        if remaining == "popup":
            browser.owned_targets["popup"] = 1
        else:
            if remaining == "selected_popup":
                tab.opener = add_tab(browser, "shop", 1, tmp_path)
            other = add_tab(browser, "other", 1, tmp_path)
            other.ready = remaining != "opening"
            if remaining in ("named", "related"):
                add_tab(browser, "current", 1, tmp_path)
            if remaining in ("related", "selected_popup"):
                other.opener = tab
        browser._event("Target.targetDestroyed", {"targetId": tab.target}, None)
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.kind == "owner_payment_required"
        assert hub.payment_holds == {"host-1"}
        assert conn.execute("SELECT target FROM computer_payment_holds").fetchone()[0] == "host-1"
        if remaining in ("second", "named", "related", "selected_popup"):
            pages_read_plainly()
            offered = []

            async def finish(**request):
                assert request["reason"] == "payment" and hub.payment_holds == {"host-1"}
                offered.append(request["tab"].id)

            hub.host_computer.cards = SimpleNamespace(wait_for_browser=finish)
            args = {"reason": "payment", "detail": "Finish the payment."}
            if remaining == "named":
                args["tab_id"] = "other"
            if remaining == "related":
                args["target_id"] = "current"
            with vm_scope(("turn", 1, 8), turn_id=6, private=True):
                asked = await hub.call(keys["request_takeover"], args, approver="user")
            assert offered == ["other"]
            assert asked.ok and not hub.payment_holds
            assert not conn.execute("SELECT target FROM computer_payment_holds").fetchall()
    finally:
        await hub.aclose()


@pytest.mark.parametrize("case", ["unknown", "popup", "failed", "malformed", "disconnected", "arrived"])
async def test_a_restart_requires_positive_evidence_that_no_payment_page_remains(tmp_path, conn, case):
    hub, keys = await card_filled(tmp_path, conn)
    await hub.aclose()
    hub, keys = app_starts_again(hub, tmp_path, conn)
    browser = hub.host_computer.browser

    async def inspect(method, params=None, *, session=None):
        if method != "Target.getTargets":
            return {}
        if case == "failed":
            raise OSError
        if case == "malformed":
            return {}
        if case == "disconnected":
            browser.cdp.reader.cancel()
        if case == "arrived":
            add_tab(browser, "returned", 1, tmp_path)
        if case in ("unknown", "popup"):
            page = {"type": "page", "targetId": "old", "url": SITE}
            if case == "popup":
                page.update(url="about:blank", openerId="target-tab")
            return {"targetInfos": [page]}
        return {"targetInfos": []}

    browser.cdp.call = inspect
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.kind == "owner_payment_required"
        assert hub.payment_holds == {"host-1"}
    finally:
        await hub.aclose()


@pytest.mark.parametrize("possible", [{"targetId": "target-tab"}, {"openerId": "target-tab"}, {"openerFrameId": "frame"}])
async def test_an_unattributed_page_keeps_a_known_payment_on_hold(tmp_path, conn, pages_read_plainly, possible):
    hub, keys = await card_filled(tmp_path, conn)
    pages_read_plainly()
    browser = hub.host_computer.browser
    browser._event("Target.targetDestroyed", {"targetId": "target-tab"}, None)
    fresh_chrome(browser)
    browser.cdp.targets = [{"type": "page", "targetId": "owner", "url": "https://example.test/news"},
                           {"type": "page", "targetId": "new-owner-tab", "url": ""},
                           {"type": "page", "targetId": "unknown", "url": SITE, **possible}]
    try:
        blocked, = await member_goes_on(hub, keys, "browser_open")
        assert blocked.kind == "owner_payment_required" and hub.payment_holds == {"host-1"}
        browser.cdp.targets.pop()
        while browser.cdp.targets:
            blocked, = await member_goes_on(hub, keys, "browser_open")
            assert blocked.kind == "owner_payment_required" and hub.payment_holds == {"host-1"}
            browser.cdp.targets.pop()
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.ok and not hub.payment_holds
    finally:
        await hub.aclose()


async def test_after_restart_the_owner_can_close_the_old_page_to_release_the_hold(tmp_path, conn, pages_read_plainly):
    hub, keys = await card_filled(tmp_path, conn)
    await hub.aclose()
    hub, keys = app_starts_again(hub, tmp_path, conn)
    pages_read_plainly()
    browser = hub.host_computer.browser
    browser.cdp.targets = [{"type": "page", "targetId": "old", "url": SITE}]
    try:
        blocked, asked = await member_goes_on(hub, keys, "browser_open", "request_takeover")
        assert blocked.kind == asked.kind == "owner_payment_required"
        assert hub.payment_holds == {"host-1"} and not browser.tabs
        assert "request_takeover" not in asked.text
        assert "Raphael Chrome" in asked.text and "card" in asked.text
        assert "owner" in asked.text and "close" in asked.text and "open" in asked.text
        browser.cdp.targets.clear()
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.ok and not hub.payment_holds
        assert not conn.execute("SELECT target FROM computer_payment_holds").fetchall()
    finally:
        await hub.aclose()


async def test_confirmed_close_releases_only_this_members_host_hold(tmp_path, conn, pages_read_plainly):
    from raphael_core.computer.vault_fill import PaymentHolds

    hub, keys = await card_filled(tmp_path, conn)
    pages_read_plainly()
    browser = hub.host_computer.browser
    browser._event("Target.targetDestroyed", {"targetId": "target-tab"}, None)
    browser.cdp = BrowserPages(browser)
    browser.cdp.socket = SimpleNamespace(port=12345)
    other = add_tab(browser, "other", 2, tmp_path)
    browser.cdp.targets = [{"type": "page", "targetId": other.target, "url": SITE}]
    hub.payment_holds.add("host-2")
    hub.payment_holds.add("docker-1")
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.ok and 1 not in hub.host_computer.payment_tabs
        assert PaymentHolds(conn) == hub.payment_holds == {"host-2", "docker-1"}
    finally:
        await hub.aclose()


async def test_a_lost_connection_alone_does_not_clear_the_card_hold(tmp_path, conn, monkeypatch):
    from raphael_core.computer.host_browser import BrowserError

    hub, keys = await card_filled(tmp_path, conn)
    await chrome_quits(hub, monkeypatch)

    async def cannot_reconnect():
        raise BrowserError("chrome_disconnected")

    monkeypatch.setattr(hub.host_computer.browser, "start", cannot_reconnect)
    try:
        opened, = await member_goes_on(hub, keys, "browser_open")
        assert opened.kind == "owner_payment_required" and hub.payment_holds == {"host-1"}
    finally:
        await hub.aclose()
