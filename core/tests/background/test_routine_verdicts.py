import pytest

from raphael_core.agent.persona import PHRASES, phrase

JUDGED_PHRASES = ["routine_refused", "routine_nothing", "work_only_words", "work_file_missing", "work_file_unreadable", "work_children_open", "no_answer"]


@pytest.mark.parametrize("language", sorted(PHRASES))
@pytest.mark.parametrize("name", JUDGED_PHRASES)
def test_every_judged_ending_says_what_was_missing_in_every_language(language, name):
    words = phrase(language, name)
    assert words.strip() and "{" not in words
    if language != "en":
        assert words != phrase("en", name), f"{language} falls back to English for {name}"


from raphael_core.agent.history import AgentHistory  # noqa: E402
from raphael_core.background.service import _APP_ENDINGS, _JUDGED_ENDINGS  # noqa: E402

BRAIN_REASONS = ["usage_limit", "credits", "context_overflow", "model_error", "cli_error"]


@pytest.mark.parametrize("reason", sorted(_JUDGED_ENDINGS | _APP_ENDINGS) + ["worker_ValueError"])
async def test_an_ending_that_the_app_judged_records_no_brain_failure(make_rig, conn, reason):
    rig = make_rig()
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s", question="q", route="routine", prefix="", text="", status="running", source="routine")
    task_id = rig.service._store.create(session_id="s", language="en", text="Do the work")
    rig.service.attach_turn(task_id, turn_id)
    rig.service._store.start(task_id)
    rig.service._conclude(rig.task(task_id), None, "failed", "", "What was missing.", None, reason)
    turn = history.get(turn_id)
    assert (turn.status, turn.failure) == ("error", None)
    assert rig.task(task_id).reason == reason


@pytest.mark.parametrize("reason", BRAIN_REASONS)
async def test_an_ending_that_is_the_brains_still_records_its_failure(make_rig, conn, reason):
    rig = make_rig()
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s", question="q", route="routine", prefix="", text="", status="running", source="routine")
    task_id = rig.service._store.create(session_id="s", language="en", text="Do the work")
    rig.service.attach_turn(task_id, turn_id)
    rig.service._store.start(task_id)
    rig.service._conclude(rig.task(task_id), None, "failed", "", "The model failed.", None, reason)
    assert history.get(turn_id).failure is not None



import os  # noqa: E402

from raphael_core.background import service as background_service  # noqa: E402

from .conftest import report as said  # noqa: E402
from .test_endings import _finish, _fresh, _team_rig  # noqa: E402
from .test_handoff import setup  # noqa: E402


async def made_files(make_rig, tmp_path, condition, make, *, reply="Done.", deliverables=()):
    rig = make_rig()
    target, source = setup(rig)
    workspace, team = _team_rig(rig, tmp_path)

    def saved(**kwargs):
        make(workspace, team, lambda path, ahead=0: _fresh(rig, path, ahead))
        return said(reply)
    rig.client.replies.append(saved)
    return await _finish(rig, target, source, done_when=condition, deliverables=list(deliverables))


def leave(folder, name, text="Synthetic work"):
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf8")
    return path


@pytest.mark.parametrize("folder", ["workspace", "team", "nested"])
@pytest.mark.parametrize("required, name, counts", [
    ("my report.md", "my report.md", True),
    ("daily summary.pdf", "daily summary.pdf", True),
    ("\u6bcf\u65e5\u6458\u8981.md", "\u6bcf\u65e5\u6458\u8981.md", True),
    ("\u9031\u5831.md", "\u9031\u5831.md", True),
    ("NOTES.MD", "notes.md", True),
    ("report.md", "my report.md", False),
    ("report.md", "other.md", False),
    ("result.yaml", "other.yaml", False),
    ("run.log", "other.log", False),
    ("report.md.bak", "report.md", False),
])
async def test_every_declared_file_must_exist(make_rig, tmp_path, required, name, counts, folder):
    def make(workspace, team, fresh):
        where = {"workspace": workspace, "team": team, "nested": team / "projects" / "a b"}[folder]
        fresh(leave(where, name))
        fresh(leave(team, "decoy-" + name))
        fresh(leave(workspace, "sources"))
    task = await made_files(make_rig, tmp_path, "Read input.csv", make, deliverables=[required, "sources"])
    assert (task.state, task.reason) == (("done", None) if counts else ("failed", "missing_artifact"))


