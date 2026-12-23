import sys

MAC = sys.platform == "darwin"
COMMAND, SHIFT = 4, 8
_MOVES = {"arrowleft": "moveToLeftEndOfLine", "arrowright": "moveToRightEndOfLine",
          "arrowup": "moveToBeginningOfDocument", "arrowdown": "moveToEndOfDocument"}
_MAC_EDITS = {
    (COMMAND, "a"): "selectAll", (COMMAND, "z"): "undo", (COMMAND | SHIFT, "z"): "redo", (COMMAND, "backspace"): "deleteToBeginningOfLine",
    **{(COMMAND, key): move for key, move in _MOVES.items()},
    **{(COMMAND | SHIFT, key): move + "AndModifySelection" for key, move in _MOVES.items()},
}


def as_typed(event: dict) -> dict:
    key, modifiers = event["key"], event.get("modifiers", 0)
    if key == "Enter" and modifiers in (0, SHIFT):
        return {**event, "text": "\r"}
    if MAC and (edit := _MAC_EDITS.get((modifiers, key.casefold()))):
        return {**event, "commands": [edit]}
    return event


def let_go(event: dict) -> dict:
    return {name: value for name, value in event.items() if name not in ("text", "commands")} | {"type": "keyUp"}
