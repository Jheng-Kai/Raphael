import pytest

from .conftest import CALC, call, element, reply, windows
from .rig import decision
from .test_operate import operating, shell, windows_phrases  # noqa: F401


def shows(title, rows):
    return {"window": 7, "app": CALC, "title": title, "elements": [element(1, "Window", title, depth=0, actions=[]), *rows]}


class Folder:
    def __init__(self, *files):
        self.files, self.selected, self.deleted = list(files), files[0], []

    def look(self, args):
        return shows("Downloads", [
            element(number, "ListItem", name, focused=name == self.selected,
                    state="selected" if name == self.selected else None, actions=["select", "invoke"])
            for number, name in enumerate(self.files, 2)])

    def act(self, args):
        assert args["keys"] == "Delete" and args["confirmed"]
        self.deleted.append(self.selected if args["element"] is None else self.files[args["element"] - 2])
        self.files.remove(self.deleted[-1])
        self.selected = self.files[0]
        return {"method": "keyboard"}


class Chats:
    BOX = 3

    def __init__(self, drafts, shown):
        self.drafts, self.shown, self.sent, self.in_front = dict(drafts), shown, [], True

    def look(self, args):
        return shows(self.shown, [
            element(2, "Text", self.shown, actions=[]),
            element(self.BOX, "Edit", "Message", value=self.drafts[self.shown], focused=self.in_front, actions=["value"])])

    def act(self, args):
        assert args["keys"] == "Enter" and args["element"] in (None, self.BOX) and args["confirmed"]
        self.sent.append((self.shown, self.drafts[self.shown]))
        self.drafts[self.shown] = ""
        return {"method": "keyboard"}


class Inbox:
    def __init__(self, *senders):
        self.senders, self.deleted = list(senders), []

    def look(self, args):
        rows = [row for at, name in enumerate(self.senders) for row in (
            element(3 * at + 2, "Group", "", actions=[]), element(3 * at + 3, "Text", name, depth=2, actions=[]),
            element(3 * at + 4, "Button", "Delete", depth=2))]
        return shows("Inbox", rows)

    def act(self, args):
        assert args["action"] == "click" and args["confirmed"]
        self.deleted.append(self.senders.pop((args["element"] - 4) // 3))
        return {"method": "invoke"}


async def asked_about(operating, client, shell, desktop, *steps):
    shell.handlers.update(apps=windows(always=True), look=desktop.look, act=desktop.act)
    client.decisions.append(decision("operate"))
    client.chats.extend([reply(call("computer_apps")), reply(call("computer_look", window=7)),
                         *(reply(call("computer_act", window=7, final=True, **step)) for step in steps),
                         reply(content="完成了。")])
    question = await operating.ask("處理一下這個視窗")
    assert question["status"] == "confirm" and shell.states[-1][0] == "pause"
    return question["confirm"]


DELETE, ENTER = {"action": "keys", "keys": "delete"}, {"action": "keys", "keys": "enter"}


async def test_the_question_names_what_the_keys_are_for(operating, client, shell):
    folder = Folder("report-old.docx", "family-photos.zip")
    assert "report-old.docx, Calculator" in (await asked_about(operating, client, shell, folder, DELETE))["text"]


async def test_a_yes_to_delete_deletes_the_file_it_was_asked_about(operating, client, shell):
    folder = Folder("report-old.docx", "family-photos.zip")
    question = await asked_about(operating, client, shell, folder, DELETE)
    await operating.confirm(question["id"])
    assert folder.deleted == ["report-old.docx"]


async def test_a_yes_to_delete_deletes_nothing_once_another_file_is_selected_and_a_new_question_names_it(operating, client, shell):
    folder = Folder("report-old.docx", "family-photos.zip")
    question = await asked_about(operating, client, shell, folder, DELETE, DELETE)
    folder.selected = "family-photos.zip"
    again = await operating.confirm(question["id"])
    assert folder.deleted == [] and "family-photos.zip" in again["confirm"]["text"]
    told = str(client.chat_calls[-1]["messages"])
    assert "no longer as it was when the owner was asked" in told and "family-photos.zip" in told


@pytest.mark.parametrize("named", [{}, {"element": Chats.BOX}], ids=["no element", "the message box named"])
@pytest.mark.parametrize("meanwhile", ["another chat is opened", "the message is rewritten", "the window is left"])
async def test_a_yes_to_enter_sends_the_message_it_was_asked_about_or_none(operating, client, shell, named, meanwhile):
    chats = Chats({"Amy": "I will be ten minutes late", "Boss": "I quit because"}, shown="Amy")
    question = await asked_about(operating, client, shell, chats, {**ENTER, **named})
    if meanwhile == "another chat is opened":
        chats.shown = "Boss"
    elif meanwhile == "the message is rewritten":
        chats.drafts["Amy"] = "I will not"
    else:
        chats.in_front = False
    await operating.confirm(question["id"])
    assert chats.sent == ([("Amy", "I will be ten minutes late")] if meanwhile == "the window is left" else [])


@pytest.mark.parametrize("arrives", [[], ["News"]], ids=["nothing arrives", "a mail arrives above"])
async def test_a_yes_to_a_button_of_a_row_stays_with_that_row(operating, client, shell, arrives):
    inbox = Inbox("Amy", "Boss")
    question = await asked_about(operating, client, shell, inbox, {"action": "click", "element": 7})
    inbox.senders[:0] = arrives
    await operating.confirm(question["id"])
    assert inbox.deleted == ["Boss"]


async def test_a_yes_to_a_button_that_is_gone_presses_none(operating, client, shell):
    inbox = Inbox("Amy", "Boss")
    question = await asked_about(operating, client, shell, inbox, {"action": "click", "element": 7})
    inbox.senders.remove("Boss")
    await operating.confirm(question["id"])
    assert inbox.deleted == []