async def test_without_output_names_any_new_file_counts_even_if_the_condition_names_another(make_rig, tmp_path):
    def make(workspace, team, fresh):
        fresh(leave(team, "other.md"))
    task = await made_files(make_rig, tmp_path, "Save plan.md", make)
    assert (task.state, task.reason) == ("done", None)


async def test_a_file_that_was_there_before_and_was_not_touched_is_not_the_work(make_rig, tmp_path):
    def make(workspace, team, fresh):
        old = leave(team, "plan.md")
        os.utime(old, (1_000_000, 1_000_000))
    task = await made_files(make_rig, tmp_path, "plan.md exists", make)
    assert (task.state, task.reason) == ("failed", "missing_artifact")


async def test_a_file_that_was_there_before_and_was_changed_is_the_work(make_rig, tmp_path):
    def make(workspace, team, fresh):
        old = leave(team, "plan.md", "old")
        os.utime(old, (1_000_000, 1_000_000))
        old.write_text("new words", encoding="utf8")
        fresh(old)
    task = await made_files(make_rig, tmp_path, "plan.md exists", make)
    assert (task.state, task.reason) == ("done", None)


async def test_a_report_cannot_substitute_a_different_file_for_a_deliverable(make_rig, tmp_path):
    def make(workspace, team, fresh):
        fresh(leave(team, "projects/other.md"))
    task = await made_files(make_rig, tmp_path, "plan.md exists", make, deliverables=["plan.md"], reply="Saved to /home/cua/team/projects/other.md")
    assert (task.state, task.reason) == ("failed", "missing_artifact")


async def test_a_file_named_only_in_the_report_counts_when_the_condition_names_none(make_rig, tmp_path):
    def make(workspace, team, fresh):
        fresh(leave(team, "projects/study.md"))
    task = await made_files(make_rig, tmp_path, "the study is written up", make, reply="Saved to /home/cua/team/projects/study.md")
    assert (task.state, task.reason) == ("done", None)


@pytest.mark.parametrize("where", ["workspace", "team"])
async def test_a_huge_folder_beside_the_file_does_not_hide_it(make_rig, tmp_path, monkeypatch, where):
    monkeypatch.setattr(background_service, "ARTIFACT_SCAN", 5)

    def make(workspace, team, fresh):
        folder = workspace if where == "workspace" else team
        fresh(leave(folder, "zzz/plan.txt"))
        for number in range(12):
            leave(folder, f"aaa/part{number}/file.txt")
    task = await made_files(make_rig, tmp_path, "plan.txt exists", make, deliverables=["plan.txt"])
    assert (task.state, task.reason) == ("done", None)


async def test_a_run_of_unreadable_files_does_not_hide_the_file_the_report_names(make_rig, tmp_path, monkeypatch):
    from raphael_core.background import tasks
    digest = tasks._artifact_digest

    def readable(path):
        if "cache" in path.parts:
            raise PermissionError(path)
        return digest(path)
    monkeypatch.setattr(tasks, "_artifact_digest", readable)

    def make(workspace, team, fresh):
        for number in range(260):
            fresh(leave(workspace, f"cache/data_{number}"), ahead=5)
        fresh(leave(team, "projects/research/findings.md"))
    task = await made_files(make_rig, tmp_path, "the findings are written up", make,
                            reply="Written to /home/cua/team/projects/research/findings.md")
    assert (task.state, task.reason) == ("done", None)


async def test_the_newest_files_being_unreadable_take_none_of_the_places_kept_as_evidence(make_rig, tmp_path, monkeypatch):
    from raphael_core.background import tasks
    digest = tasks._artifact_digest

    def readable(path):
        if "cache" in path.parts:
            raise PermissionError(path)
        return digest(path)
    monkeypatch.setattr(tasks, "_artifact_digest", readable)

    def make(workspace, team, fresh):
        for number in range(30):
            fresh(leave(workspace, f"cache/data_{number}"), ahead=5)
        fresh(leave(team, "projects/findings.md"))
    task = await made_files(make_rig, tmp_path, "the findings are written up", make)
    assert (task.state, task.reason) == ("done", None)


async def test_a_tree_nothing_touched_does_not_use_the_budget_before_the_folder_that_was(make_rig, tmp_path, monkeypatch):
    monkeypatch.setattr(background_service, "ARTIFACT_SCAN", 5)

    def make(workspace, team, fresh):
        for number in range(12):
            leave(workspace, f"aaa/part{number}.txt")
            os.utime(workspace / f"aaa/part{number}.txt", (1_000_000, 1_000_000))
        os.utime(workspace / "aaa", (1_000_000, 1_000_000))
        fresh(leave(workspace, "zzz/new.txt"))
    task = await made_files(make_rig, tmp_path, "the notes are written up", make)
    assert (task.state, task.reason) == ("done", None)


