from pathlib import Path
from threading import get_ident

import pytest

from raphael_core.agent.cli import loop
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Event, _stage_skills
from raphael_core.members import capabilities, project_skills
from raphael_core.members.store import MemberError

from .test_narration import chat, typed, use
from .test_owner_files import _link_folder
from .test_service import make_rig  # noqa: F401
from .test_skill_context import answer, members_for, sent


def skill(folder, source, name, description, body="Read the project procedure.", when=""):
    path = folder / source / "skills" / name / "SKILL.md"
    path.parent.mkdir(parents=True)
    timing = f"when_to_use: {when}\n" if when else ""
    path.write_text(f"---\nname: {name}\ndescription: {description}\n{timing}---\n{body}\n", encoding="utf-8")
    return path.parent


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "repository"
    chosen = root / "app" / "src"
    deploy = skill(chosen, ".claude", "deploy", "Deploy the project", when="After a review")
    skill(chosen, ".agents", "lint", "Lint the project")
    skill(chosen.parent, ".claude", "test-app", "Test the app")
    skill(root, ".agents", "check-root", "Check the repository")
    skill(root, ".claude", "lint", "Lint the repository root")
    (root / ".git").write_text("gitdir: ../main/.git/worktrees/repository\n", encoding="utf-8")
    skill(chosen / "nested", ".claude", "lazy", "Lazy skill")
    skill(tmp_path, ".agents", "above-root", "Above the repository")
    other = tmp_path / "other"
    skill(other, ".agents", "foreign", "A different project's skill")
    _link_folder(deploy.parent / "escaped", other / ".agents" / "skills" / "foreign")
    return chosen, deploy, other


def choose(rig, chosen, other):
    rig.settings.set("project_folders", [str(chosen), str(other)])
    rig.settings.set("member_work_folder", {"0": str(chosen)})


async def test_project_skills_join_the_api_listing_only_for_the_chosen_project(make_rig, client, tmp_path, project, monkeypatch):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen, _, other = project
    choose(rig, chosen, other)
    opened = []
    original_open = Path.open

    def track_open(path, *args, **kwargs):
        if path.name == "SKILL.md":
            opened.append(path.resolve())
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", track_open)
    client.chats = [chat("Listing.", use("skills_list", {})), answer("Done."), answer("Done."), answer("Done.")]
    await typed(rig, "Check the release.")
    prompt = sent(client)
    for description in ("Deploy the project After a review", "Lint the project", "Test the app", "Check the repository"):
        assert description in prompt
    assert "Lint the repository root" not in prompt
    assert any(message["role"] == "tool" and "Deploy the project After a review" in message["content"]
               for call in client.chat_calls for message in call["messages"])
    for name in ("lazy", "above-root", "foreign", "escaped"):
        assert name not in {item["name"] for item in members.enabled_skill_summaries(0)}
        assert await members.skill_read_async(0, name) is None
    rig.settings.set("project_folders", [str(other)])
    await typed(rig, "Check the release again.")
    assert "Deploy the project" not in sent(client) and await members.skill_read_async(0, "deploy") is None
    rig.settings.set("member_work_folder", {})
    await typed(rig, "Check the release once more.")
    assert "Enabled skills" not in sent(client) and await members.skill_read_async(0, "lint") is None
    assert opened and not any(path.is_relative_to(other.resolve()) for path in opened)


async def test_project_skill_read_stays_in_its_folder_and_a_member_skill_wins(make_rig, client, tmp_path, project):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen, deploy, other = project
    choose(rig, chosen, other)
    (deploy / "notes.md").write_text("Project deployment notes", encoding="utf-8")
    (deploy / ".env").write_text("Hidden value", encoding="utf-8")
    (deploy / "vault").mkdir()
    (deploy / "vault" / "data.txt").write_text("Hidden value", encoding="utf-8")
    (deploy / "raphael.db").write_text("Hidden value", encoding="utf-8")
    _link_folder(deploy / "outside", other / ".agents" / "skills" / "foreign")
    client.chats = [chat("Reading.", use("skill_read", {"name": "deploy", "reference": "notes.md"})), answer("Done.")]
    await typed(rig, "Check the release instructions.")
    assert "Project deployment notes" in sent(client)
    assert "Read the project procedure." in await members.skill_read_async(0, "deploy")
    for reference in ("../escaped/SKILL.md", "outside/SKILL.md", ".env", "vault/data.txt", "raphael.db", str(other / "a.md")):
        with pytest.raises(MemberError):
            await members.skill_file_async(0, "deploy", reference)
    members.capabilities.keep_skill(0, "upload", "---\nname: deploy\ndescription: Member deployment\n---\nMember procedure.")
    assert [item["description"] for item in members.enabled_skill_summaries(0) if item["name"] == "deploy"] == ["Member deployment"]
    assert "Member procedure." in await members.skill_read_async(0, "deploy")
    with pytest.raises(MemberError):
        await members.skill_file_async(0, "deploy", "notes.md")


