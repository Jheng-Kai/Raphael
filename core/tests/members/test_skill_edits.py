import asyncio
import json
import shutil
from threading import Event

import pytest

from agent.test_narration import chat, use
from raphael_core.management import publish
from raphael_core.protocol import RpcError
from .test_answering import client, setup, typed, live_said
from .test_skill_import_limits import skill_folder
from .test_skill_packages import document
from .test_skill_refresh_names import imported, updated


@pytest.mark.parametrize("edited", [True, False])
async def test_an_update_keeps_the_owners_edits_to_a_team_skill(setup, client, tmp_path, edited):
    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "direct")
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill = package["skills"][0]["id"]
    if edited:
        text = document("weather") + "\nAlways use Celsius."
        client.chats = [chat("", use(*publish("member_skill_update", {"member_id": 0, "shared": True, "id": skill, "text": text}))),
                        live_said("The skill now says Celsius.")]
        assert (await typed(rig, "Add to the weather skill: always use Celsius", 0, language="en"))["status"] == "done"
        assert "Always use Celsius." in team.members.skill_read(0, "weather")
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    result = await updated(rig, package)
    assert result["skills"][0].get("update_waiting", False) == edited
    kept = team.members.skill_read(0, "weather")
    assert ("Always use Celsius." if edited else "New step.") in kept


async def read(rig, skill):
    return await rig.call("members.skills.read", {"member_id": 0, "shared": True, "id": skill["id"]})


async def edit(rig, skill, text, **params):
    return await rig.call("members.skills.update", {"member_id": 0, "shared": True, "id": skill["id"], "text": text, **params})


async def test_an_edited_skill_keeps_its_words_and_switch_while_the_rest_updates(rig, tmp_path):
    root = tmp_path / "reports"
    weather = skill_folder(root, "weather")
    weekly = skill_folder(root, "weekly")
    package = await imported(rig, root)
    skill = next(s for s in package["skills"] if s["name"] == "weather")
    mine = document("weather").replace("Guide to weather", "Local forecast\nuser-invocable: false") + "\nCelsius only."
    await edit(rig, skill, mine, enabled=False)
    (weekly / "SKILL.md").write_text(document("weekly") + "\nNew format.", encoding="utf-8")
    assert not any(s.get("update_waiting") for s in (await updated(rig, package))["skills"])
    source = document("weather") + "\nInclude tomorrow."
    (weather / "SKILL.md").write_text(source, encoding="utf-8")
    (weekly / "SKILL.md").write_text(document("weekly") + "\nAdd charts.", encoding="utf-8")
    skill_folder(root, "daily")
    await updated(rig, package)
    listed = (await rig.call("skills.library.list", {}))["packages"][0]
    pending, = [s for s in listed["skills"] if s.get("update_waiting")]
    assert pending["id"] == skill["id"] and not pending["enabled"]
    assert pending["description"] == "Local forecast"
    assert "Add charts." in rig.service.skill_read(0, "weekly")
    assert "Body for daily." in rig.service.skill_read(0, "daily")
    assert rig.service.skill_read(0, "weather") is None
    saved = await read(rig, skill)
    assert saved["text"] == mine and not saved["skill"]["user_invocable"]
    assert saved["skill"]["update_text"] == source
    assert saved["skill"]["revision"] == pending["revision"]
    await edit(rig, skill, saved["skill"]["update_text"], expected_hash=pending["revision"])
    answer = await read(rig, skill)
    assert answer["text"] == source and answer["skill"]["user_invocable"]
    assert "update_text" not in answer["skill"] and not answer["skill"]["enabled"]
    assert not any(s.get("update_waiting") for s in (await rig.call("skills.library.list", {}))["packages"][0]["skills"])
    (weather / "SKILL.md").write_text(source + "\nNew section.", encoding="utf-8")
    await updated(rig, package)
    assert (await read(rig, skill))["text"].endswith("New section.")


