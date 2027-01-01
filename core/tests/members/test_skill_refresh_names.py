import pytest


def write(root, name, title, body="Body."):
    (root / name).mkdir(parents=True, exist_ok=True)
    (root / name / "SKILL.md").write_text(f"---\nname: {title}\ndescription: Guide to {title}\n---\n{body}", encoding="utf-8")


async def imported(rig, folder):
    return (await rig.call("skills.library.import", {"source": f"local:{folder}"}))["package"]


async def updated(rig, package):
    return (await rig.call("skills.library.update", {"key": package["key"], "refresh": True}))["package"]


@pytest.mark.parametrize("title", ["天氣", "PDF Tools", "weather-report"])
async def test_a_renamed_skill_keeps_its_new_name_after_an_update(rig, tmp_path, title):
    write(tmp_path, "one", title)
    package = await imported(rig, tmp_path / "one")
    [skill] = package["skills"]
    await rig.call("skills.library.update", {"key": package["key"], "rename": {"id": skill["id"], "name": "forecast"}})
    write(tmp_path, "one", title, "New body.")
    assert [(each["id"], each["name"]) for each in (await updated(rig, package))["skills"]] == [(skill["id"], "forecast")]
    assert "New body." in rig.service.capabilities.read_skill(0, "forecast")


@pytest.mark.parametrize("titles", [("股票", "天氣", "新聞"), ("stocks", "weather", "news")])
async def test_the_skill_that_was_switched_off_is_the_one_that_stays_off(rig, tmp_path, titles):
    root = tmp_path / "pack"
    added, kept, unwanted = titles
    write(root, "b", kept)
    write(root, "c", unwanted)
    package = await imported(rig, root)
    chosen = next(skill["id"] for skill in package["skills"] if unwanted in skill["description"])
    await rig.call("skills.library.update", {"key": package["key"], "skill": {"id": chosen, "enabled": False}})
    write(root, "a", added)
    switches = {skill["description"].removeprefix("Guide to "): skill["enabled"] for skill in (await updated(rig, package))["skills"]}
    assert switches == {added: True, kept: True, unwanted: False}


async def test_a_skill_installed_before_source_names_were_saved_keeps_its_switch(rig, tmp_path):
    import json

    root = tmp_path / "pack"
    write(root, "b", "天氣")
    package = await imported(rig, root)
    [skill] = package["skills"]
    path = rig.service.capabilities._path(-1, skill["id"])
    info = path.with_name(".raphael-source.json")
    saved = json.loads(info.read_text(encoding="utf-8"))
    info.write_text(json.dumps({k: v for k, v in saved.items() if k not in ("upstream_name", "renamed")}), encoding="utf-8")
    await rig.call("skills.library.update", {"key": package["key"], "skill": {"id": skill["id"], "enabled": False}})
    write(root, "a", "新聞")
    for _ in range(2):
        after = await updated(rig, package)
        current = next(s for s in after["skills"] if s["id"] == skill["id"])
        assert current == {**skill, "enabled": False}
        assert "name: 天氣" in path.read_text(encoding="utf-8")
