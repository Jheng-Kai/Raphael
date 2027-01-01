import base64
import json

import pytest

from .test_skill_clash import versioned
from .test_skill_packages import archive, document, upload


def files_of(plugin, skill, manifest=True):
    return {**({".claude-plugin/plugin.json": json.dumps({"name": plugin, "version": "1"}).encode()} if manifest else {}),
            f"skills/{skill}/SKILL.md": document(skill).encode(), f"skills/{skill}-more/SKILL.md": document(f"{skill}-more").encode()}


def dropped(plugin, skill, tmp_path, **options):
    return {"files": [{"path": f"{plugin}/{path}", "data": base64.b64encode(data).decode()}
                      for path, data in files_of(plugin, skill, **options).items()]}


def zipped(plugin, skill, tmp_path):
    return upload("plugin.zip", archive(files_of(plugin, skill).items()))


def picked(plugin, skill, tmp_path):
    for path, data in files_of(plugin, skill).items():
        (tmp_path / plugin / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / plugin / path).write_bytes(data)
    return {"source": f"local:{tmp_path / plugin}"}


def without_manifest(plugin, skill, tmp_path):
    return dropped(plugin, skill, tmp_path, manifest=False)


@pytest.mark.parametrize("bring", [dropped, zipped, picked, without_manifest],
                         ids=["dropped_folder", "same_zip_name", "picked_folder", "dropped_without_manifest"])
async def test_a_second_different_plugin_can_be_imported(rig, tmp_path, bring):
    await rig.call("skills.library.import", bring("desk", "write", tmp_path))
    await rig.call("skills.library.import", bring("lab", "measure", tmp_path))
    assert sorted(package["name"] for package in (await rig.call("skills.library.list", {}))["packages"]) == ["desk", "lab"]


@pytest.mark.parametrize("asked", ["path", "plugin_option", "installed_version_path"])
async def test_a_plugin_brought_from_a_cli_cache_can_be_updated(rig, tmp_path, asked):
    source = versioned(rig.service.capabilities, tmp_path, "1.0.0")
    params = {"text": source.removeprefix("local:")} if asked != "plugin_option" else {"source": source, "plugin": True}
    package = (await rig.call("skills.library.import", params))["package"]
    if asked == "installed_version_path":
        with rig.conn:
            rig.conn.execute("UPDATE skill_sets SET identity=source")
    versioned(rig.service.capabilities, tmp_path, "1.1.0")
    [listed] = (await rig.call("skills.library.list", {"check": True}))["packages"]
    assert listed["updatable"] and listed["latest"] is False
    updated = (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"]
    assert updated["version"] == "1.1.0"
    assert updated["key"] == package["key"]
    assert [s["id"] for s in updated["skills"]] == [s["id"] for s in package["skills"]]


async def test_the_same_plugin_in_a_different_archive_is_not_installed_twice(rig, tmp_path):
    from raphael_core.protocol import RpcError

    await rig.call("skills.library.import", dropped("desk", "write", tmp_path))
    with pytest.raises(RpcError, match="taken"):
        await rig.call("skills.library.import", zipped("desk", "read", tmp_path))
    [package] = (await rig.call("skills.library.list", {}))["packages"]
    assert sorted(skill["name"] for skill in package["skills"]) == ["write", "write-more"]
