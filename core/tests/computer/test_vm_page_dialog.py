import json

import pytest

from raphael_core.computer.vm_tools import VmTools, page_dialog
from raphael_core.services.attachment_store import AttachmentStore
from .test_seat_tools import call, seat_tools, window
from .test_seat_wiring import shared_vm
from .test_vm import CatalogBridge, EmptyHub, per_bot_desktop

PAGE = dict(target_id="own-target", tab_id="tab")


def chrome(shown):
    frame = dict(role="frame", depth=0, label="Page - Google Chrome")
    if shown is None:
        return [frame, dict(role="panel", depth=1), dict(role="push button", depth=5, label="Reload")]
    kind, message = shown
    fields = dict(prompt=["entry"], password=["password text"], sign_in=["entry", "password text"]).get(kind, [])
    return [frame, dict(role="dialog", depth=1, label="example.com says", description=message),
            *(dict(role=role, depth=4) for role in fields),
            *(dict(role="push button", depth=4, label=label) for label in (("OK",) if kind == "alert" else ("Cancel", "OK")))]


class Page:
    def __init__(self, kind="confirm", message="Continue to the next page?"):
        self.shown, self.typed, self.answer = (kind, message), None, None

    def reply(self, name, args):
        if name == "get_window_state":
            return dict(content=[], structuredContent=dict(elements=chrome(self.shown)))
        if name == "type_text":
            self.typed = args["text"]
        elif name == "press_key" and args["key"] == "Delete":
            self.typed = ""
        elif name == "press_key" and self.shown:
            self.answer, self.shown = (args["key"], self.typed), None
        elif name == "browser_click":
            return dict(isError=True, content=[dict(type="text", text="refused")],
                        structuredContent=dict(effect="refused", error=dict(code="browser_input_trust_unavailable")))
        else:
            return None
        return dict(content=[dict(type="text", text="done")])


@pytest.fixture
async def seat(seat_tools):
    hub, vm, _ = seat_tools
    await call(hub, 2, "get_browser_state", dict(pid=20, window_id=20))
    client, _ = hub.connections[vm.target(2).key]
    client.rows[1]["app_name"] = "Google-chrome"
    page, driver = Page(), client.request

    async def request(method, params, **kwargs):
        reply = await driver(method, params, **kwargs)
        return page.reply(params["name"], params["arguments"]) or reply
    client.request = request

    async def ask(name, **args):
        return await call(hub, 2, name, {**PAGE, **args})
    return ask, page, client


def state(result):
    return json.loads(result.text.splitlines()[-1])


@pytest.mark.parametrize("kind", ["alert", "confirm", "prompt"])
def test_a_page_dialog_is_read_from_the_browser_window(kind):
    dialog, text = page_dialog(dict(elements=chrome((kind, "Continue?"))), 7)
    assert (dialog["type"], dialog["message"], dialog["title"], text) == (kind, "Continue?", "example.com says", "Continue?")
    assert dialog["dialog_id"] != page_dialog(dict(elements=chrome((kind, "Leave?"))), 7)[0]["dialog_id"]
    assert dialog["dialog_id"] != page_dialog(dict(elements=chrome((kind, "Continue?"))), 8)[0]["dialog_id"]


@pytest.mark.parametrize("elements", [chrome(None), [], [*chrome(("alert", "Saved")), dict(role="panel", depth=1)], None])
def test_a_window_that_shows_its_page_has_no_page_dialog(elements):
    assert page_dialog(dict(elements=elements), 7) == (None, None)


@pytest.mark.parametrize("kind,action,text,answer", [
    ("confirm", "accept", None, ("Return", None)), ("confirm", "dismiss", None, ("Escape", None)),
    ("alert", "accept", None, ("Return", None)), ("prompt", "accept", "Copy 2", ("Return", "Copy 2")),
    ("prompt", "accept", "", ("Return", "")), ("prompt", "dismiss", None, ("Escape", None))])
async def test_a_member_reads_and_answers_a_page_dialog_on_the_docker_computer(seat, kind, action, text, answer):
    ask, page, client = seat
    page.shown = (kind, "Continue to the next page?")
    dialog = state(await ask("browser_dialog", action="inspect"))["dialog"]
    assert (dialog["type"], dialog["message"]) == (kind, "Continue to the next page?")
    result = await ask("browser_dialog", action=action, dialog_id=dialog["dialog_id"],
                       **({} if text is None else dict(prompt_text=text)))
    assert result.ok and state(result) == {**PAGE, "status": f"dialog_{action}ed"}
    assert page.answer == answer and page.shown is None
    keys = [args for name, args in client.calls if name in ("type_text", "press_key")]
    assert keys and all((args["window_id"], args["pid"], args["delivery_mode"]) == (20, 20, "foreground") for args in keys)
    assert all(name != "browser_dialog" for name, _ in client.calls)
    assert state(await ask("browser_dialog", action="inspect")) == {**PAGE, "dialog": None}
    assert state(await ask("browser_dialog", action=action, dialog_id=dialog["dialog_id"]))["status"] == "no_dialog"