@pytest.mark.parametrize("different", [False, True])
async def test_a_skill_without_an_installed_hash_keeps_any_different_text(rig, tmp_path, different):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    path = rig.service.capabilities._path(-1, skill["id"])
    info = path.with_name(".raphael-source.json")
    legacy = {"source": f"local:{folder}", "origin": "source", "files": []}
    info.write_text(json.dumps(legacy), encoding="utf-8")
    if different:
        path.write_text(document("weather") + "\nCelsius only.", encoding="utf-8")
    original = path.read_bytes()
    for _ in range(2):
        assert (await updated(rig, package))["skills"][0].get("update_waiting", False) == different
        assert path.read_bytes() == original
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    await updated(rig, package)
    if different:
        assert path.read_bytes() == original
        assert (await read(rig, skill))["skill"]["update_text"].endswith("New step.")
    else:
        assert path.read_bytes().endswith(b"New step.")


async def test_a_second_edit_makes_the_previous_replace_action_stale(rig, tmp_path):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    await edit(rig, skill, document("weather") + "\nCelsius only.")
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    pending, = (await updated(rig, package))["skills"]
    other = document("weather") + "\nAsk about units."
    await edit(rig, skill, other)
    with pytest.raises(RpcError, match="changed"):
        await edit(rig, skill, (await read(rig, skill))["skill"]["update_text"], expected_hash=pending["revision"])
    assert (await read(rig, skill))["text"] == other
    assert "update_text" not in (await rig.call("members.skills.read", {"member_id": 0, "id": skill["id"]}))["skill"]


async def test_a_rename_keeps_the_local_edit_and_applies_to_the_waiting_text(rig, tmp_path):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    await edit(rig, skill, document("weather") + "\nCelsius only.")
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    await updated(rig, package)
    answer = await rig.call("skills.library.update", {"key": package["key"], "rename": {"id": skill["id"], "name": "forecast"}})
    pending, = answer["package"]["skills"]
    current = await read(rig, skill)
    assert current["text"].endswith("Celsius only.")
    assert "name: forecast" in current["skill"]["update_text"]
    await edit(rig, skill, current["skill"]["update_text"], expected_hash=pending["revision"])
    assert "New step." in rig.service.skill_read(0, "forecast")
    assert not (await updated(rig, package))["skills"][0].get("update_waiting")


async def test_a_source_that_drops_an_edited_skill_does_not_delete_it_or_offer_stale_text(rig, tmp_path):
    root = tmp_path / "tools"
    folder = skill_folder(root, "weather")
    skill_folder(root, "weekly")
    package = await imported(rig, root)
    skill = next(s for s in package["skills"] if s["name"] == "weather")
    await edit(rig, skill, document("weather") + "\nCelsius only.")
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    await updated(rig, package)
    shutil.rmtree(folder)
    await updated(rig, package)
    current = await read(rig, skill)
    assert current["text"].endswith("Celsius only.")
    assert "update_text" not in current["skill"]


async def test_an_edit_while_an_update_is_staged_cannot_be_overwritten(rig, tmp_path, monkeypatch):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    (folder / "SKILL.md").write_text(document("weather") + "\nNew step.", encoding="utf-8")
    loop, waiting, release = asyncio.get_running_loop(), asyncio.Event(), Event()
    write = rig.service.packages._write

    def stage(*args):
        temp = write(*args)
        loop.call_soon_threadsafe(waiting.set)
        assert release.wait(5)
        return temp

    monkeypatch.setattr(rig.service.packages, "_write", stage)
    refresh = asyncio.create_task(updated(rig, package))
    try:
        await asyncio.wait_for(waiting.wait(), 5)
        await edit(rig, skill, document("weather") + "\nCelsius only.")
    finally:
        release.set()
    with pytest.raises(RpcError, match="changed"):
        await refresh
    assert (await read(rig, skill))["text"].endswith("Celsius only.")


async def test_if_the_update_record_cannot_be_saved_the_owners_version_stays(rig, tmp_path, monkeypatch):
    from raphael_core.members import capabilities

    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    mine = document("weather") + "\nCelsius only."
    await edit(rig, skill, mine)
    incoming = document("weather") + "\nNew step."
    (folder / "SKILL.md").write_text(incoming, encoding="utf-8")
    pending, = (await updated(rig, package))["skills"]
    write = capabilities.atomic

    def fail(path, data):
        if path.name == ".raphael-source.json":
            raise OSError("No space")
        write(path, data)

    monkeypatch.setattr(capabilities, "atomic", fail)
    with pytest.raises(RpcError, match="could not keep"):
        await edit(rig, skill, incoming, expected_hash=pending["revision"])
    saved = await read(rig, skill)
    assert saved["text"] == mine and saved["skill"]["update_text"] == incoming
