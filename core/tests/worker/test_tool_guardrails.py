import json

import pytest

from raphael_core.worker.loop import ToolOutcome
from raphael_core.worker.tool_guardrails import POLL_STOP_AT, ToolGuardrails, failed


def ok(text="r"):
    return ToolOutcome(True, None, text)


def bad(kind="tool_error", text="boom"):
    return ToolOutcome(False, kind, text)


def ran(code, output=""):
    return ToolOutcome(True, None, json.dumps({"exit_code": code, "output": output, "truncated": False}))


def test_a_command_that_exited_non_zero_failed_and_a_cut_result_still_says_so():
    assert failed("vm_exec", ran(1)) and failed("computer__vm_exec", ran(2, "x"))
    assert not failed("vm_exec", ran(0)) and not failed("Notes__look", ran(1))
    cut = ToolOutcome(True, None, '{"exit_code": 1, "output": "' + "x" * 50 + "\n[... 9000 characters left out ...]")
    assert failed("vm_exec", cut)
    assert failed("Notes__look", bad())


def wrapped(outcome):
    return ToolOutcome(True, None, json.dumps({"content": outcome.content, "cut_short": False}, ensure_ascii=False))


SHELLS = [
    pytest.param("computer__vm_exec", ran, id="background vm_exec"),
    pytest.param("computer__vm_exec", lambda *said: wrapped(ran(*said)), id="conversation vm_exec"),
    pytest.param("local__local_exec", lambda code, text="": ToolOutcome(True, None, json.dumps(
        {"exit_code": code, "stdout": text, "stderr": "", "truncated": False})), id="background local_exec"),
    pytest.param("local__local_exec", lambda code, text="": wrapped(ToolOutcome(True, None, json.dumps(
        {"exit_code": code, "stdout": text, "stderr": "", "truncated": False}, indent=1))), id="conversation local_exec"),
]


@pytest.mark.parametrize("shell,said", SHELLS)
def test_a_command_that_exited_non_zero_failed_however_its_result_is_carried(shell, said):
    assert failed(shell, said(1)) and failed(shell, said(-9, "killed"))
    assert not failed(shell, said(0, '"exit_code": 1'))
    guard = ToolGuardrails(hard_stop=True)
    verdicts = [guard.after_call(shell, {"command": "make"}, said(1, f"error {n}")) for n in range(5)]
    assert "failed 2 times with the same arguments" in verdicts[1].note
    assert [verdict.halt for verdict in verdicts] == [False, False, False, False, True]


@pytest.mark.parametrize("escalates", [True, False])
@pytest.mark.parametrize("shell,said", SHELLS)
def test_a_suite_that_fails_after_every_edit_goes_on(shell, said, escalates):
    guard = ToolGuardrails(hard_stop=not escalates, escalates=escalates)
    for number in range(12):
        for verdict in (
            guard.after_call(shell, {"command": "pytest"}, said(1, "1 failed")),
            guard.after_call("files__edit_file", {"path": "f.py", "new": number}, ok("Edited.")),
        ):
            assert not verdict.note and not verdict.halt and not verdict.repeated
    for number in range(12):
        verdict = guard.after_call(shell, {"command": f"pytest -k case{number}"}, said(1, "1 failed"))
        assert not verdict.halt and not verdict.repeated


def test_an_identical_call_with_a_changed_result_is_not_a_repeat():
    guard = ToolGuardrails()
    for number in range(10):
        assert guard.after_call("tail", {"file": "log"}, ok(str(number))).note == ""


def test_a_call_that_returns_a_screen_never_makes_a_streak():
    guard = ToolGuardrails(hard_stop=True)
    shot = ToolOutcome(True, None, "same words", blocks=[{"type": "image", "data": "x", "mimeType": "image/png"}])
    for _ in range(10):
        verdict = guard.after_call("computer__get_desktop_state", {}, shot)
        assert verdict.note == "" and not verdict.halt


@pytest.mark.parametrize("period", [2, 3, 4])
def test_a_cycle_of_two_to_four_calls_with_unchanged_results_is_noticed_on_the_third_lap(period):
    guard = ToolGuardrails()
    notes = []
    for number in range(period * 3):
        notes.append(guard.after_call(f"tool{number % period}", {}, ok(f"r{number % period}")).note)
    assert notes[: period * 3 - 1] == [""] * (period * 3 - 1)
    assert f"same {period} calls" in notes[-1]


