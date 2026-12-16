import asyncio
import json
from threading import Event

import httpx
import pytest

from raphael_core.members import skill_plugins
from raphael_core.protocol import RpcError
from .github_fake import FakeGitHub
from .test_skill_git import FakeGit
from .test_skill_import_limits import skill_folder
from .test_skill_packages import archive, document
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


@pytest.mark.parametrize("picked", ["skills/write", "skills/write/SKILL.md"])
async def test_a_local_skill_picked_inside_a_plugin_keeps_its_kind_and_shared_files(rig, tmp_path, picked):
    folder = make_folder(tmp_path / "desk", plugin())
    package = (await rig.call("skills.library.import", {"source": f"local:{folder / picked}"}))["package"]
    assert package["kind"] == "single"
    info = rig.service.capabilities._path(-1, package["skills"][0]["id"]).with_name(".raphael-source.json")
    saved = json.loads(info.read_text(encoding="utf-8"))
    assert not saved.get("plugin_manifest")
    info.write_text(json.dumps({**saved, "plugin_manifest": True}), encoding="utf-8")
    assert (await rig.call("skills.library.list", {}))["packages"] == [package]
    (folder / "docs/readme.md").write_bytes(b"Changed")
    updated = (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"]
    assert updated == package and not json.loads(info.read_text(encoding="utf-8")).get("plugin_manifest")
    assert rig.service.skill_file(0, "write", "_plugin/docs/readme.md") == "Changed"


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


SKILL_LINKS = [
    "https://github.com/owner/skills/blob/main/skills/write/SKILL.md",
    "https://raw.githubusercontent.com/owner/skills/main/skills/write/SKILL.md",
    "https://github.com/owner/skills/tree/feature/docs/skills/write",
    "owner/skills/skills/write",
    "https://skills.sh/owner/skills/write",
]


@pytest.mark.parametrize("source", SKILL_LINKS)
async def test_one_skill_link_inside_a_plugin_stays_a_skill_on_import_and_refresh(rig, monkeypatch, source):
    github = FakeGitHub(monkeypatch)
    files = {"skills/write/SKILL.md": (document("write") + "\nRead ${CLAUDE_PLUGIN_ROOT}/guide.md").encode(),
             "skills/read/SKILL.md": document("read").encode(), "guide.md": b"First"}
    github.add("owner/skills", files, refs=("feature/docs",))
    package = (await rig.call("skills.library.import", {"source": source}))["package"]
    assert package["kind"] == "single"
    files[".claude-plugin/plugin.json"] = b'{"name":"desk"}'
    for guide in ("Second", "Third"):
        github.add("owner/skills", {**files, "guide.md": guide.encode()}, refs=("feature/docs",))
        updated = (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"]
        assert updated["kind"] == "single" and updated["skills"] == package["skills"]
        assert "/_plugin/guide.md" in rig.service.skill_read(0, "write")
        assert rig.service.skill_file(0, "write", "_plugin/guide.md") == guide
    await rig.call("skills.library.delete", {"key": package["key"]})
    assert (await rig.call("skills.library.import", {"source": source}))["package"]["kind"] == "single"


async def test_a_skill_folder_refresh_cannot_replace_a_missing_document_with_other_skills(rig, monkeypatch):
    github = FakeGitHub(monkeypatch)
    github.add("owner/skills", {"skills/write/SKILL.md": document("write").encode()})
    source = "https://github.com/owner/skills/tree/main/skills/write"
    package = (await rig.call("skills.library.import", {"source": source}))["package"]
    github.add("owner/skills", {f"skills/write/{name}/SKILL.md": document(name).encode() for name in ("read", "check")})
    with pytest.raises(RpcError, match="SKILL.md"):
        await rig.call("skills.library.update", {"key": package["key"], "refresh": True})
    assert (await rig.call("skills.library.list", {}))["packages"] == [package]


async def test_a_named_skill_does_not_expand_when_another_plugin_adds_a_folder_with_the_same_name(rig, monkeypatch):
    github = FakeGitHub(monkeypatch)
    files = {"tools/skills/write/SKILL.md": document("write").encode(), "tools/.claude-plugin/plugin.json": b'{"name":"tools"}'}
    github.add("owner/skills", files)
    package = (await rig.call("skills.library.import", {"source": "https://skills.sh/owner/skills/write"}))["package"]
    github.add("owner/skills", {**files, "other/skills/write/SKILL.md": document("other-write").encode(),
                                "other/.claude-plugin/plugin.json": b'{"name":"other"}'})
    updated = (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"]
    assert updated == package and updated["kind"] == "single"


@pytest.mark.parametrize("source", SKILL_LINKS)
async def test_listing_recovers_a_single_skill_with_an_old_plugin_flag_without_a_refresh(rig, monkeypatch, source):
    github = FakeGitHub(monkeypatch)
    github.add("owner/skills", {"skills/write/SKILL.md": document("write").encode(),
                                ".claude-plugin/plugin.json": b'{"name":"desk"}'}, refs=("feature/docs",))
    package = (await rig.call("skills.library.import", {"source": source, "access": []}))["package"]
    info = rig.service.capabilities._path(-1, package["skills"][0]["id"]).with_name(".raphael-source.json")
    saved = json.loads(info.read_text(encoding="utf-8"))
    assert not saved.get("plugin_manifest")
    info.write_text(json.dumps({**saved, "plugin_manifest": True}), encoding="utf-8")
    github.requests.clear()
    assert (await rig.call("skills.library.list", {}))["packages"] == [package]
    assert not github.requests
    await rig.call("skills.library.delete", {"key": package["key"]})
    whole = (await rig.call("skills.library.import", {"source": "owner/skills", "plugin": False}))["package"]
    assert whole["kind"] == "plugin"
    assert (await rig.call("skills.library.update", {"key": whole["key"], "refresh": True}))["package"]["kind"] == "plugin"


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


@pytest.mark.parametrize("prefix", ["", "write/"])
async def test_an_archive_with_a_skill_at_its_root_stays_a_skill_even_with_a_manifest(rig, tmp_path, prefix):
    path = tmp_path / "write.zip"
    path.write_bytes(archive([(prefix + "SKILL.md", document("write").encode()),
                              (prefix + ".claude-plugin/plugin.json", b'{"name":"desk"}')]))
    package = (await rig.call("skills.library.import", {"source": f"local:{path}"}))["package"]
    assert package["kind"] == "single"
    assert (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"] == package


@pytest.mark.parametrize("source", ["folder", "archive", "git", "github", "github-folder"])
async def test_a_refresh_keeps_the_imported_kind_when_a_manifest_appears_or_disappears(rig, tmp_path, monkeypatch, source):
    files = {"skills/write/SKILL.md": document("write").encode()}
    manifest = ".claude-plugin/plugin.json"
    folder = tmp_path / "desk"
    if source == "git":
        rig.service.member_folders = lambda member: (tmp_path / "work", tmp_path / "team")
        FakeGit(monkeypatch, files=files)
    if source.startswith("github"):
        github = FakeGitHub(monkeypatch)

    def publish():
        if source == "git":
            return "git@gitlab.example.com:group/desk.git"
        if source.startswith("github"):
            prefix = "plugins/desk/" if source == "github-folder" else ""
            github.add("owner/desk", {prefix + path: data for path, data in files.items()})
            return "https://github.com/owner/desk" + ("/tree/main/plugins/desk" if prefix else "")
        if source == "archive":
            path = folder.with_suffix(".zip")
            path.write_bytes(archive(files.items()))
            return f"local:{path}"
        (folder / manifest).unlink(missing_ok=True)
        return f"local:{make_folder(folder, files)}"

    single = (await rig.call("skills.library.import", {"source": publish()}))["package"]
    assert single["kind"] == "single"
    files[manifest] = b'{"name":"desk"}'
    files["skills/write/SKILL.md"] += b" Changed."
    publish()
    updated = (await rig.call("skills.library.update", {"key": single["key"], "refresh": True}))["package"]
    assert updated == single and "Changed." in rig.service.skill_read(0, "write")
    await rig.call("skills.library.delete", {"key": single["key"]})

    whole = (await rig.call("skills.library.import", {"source": publish()}))["package"]
    assert whole["kind"] == "plugin"
    if whole["updatable"]:
        assert (await rig.call("skills.library.update", {"key": whole["key"], "refresh": True}))["package"]["kind"] == "plugin"
    await rig.call("skills.library.delete", {"key": whole["key"]})

    package = (await rig.call("skills.library.import", {"source": publish(), "plugin": False}))["package"]
    assert package["kind"] == "plugin"
    del files[manifest]
    publish()
    assert (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"] == package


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
