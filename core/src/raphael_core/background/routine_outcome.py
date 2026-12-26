REFUSED_KINDS = frozenset({
    "protected_data", "forbidden", "approval_required", "unknown_tool", "unavailable", "unanswered", "blocked",
    "tool_disabled", "presence_required", "computer_changed", "own_routines_only",
})


def failure(succeeded: set[str], last_refused: tuple[str, str] | None, tool_calls: int) -> str | None:
    if last_refused is not None:
        return "routine_refused"
    if tool_calls and not succeeded:
        return "routine_nothing"
    return None


ROUTINE_REPORT = (
    "\nThis run is a routine, and the owner reads only your last message. Do the whole of what the routine asks, then end with "
    "two or three lines that name what you made (its title and what it contains: the source, how many items, which parts) and "
    "anything the owner must know. Never a one-line receipt such as \"delivered\"."
)
ROUTINE_SILENT = (
    "\nThis run is a routine that started by itself, and the owner is shown nothing of it unless it ends with something to tell "
    "them. Do the whole of what the routine asks. When it finds nothing new for the owner and you proposed nothing, reply with "
    "exactly (pass) and nothing else, in place of any closing line the routine asks for: the owner then sees nothing at all. "
    "An app that is not connected is nothing new; a source you could read before and cannot read now is, once. Otherwise end "
    "with what the routine asks you to write, or else with two or three lines that say what is new."
)

AUTOMATIC = (
    "\nRun the saved instruction quietly. Write only the final report. If the instruction asks you to report only "
    "changes or findings, and a complete check found nothing to report, finish with exactly (pass). Never use "
    "(pass) after a refusal, an incomplete check or a failure. Always report when asked to. On the first run, "
    "give a baseline unless only alerts were requested."
)
MANUAL = "\nThe owner started this run. Give the result even if nothing changed."


def manual(conn, task):
    row = conn.execute("SELECT json_extract(trigger_json,'$.manual') FROM routine_runs"
                       " WHERE turn_id=? AND routine_id=? ORDER BY id DESC LIMIT 1",
                       (task.turn_id, task.routine_id)).fetchone()
    return row[0] if row else None


def check_result(run, ref, alias, args, ok):
    if not run.from_routine:
        return
    from .routine_report import refusals, app_calls
    from .snapshot import USE
    if ref and ref.kind == USE and isinstance(args.get("name"), str):
        alias = args["name"]
    slugs = [slug for _, slug in app_calls(ref.server, args)] if ref else []
    keys = slugs or [alias]
    if not ok:
        items = refusals(ref.server, ref.name, args, alias) if ref else []
        for key in keys:
            run.unfinished[key] = [i for i in items if not slugs or i.get("slug") == key]
        return
    for key in keys:
        run.unfinished.pop(key, None)
    run.routine_denials[:] = [item for item in run.routine_denials if
                              not (item.get("slug") in keys if slugs else item.get("alias") == alias)]


def incomplete(language, run):
    from ..ui_languages import normalize_language
    from .routine_words import INCOMPLETE
    from .routine_report import subject
    language = normalize_language(language)
    failed, missing = INCOMPLETE[language]
    labels = dict.fromkeys(subject(language, item) for items in run.unfinished.values() for item in items)
    if labels:
        return failed + " · " + ", ".join(labels)
    return failed if run.unfinished or not run.succeeded else missing


def quiet_result(conn, task, run, report, patrol):
    from .final import ends_silent
    passed = patrol and ends_silent(report.detail or report.text)
    personal = task.routine_id and not patrol and report.text.strip() == "(pass)" and manual(conn, task) is not None
    if personal or passed and (run.unfinished or run.owner_joined or failure(run.succeeded, run.last_refused, run.tool_calls)):
        if not may_withhold(conn, task, run, report):
            return False, "routine_refused" if run.last_refused or run.routine_denials else "routine_nothing"
        return True, None
    return passed, None


def may_withhold(conn, task, run, report):
    return (manual(conn, task) == 0 and report.text.strip() == "(pass)" and not report.detail
            and all(line.strip() == "(pass)" for line in report.messages) and len(report.messages) <= 1
            and run.succeeded and not run.unfinished and not run.owner_joined
            and not run.routine_denials and not run.attachment_outputs and not run.handoff_receipts)