def test_every_reason_the_background_names_for_a_failed_end_is_the_apps_or_says_its_failure():
    import ast
    from pathlib import Path
    from raphael_core.background import service
    from raphael_core.background.service import _brainless
    tree = ast.parse(Path(service.__file__).read_text(encoding="utf8"))
    named, with_failure = set(), set()
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and getattr(node.func, "attr", "") == "_conclude" and len(node.args) >= 7):
            continue
        state, reason = node.args[2], node.args[6]
        if isinstance(state, ast.Constant) and state.value == "failed" and isinstance(reason, ast.Constant) and isinstance(reason.value, str):
            (with_failure if any(keyword.arg == "failure" for keyword in node.keywords) else named).add(reason.value)
    assert named and with_failure == {"cli_login_skipped"}
    assert {reason for reason in named if not _brainless(reason)} == set()


@pytest.mark.parametrize("language", ["zh-TW", "zh-CN", "ja", "en", "ko", "es", "th"])
@pytest.mark.parametrize("ending", ["routine_nothing", "routine_refused"])
async def test_a_failed_routine_run_says_what_was_missing_in_the_owners_language(make_rig, language, ending):
    from .conftest import turn, use
    from .test_members import ended
    rig = make_rig()
    if ending == "routine_nothing":
        from raphael_core.agent.tools import ToolResult
        from .conftest import call
        from .test_members import Team
        async def failed(task, name, arguments, **kwargs):
            return ToolResult(name, False, {}, "tool_error")
        rig.service.use_team(Team(), Team().tool)
        rig.service.use_owner_tools(failed)
        rig.client.replies = [turn("", [call("team_overview", {}, "c1")]), said("All is done."), said("All is done.")]
        text = "Check the team."
    else:
        rig.client.replies = [turn("", [use("nothing_like_it", {}, "c1")]), said("All is done."), said("All is done.")]
        text = "Check the team."
    task_id = rig.service.submit(session_id="routine:1", text=text, language=language, model="fake/model", member_id=0, routine_id=1)
    rig.service.attach_turn(task_id, AgentHistory(rig.conn).add(session_id="routine:1", question="Check", route="routine",
                                                               prefix="", text="", status="running", source="routine"))
    task = await ended(rig, task_id)
    assert (task.state, task.reason) == ("failed", ending)
    assert task.report_text.startswith(phrase(language, ending)) and "All is done." in task.report_text


@pytest.mark.parametrize("language", ["zh-TW", "zh-CN", "ja", "en", "ko", "vi"])
@pytest.mark.parametrize("options, ending, words", [
    ({"requires_artifact": True}, "missing_artifact", "work_file_missing"),
    ({}, "work_without_action", "work_only_words"),
])
async def test_work_that_did_not_count_says_why_in_the_owners_language(make_rig, language, options, ending, words):
    from raphael_core.agent.speaker import RAPHAEL
    from .test_handoff import args
    rig = make_rig()
    target, source = setup(rig)
    rig.client.replies.append(said("OK."))
    receipt = rig.service.handoff(RAPHAEL, args(target, **options), source_turn_id=source.id, language=language)
    task_id = receipt.data["task_id"]
    from .conftest import until
    await until(lambda: rig.task(task_id).state in ("done", "failed"))
    task = rig.task(task_id)
    assert (task.state, task.reason) == ("failed", ending)
    assert task.report_text.startswith(phrase(language, words))


@pytest.mark.parametrize("said, counts", [
    ("明早我會完成。", False),
    ("選 B：成本比較低，現有程式已經測過，而且上線時間也比較短。" * 3, False),
    ("選 B：成本比較低，現有程式已經測過，而且上線時間也比較短，風險也比較小。" * 4, True),
    ("Pick B: it is cheaper and already tested. " * 3, False),
    ("Pick B: it is cheaper and already tested. " * 5, True),
    ("Bを選びます。コストが低く、すでにテスト済みで、公開までの時間も短いです。" * 3, True),
])
async def test_a_reply_that_is_the_work_in_its_words_counts_in_any_language(make_rig, said, counts):
    from raphael_core.agent.speaker import RAPHAEL
    from .test_handoff import args
    rig = make_rig()
    target, source = setup(rig)
    receipt = rig.service.handoff(RAPHAEL, args(target), source_turn_id=source.id, language="en")
    task = rig.task(receipt.data["task_id"])
    assert rig.service._store.completion_reason(task, said=said) == (None if counts else "work_without_action")