async def test_cli_turn_stages_chosen_project_skills_through_the_native_paths(make_rig, tmp_path, project, monkeypatch):
    loaded = {}

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            paths, skills, _ = _stage_skills(tmp_path / "staged", kwargs["skills"])
            loaded.update((item["name"], Path(path).read_text(encoding="utf-8")) for item, path in zip(skills, paths, strict=True))
            yield Event("final", "Done.")

        async def interrupt(self):
            pass

    monkeypatch.setattr(loop, "Driver", Driver)
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["never-spawn"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    brains._models["codex"] = [{"id": "cli:codex:deep"}]
    rig = make_rig(cli_brains=brains)
    members = await members_for(rig, tmp_path / "state")
    chosen, deploy, other = project
    choose(rig, chosen, other)
    members.capabilities.keep_skill(0, "upload", "---\nname: lint\ndescription: Member linting\n---\nMember procedure.")
    (deploy / "notes.md").write_text("Project deployment notes", encoding="utf-8")
    (deploy / ".env").write_text("Hidden value", encoding="utf-8")
    _link_folder(deploy / "outside", other / ".agents" / "skills" / "foreign")
    rig.settings.set("agent_model", "cli:codex:deep")
    await typed(rig, "Check the release.")
    assert set(loaded) == {"deploy", "lint", "test-app", "check-root"}
    assert "Member procedure." in loaded["lint"] and "Deploy the project" in loaded["deploy"]
    [notes] = list((tmp_path / "staged").rglob("notes.md"))
    assert notes.read_text(encoding="utf-8") == "Project deployment notes"
    assert not list((tmp_path / "staged").rglob(".env"))
    assert not list((tmp_path / "staged").rglob("outside"))


def test_cli_staging_redacts_all_project_text_and_preserves_binary_files(tmp_path):
    secret = "sk-or-v1-" + "a" * 64
    folder = skill(tmp_path, ".agents", "deploy", "Deploy", f"Document key {secret}")
    (folder / "references").mkdir()
    (folder / "references" / "notes.md").write_text(f"Reference key {secret}", encoding="utf-8-sig")
    binary = b"\x00\xff" + secret.encode()
    (folder / "asset.bin").write_bytes(binary)

    paths, _, skipped = _stage_skills(tmp_path / "staged", [
        {"name": "deploy", "path": str(folder / "SKILL.md"), "project": True},
    ])

    [document] = map(Path, paths)
    assert not skipped
    assert "Document key [redacted]" in document.read_text(encoding="utf-8")
    assert (document.parent / "references" / "notes.md").read_text(encoding="utf-8-sig") == "Reference key [redacted]"
    assert (document.parent / "asset.bin").read_bytes() == binary


@pytest.mark.parametrize("change", ["removed", "invalid-utf8", "lowercase"])
async def test_cli_staging_skips_a_project_skill_whose_document_changed(make_rig, tmp_path, change):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    broken = skill(chosen, ".agents", "broken", "First skill") / "SKILL.md"
    skill(chosen, ".agents", "healthy", "Second skill")
    choose(rig, chosen, tmp_path / "other")
    skills = await members.native_skills_async(0)
    assert [item["name"] for item in skills] == ["broken", "healthy"]
    if change == "invalid-utf8":
        broken.write_bytes(b"\xff")
    else:
        data = broken.read_bytes()
        broken.unlink()
        if change == "lowercase":
            broken.with_name("skill.md").write_bytes(data)

    paths, loaded, skipped = _stage_skills(tmp_path / "staged", skills)

    assert [item["name"] for item in loaded] == ["healthy"]
    assert [item["name"] for item in skipped] == ["broken"]
    [document] = map(Path, paths)
    assert "Second skill" in document.read_text(encoding="utf-8")


def test_project_discovery_keeps_the_skills_collected_before_the_entry_limit(tmp_path, monkeypatch):
    skill(tmp_path, ".agents", "first", "First skill")
    skill(tmp_path, ".agents", "second", "Second skill")
    skill(tmp_path, ".claude", "later", "Later source")
    monkeypatch.setattr(project_skills, "MAX_DISCOVERY_ENTRIES", 1)

    [(item, _)] = project_skills.project_documents(tmp_path, (), set())

    assert item["name"] in {"first", "second"}


@pytest.fixture
def discovery_threads(monkeypatch):
    threads = []
    discover = capabilities.project_documents

    def track(*args):
        threads.append(get_ident())
        yield from discover(*args)

    monkeypatch.setattr(capabilities, "project_documents", track)
    return threads


async def test_api_prompt_discovers_project_skills_off_the_event_loop(make_rig, client, tmp_path, discovery_threads):
    rig = make_rig()
    await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    skill(chosen, ".agents", "deploy", "Deploy the project")
    choose(rig, chosen, tmp_path / "other")
    client.chats = [answer("Done.")]

    await typed(rig, "Check the release.")

    assert "Deploy the project" in sent(client)
    assert discovery_threads and get_ident() not in discovery_threads


async def test_project_reference_lookup_discovers_skills_off_the_event_loop(make_rig, tmp_path, discovery_threads):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    folder = skill(chosen, ".agents", "deploy", "Deploy the project")
    (folder / "notes.md").write_text("Deployment notes", encoding="utf-8")
    choose(rig, chosen, tmp_path / "other")

    assert await members.skill_file_async(0, "deploy", "notes.md") == "Deployment notes"
    assert discovery_threads and get_ident() not in discovery_threads


async def test_skill_read_redacts_project_documents_and_references(make_rig, client, tmp_path):
    rig = make_rig()
    await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    doc_secret = "sk-or-v1-" + "b" * 64
    ref_secret = "sk-or-v1-" + "c" * 64
    folder = skill(chosen, ".agents", "deploy", "Deploy", f"Document key {doc_secret}")
    (folder / "notes.md").write_text(f"Reference key {ref_secret}", encoding="utf-8")
    choose(rig, chosen, tmp_path / "other")
    client.chats = [
        chat("Reading.", use("skill_read", {"name": "deploy"})), answer("Done."),
        chat("Reading.", use("skill_read", {"name": "deploy", "reference": "notes.md"})), answer("Done."),
    ]

    await typed(rig, "Check the release instructions.")
    await typed(rig, "Check the release notes.")

    tool_text = "\n".join(message["content"] for call in client.chat_calls
                          for message in call["messages"] if message["role"] == "tool")
    assert "Document key [redacted]" in tool_text and doc_secret not in tool_text
    assert "Reference key [redacted]" in tool_text and ref_secret not in tool_text


async def test_agents_skill_wins_over_claude_at_the_same_level(make_rig, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    skill(chosen, ".claude", "deploy", "Claude description", "Claude procedure.")
    skill(chosen, ".agents", "deploy", "Agents description", "Agents procedure.")
    choose(rig, chosen, tmp_path / "other")

    [summary] = members.enabled_skill_summaries(0)
    assert summary["description"] == "Agents description"
    assert "Agents procedure." in await members.skill_read_async(0, "deploy")


async def test_project_without_a_git_root_lists_only_the_chosen_folders_skills(make_rig, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "parent" / "chosen"
    skill(chosen.parent, ".agents", "parent-skill", "Parent description")
    skill(chosen, ".agents", "chosen-skill", "Chosen description")
    choose(rig, chosen, tmp_path / "other")

    assert [item["name"] for item in members.enabled_skill_summaries(0)] == ["chosen-skill"]
    assert await members.skill_read_async(0, "parent-skill") is None


async def test_discovery_never_opens_skills_of_an_unchosen_ancestor_project(make_rig, tmp_path, monkeypatch):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    root = tmp_path / "repository"
    ancestor = root / "projects"
    chosen = ancestor / "chosen"
    ancestor_skill = skill(ancestor, ".agents", "ancestor-skill", "Ancestor description") / "SKILL.md"
    skill(chosen, ".agents", "chosen-skill", "Chosen description")
    skill(root, ".agents", "root-skill", "Root description")
    (root / ".git").mkdir()
    choose(rig, chosen, ancestor)
    opened = []
    original_open = Path.open

    def track_open(path, *args, **kwargs):
        if path.name == "SKILL.md":
            opened.append(path.resolve())
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", track_open)

    assert {item["name"] for item in members.enabled_skill_summaries(0)} == {"chosen-skill", "root-skill"}
    assert await members.skill_read_async(0, "ancestor-skill") is None
    assert opened and ancestor_skill.resolve() not in opened


async def test_enabled_plugin_wins_a_project_skill_clash_and_disabled_member_skill_does_not(make_rig, tmp_path):
    rig = make_rig()
    members = await members_for(rig, tmp_path / "state")
    chosen = tmp_path / "project"
    skill(chosen, ".agents", "deploy", "Project deployment")
    skill(chosen, ".agents", "lint", "Project linting", "Project lint procedure.")
    choose(rig, chosen, tmp_path / "other")
    members.capabilities.install_set(f"local:{tmp_path / 'plugin'}", {
        ".claude-plugin/plugin.json": b'{"name":"fixture","version":"1.0.0"}',
        "skills/deploy/SKILL.md": b"---\nname: deploy\ndescription: Plugin deployment\n---\nPlugin procedure.",
    }, access="all")
    private = members.capabilities.keep_skill(0, "upload", "---\nname: lint\ndescription: Member linting\n---\nMember procedure.")
    members.capabilities.update_skill(0, private["id"], False)

    assert {item["slash_name"]: item["description"] for item in members.enabled_skill_summaries(0)} == {
        "fixture:deploy": "Plugin deployment",
        "lint": "Project linting",
    }
    assert "Plugin procedure." in await members.skill_read_async(0, "deploy")
    assert "Project lint procedure." in await members.skill_read_async(0, "lint")
