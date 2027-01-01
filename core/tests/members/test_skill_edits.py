import asyncio
import json
import shutil
from pathlib import Path
from threading import Event, get_ident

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


def older_install(rig, skill):
    path = rig.service.capabilities._path(-1, skill["id"])
    record = path.with_name(".raphael-source.json")
    info = json.loads(record.read_text(encoding="utf-8"))
    del info["installed_hash"]
    record.write_text(json.dumps(info), encoding="utf-8")
    return path


async def test_older_skills_keep_edits_made_in_raphael_and_update_clean_copies(rig, tmp_path):
    root = tmp_path / "reports"
    weather = skill_folder(root, "weather")
    weekly = skill_folder(root, "weekly")
    package = await imported(rig, root)
    edited, clean = package["skills"]
    older_install(rig, edited)
    path = older_install(rig, clean)
    mine = document("weather") + "\nCelsius only."
    await edit(rig, edited, mine)
    incoming = document("weather") + "\nInclude tomorrow."
    latest = document("weekly") + "\nAdd charts."
    (weather / "SKILL.md").write_bytes(incoming.encode())
    (weekly / "SKILL.md").write_bytes(latest.encode())
    after = await updated(rig, package)
    assert [s["name"] for s in after["skills"] if s.get("update_waiting")] == ["weather"]
    saved = await read(rig, edited)
    assert saved["text"] == mine and saved["skill"]["update_text"] == incoming
    assert (await read(rig, clean))["text"] == latest
    local = latest + "\nUse a pie chart."
    path.write_bytes(local.encode())
    (weekly / "SKILL.md").write_bytes((latest + "\nAdd a table.").encode())
    after = await updated(rig, package)
    assert all(s.get("update_waiting") for s in after["skills"])
    assert (await read(rig, clean))["text"] == local


@pytest.mark.parametrize("refreshed", ["New source text.", "First edit.", None])
async def test_an_old_edit_replaced_by_a_refresh_does_not_protect_the_current_copy(rig, tmp_path, refreshed):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    skill, = package["skills"]
    path = older_install(rig, skill)
    if refreshed is not None:
        await edit(rig, skill, document("weather") + "\nFirst edit.")
        await edit(rig, skill, document("weather") + "\nSecond edit.")
        (folder / "SKILL.md").write_bytes((document("weather") + "\n" + refreshed).encode())
        shutil.copyfile(folder / "SKILL.md", path)
    else:
        path.write_bytes((document("weather") + "\nChanged outside Raphael.").encode())
    latest = document("weather") + "\nNew forecast."
    (folder / "SKILL.md").write_bytes(latest.encode())
    after = await updated(rig, package)
    assert bool(after["skills"][0].get("update_waiting")) == (refreshed is None)
    expected = latest if refreshed is not None else document("weather") + "\nChanged outside Raphael."
    assert (await read(rig, skill))["text"] == expected


async def test_a_refresh_reads_the_journal_once_until_it_finds_the_older_edit_and_rename(rig, tmp_path, monkeypatch):
    root = tmp_path / "reports"
    for name in ("daily", "weather", "weekly"):
        skill_folder(root, name)
    package = await imported(rig, root)
    daily, weather, weekly = package["skills"]
    journal = rig.service.capabilities.homes.state(-1) / "journal"
    old = set(journal.glob("*.json"))
    await edit(rig, weather, document("weather") + "\nCelsius only.")
    await rig.call("skills.library.update", {"key": package["key"], "rename": {"id": weekly["id"], "name": "summary"}})
    older_install(rig, weather)
    older_install(rig, weekly)
    for name in ("daily", "weather", "weekly"):
        (root / name / "SKILL.md").write_bytes((document(name) + "\nNew step.").encode())
    (journal / "unreadable.json").mkdir()
    (journal / "unfinished.json").write_text('{"applied":', encoding="utf-8")
    (journal / "partial.json").write_text("null", encoding="utf-8")
    (journal / "missing.json").write_text(json.dumps({
        "applied": True, "path": f"skills/{weather['id']}/SKILL.md",
    }), encoding="utf-8")
    (journal / "pending.json").write_text(json.dumps({
        "applied": False, "path": f"skills/{weather['id']}/SKILL.md", "after_hash": "pending",
    }), encoding="utf-8")
    expected = sorted(set(journal.glob("*.json")) - old, reverse=True)
    reads = []
    original = Path.read_text
    loop = get_ident()

    def observe(path, *args, **kwargs):
        if path.parent == journal:
            reads.append(path)
            assert get_ident() != loop
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", observe)
    after = await updated(rig, package)
    assert reads == expected
    assert {s["name"] for s in after["skills"] if s.get("update_waiting")} == {"weather", "summary"}
    assert (await read(rig, daily))["text"].endswith("New step.")


