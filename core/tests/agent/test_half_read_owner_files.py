import pytest

from raphael_core.brain.settings import SettingsStore

from .test_local_commands import local_hub
from .test_narration import chat, typed
from .test_owner_files import home  # noqa: F401
from .test_service import make_rig, until  # noqa: F401

TEXT = "".join(f"line {number}\n" for number in range(1, 41))


@pytest.fixture
def plan(make_rig, conn, home):  # noqa: F811
    hub, _ = local_hub(conn)
    page = home / "Documents" / "notes" / "plan.md"
    page.write_text(TEXT, encoding="utf-8")
    settings = SettingsStore(conn)
    settings.set("project_folders", [str(page.parent)])
    settings.set("member_work_folder", {"0": str(page.parent)})
    settings.set("action_mode", "direct")
    return make_rig(plugins=hub), page


async def turn(rig, client, words, *calls):
    client.chats = [*(chat("", (f"owner_files__{name}", arguments)) for name, arguments in calls), chat("Done.")]
    await typed(rig, words)
    await until(lambda: not rig.service._drains)


@pytest.mark.parametrize("read_before", [True, False], ids=["read whole in an earlier turn", "never read whole"])
async def test_a_file_read_in_part_is_not_overwritten_though_an_earlier_turn_read_it_whole(plan, client, read_before):
    rig, page = plan
    if read_before:
        await turn(rig, client, "Read my plan", ("read_file", {"path": str(page)}))
    await turn(rig, client, "Improve the first line of my plan", ("read_file", {"path": str(page), "limit": 20}),
               ("write_file", {"path": str(page), "content": "line 1, improved\n"}))
    assert page.read_text(encoding="utf-8") == TEXT


async def test_a_file_read_whole_in_the_same_turn_is_overwritten(plan, client):
    rig, page = plan
    await turn(rig, client, "Improve my plan", ("read_file", {"path": str(page), "limit": 20}), ("read_file", {"path": str(page), "offset": 21}),
               ("write_file", {"path": str(page), "content": "line 1, improved\n"}))
    assert page.read_text(encoding="utf-8") == "line 1, improved\n"