def test_a_cycle_of_five_is_too_long_to_notice():
    guard = ToolGuardrails()
    notes = [guard.after_call(f"tool{number % 5}", {}, ok("r")).note for number in range(30)]
    assert notes == [""] * 30


def test_a_failure_with_the_same_arguments_is_noted_the_second_time_and_a_change_makes_it_new():
    guard = ToolGuardrails()
    assert guard.after_call("send", {"to": "a"}, bad()).note == ""
    assert "failed 2 times with the same arguments" in guard.after_call("send", {"to": "a"}, bad()).note
    guard.after_call("write", {"text": "x"}, ok())
    assert guard.after_call("send", {"to": "a"}, bad()).note == ""


@pytest.mark.parametrize("name,arguments", [
    ("web_read", {"url": "u"}),
    ("map", {"title": "Stops", "places": [{"label": "Park", "query": "park"}]}),
])
def test_looking_at_the_world_is_not_a_change(name, arguments):
    guard = ToolGuardrails()
    guard.after_call("send", {"to": "a"}, bad())
    guard.after_call(name, arguments, ok())
    assert "failed 2 times" in guard.after_call("send", {"to": "a"}, bad()).note


def test_a_throttled_call_tried_again_after_its_wait_is_not_called_a_replay():
    guard = ToolGuardrails(hard_stop=True)
    verdicts = [guard.after_call("search", {"q": "x"}, bad("rate_limit", f"429, wait {n} s")) for n in range(5)]
    assert not any("with the same arguments" in verdict.note for verdict in verdicts)
    assert not any(verdict.halt for verdict in verdicts)


@pytest.mark.parametrize("kind", ["rate_limit", "rate_limited", "overloaded", "server", "network", "timeout"])
def test_identical_failures_the_service_asked_to_wait_out_never_count_as_the_model_repeating(kind):
    guard = ToolGuardrails(hard_stop=True, escalates=True)
    verdicts = [guard.after_call("search", {"q": "x"}, bad(kind, "try again later")) for _ in range(8)]
    assert not any(verdict.repeated for verdict in verdicts)
    assert not any("identical calls in a row" in verdict.note for verdict in verdicts)


def test_five_identical_command_failures_with_the_same_output_are_a_stall_that_escalates():
    guard = ToolGuardrails(escalates=True)
    verdicts = [guard.after_call("vm_exec", {"command": "make"}, ran(1, "error")) for _ in range(5)]
    assert [verdict.repeated for verdict in verdicts] == [False, False, False, False, True]


def test_outside_escalation_an_identical_call_is_noted_on_every_call_from_the_third():
    guard = ToolGuardrails()
    notes = [guard.after_call("tail", {}, ok("same")).note for _ in range(7)]
    assert [bool(note) for note in notes] == [False, False, True, True, True, True, True]


def test_in_escalation_mode_an_identical_call_is_noted_once_and_the_fifth_is_the_stop():
    guard = ToolGuardrails(escalates=True)
    verdicts = [guard.after_call("tail", {}, ok("same")) for _ in range(5)]
    assert [bool(verdict.note) for verdict in verdicts] == [False, False, True, False, False]
    assert [verdict.repeated for verdict in verdicts] == [False, False, False, False, True]


@pytest.mark.parametrize("escalates, noted", [(False, 9), (True, 1)])
def test_a_cycle_is_noted_on_every_call_outside_escalation_and_once_inside_it(escalates, noted):
    guard = ToolGuardrails(escalates=escalates)
    notes = [guard.after_call(f"tool{number % 2}", {}, ok(f"r{number % 2}")).note for number in range(14)]
    assert sum(bool(note) for note in notes) == noted


def test_waiting_for_a_desktop_someone_else_uses_is_not_a_loop_even_for_a_task_nobody_is_in():
    guard = ToolGuardrails(hard_stop=True)
    for _ in range(12):
        verdict = guard.after_call("computer__click", {"x": 1}, bad("computer_busy", ""))
        assert verdict.note == "" and not verdict.halt


