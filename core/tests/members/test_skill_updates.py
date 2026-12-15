import asyncio
import json
from threading import Event

import httpx

from raphael_core.members import skill_plugins
from .github_fake import FakeGitHub
from .test_skill_git import FakeGit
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


async def checked(rig):
    return {package["key"]: package.get("latest") for package in (await rig.call("skills.library.list", {"check": True}))["packages"]}


async def test_a_local_package_is_the_latest_until_its_folder_changes(rig, tmp_path):
    folder = skill_folder(tmp_path, "tidy", {"notes.md": "v1"})
    key = (await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]["key"]
    assert await checked(rig) == {key: True}
    assert "latest" not in (await rig.call("skills.library.list", {}))["packages"][0]
    (folder / "notes.md").write_text("v2", encoding="utf-8")
    assert await checked(rig) == {key: False}
    await rig.call("skills.library.update", {"key": key, "refresh": True})
    assert await checked(rig) == {key: True}


async def test_a_package_with_nothing_recorded_or_an_unreadable_source_is_never_called_the_latest(rig, tmp_path):
    folder = skill_folder(tmp_path, "tidy")
    package = (await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]
    info = rig.service.capabilities.homes.home(-1) / "skills" / str(package["skills"][0]["id"]) / ".raphael-source.json"
    kept = json.loads(info.read_text(encoding="utf-8"))
    info.write_text(json.dumps({k: v for k, v in kept.items() if k != "revision"}), encoding="utf-8")
    assert await checked(rig) == {package["key"]: None}
    info.write_text(json.dumps(kept), encoding="utf-8")
    (folder / "SKILL.md").unlink()
    assert await checked(rig) == {package["key"]: None}
    pasted = (await rig.call("skills.library.import", {"text": document("pasted")}))["package"]
    assert (await checked(rig))[pasted["key"]] is None


async def test_a_github_package_is_compared_by_its_own_folder_and_needs_no_download(rig, monkeypatch):
    github = FakeGitHub(monkeypatch)
    files = {"skills/alpha/SKILL.md": document("alpha").encode(), "skills/beta/SKILL.md": document("beta").encode()}
    github.add("owner/skills", files)
    key = (await rig.call("skills.library.import", {"source": "https://github.com/owner/skills/tree/main/skills/alpha"}))["package"]["key"]
    github.requests.clear()
    assert await checked(rig) == {key: True}
    assert not github.raw_requests() and len(github.requests) == 1
    github.add("owner/skills", {**files, "skills/beta/SKILL.md": document("beta").encode() + b"\nMore."})
    assert await checked(rig) == {key: True}
    github.add("owner/skills", {**files, "skills/alpha/SKILL.md": document("alpha").encode() + b"\nMore."})
    assert await checked(rig) == {key: False}
    github.fail["api.github.com"] = httpx.ConnectError("down")
    assert await checked(rig) == {key: None}
    del github.fail["api.github.com"]
    await rig.call("skills.library.update", {"key": key, "refresh": True})
    assert await checked(rig) == {key: True}


async def test_a_git_package_is_compared_by_the_remote_head(rig, monkeypatch, tmp_path):
    rig.service.member_folders = lambda member: (tmp_path / "work", tmp_path / "team")
    fake = FakeGit(monkeypatch, files={"skills/tidy/SKILL.md": document("tidy").encode()})
    key = (await rig.call("skills.library.import", {"text": "git@gitlab.example.com:group/repo.git"}))["package"]["key"]
    assert await checked(rig) == {key: True}
    assert any("ls-remote" in call[0] and call[0][-2:] == ["git@gitlab.example.com:group/repo.git", "HEAD"] for call in fake.calls)
    fake.remote = "b" * 40
    assert await checked(rig) == {key: False}
    fake.code, fake.stderr = 128, "ssh: Could not resolve hostname gitlab.example.com"
    assert await checked(rig) == {key: None}
    fake.code, fake.commit = 0, "b" * 40
    await rig.call("skills.library.update", {"key": key, "refresh": True})
    assert await checked(rig) == {key: True}


async def test_a_plugin_is_compared_by_its_marketplace_version_its_folder_or_its_github_source(rig, tmp_path, monkeypatch):
    folder = make_folder(tmp_path / "desk", plugin())
    local = await rig.call("members.skills.import", {"member_id": 0, "shared": True, "plugin": True, "source": f"local:{folder}"})
    local_key = f"set:{local['set']['id']}"
    github = FakeGitHub(monkeypatch)
    lab = plugin()
    lab[".claude-plugin/plugin.json"] = json.dumps({"name": "lab", "version": "1.0.0"}).encode()
    github.add("owner/lab", lab)
    remote = await rig.call("members.skills.import", {"member_id": 0, "shared": True, "plugin": True, "source": "owner/lab"})
    remote_key = f"set:{remote['set']['id']}"
    assert await checked(rig) == {local_key: True, remote_key: True}
    (folder / "skills/write/references/check.md").write_bytes(b"CHECK EDITED")
    github.add("owner/lab", {**lab, "skills/write/references/check.md": b"CHECK 2"})
    assert await checked(rig) == {local_key: False, remote_key: False}

    with rig.conn:
        rig.conn.execute("UPDATE skill_sets SET metadata=? WHERE id=?", (json.dumps({"marketplace": "owner/market"}), local["set"]["id"]))
    listed = {"version": "1.0.0"}

    async def version(repo, name):
        assert (repo, name) == ("owner/market", "desk")
        return listed["version"]

    monkeypatch.setattr(skill_plugins, "listed_version", version)
    assert (await checked(rig))[local_key] is True
    listed["version"] = "1.1.0"
    assert (await checked(rig))[local_key] is False
    listed["version"] = None
    assert (await checked(rig))[local_key] is None


async def test_a_marketplace_names_its_plugins_version_with_one_listing_call(monkeypatch):
    github = FakeGitHub(monkeypatch)
    manifest = {"name": "market", "plugins": [{"name": "desk", "version": "2.0.0", "source": "./plugins/desk"},
                                              {"name": "lab", "source": "./plugins/lab"}]}
    github.add("owner/market", {".claude-plugin/marketplace.json": json.dumps(manifest).encode(),
                                "plugins/lab/.claude-plugin/plugin.json": json.dumps({"name": "lab", "version": "3.1.0"}).encode()})
    assert await skill_plugins.listed_version("owner/market", "desk") == "2.0.0"
    assert len([url for url in github.requests if "api.github.com" in url]) == 1
    assert await skill_plugins.listed_version("owner/market", "lab") == "3.1.0"
    assert await skill_plugins.listed_version("owner/market", "gone") is None