async def test_updating_a_skill_with_an_installed_hash_does_not_read_the_journal(rig, tmp_path, monkeypatch):
    folder = skill_folder(tmp_path, "weather")
    package = await imported(rig, folder)
    (folder / "SKILL.md").write_bytes((document("weather") + "\nNew step.").encode())
    journal = rig.service.capabilities.homes.state(-1) / "journal"
    original = Path.glob

    def observe(path, *args, **kwargs):
        assert path != journal
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "glob", observe)
    assert not (await updated(rig, package))["skills"][0].get("update_waiting")
    assert (await read(rig, package["skills"][0]))["text"].endswith("New step.")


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


async def test_a_source_with_windows_line_ends_updates_like_any_other(rig, tmp_path):
    def write(text):
        (folder / "SKILL.md").write_bytes(text.replace("\n", "\r\n").encode("utf-8"))

    folder = skill_folder(tmp_path, "weather")
    write(document("weather"))
    package = await imported(rig, folder)
    skill, = package["skills"]
    await edit(rig, skill, document("weather") + "\nCelsius only.")
    source = document("weather") + "\nInclude tomorrow."
    write(source)
    pending, = (await updated(rig, package))["skills"]
    assert pending["update_waiting"]
    waiting = (await read(rig, skill))["skill"]["update_text"]
    assert waiting == source
    await edit(rig, skill, waiting, expected_hash=pending["revision"])
    answer = await read(rig, skill)
    assert answer["text"] == source and not answer["skill"].get("update_text")
    await edit(rig, skill, source + "\nKelvin too.")
    kept, = (await updated(rig, package))["skills"]
    assert not kept.get("update_waiting")
    assert (await read(rig, skill))["text"].endswith("Kelvin too.")


def test_local_revision_normalizes_only_skill_document_line_endings():
    from raphael_core.members.skill_updates import content_revision

    def revision(key, value):
        return content_revision([{key: value}])

    assert revision("SKILL.md", b"a\r\n") == revision("SKILL.md", b"a\n")
    assert revision("image", b"a\r\n") != revision("image", b"a\n")


@pytest.mark.parametrize("during_refresh", [False, True])
async def test_a_plugin_refresh_preserves_a_direct_edit_to_an_installed_document(rig, tmp_path, monkeypatch, during_refresh):
    folder = tmp_path / "desk"
    manifest = folder / ".claude-plugin/plugin.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({"name": "desk", "version": "1"}))
    skill_folder(folder / "skills", "weather")
    other = skill_folder(folder / "skills", "weekly")
    package = (await rig.call("skills.library.import", {"source": str(folder), "plugin": True}))["package"]
    skill = next(item for item in package["skills"] if item["name"].endswith("weather"))
    path = rig.service.capabilities.set_skill_path(skill["id"])
    edited = document("weather") + "\nKeep the units."
    (other / "SKILL.md").write_text(document("weekly") + "\nAdd charts.")
    if during_refresh:
        stage = rig.service.capabilities._write_set

        def change(plan):
            files = stage(plan)
            path.write_bytes(edited.encode())
            return files

        monkeypatch.setattr(rig.service.capabilities, "_write_set", change)
        with pytest.raises(RpcError, match="changed"):
            await updated(rig, package)
    else:
        path.write_bytes(edited.encode())
        await updated(rig, package)
    assert rig.service.capabilities.set_skill_path(skill["id"]).read_bytes() == edited.encode()
