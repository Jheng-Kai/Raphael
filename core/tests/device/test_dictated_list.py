import pytest

from raphael_core.brain.openrouter import Completion
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.service import Brain
from raphael_core.router import Router

from .test_dictation import brain, chunk, make_rig, rig, router, start, stop  # noqa: F401


class TidyModel:
    def __init__(self, reply):
        self.reply = reply

    async def complete_json(self, **kwargs):
        return Completion({"text": self.reply}, "synthetic-cleanup", 0.0002, 120, 30, 10)


@pytest.fixture
async def dictate(rig, router, conn):  # noqa: F811
    opened = []

    async def run(heard, tidied):
        keys = MemoryKeyStore()
        keys.set("synthetic-key")
        core = Brain(conn, TidyModel(tidied), keys)
        opened.append(core)
        core._settings.set("cleanup_model", "synthetic-cleanup")
        router._handlers["brain.finalize_dictation"] = core._finalize_dictation
        rig.engine.texts = [heard]
        rig.recorder.chunks = [chunk(2)]
        await start(router)
        await rig.recorder.fed(1)
        return await stop(router)

    yield run
    for core in opened:
        await core.aclose()


@pytest.mark.parametrize(("heard", "tidied", "last"), [
    ("這個專案要用到三樣東西第一 React 第二 Vite 第三 type script",
     "這個專案要用到三樣東西：\n\n1. React\n2. Vite\n3. TypeScript", "3. TypeScript"),
    ("今天要做三件事第一修登入第二改首頁第三 web hook",
     "今天要做三件事：\n\n1. 修登入\n2. 改首頁\n3. Webhook", "3. Webhook"),
    ("the new colleague needs three accounts slack notion and git hub",
     "The new colleague needs three accounts:\n\n1. Slack\n2. Notion\n3. GitHub", "3. GitHub"),
    ("we need two things git hub and post grass q l", "We need two things:\n\n- GitHub\n- PostgreSQL", "- PostgreSQL"),
    ("要裝兩個東西 git hub 還有 type script", "要裝兩個東西：\n\n1. GitHub\n2. TypeScript", "2. TypeScript"),
])
async def test_the_last_item_of_a_dictated_list_reaches_the_paste(dictate, heard, tidied, last):
    result = await dictate(heard, tidied)
    assert result["cleaned"]
    assert last in result["text"], result["text"]


@pytest.mark.parametrize(("heard", "tidied"), [
    ("這個專案要用到三樣東西第一 React 第二 Vite 第三 TypeScript",
     "這個專案要用到三樣東西：\n\n1. React\n2. Vite\n3. TypeScript"),
    ("the new colleague needs three accounts slack notion and github",
     "The new colleague needs three accounts:\n\n1. Slack\n2. Notion\n3. GitHub"),
])
async def test_a_list_heard_as_it_is_written_reaches_the_paste_whole(dictate, heard, tidied):
    result = await dictate(heard, tidied)
    assert result["cleaned"] and result["text"] == tidied


async def tidy(conn, written, tidied):
    keys = MemoryKeyStore()
    keys.set("synthetic-key")
    core = Brain(conn, TidyModel(tidied), keys)
    core._settings.set("cleanup_model", "synthetic-cleanup")
    methods = Router()
    core.register(methods)
    try:
        return await methods.call("dictation.tidy", {"text": written, "target_app": None})
    finally:
        await core.aclose()


async def test_a_misspelt_last_line_is_put_right_by_the_tidy_key_not_deleted(conn):
    reply = await tidy(conn, "Hi Dana,\n\nthe report is ready , please check it.\n\nThnaks",
                       "Hi Dana,\n\nThe report is ready, please check it.\n\nThanks")
    assert reply["cleaned"]
    assert reply["text"].endswith("Thanks"), reply["text"]


async def test_a_last_line_spelt_right_stays(conn):
    reply = await tidy(conn, "Hi Dana,\n\nthe report is ready , please check it.\n\nThanks",
                       "Hi Dana,\n\nThe report is ready, please check it.\n\nThanks")
    assert reply["cleaned"] and reply["text"].endswith("Thanks")
