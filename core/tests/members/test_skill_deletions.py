import json

import pytest

from .test_skill_import_limits import skill_folder
from .test_skill_packages import document
from .test_skill_refresh_names import imported, updated


def usable(service, member_id=0):
    return sorted(skill["name"] for skill in service.capabilities.skills(member_id, details=False))


@pytest.mark.parametrize("kind", ["package", "plugin"])
@pytest.mark.parametrize("action", ["delete", "control_switch_off"])
async def test_a_skill_the_owner_deleted_stays_deleted_after_an_update(rig, tmp_path, kind, action):
    root = tmp_path / "tools"
    for name in ("deploy", "lint"):
        skill_folder(root / "skills", name)
    if kind == "plugin":
        (root / ".claude-plugin").mkdir()
        (root / ".claude-plugin/plugin.json").write_text(json.dumps({"name": "tools", "version": "1"}), encoding="utf-8")
    package = await imported(rig, root)
    unwanted = next(skill["id"] for skill in package["skills"] if skill["name"] == "deploy")
    if action == "delete":
        await rig.call("skills.library.delete", {"key": package["key"], "skill": unwanted})
    else:
        await rig.call("skills.library.update", {"key": package["key"], "skill": {"id": unwanted, "enabled": False}})
    assert usable(rig.service) == ["lint"]
    (root / "skills/lint/SKILL.md").write_text(document("lint") + "\nNew step.", encoding="utf-8")
    await updated(rig, package)
    assert "New step." in rig.service.skill_read(0, "tools:lint" if kind == "plugin" else "lint")
    assert usable(rig.service) == ["lint"]


@pytest.mark.parametrize("plugin", [False, True])
async def test_a_deleted_skill_stays_out_when_its_source_changes_the_name_or_folder(rig, tmp_path, plugin):
    root = tmp_path / "tools"
    gone = skill_folder(root / "skills", "deploy", {"notes.md": "Private steps"})
    skill_folder(root / "skills", "lint")
    if plugin:
        (root / ".claude-plugin").mkdir()
        (root / ".claude-plugin/plugin.json").write_text('{"name":"tools"}', encoding="utf-8")
    package = await imported(rig, root)
    assert package["key"].startswith("set:") == plugin
    await remove(rig, package, "deploy")
    (gone / "SKILL.md").write_text(document("ship"), encoding="utf-8")
    skill_folder(root / "skills", "build")
    assert sorted(s["name"] for s in (await updated(rig, package))["skills"]) == ["build", "lint"]
    (gone / "SKILL.md").write_text(document("deploy"), encoding="utf-8")
    gone.rename(gone.with_name("release"))
    after = await updated(rig, package)
    assert sorted(s["name"] for s in after["skills"]) == ["build", "lint"]
    if plugin:
        saved = rig.service.capabilities.plugin_root(int(package["key"][4:]))
        assert not (saved / "skills/release").exists()


async def remove(rig, package, name):
    skill = next(s["id"] for s in package["skills"] if s["name"] == name)
    return await rig.call("skills.library.delete", {"key": package["key"], "skill": skill})


async def test_an_explicit_import_can_reuse_a_deleted_name_and_keep_its_own_access(rig, tmp_path):
    member = (await rig.call("members.create", {"name": "Writer"}))["member"]["id"]
    root = tmp_path / "tools"
    folder = skill_folder(root, "pdf-read")
    skill_folder(root, "pdf-fill")
    first = await imported(rig, root)
    await remove(rig, first, "pdf-read")
    second = (await rig.call("skills.library.import", {"source": f"local:{folder}", "access": [member]}))["package"]
    assert first["key"] != second["key"]
    await updated(rig, first)
    assert usable(rig.service) == ["pdf-fill"]
    assert usable(rig.service, member) == ["pdf-fill", "pdf-read"]
    assert "package" not in await remove(rig, second, "pdf-read")
    assert usable(rig.service, member) == ["pdf-fill"]
    await rig.call("skills.library.delete", {"key": first["key"]})
    assert len((await imported(rig, root))["skills"]) == 2


async def test_the_same_source_in_a_members_private_skills_keeps_its_own_copy(rig, tmp_path):
    member = (await rig.call("members.create", {"name": "Writer"}))["member"]["id"]
    root = tmp_path / "tools"
    for name in ("deploy", "lint"):
        skill_folder(root, name)
    package = (await rig.call("skills.library.import", {"source": f"local:{root}", "access": [0]}))["package"]
    await rig.call("members.skills.import", {"member_id": member, "source": f"local:{root}"})
    await remove(rig, package, "deploy")
    await updated(rig, package)
    assert usable(rig.service) == ["lint"]
    assert usable(rig.service, member) == ["deploy", "lint"]


@pytest.mark.parametrize("legacy", [False, True])
async def test_deleting_a_skill_remembers_its_original_title(rig, tmp_path, legacy):
    from .test_skill_refresh_names import write

    root = tmp_path / "reports"
    write(root, "one", "Daily Report")
    write(root, "two", "weekly")
    package = await imported(rig, root)
    skill = next(s for s in package["skills"] if s["name"] == "daily-report")
    if legacy:
        rig.service.capabilities._path(-1, skill["id"]).with_name(".raphael-source.json").unlink()
        await remove(rig, package, "daily-report")
    else:
        renamed = (await rig.call("skills.library.update", {"key": package["key"], "rename": {"id": skill["id"], "name": "today"}}))["package"]
        await remove(rig, renamed, "today")
    (root / "one").rename(root / "new")
    await updated(rig, package)
    assert usable(rig.service) == ["weekly"]


async def test_explicitly_adding_a_skill_back_to_a_group_keeps_it_on_the_next_update(rig, tmp_path):
    folder = skill_folder(tmp_path, "pdf-read")
    await imported(rig, folder)
    group = await imported(rig, skill_folder(tmp_path, "pdf-fill"))
    await remove(rig, group, "pdf-read")
    assert (await imported(rig, folder))["key"] == group["key"]
    await updated(rig, group)
    assert usable(rig.service) == ["pdf-fill", "pdf-read"]


async def test_a_plugin_update_leaves_out_deleted_commands_and_keeps_nested_skills(rig, tmp_path):
    from .test_skill_clash import NESTED, plugin_at

    cap = rig.service.capabilities
    source = plugin_at(cap, tmp_path, "market", {**NESTED, "commands/check.md": "Check the results."})
    package = (await rig.call("skills.library.import", {"source": source}))["package"]
    await remove(rig, package, "check")
    await remove(rig, package, "outer")
    assert [s["name"] for s in (await updated(rig, package))["skills"]] == ["inner"]
    root = cap.plugin_root(int(package["key"][4:]))
    assert not (root / "commands/check.md").exists()
    assert not (root / "skills/outer/notes.md").exists()
    assert (root / "skills/outer/inner/data.txt").read_bytes() == b"inner data"
