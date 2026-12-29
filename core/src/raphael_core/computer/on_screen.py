import re
import sys
from collections.abc import Iterator

_OPENERS = frozenset({"start-process", "saps", "start", "invoke-item", "ii", "explorer", "xdg-open"})
_WINDOWED = frozenset({
    "notepad", "notepad++", "mspaint", "calc", "write", "wordpad", "msedge", "chrome", "firefox", "brave", "opera",
    "iexplore", "control", "taskmgr", "mstsc", "regedit", "mmc", "winword", "excel", "powerpnt", "outlook", "onenote",
})
_EDITORS = frozenset({"code", "code-insiders", "cursor"})
_NO_EDITOR_WINDOW = re.compile(r"-[hvs]|--(?:help|version|status|telemetry|list-extensions|(?:un)?install-extension|update-extensions|add-mcp"
                               r"|locate-shell-integration-path)(?:=.*)?|tunnel|serve-web|agent", re.I)
_CONSOLE = re.compile(r"python(?:\d+(?:\.\d+)?)?|git|curl|node|npm|uv")
_OPENED = (".lnk", ".url", ".appref-ms", ".msc", ".cpl", ".pdf", ".htm", ".html", ".txt", ".md", ".csv", ".doc", ".docx",
           ".xls", ".xlsx", ".ppt", ".pptx", ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".svg", ".webp", ".mp3", ".mp4",
           ".mov", ".avi", ".mkv", ".wav")
_SCHEME = re.compile(r"[a-z][a-z0-9+.-]+:\S+", re.I)
_STRING = re.compile(r""" "(?:`.|[^"`])*" | '(?:''|[^'])*' """, re.X)
_API = re.compile(r"\[(?:system\.)?diagnostics\.process\]::start\s*\(|\bshellexecute(?:ex)?\b|\bshell\.application\b"
                  r"|\bwscript\.shell\b", re.I)
_RUNDLL = re.compile(r"\b(?:url|shell32|ieframe)\.dll\b|fileprotocolhandler|shellexec_rundll|openurl", re.I)
_APPLESCRIPT = re.compile(r"\b(?:activate|open location|launch)\b", re.I)
_WORD = re.compile(rf"{_STRING.pattern}|\S+", re.X)
_IN_A_WORD = r"\$\{[^{}()`]*\} | \$\(\([^()]*\)\) | \{[^\s{}()]*(?:,|\.\.)[^\s{}()]*\} | &>>? | [<>]&"
_BOUNDARIES = re.compile(rf"{_STRING.pattern}|{_IN_A_WORD}|(?P<boundary>&&|[;&|(){{}}\r\n])", re.X)
_LOOP = re.compile(r"\s*(?:for|foreach|if|while|until)\b", re.I)
_SHELLS = frozenset({"cmd", "powershell", "pwsh", "bash", "sh", "zsh", "dash", "ksh"})
_RUNNERS = _SHELLS | {"dash", "ksh", "fish", "csh", "tcsh", "eval", "source", ".", "xargs", "ssh", "su"}
_INTERPRETER = re.compile(r"(?:pythonw?|py|pypy3?|node(?:js)?|deno|bun|ruby|perl|php|lua|rscript|julia)(?:\d+(?:\.\d+)*)?")
_SINKS = frozenset({"cat", "tee"})
_WRAPPERS = frozenset({"sudo", "env", "exec", "command", "time", "nohup", "uv", "poetry", "pipenv", "run"})
_HEREDOC = re.compile(r"""(?<!<)<<(?!<)(?P<tab>-?)[ \t]*(?:'(?P<q1>[^'\r\n]+)'|"(?P<q2>[^"\r\n]+)"|(?P<esc>\\)?(?P<bare>[A-Za-z_]\w*))""")
_STATEMENT_END = re.compile(r";|&&|\r|\n")
_CONTINUED = re.compile(r"(?<!\\)(?:\\\\)*\\$")
_BOUNDARY = re.compile(r"[;&|\r\n]")
_FRAGMENT = 80
_RUNS = frozenset({"/c", "/k", "/r", "-c", "-command", "-commandwithargs"})


def _parts(command: str) -> Iterator[tuple[str, bool]]:
    start, invoked, going, outer = 0, False, False, []
    for match in _BOUNDARIES.finditer(command):
        if boundary := match["boundary"]:
            text = command[start:match.start()]
            if not going:
                yield text, invoked
            if boundary in "({":
                outer.append(going or bool(text.strip()) and not _LOOP.match(text))
            going = boundary in ")}" and bool(outer) and outer.pop()
            start, invoked = match.end(), boundary == "&"
    if not going:
        yield command[start:], invoked


def _program(word: str) -> str:
    name = re.split(r"[\\/]", word)[-1].casefold()
    return name.removesuffix(".exe")


