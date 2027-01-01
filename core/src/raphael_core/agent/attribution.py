from collections.abc import Sequence

from .history import Turn, is_readable

WHY_CHARS = 120
STEP_SESSION = "proactive:"


def unfinished_note(turn: Turn) -> str:
    said = " ".join((turn.text or turn.prefix or "").split())[:WHY_CHARS]
    if turn.status == "denied":
        why = "the owner said no or stopped it"
    elif turn.status == "expired":
        why = "nobody answered it before the app closed or time ran out"
    elif turn.status in ("superseded", "cancelled"):
        why = "it was stopped" if turn.status == "cancelled" else "the owner's next message took over"
        if said:
            why += f' after the assistant said "{said}"'
    else:
        why = f'it failed ("{said}")' if said else "it failed"
    return f"[This request did not finish: {why}.{' ' + turn.work if turn.work else ''}]"


def from_colleague(turn: Turn) -> bool:
    return turn.source == "member" or (turn.route in ("worker", "delegate") and turn.peer_id is not None
                                      and turn.peer_id != turn.member_id)


def is_task_step(turn: Turn) -> bool:
    return turn.route == "routine" and turn.session_id.startswith(STEP_SESSION)


def performer(turn: Turn) -> int:
    return turn.peer_id if is_task_step(turn) and turn.peer_id is not None else turn.member_id


def turn_speakers(turn: Turn) -> tuple[str, str]:
    if turn.route == "exchange":
        return "requesting assistant", "responding assistant"
    speaker = f"assistant (member {performer(turn)})" if performer(turn) else "Raphael"
    if turn.source == "side":
        return "side chat", speaker
    if turn.source == "alarm":
        return speaker, speaker
    if turn.route == "routine" or turn.source == "routine":
        return "Raphael's task step" if is_task_step(turn) else "routine", speaker
    if from_colleague(turn):
        requester = "requesting assistant" if turn.peer_id is None else (
            f"assistant (member {turn.peer_id})" if turn.peer_id else "Raphael"
        )
        return requester, speaker
    return "owner", speaker


def labelled_lines(speaker: str, text: str) -> str:
    label = " ".join(speaker.splitlines())
    return "\n".join(f"{label}: {line}" for line in text.splitlines())


def _said_by_owner(turn: Turn) -> bool:
    return (is_readable(turn) and turn.route not in ("exchange", "routine")
            and turn.source not in ("member", "routine", "alarm", "side") and not from_colleague(turn))


def owner_lines(turns: Sequence[Turn]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(
        line
        for turn in turns if _said_by_owner(turn)
        for line in "\n".join([turn.question, *turn.added]).splitlines() if line.strip()
    ))


def owner_words(turns: Sequence[Turn]) -> list[tuple[int, str]]:
    return [(turn.id, labelled_lines("owner", "\n".join([turn.question, *turn.added]))) for turn in turns
            if turn.id is not None and _said_by_owner(turn) and turn.question.strip()]


def relayed_answer(speaker: str, text: str, owner_sources: Sequence[str] = ()) -> str:
    quoted = [line for line in owner_sources if line in text]
    evidence = ""
    if quoted:
        evidence = (
            "source: The owner also said these exact lines; preserve their original attribution.\n"
            + labelled_lines("owner", "\n".join(quoted)) + "\n"
        )
    return evidence + labelled_lines(speaker, text)