def test_the_note_after_repeated_failures_of_a_tool_tells_the_model_to_diagnose_first():
    guard = ToolGuardrails()
    notes = [guard.after_call("Notes__look", {"n": n}, bad()).note for n in range(3)]
    assert notes[:2] == ["", ""] and "diagnose" in notes[2]
    commands = [guard.after_call("vm_exec", {"command": f"c{n}"}, ran(1)).note for n in range(3)]
    assert "pwd && ls -la" in commands[2]


def test_a_task_nobody_is_in_ends_on_a_command_replayed_unchanged_but_an_edit_between_makes_it_new():
    guard = ToolGuardrails(hard_stop=True)
    halts = []
    for number in range(8):
        halts.append(guard.after_call("vm_exec", {"command": "pytest"}, ran(1, "FAILED")).halt)
        halts.append(guard.after_call("vm_exec", {"command": f"sed -i {number} f.py"}, ran(0)).halt)
    assert not any(halts)
    halts = [guard.after_call("vm_exec", {"command": "make"}, ran(1, f"error {n}")).halt for n in range(5)]
    assert halts == [False, False, False, False, True]


def test_a_task_with_the_owner_in_it_never_halts():
    guard = ToolGuardrails()
    assert not any(guard.after_call("Notes__look", {"n": n}, bad()).halt for n in range(30))
    assert not any(guard.after_call("tail", {}, ok("same")).halt for _ in range(30))


def job(state="running", text=""):
    return ok(json.dumps({"job_id": "a1b2c3", "state": state, "stdout": text, "stderr": "", "truncated": False}))


LOG = {"command": "tail -n 5 .raphael-jobs/0a1b2c3d4e5f.log; cat .raphael-jobs/0a1b2c3d4e5f.exit"}
ASK = {"command": "if [ -f .raphael-jobs/0a1b2c3d4e5f.exit ]; then cat .raphael-jobs/0a1b2c3d4e5f.exit 2>&1; else echo running; fi"}
POLLS = [
    pytest.param("local__local_job", {"job_id": "a1b2c3"}, job(), id="background local job"),
    pytest.param("local__local_job", {"job_id": "a1b2c3"}, wrapped(job()), id="conversation local job"),
    pytest.param("computer__vm_exec", LOG, ran(1, "compiling"), id="background computer job"),
    pytest.param("computer__vm_exec", LOG, wrapped(ran(1, "compiling")), id="conversation computer job"),
    pytest.param("computer__vm_exec", ASK, wrapped(ran(0, "running")), id="conversation computer job state"),
    pytest.param("computer__read_file", {"path": "/home/cua/workspace/.raphael-jobs/0a1b2c3d4e5f.log"}, ok("compiling"), id="computer job log"),
]
NAP = ("local__local_exec", {"command": "sleep 60"}, wrapped(ok(json.dumps({"exit_code": 0, "stdout": "", "stderr": ""}))))


@pytest.mark.parametrize("naps", [False, True])
@pytest.mark.parametrize("escalates", [True, False])
@pytest.mark.parametrize("name,arguments,running", POLLS)
def test_reading_a_job_that_still_runs_is_given_time_and_not_for_ever(name, arguments, running, escalates, naps):
    guard = ToolGuardrails(hard_stop=not escalates, escalates=escalates)
    verdicts = []
    for _ in range(POLL_STOP_AT):
        if naps:
            assert not guard.after_call(*NAP).repeated
        verdicts.append(guard.after_call(name, arguments, running))
    assert [verdict.repeated for verdict in verdicts] == [False] * (POLL_STOP_AT - 1) + [True]
    assert [verdict.halt for verdict in verdicts] == [False] * (POLL_STOP_AT - 1) + [not escalates]
    assert "still runs" in "".join(verdict.note for verdict in verdicts[2:4]) and "failed" not in "".join(verdict.note for verdict in verdicts)


@pytest.mark.parametrize("name,arguments,outcome", [
    pytest.param("local__local_job", {"job_id": "a1b2c3"}, job("done", "state: running"), id="a job that ended"),
    pytest.param("local__local_exec", {"command": "make"}, ran(0, "built"), id="the command itself"),
    pytest.param("local__local_exec", {"command": "sleep 60"}, ran(0), id="only waiting"),
    pytest.param("computer__vm_exec", {"command": "make 2>&1; " + LOG["command"]}, ran(0, "built"), id="the command again with a read"),
])
def test_the_patience_for_a_running_job_covers_nothing_else(name, arguments, outcome):
    guard = ToolGuardrails(escalates=True)
    assert [guard.after_call(name, arguments, outcome).repeated for _ in range(5)] == [False] * 4 + [True]