def _opens(part: str, platform: str, invoked: bool, *, quoted_commands: bool) -> str:
    mac = platform == "darwin"
    tokens = iter(_WORD.finditer(part))
    for token in tokens:
        raw = token.group()
        if raw not in (".", "@", "call"):
            break
        invoked |= raw in (".", "call")
    else:
        return ""
    if raw[0] in "\"'" and not (invoked or quoted_commands):
        return ""
    first = raw.strip("\"'").lstrip("@")
    if first.startswith("$") or re.match(r"\w+=", first):
        return ""
    program = _program(first)
    if program in _SHELLS:
        for flag in tokens:
            if flag.group().strip("\"'").casefold() in _RUNS:
                payload = part[flag.end():].strip()
                if payload and payload[0] in "\"'" and payload.endswith(payload[0]) and _WORD.fullmatch(payload):
                    payload = payload[1:-1]
                return _launches(payload, platform, quoted_commands=program not in ("powershell", "pwsh"))
        return ""
    if program.removesuffix(".cmd") in _EDITORS:
        return "" if any(_NO_EDITOR_WINDOW.fullmatch(word.group().strip("\"'")) for word in tokens) else part
    if program in _OPENERS or program in _WINDOWED or (mac and program == "open"):
        return part
    if program == "rundll32":
        return part if _RUNDLL.search(part) else ""
    if mac and program == "osascript":
        return part if _APPLESCRIPT.search(part) else ""
    return part if platform == "win32" and (_SCHEME.fullmatch(first) or first.casefold().endswith(_OPENED)
                    or invoked and first.casefold().endswith(".exe") and not _CONSOLE.fullmatch(program)) else ""


def _launches(command: str, platform: str, *, quoted_commands: bool = False) -> str:
    def mask_string(match):
        if re.search(r"\bnew-object\s+-comobject\s*$", command[:match.start()], re.I):
            return match[0]
        return " "

    command = re.sub(r"`\r?\n" if platform == "win32" else r"(?<!\\)\\\r?\n", " ", _without_script_bodies(command))
    if found := _API.search(_STRING.sub(mask_string, command)):
        return found[0]
    for part, invoked in _parts(command):
        if found := _opens(part, platform, invoked, quoted_commands=quoted_commands):
            return found
    return ""


def _blank_strings(text: str) -> str:
    return _STRING.sub(lambda match: " " * len(match[0]), text)


def _programs(text: str) -> list[str]:
    programs = []
    for part, _ in _parts(text):
        for word in part.split():
            if word in (".", "@") or re.match(r"\w+=", word) or word.casefold() in _WRAPPERS:
                continue
            programs.append(_program(word))
            break
    return programs


def _receives(receiver: list[str], after: str) -> str:
    if not receiver or any(program in _RUNNERS for program in receiver + _programs(after)):
        return "commands"
    return "data" if _INTERPRETER.fullmatch(receiver[0]) or receiver[0] in _SINKS else "commands"


def _substitutions(body: str) -> list[str]:
    found, index = [], 0
    while index < len(body):
        char = body[index]
        if char == "\\":
            index += 2
        elif char == "`":
            end = body.find("`", index + 1)
            end = len(body) if end < 0 else end
            found.append(body[index + 1:end])
            index = end + 1
        elif body.startswith("$(", index):
            depth, end = 1, index + 2
            while end < len(body) and depth:
                depth += (body[end] == "(") - (body[end] == ")")
                end += 1
            found.append(body[index + 2:end - (1 if depth == 0 else 0)])
            index += 2
        else:
            index += 1
    return found


def _without_script_bodies(command: str) -> str:
    lines = command.splitlines(keepends=True)
    kept, index = [], 0
    while index < len(lines):
        pieces = []
        while True:
            line = lines[index].rstrip("\r\n")
            kept.append(lines[index])
            index += 1
            joined = index < len(lines) and _CONTINUED.search(_blank_strings(line))
            pieces.append(line[:-1] + " " if joined else line)
            if not joined:
                break
        line = "".join(pieces)
        blanked = _blank_strings(line)
        markers = [m for m in _HEREDOC.finditer(line) if blanked.startswith("<<", m.start())]
        if not markers:
            continue
        receiver, previous = [], 0
        for number, marker in enumerate(markers):
            between = blanked[previous:marker.start()]
            if not (number and not _BOUNDARY.search(between)):
                receiver = _programs(between)[-1:] or receiver
            rest = blanked[marker.end():markers[number + 1].start() if number + 1 < len(markers) else None]
            after = rest[:stop.start()] if (stop := _STATEMENT_END.search(rest)) else rest
            previous = marker.end()
            tag = marker["q1"] or marker["q2"] or marker["bare"]
            for end in range(index, len(lines)):
                closing = lines[end].rstrip("\r\n")
                if (closing.lstrip("\t") if marker["tab"] else closing) == tag:
                    break
            else:
                break
            if _receives(receiver, after) == "commands":
                kept.extend(lines[index:end + 1])
            elif not (marker["q1"] or marker["q2"] or marker["esc"]):
                kept.extend(f"{command}\n" for command in _substitutions("".join(lines[index:end])))
            index = end + 1
    return "".join(kept)


def on_screen_fragment(command: str, platform: str = sys.platform) -> str:
    found = _launches(command, platform, quoted_commands=platform == "darwin")
    text = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", found).split())
    if not found:
        return ""
    return text[:_FRAGMENT].rstrip() + "…" if len(text) > _FRAGMENT else text or "?"


def launches_on_screen(command: str, platform: str = sys.platform) -> bool:
    return bool(on_screen_fragment(command, platform))
