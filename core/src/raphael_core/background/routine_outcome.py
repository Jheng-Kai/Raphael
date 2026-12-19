REFUSED_KINDS = frozenset({
    "auto_blocked", "protected_data", "forbidden", "approval_required", "unknown_tool", "unavailable", "unanswered", "blocked",
    "tool_disabled", "presence_required", "computer_changed", "own_routines_only",
})


def failure(succeeded: set[str], last_refused: tuple[str, str] | None, tool_calls: int) -> str | None:
    if last_refused is not None:
        return "routine_refused"
    if tool_calls and not succeeded:
        return "routine_nothing"
    return None