async def test_each_folder_has_its_own_budget_when_the_condition_names_no_file(make_rig, tmp_path, monkeypatch):
    monkeypatch.setattr(background_service, "ARTIFACT_SCAN", 5)

    def make(workspace, team, fresh):
        for number in range(12):
            old = leave(workspace, f"part{number}.txt")
            os.utime(old, (1_000_000, 1_000_000))
        fresh(leave(team, "projects/x/new.txt"))
    task = await made_files(make_rig, tmp_path, "the notes are written up", make)
    assert (task.state, task.reason) == ("done", None)


INPUTS = [
    "Read server.log and write up what failed",
    "Use config.yaml and write down the result",
    "Open data.csv, analyse it and write a short summary",
    "Based on notes.md, write the findings",
    "請讀取 server.log 並整理出失敗的原因",
    "根據 config.yaml 寫出結果",
    "server.logを読んで、失敗の原因をまとめて",
]


@pytest.mark.parametrize("condition", INPUTS, ids=range(len(INPUTS)))
async def test_a_file_the_condition_only_reads_is_not_the_file_the_work_leaves(make_rig, tmp_path, condition):
    def make(workspace, team, fresh):
        for name in ("server.log", "config.yaml", "data.csv", "notes.md"):
            os.utime(leave(team, name), (1_000_000, 1_000_000))
        fresh(leave(team, "projects/summary.md"))
    task = await made_files(make_rig, tmp_path, condition, make)
    assert (task.state, task.reason) == ("done", None), condition


async def test_work_that_leaves_nothing_when_the_condition_reads_a_file_is_still_missing_its_file(make_rig, tmp_path):
    task = await made_files(make_rig, tmp_path, "Read server.log and write up what failed",
                            lambda workspace, team, fresh: os.utime(leave(team, "server.log"), (1_000_000, 1_000_000)))
    assert (task.state, task.reason) == ("failed", "missing_artifact")


async def test_a_file_the_condition_reads_and_one_it_names_to_leave_are_told_apart(make_rig, tmp_path):
    def make(workspace, team, fresh):
        os.utime(leave(team, "data.csv"), (1_000_000, 1_000_000))
        fresh(leave(team, "decoy.md"))
    task = await made_files(make_rig, tmp_path, "Read data.csv and save the result as report.md", make, deliverables=["report.md"])
    assert (task.state, task.reason) == ("failed", "missing_artifact")


async def test_a_task_that_does_not_require_a_file_keeps_no_file_as_evidence_and_is_judged_on_what_it_did(make_rig, tmp_path):
    from raphael_core.agent.speaker import RAPHAEL
    from .conftest import call, turn, until
    from .test_handoff import args
    rig = make_rig()
    target, source = setup(rig)
    workspace, team = _team_rig(rig, tmp_path)
    rig.client.replies.extend([turn("", [call("local_time", {}, "c1")]), said("The failures are in the log.")])
    receipt = rig.service.handoff(RAPHAEL, args(target, done_when="Read server.log and tell me what failed"),
                                  source_turn_id=source.id, language="en")
    task_id = receipt.data["task_id"]
    await until(lambda: rig.task(task_id).state in ("done", "failed"))
    leave(team, "projects/summary.md")
    task = rig.task(task_id)
    assert (task.state, task.reason) == ("done", None)
    assert [item for item in rig.service._store.evidence(task_id) if item["kind"] == "artifact"] == []


@pytest.mark.parametrize("went_through, kind, ok", [(True, None, True), (False, "tool_error", False), (False, "approval_required", False)])
async def test_only_a_successful_write_counts_as_action(went_through, kind, ok):
    from types import SimpleNamespace
    from raphael_core.background.run import TaskRun
    from raphael_core.background.snapshot import MCP, ToolRef
    from raphael_core.agent.policy import Tier
    ref = ToolRef(MCP, "Notes__note", "Notes", "note", Tier.T1)
    for reads in (False, True):
        run = TaskRun.__new__(TaskRun)
        run.acted = False
        run._gate = SimpleNamespace(reads_only=lambda server, name, arguments: reads)
        run._note_action(ref, {}, ok)
        assert run.acted == (ok and not reads), (reads, ok)
    assert went_through == ok
