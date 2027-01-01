import json
import shutil
from contextlib import closing

from raphael_core.brain import db

from .conftest import Rig
from .test_skill_deletions import remove
from .test_skill_import_limits import skill_folder
from .test_skill_refresh_names import updated


async def test_upgrade_from_132_keeps_packages_and_plugin_access_and_remembers_only_later_deletions(tmp_path, monkeypatch):
    path = tmp_path / "team.db"
    tools, desk = tmp_path / "tools", tmp_path / "desk"
    for name in ("deploy", "lint", "build"):
        skill_folder(tools, name)
        skill_folder(desk / "skills", name)
    (desk / ".claude-plugin").mkdir()
    (desk / ".claude-plugin/plugin.json").write_text('{"name":"desk","version":"1"}', encoding="utf-8")
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 132)
        database = db.connect(path)
    with closing(database) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 132
        with conn:
            conn.execute("INSERT INTO skill_packages(key,name,source,access) VALUES ('pack:tools','tools',?,'[0]')", (f"local:{tools}",))
            conn.execute("INSERT INTO skill_sets(identity,name,version,source,description,folder,metadata) "
                         "VALUES (?,'desk','1',?,'','skills/desk','{}')", (f"local:{desk}", f"local:{desk}"))
            conn.execute("UPDATE skill_packages SET access='[0]' WHERE key='set:1'")
            for name in ("deploy", "lint", "build"):
                conn.execute("INSERT INTO member_skills(member_id,name,description,source,package_key,enabled) "
                             "VALUES (-1,?,'Guide',?,'pack:tools',?)", (name, f"local:{tools}", name != "lint"))
                conn.execute("INSERT INTO member_skills(member_id,name,description,source,set_id,set_key,set_kind,enabled) "
                             "VALUES (-1,?,'Guide','plugin:desk',1,?,'skill',?)", ("desk:" + name, "skills/" + name, name != "lint"))
            conn.execute("DELETE FROM member_skills WHERE name IN ('deploy','desk:deploy')")
            conn.execute("INSERT INTO member_skills(member_id,name,description,source) VALUES (-1,'notes','Notes','pasted text')")
        home = tmp_path / "local/shared/skills"
        shutil.copytree(desk, home / "desk")
        shutil.rmtree(home / "desk/skills/deploy")
        for row in conn.execute("SELECT id,name FROM member_skills WHERE package_key='pack:tools'"):
            folder = home / str(row["id"])
            shutil.copytree(tools / row["name"], folder)
            info = {"source": f"local:{tools}", "origin": "source", "files": []}
            (folder / ".raphael-source.json").write_text(json.dumps(info), encoding="utf-8")
        kept = [tuple(row) for row in conn.execute("SELECT * FROM member_skills ORDER BY id")]
    with closing(db.connect(path)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION >= 135
        assert [tuple(row) for row in conn.execute("SELECT * FROM member_skills ORDER BY id")] == kept
        rig = Rig(conn, tmp_path)
        try:
            packages = {p["key"]: p for p in (await rig.call("skills.library.list", {}))["packages"]}
            assert sorted(p["name"] for p in packages.values()) == ["desk", "notes", "tools"]
            for key in ("pack:tools", "set:1"):
                package = packages[key]
                assert package["access"] == [0]
                assert {s["name"]: s["enabled"] for s in package["skills"]} == {"lint": False, "build": True}
                await remove(rig, package, "build")
        finally:
            await rig.close()
    with closing(db.connect(path)) as conn:
        rig = Rig(conn, tmp_path)
        try:
            for key in ("pack:tools", "set:1"):
                after = await updated(rig, packages[key])
                assert after["access"] == [0]
                assert {s["name"]: s["enabled"] for s in after["skills"]} == {"lint": False, "deploy": True}
            assert not conn.execute("PRAGMA foreign_key_check").fetchall()
        finally:
            await rig.close()
