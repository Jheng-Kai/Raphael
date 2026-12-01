import pytest

from raphael_core.agent.persona import PHRASES
from raphael_core.agent.whose_computer import MEMBER, OWNER, whose_computer
from .conftest import decision
from .test_narration import chat
from .test_owner_pc_reach import PC_TOOLS, names, prompt_of, with_own_computer  # noqa: F401
from raphael_core.agent.device import StartApp
from .test_service import did, make_rig, site  # noqa: F401


@pytest.fixture(autouse=True)
def windows_phrases(monkeypatch):
    monkeypatch.setattr("raphael_core.system_words.MAC", False)


@pytest.mark.parametrize("text", [
    "用你的電腦開 YouTube", "用你自己的電腦打開 github.com", "你用電腦開一下這個網頁", "你去用電腦開 Google", "請用妳的電腦開啟 Gmail",
    "用拉斐爾的電腦開 YouTube", "open YouTube on your computer", "use your own computer to open reddit", "Raphael, launch Chrome on your PC",
    "あなたのパソコンでYouTubeを開いて", "用你的電腦開 YouTube，不是我的電腦",
])
def test_a_request_that_names_the_members_computer_is_the_members(text):
    assert whose_computer(text) == MEMBER


@pytest.mark.parametrize("text", [
    "用我的電腦開 YouTube", "在我這台電腦打開 Spotify", "本機打開計算機", "open YouTube on my computer", "launch Spotify on this PC",
    "私のパソコンでYouTubeを開いて", "このパソコンでメモ帳を開いて",
])
def test_a_request_that_names_the_owners_pc_is_the_owners(text):
    assert whose_computer(text) == OWNER


@pytest.mark.parametrize("text", [
    "開 youtube", "打開計算機", "open spotify", "電腦的音量大一點", "what is a computer", "你的機器人好嗎", "open the pcb file",
    "用電腦開 YouTube", "幫我用電腦打開這個網頁", "open it on the computer", "launch Spotify on a computer", "パソコンでYouTubeを開いて",
])
def test_a_request_that_names_no_ones_computer_is_left_to_the_router(text):
    assert whose_computer(text) is None


@pytest.mark.parametrize("text", ["用你的電腦開 YouTube", "用你自己的電腦打開 youtube.com", "open YouTube on your own computer"])
async def test_a_quick_request_for_the_members_computer_skips_the_shortcut_and_the_model_picks(with_own_computer, client, text):
    rig, hub = with_own_computer
    await hub.prepare(0)
    client.chats = [chat("Opening it.", ("computer__vm_exec", {"command": "echo opening"})), chat('{"text":"Opened."}')]
    result = await rig.ask(text)
    assert result["status"] == "done" and result["text"] != ""
    assert client.decide_calls == []
    assert not rig.actions.calls
    rig.host.execute.assert_not_awaited()
    offered = names(client.chat_calls[0]["tools"])
    assert {"computer__browser_open", "computer__vm_exec", "open", "local__local_exec"} <= offered
    assert "only when the owner's words name it" in prompt_of(client.chat_calls[0])


async def test_the_member_that_has_no_computer_says_so_and_still_does_not_borrow_the_owners(make_rig, client, conn):
    from .test_owner_pc_reach import rig_with_pc
    rig = rig_with_pc(make_rig, conn)
    client.chats = [chat('{"text":"I have no computer to open it on."}')]
    result = await rig.ask("用你的電腦開 YouTube", language="zh-TW")
    assert result["status"] == "done" and result["text"]
    assert client.decide_calls == [] and not rig.actions.calls
    assert not rig.host.execute.await_count
    assert "when they do and you have none, say so plainly and never use the owner's" in prompt_of(client.chat_calls[0])


@pytest.mark.parametrize("text", ["用我的電腦開 youtube.com", "open youtube.com on my computer", "打開 youtube.com"])
async def test_the_owners_own_pc_still_opens_the_page_when_the_owner_says_so_and_says_so_back(make_rig, client, actions, text):
    rig = make_rig()
    client.decisions.append(decision("command", "open"))
    client.replies.append(site("https://youtube.com/", "YouTube"))
    result = await rig.ask(text, language="zh-TW" if "電腦" in text or "打開" in text else "en")
    assert did(actions) == [("open_url", "https://youtube.com/")]
    assert result["status"] == "done" and "youtube" in result["text"].casefold()


async def test_a_quick_request_to_the_owner_pc_is_still_the_owners_to_ask_for(make_rig, client, actions):
    rig = make_rig()
    client.decisions.append(decision("command", "open"))
    client.replies.append(site("https://youtube.com/", "YouTube"))
    await rig.ask("在我這台電腦開 youtube.com")
    assert did(actions) == [("open_url", "https://youtube.com/")]


@pytest.mark.parametrize(("language", "line"), [("zh-TW", "已在你的電腦打開「youtube.com」。"), ("en", "Opened youtube.com on your computer."),
                                               ("ja", "あなたのコンピューターで「youtube.com」を開きました。")])
async def test_the_shortcut_says_in_one_line_what_it_did(make_rig, client, actions, language, line):
    rig = make_rig()
    client.decisions.append(decision("command", "open"))
    result = await rig.ask("open youtube.com", language=language)
    assert result["text"] == line == PHRASES[language].opened.format(target="youtube.com")
    [turn] = await rig.turns()
    assert turn["text"] == line


async def test_an_app_that_was_opened_is_named_as_the_start_menu_names_it(make_rig, client, actions):
    rig = make_rig()
    actions.apps = [StartApp("Calculator", "calc!App")]
    client.decisions.append(decision("command", "open"))
    result = await rig.ask("open calculator", language="en")
    assert did(actions) == [("launch_app", "calc!App")]
    assert result["text"] == "Opened Calculator on your computer."


@pytest.mark.parametrize("text", ["用電腦開 youtube.com", "open youtube.com on the computer"])
async def test_a_request_that_names_no_ones_computer_opens_on_the_owners_pc_without_a_question(make_rig, client, actions, text):
    rig = make_rig()
    client.decisions.append(decision("command", "open"))
    client.replies.append(site("https://youtube.com/", "YouTube"))
    result = await rig.ask(text, language="zh-TW" if "電腦" in text else "en")
    assert len(client.decide_calls) == 1 and did(actions) == [("open_url", "https://youtube.com/")]
    assert result["status"] == "done" and result["prefix"] != "問"


def test_a_mac_is_the_owners_computer_by_its_own_names():
    for text in ("用我的 Mac 開 YouTube", "在我的mac上打開", "open it on my MacBook", "open it on my mac"):
        assert whose_computer(text) == OWNER, text


def test_on_a_mac_the_computer_words_are_the_macs(monkeypatch):
    from raphael_core.agent.persona import phrase
    monkeypatch.setattr("raphael_core.system_words.MAC", True)
    assert "輸入監控" in phrase("zh-TW", "computer_watch")
