import asyncio
import json
from threading import Event

from .test_skill_import_limits import skill_folder
from .test_skill_packages import document
from .test_skill_plugin_sources import make_folder, plugin


def descriptions(package):
    return sorted(skill["description"] for skill in package["skills"])


async def test_several_packages_update_at_once_and_each_finishes(rig, tmp_path, monkeypatch):
    folders = [skill_folder(tmp_path / name, name) for name in ("alpha", "beta", "gamma")]
    keys = [(await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]["key"] for folder in folders]
    for folder in folders:
        (folder / "SKILL.md").write_text(document(folder.name).replace("Guide to", "New guide to"), encoding="utf-8")
    held, fetch = asyncio.Event(), rig.service._refresh_documents

    async def slow(key, package):
        if key == keys[0]:
            await held.wait()
        return await fetch(key, package)

    monkeypatch.setattr(rig.service, "_refresh_documents", slow)
    first = asyncio.create_task(rig.call("skills.library.update", {"key": keys[0], "refresh": True}))
    await asyncio.sleep(0)
    others = await asyncio.gather(*(rig.call("skills.library.update", {"key": key, "refresh": True}) for key in keys[1:]))
    held.set()
    updated = [(await first)["package"], *(answer["package"] for answer in others)]
    assert [descriptions(package) for package in updated] == [[f"New guide to {name}"] for name in ("alpha", "beta", "gamma")]


async def test_several_plugins_update_at_once_and_each_finishes(rig, tmp_path, monkeypatch):
    cap = rig.service.capabilities
    keys = []
    for name in ("desk", "lab"):
        files = plugin()
        files[".claude-plugin/plugin.json"] = json.dumps({"name": name, "version": "1"}).encode()
        folder = make_folder(tmp_path / "plugins" / name, files)
        made = await rig.call("members.skills.import", {"member_id": 0, "shared": True, "plugin": True, "source": f"local:{folder}"})
        keys.append(f"set:{made['set']['id']}")
        (folder / ".claude-plugin/plugin.json").write_text(json.dumps({"name": name, "version": "2"}), encoding="utf-8")
    loop, entered, release = asyncio.get_running_loop(), asyncio.Event(), Event()
    snapshot = cap._local_plugin_snapshot

    def slow(source, update=False):
        if source.rstrip("/\\").endswith("desk"):
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(5)
        return snapshot(source, update)

    monkeypatch.setattr(cap, "_local_plugin_snapshot", slow)
    first = asyncio.create_task(rig.call("skills.library.update", {"key": keys[0], "refresh": True}))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        second = (await rig.call("skills.library.update", {"key": keys[1], "refresh": True}))["package"]
    finally:
        release.set()
    assert [(await first)["package"]["version"], second["version"]] == ["2", "2"]


async def test_two_updates_that_write_at_the_same_moment_both_land(rig, tmp_path, monkeypatch):
    folders = [skill_folder(tmp_path / name, name) for name in ("alpha", "beta")]
    keys = [(await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]["key"] for folder in folders]
    for folder in folders:
        (folder / "SKILL.md").write_text(document(folder.name).replace("Guide to", "New guide to"), encoding="utf-8")
    packages = rig.service.packages
    write = packages._write

    def slow(root, prepared, local):
        staged = write(root, prepared, local)
        Event().wait(0.2)
        return staged

    monkeypatch.setattr(packages, "_write", slow)
    answers = await asyncio.gather(*(rig.call("skills.library.update", {"key": key, "refresh": True}) for key in keys))
    assert [descriptions(answer["package"]) for answer in answers] == [["New guide to alpha"], ["New guide to beta"]]


async def test_a_switch_or_a_delete_on_another_package_while_an_update_writes_leaves_the_update_whole(rig, tmp_path, monkeypatch):
    folders = [skill_folder(tmp_path / name, name) for name in ("alpha", "beta", "gamma")]
    keys = [(await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]["key"] for folder in folders]
    (folders[0] / "SKILL.md").write_text(document("alpha").replace("Guide to", "New guide to"), encoding="utf-8")
    loop, entered, release = asyncio.get_running_loop(), asyncio.Event(), Event()
    write = rig.service.packages._write

    def slow(root, prepared, local):
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5)
        return write(root, prepared, local)

    monkeypatch.setattr(rig.service.packages, "_write", slow)
    update = asyncio.create_task(rig.call("skills.library.update", {"key": keys[0], "refresh": True}))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        switched = asyncio.create_task(rig.call("skills.library.update", {"key": keys[1], "enabled": False}))
        deleted = asyncio.create_task(rig.call("skills.library.delete", {"key": keys[2]}))
        await asyncio.sleep(0.05)
    finally:
        release.set()
    assert descriptions((await update)["package"]) == ["New guide to alpha"]
    assert (await switched)["package"]["enabled"] is False and (await deleted)["deleted"] is True
