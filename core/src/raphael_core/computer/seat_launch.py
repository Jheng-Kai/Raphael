import re
import secrets

PREFIX = "raphael-launch-"
TAG_WORD = re.compile(r"DESKTOP_STARTUP_ID=(raphael-launch-[0-9a-f]{16})")
ACCESSIBILITY = "--force-renderer-accessibility"
CHROMIUM_FAMILY = ("chrome", "chromium", "electron", "brave", "edge")

MARKS = r'''for row in "$@"; do
  id=${row%:*} pid=${row#*:}
  echo "window $id"
  xprop -id "$id" _NET_STARTUP_ID 2>/dev/null
  leader=$(xprop -id "$id" WM_CLIENT_LEADER 2>/dev/null | sed -n 's/.*window id # \(0x[0-9a-fA-F]*\).*/\1/p')
  [ -n "$leader" ] && xprop -id "$leader" _NET_STARTUP_ID 2>/dev/null | sed 's/^/leader /'
  [ "$pid" -gt 0 ] 2>/dev/null && tr '\0' '\n' 2>/dev/null < "/proc/$pid/environ" | grep '^RAPHAEL_LAUNCH=' | sed 's/^/environ /'
done
true'''


def token():
    return PREFIX + secrets.token_hex(8)


def words(args):
    command = None if args.get("urls") else args.get("launch_path") or args.get("name")
    if not isinstance(command, str):
        return None
    found = command.split()
    while len(found) > 3 and found[0] == "env" and (match := TAG_WORD.fullmatch(found[1])) \
            and found[2] == f"RAPHAEL_LAUNCH={match[1]}":
        found = found[3:]
    return found or None


def program(args):
    return (words(args) or [None])[0]


def tagged(args, tag, path=None):
    found = words(args)
    if not found or not isinstance(path, str) or not path.startswith("/") or "=" in path or any(char.isspace() for char in path):
        return None
    extra = list(args.get("additional_arguments") or [])
    if any(family in path.rsplit("/", 1)[-1].lower() for family in CHROMIUM_FAMILY) and ACCESSIBILITY not in found + extra:
        extra.append(ACCESSIBILITY)
    sent = {key: value for key, value in args.items() if key not in ("launch_path", "name", "additional_arguments", "bundle_id")}
    sent["launch_path"] = " ".join(["env", f"DESKTOP_STARTUP_ID={tag}", f"RAPHAEL_LAUNCH={tag}", path, *found[1:]])
    if extra:
        sent["additional_arguments"] = extra
    return sent


def as_asked(reply, sent, args):
    from copy import deepcopy
    wrapped = sent["launch_path"]
    asked = args.get("launch_path") or args.get("name") or ""
    reply = deepcopy(reply)
    for block in reply.get("content", []):
        if block.get("type") == "text" and isinstance(block.get("text"), str):
            block["text"] = block["text"].replace(wrapped, asked)
    state = reply.get("structuredContent")
    if isinstance(state, dict):
        for key, value in state.items():
            if isinstance(value, str):
                state[key] = value.replace(wrapped, asked)
    return reply


def marks(text):
    found, mark = {}, None
    for line in text.splitlines():
        if match := re.fullmatch(r"window (\d+)", line):
            mark = found[int(match[1])] = {"own": None, "leader": None, "environ": None}
        elif mark is None:
            continue
        elif match := re.fullmatch(r'(leader )?_NET_STARTUP_ID\((?:UTF8_)?STRING\) = "(.*)"', line):
            mark["leader" if match[1] else "own"] = match[2]
        elif line.startswith("environ RAPHAEL_LAUNCH="):
            mark["environ"] = line.removeprefix("environ RAPHAEL_LAUNCH=")
    return found


def tied(mark, tag, pid, pids):
    mark = mark or {}
    named = mark.get("own") or mark.get("leader")
    if named:
        return tag is not None and named == tag
    return (tag is not None and mark.get("environ") == tag) or pid in pids