def test_launching_the_same_command_again_between_reads_of_a_job_is_still_a_loop():
    guard = ToolGuardrails(escalates=True)
    laps = []
    for _ in range(5):
        guard.after_call("local__local_exec", {"command": "make"}, ran(0, "built"))
        laps.append(guard.after_call("local__local_job", {"job_id": "a1b2c3"}, job()).repeated)
    assert laps == [False] * 4 + [True]


JOB = ".raphael-jobs/0a1b2c3d4e5f.log"


@pytest.mark.parametrize("command", [
    f"cat {JOB} > copy.txt", f"cat {JOB} >> copy.txt", f"cat {JOB}>copy.txt", f"cat {JOB} >| copy.txt", f"cat {JOB} 2> copy.txt", f"cat {JOB} &> copy.txt",
    f"cat {JOB} | tee copy.txt", f"cat {JOB} $(rm -r build)", f"cat {JOB} `rm -r build`", f"cat {JOB} | tail <(rm -r build)",
    f"cat {JOB} > >(rm -r build)", f"(rm -r build); cat {JOB}", f"echo x > {JOB}", f"cat {JOB} >/dev/null/../copy", f"date -s now; cat {JOB}",
    f"sed -i s/a/b/ {JOB}", f"rm {JOB}",
])
def test_a_command_that_can_write_is_not_given_the_time_of_a_read(command):
    guard = ToolGuardrails(escalates=True)
    assert [guard.after_call("computer__vm_exec", {"command": command}, ran(0, "x")).repeated for _ in range(5)] == [False] * 4 + [True]


@pytest.mark.parametrize("command", [f"tail -n 5 {JOB} 2>/dev/null", f"cat {JOB} 2>&1 | tail -n 3", f"test -f {JOB} && cat {JOB} 2> /dev/null || echo running"])
def test_a_read_that_only_hides_its_errors_is_still_a_read(command):
    guard = ToolGuardrails(escalates=True)
    assert not any(guard.after_call("computer__vm_exec", {"command": command}, ran(0, "x")).repeated for _ in range(POLL_STOP_AT - 1))


@pytest.mark.parametrize("command", [f"sleep 5; cat {JOB}", "sleep 5 && make", "sleep 5\nmake", "sleep $(make)"])
def test_a_command_that_does_more_than_sleep_is_not_only_waiting(command):
    guard = ToolGuardrails(escalates=True)
    reads = [guard.after_call("local__local_job", {"job_id": "a1b2c3"}, job()) for _ in range(2)]
    guard.after_call("local__local_exec", {"command": command}, ran(0, "built"))
    reads.append(guard.after_call("local__local_job", {"job_id": "a1b2c3"}, job()))
    assert not any(verdict.note for verdict in reads) or JOB in command


@pytest.mark.parametrize("naps", [["sleep 1", "sleep 2"], [f"sleep {n}" for n in range(1, POLL_STOP_AT + 1)], ["Start-Sleep -Seconds 5", "sleep 0.5"]])
@pytest.mark.parametrize("escalates", [True, False])
def test_waits_of_another_length_do_not_start_the_count_of_reads_again(naps, escalates):
    guard, reads = ToolGuardrails(hard_stop=not escalates, escalates=escalates), []
    for n in range(POLL_STOP_AT):
        nap = guard.after_call("local__local_exec", {"command": naps[n % len(naps)]}, ran(0))
        assert not nap.repeated and not nap.halt
        reads.append(guard.after_call("local__local_job", {"job_id": "a1b2c3"}, job()))
    assert [verdict.repeated for verdict in reads] == [False] * (POLL_STOP_AT - 1) + [True]
    assert [bool(verdict.note) for verdict in reads[:3]] == [False, False, True] and "still runs" in reads[2].note


def test_other_work_between_reads_starts_the_count_of_reads_again():
    guard = ToolGuardrails(escalates=True)
    for n in range(POLL_STOP_AT * 2):
        if n % 2 == 0:
            guard.after_call("local__local_exec", {"command": f"make part{n}"}, ran(0, "built"))
        assert not guard.after_call("local__local_job", {"job_id": "a1b2c3"}, job()).repeated