async def test_a_dialog_answer_names_the_dialog_that_was_read(seat):
    ask, page, _ = seat
    dialog = state(await ask("browser_dialog", action="inspect"))["dialog"]
    old = await ask("browser_dialog", action="accept", dialog_id="old")
    assert not old.ok and "inspect" in old.text
    worded = await ask("browser_dialog", action="accept", dialog_id=dialog["dialog_id"], prompt_text="yes")
    assert not worded.ok and "prompt" in worded.text
    assert page.answer is None and page.shown


@pytest.mark.parametrize("kind,message,text", [
    ("password", "Enter the passphrase", None), ("sign_in", "Sign in to example.com", None),
    ("prompt", "Enter your password to continue", "hunter2"), ("confirm", "Context. " * 300 + "Pay $40 now?", None)])
async def test_a_docker_dialog_that_asks_for_the_owners_step_is_never_accepted(seat, kind, message, text):
    ask, page, _ = seat
    page.shown = (kind, message)
    dialog = state(await ask("browser_dialog", action="inspect"))["dialog"]
    refused = await ask("browser_dialog", action="accept", dialog_id=dialog["dialog_id"], **(dict(prompt_text=text) if text else {}))
    assert not refused.ok and "only the owner" in refused.text and page.answer is None
    assert (await ask("browser_dialog", action="dismiss", dialog_id=dialog["dialog_id"])).ok and page.answer[0] == "Escape"


async def test_a_docker_dialog_that_sends_or_deletes_is_accepted_as_a_click_on_its_button_is(seat):
    ask, page, _ = seat
    page.shown = ("confirm", "Delete the draft?")
    dialog = state(await ask("browser_dialog", action="inspect"))["dialog"]
    assert (await ask("browser_dialog", action="accept", dialog_id=dialog["dialog_id"])).ok and page.answer == ("Return", None)


async def test_a_page_call_that_a_dialog_blocks_reports_the_dialog(seat):
    ask, page, _ = seat
    blocked = await ask("browser_click", ref="button", delivery_mode="foreground")
    told = state(blocked)
    assert blocked.ok and told["status"] == "dialog_open" and "browser_dialog" in told["note"]
    assert told["dialog"] == state(await ask("browser_dialog", action="inspect"))["dialog"]
    page.shown = None
    plain = await ask("browser_click", ref="button", delivery_mode="foreground")
    assert not plain.ok and "dialog_open" not in plain.text


async def test_a_dialog_that_stays_open_is_not_reported_as_answered(seat):
    ask, page, _ = seat
    dialog = state(await ask("browser_dialog", action="inspect"))["dialog"]
    page.reply = lambda name, args, reply=page.reply: None if name == "press_key" else reply(name, args)
    result = await ask("browser_dialog", action="accept", dialog_id=dialog["dialog_id"])
    assert not result.ok and page.shown


async def test_a_members_own_docker_computer_answers_a_page_dialog(per_bot_desktop, tmp_path):
    vm, _, _ = per_bot_desktop
    page = Page("prompt", "Name the copy")

    class OwnChrome(CatalogBridge):
        async def request(self, method, params=None):
            if method == "tools/call" and params["name"] == "list_windows":
                return dict(content=[], structuredContent=dict(windows=[window(7, 20, "Google-chrome")]))
            reply = page.reply(params["name"], params["arguments"]) if method == "tools/call" else None
            return reply or await super().request(method, params)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=OwnChrome)
    await hub.prepare()
    tool = next(item for item in hub.offered() if item.name == "browser_dialog")
    dialog = state(await hub.call(tool.key, dict(**PAGE, action="inspect"), approver="auto"))["dialog"]
    assert dialog["type"] == "prompt" and dialog["message"] == "Name the copy"
    result = await hub.call(tool.key, dict(**PAGE, action="accept", dialog_id=dialog["dialog_id"], prompt_text="Copy 2"),
                            approver="auto")
    assert result.ok and state(result)["status"] == "dialog_accepted" and page.answer == ("Return", "Copy 2")
