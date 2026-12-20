import logging
import ntpath
import os
import posixpath
import re
import shlex

from ..agent.data_floor import expand_variables
from ..work_area import PROJECT, PathRefused, inside, resolved
from .write_floor import FORMAT_WORDS, STREAM_WORDS

logger = logging.getLogger(__name__)

DEST, ALL, COPY, RENAME = "dest", "all", "copy", "rename"
WRITERS = {
    **dict.fromkeys(("out-file", "set-content", "add-content", "clear-content", "tee-object", "new-item", "export-csv",
                     "export-clixml", "sc", "ac", "clc", "ni", "start-transcript"), DEST),
    **dict.fromkeys(("tee", "touch", "mkdir", "md", "remove-item", "ri", "rm", "del", "erase", "rd", "rmdir",
                     "move-item", "mi", "mv", "move", "chmod", "chown", "chgrp", "truncate",
                     "icacls", "attrib", "takeown", "unlink", "shred"), ALL),
    **dict.fromkeys(("rename-item", "rni", "ren", "rename"), RENAME),
    **dict.fromkeys(("copy-item", "cpi", "cp", "copy", "xcopy", "robocopy", "install", "ln", "rsync"), COPY),
}
PATH_PARAMS = {"path", "filepath", "literalpath", "destination", "outfile", "destinationpath", "lp", "pspath", "o",
               "output", "outputfile", "outputdirectory"}
SOURCE_PARAMS = ("filepath", "literalpath", "pspath", "lp", "path")
VALUE_PARAMS = {"newname", "value", "encoding", "filter", "include", "exclude", "itemtype", "stream", "inputobject", "width",
                "delimiter", "credential", "type", "name", "headers", "uri", "body", "method", "contenttype", "useragent",
                "timeoutsec"}
READ_PARAMS = {"source", "infile", "container"}
SHELLS = {"powershell", "pwsh", "cmd", "bash", "sh", "zsh", "wsl", "ksh", "dash"}
POSIX_SHELLS = SHELLS - {"powershell", "pwsh", "cmd"}
SHELL_FLAGS = {"-c", "-command", "/c", "/k", "-lc", "-ic"}
CHANGE_DIRECTORY = {"cd", "chdir", "set-location", "sl", "pushd", "push-location"}
SLASH_SWITCHES = {"/mir", "/purge", "/move", "/mov", "/xo", "/np", "/ndl", "/njh", "/njs", "/nfl", "/is", "/it", "/copy",
                  "/dcopy", "/mt", "/e", "/s", "/z", "/b", "/r", "/w", "/l"}
PREFIXES = {"call", "start"}
WRAPPERS = {
    "sudo": ("CDghpRrTtUu", {"--chdir", "--chroot", "--close-from", "--command-timeout", "--group", "--host", "--other-user",
                             "--prompt", "--role", "--type", "--user"}, 0),
    "doas": ("aCu", set(), 0),
    "env": ("CPSu", {"--chdir", "--split-string", "--unset"}, 0),
    "nice": ("n", {"--adjustment"}, 0),
    "ionice": ("cn", {"--class", "--classdata"}, 0),
    "time": ("fo", {"--format", "--output"}, 0),
    "timeout": ("ks", {"--kill-after", "--signal"}, 1),
    "stdbuf": ("eio", {"--error", "--input", "--output"}, 0),
    "exec": ("a", set(), 0),
    "command": ("", set(), 0), "builtin": ("", set(), 0), "nohup": ("", set(), 0), "setsid": ("", set(), 0),
}
ASSIGNMENT = re.compile(r"[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=.*", re.S)
KEYWORDS = {"if", "then", "elif", "else", "while", "until", "do", "!"}
NOTHING = {"nul", "$null", "/dev/null", "null"}
DEPTH = 3
_NEW_LINE = re.compile(r"\r?\n")


class Token:
    __slots__ = ("text", "dynamic", "redirect")

    def __init__(self, text, dynamic=False, redirect=False):
        self.text, self.dynamic, self.redirect = text, dynamic, redirect


def split(text, windows, *, facts=None, pipes=None, inputs=None):
    segments, tokens, word = [], [], []
    groups, pending = [], []
    cases = 0
    state = {"dynamic": False, "quoted": False}

    def finish_word():
        nonlocal cases
        if word or state["quoted"]:
            value = "".join(word)
            if facts is not None and not tokens:
                if windows and state["quoted"]:
                    value = ""
                elif not windows and not state["quoted"]:
                    if value == "case":
                        cases += 1
                    elif value == "esac" and cases:
                        cases -= 1
            tokens.append(Token(value, state["dynamic"]))
        word.clear()
        state.update(dynamic=False, quoted=False)

    def finish_segment():
        finish_word()
        if tokens:
            segments.append(tokens[:])
        tokens.clear()

    index, size = 0, len(text)
    while index < size:
        char = text[index]
        if facts is not None:
            if windows and char == "$" and not tokens and not word:
                assignment = re.match(r"\$(?:\w+:)?\w+(?:[ \t]*,[ \t]*\$\w+)*[ \t]*=", text[index:])
                if assignment:
                    index += assignment.end()
                    continue
            if windows and char == "@" and (start := re.match(r"@(['\"])[ \t]*\r?\n", text[index:])):
                index += start.end()
                end = re.search(r"(?m)^" + start[1] + "@", text[index:])
                if not end:
                    facts.add("unknown")
                    break
                if inputs is not None and text[index + end.end():].lstrip(" \t").startswith("|"):
                    inputs[len(segments) + 1] = text[index:index + end.start()]
                index += end.end()
                state["quoted"] = True
                continue
            if not windows and text.startswith("<<", index):
                start = re.match(r"<<(-?)[ \t]*(['\"]?)([\w.-]+)\2", text[index:])
                if start:
                    finish_word()
                    pending.append((len(segments), start[3], start[1]))
                    index += start.end()
                    continue
            if char == "\n" and pending:
                for target, delimiter, strip_tabs in pending:
                    index += 1
                    end = re.search(r"(?m)^" + (r"\t*" if strip_tabs else "") + re.escape(delimiter) + r"\r?$", text[index:])
                    if not end:
                        facts.add("unknown")
                        index = size
                        break
                    if inputs is not None:
                        inputs[target] = text[index:index + end.start()]
                    index += end.end()
                pending.clear()
        if char in "'\"":
            end, body = index + 1, []
            while end < size:
                piece = text[end]
                if piece == char:
                    if windows and end + 1 < size and text[end + 1] == char:
                        body.append(char)
                        end += 2
                        continue
                    break
                if char == '"' and end + 1 < size and (piece == "`" if windows else piece == "\\" and text[end + 1] in '$`"\\\n'):
                    body.append(text[end + 1] if windows or text[end + 1] != "\n" else "")
                    end += 2
                    continue
                body.append(piece)
                end += 1
            if end == size and facts is not None:
                facts.add("unknown")
            inner = "".join(body)
            state["quoted"] = True
            state["dynamic"] = state["dynamic"] or (char == '"' and ("$" in inner or "`" in inner and not windows))
            word.append(inner)
            index = end + 1
            continue
        if char == ("`" if windows else "\\") and index + 1 < size:
            if continued := _NEW_LINE.match(text, index + 1):
                index = continued.end()
                continue
            word.append(text[index + 1])
            index += 2
            continue
        if char == "$" and (variable := re.match(r"\$\{(?:env:)?\w+\}", text[index:], re.I)):
            state["dynamic"] = True
            word.append(variable[0])
            index += len(variable[0])
            continue
        if char == "#" and not word:
            while index < size and text[index] != "\n":
                index += 1
            continue
        if facts is not None:
            if char in "({":
                groups.append(")" if char == "(" else "}")
            elif char == ")" and cases and not groups:
                finish_segment()
            elif char in ")}" and (not groups or groups.pop() != char):
                facts.add("unknown")
        if char == ">":
            fd = "".join(word)
            if re.fullmatch(r"\d*|\*|&", fd) and not state["quoted"]:
                word.clear()
            else:
                finish_word()
            index += 1
            if index < size and text[index] == ">":
                index += 1
            if index < size and text[index] == "|":
                index += 1
            if index < size and text[index] == "&" and index + 1 < size and (text[index + 1].isdigit() or text[index + 1] == "-"):
                index += 2
                continue
            tokens.append(Token(">", redirect=True))
            continue
        if char.isspace() and char != "\n":
            finish_word()
        elif char in "\n;|&{}":
            finish_segment()
            if facts is not None and windows and char == "&" and not text.startswith("&&", index) and text[index - 1] != "&":
                tokens.append(Token("&"))
            if pipes is not None and char == "|" and not text.startswith("||", index) and text[index - 1] != "|":
                pipes.add(len(segments))
        elif char in "()":
            if char == "(" and word and word[-1] in ("$", "@"):
                word.append(char)
                state["dynamic"] = True
            else:
                finish_word()
        else:
            if char == "$" and not text.startswith("$null", index) or char == "\x60" and facts is not None:
                state["dynamic"] = True
            if char == "%" and windows and text.find("%", index + 1) > index + 1:
                state["dynamic"] = True
            word.append(char)
        index += 1
    finish_segment()
    if facts is not None and (groups or pending or text.rstrip().endswith(("|", "&&", "\x60" if windows else "\\"))):
        facts.add("unknown")
    return segments


def renamed(positional, named):
    paths = [item for key in SOURCE_PARAMS for item in named.get(key, [])]
    source, rest = (paths[:1], list(positional)) if paths else (positional[:1], list(positional[1:]))
    new, rest = (named["newname"][:1], rest) if named.get("newname") else (rest[:1], rest[1:])
    found = [*source, *rest]
    for token in new:
        text = token.text
        if source and not token.dynamic and "/" not in text and "\\" not in text:
            where = source[0].text
            found.append(Token(where[:max(where.rfind("/"), where.rfind("\\")) + 1] + text, source[0].dynamic))
        else:
            found.append(token)
    return found


def name_of(token):
    base = os.path.basename(token.replace("\\", "/")).lower()
    return base[:-4] if base.endswith(".exe") else base


def _path_like(value):
    return bool(re.search(r"[\\/]|^[A-Za-z]:|^~|^\.", value)) and not re.match(r"[A-Za-z][A-Za-z0-9+.-]*://", value)


POWERSHELL = {"out-file", "set-content", "add-content", "clear-content", "tee-object", "new-item", "export-csv", "export-clixml",
              "start-transcript", "remove-item", "rename-item", "move-item", "copy-item", "expand-archive", "compress-archive",
              "invoke-webrequest", "invoke-restmethod", "start-bitstransfer", "copy-itemproperty",
              "sc", "ac", "clc", "ni", "ri", "rni", "mi", "cpi", "iwr", "irm", "ren", "del", "erase", "rd", "md"}
WEB = ("invoke-webrequest", "iwr", "invoke-restmethod", "irm")


def written(name):
    if name in ("expand-archive", "compress-archive"):
        return {"destinationpath"}
    if name in WEB:
        return {"outfile"}
    if name in ("start-bitstransfer", "copy-itemproperty"):
        return {"destination"}
    kind = WRITERS.get(name)
    if kind == COPY:
        return {"destination"}
    if kind in (ALL, RENAME):
        return set(PATH_PARAMS)
    if kind == DEST:
        return {*SOURCE_PARAMS, "outputdirectory"}
    return set()


SED_LONG = ("binary", "debug", "expression", "file", "follow-symlinks", "in-place", "line-length", "null-data", "zero-terminated",
            "quiet", "silent", "regexp-extended", "separate", "sandbox", "unbuffered", "version", "help", "posix")


def sed_words(words, l_takes_argument=True):
    in_place = scripted = False
    operands, suffixes, index, options = [], [], 0, True
    while index < len(words):
        word = words[index]
        text = word.text
        index += 1
        if not options or len(text) < 2 or text[0] != "-":
            operands.append(word)
        elif text == "--":
            options = False
        elif text[1] == "-":
            name, equals, suffix = text[2:].partition("=")
            matches = [long for long in SED_LONG if name and long.startswith(name)]
            if len(matches) == 1:
                if matches[0] == "in-place":
                    in_place = True
                    suffixes.append(suffix)
                elif matches[0] in ("expression", "file"):
                    scripted = True
                    index += 0 if equals or index >= len(words) else 1
                elif matches[0] == "line-length":
                    index += 0 if equals or index >= len(words) else 1
        else:
            for position, letter in enumerate(text[1:], 1):
                if letter == "i":
                    in_place = True
                    suffixes.append(text[position + 1:])
                    break
                if letter == "l" and not l_takes_argument:
                    continue
                if letter in "efl":
                    scripted = scripted or letter != "l"
                    index += 0 if text[position + 1:] or index >= len(words) else 1
                    break
    return in_place, scripted, operands, suffixes


def powershell_paths(arguments, writes):
    given, maybe, index = [], [], 0
    arguments = list(arguments)
    while index < len(arguments):
        token, text = arguments[index], arguments[index].text
        index += 1
        if len(text) < 2 or text[0] != "-" or text[1:].isdigit() or token.redirect:
            continue
        key, colon, value = text.lstrip("-").partition(":")
        key = key.lower()
        if not colon or key in PATH_PARAMS or key in VALUE_PARAMS:
            continue
        if value:
            candidate = Token(value, token.dynamic)
        elif index < len(arguments) and not arguments[index].redirect:
            candidate = arguments[index]
            index += 1
        else:
            continue
        paths = [name for name in PATH_PARAMS if name.startswith(key)] if len(key) >= 2 else []
        values = [name for name in (*VALUE_PARAMS, *READ_PARAMS) if name.startswith(key)] if len(key) >= 2 else []
        if paths and not values and all(name in writes for name in paths):
            given.append(candidate)
        elif any(name in writes for name in paths) or (not paths and not values and _path_like(candidate.text)):
            maybe.append(candidate)
    return given, maybe


CLONE_VALUES = {"-b", "--branch", "-o", "--origin", "-c", "--config", "--depth", "--reference", "--reference-if-able",
                "--separate-git-dir", "--template", "-u", "--upload-pack", "-j", "--jobs", "--filter", "--shallow-since",
                "--shallow-exclude", "--server-option", "--bundle-uri"}


def clone_targets(arguments):
    paths, targets, options = [], [], True
    words = iter(arguments)
    for token in words:
        key, equals, value = token.text.partition("=")
        if not options or not key.startswith("-"):
            paths.append(token)
        elif key == "--":
            options = False
        elif key in CLONE_VALUES:
            argument = Token(value, token.dynamic) if equals else next(words, None)
            if key == "--separate-git-dir" and argument:
                targets.append(argument)
    if len(paths) > 1:
        return [paths[1], *targets]
    if not paths:
        return [Token("."), *targets]
    repository = paths[0].text.rstrip("/\\").replace("\\", "/").removesuffix("/.git")
    name = re.split(r"[/:]", repository)[-1].removesuffix(".git")
    return [Token(name or ".", paths[0].dynamic), *targets]


def _options(arguments):
    positional, named, index = [], {}, 0
    while index < len(arguments):
        token = arguments[index]
        text = token.text
        if (text[:1] == "/" and not token.dynamic and (re.fullmatch(r"/[A-Za-z]", text) or text.lower().partition(":")[0] in SLASH_SWITCHES)):
            named.setdefault(text[1:].lower(), [])
        elif len(text) > 1 and text[0] == "-" and not text[1:].isdigit() and not token.redirect:
            key, colon, value = text.lstrip("-").lower().partition(":")
            if colon and value:
                named.setdefault(key, []).append(Token(value, token.dynamic))
            elif key in PATH_PARAMS or key in VALUE_PARAMS:
                if index + 1 < len(arguments) and not arguments[index + 1].redirect:
                    named.setdefault(key, []).append(arguments[index + 1])
                    index += 1
            else:
                named.setdefault(key, [])
        else:
            positional.append(token)
        index += 1
    return positional, named


def writes(command, cwd, roots, *, windows=None, home=None, depth=0):
    return classify(command, cwd, lambda path: "inside" if inside(path, roots) else "outside",
                    windows=windows, home=home, depth=depth)[1]


def _targets(name, rest):
    positional, named = _options(rest)
    kind = WRITERS.get(name)
    found = []
    if kind == DEST:
        found = [item for key in SOURCE_PARAMS for item in named.get(key, [])]
        if name == "start-transcript":
            found += named.get("outputdirectory") or []
        found = found or positional[:1]
        if name in ("new-item", "ni") and named.get("name"):
            folder = [token for token in found] or [Token(".")]
            found = [Token(os.path.join(folder[0].text, item.text), folder[0].dynamic or item.dynamic) for item in named["name"]]
    elif kind == ALL:
        found = [*positional, *(item for key in PATH_PARAMS for item in named.get(key, []))]
        if name in ("mkdir", "md") and named.get("name"):
            found += named["name"]
    elif kind == RENAME:
        found = renamed(positional, named)
    elif kind == COPY:
        found = [*(named.get("destination") or [])] or (positional[-1:] if len(positional) > 1 else [Token(".")])
    elif name in ("invoke-webrequest", "iwr", "invoke-restmethod", "irm"):
        found = named.get("outfile") or []
    elif name in ("curl", "wget"):
        found = [*(named.get("o") or []), *(named.get("output") or [])]
        if name == "curl" and "O" in {token.text.lstrip("-") for token in rest}:
            found.append(Token("."))
    elif name == "expand-archive":
        found = named.get("destinationpath") or positional[1:2]
    elif name == "tar":
        found = [rest[at + 1] for at, token in enumerate(rest[:-1]) if token.text in ("-C", "--directory")]
    elif name == "git" and positional and positional[0].text == "clone":
        found = clone_targets(rest[rest.index(positional[0]) + 1:])
    elif name == "git" and positional and positional[0].text == "init":
        found = positional[1:2] or [Token(".")]
    elif name == "dd":
        found = [Token(token.text[3:], token.dynamic) for token in rest if token.text.startswith("of=")]
    elif name == "sed" and "i" in named:
        found = positional[1:]
    return found


def _comma_pieces(arguments):
    pieces, open_array, skip = [], False, False
    for token in arguments:
        text = token.text
        if skip:
            skip = False
            continue
        value = text
        if len(text) > 1 and text[0] == "-" and not text[1:].isdigit():
            key, colon, tail = text.lstrip("-").partition(":")
            if key.lower() in VALUE_PARAMS:
                skip = not colon
                open_array = False
                continue
            if not (colon and tail):
                open_array = False
                continue
            value = tail
        if "," in value or open_array:
            pieces += [Token(piece.strip(), token.dynamic) for piece in value.split(",") if piece.strip()]
        open_array = value.endswith(",")
    return pieces


COPY_LIKE = ("copy-item", "cpi", "copy-itemproperty", "expand-archive", "compress-archive", "start-bitstransfer")
SOURCE_NAMES = ("path", "literalpath", "pspath", "lp", "filepath", "source")
DESTINATION_NAMES = ("destination", "destinationpath")


def _names(named, wanted):
    return any(key in wanted or (len(key) >= 2 and any(name.startswith(key) for name in wanted)) for key in named)


def extra_targets(name, rest):
    positional, named = _options(rest)
    found = []
    if name in POWERSHELL:
        given, maybe = powershell_paths(rest, written(name))
        found += [*given, *maybe, *_comma_pieces(rest)]
        if name in COPY_LIKE:
            if _names(named, SOURCE_NAMES) and not _names(named, DESTINATION_NAMES):
                found += [*positional[:1], *positional[-1:]]
            elif name in ("expand-archive", "compress-archive", "start-bitstransfer") and not _names(named, DESTINATION_NAMES):
                found += positional[1:2]
    elif name == "sed":
        for takes in (True, False):
            in_place, scripted, operands, suffixes = sed_words(rest, takes)
            if not in_place:
                continue
            files = [word for word in (operands if scripted else operands[1:]) if word.text]
            found += files
            for suffix in suffixes:
                if "/" in suffix or "\\" in suffix:
                    for word in files:
                        base = re.split(r"[\\/]", word.text)[-1]
                        backup = suffix.replace("*", base) if "*" in suffix else base + suffix
                        found.append(Token(backup, word.dynamic))
                        if not (os.path.isabs(backup) or os.path.splitdrive(backup)[0] or backup.startswith(("~", "/", "\\"))):
                            found.append(Token(word.text[:len(word.text) - len(base)] + backup, word.dynamic))
    return found


_VARIABLE = re.compile(r"\$(?:\{(?:\w+:)?\w+\}|(?:\w+:)?\w+)")


def _file(value, windows):
    return ntpath.normcase(ntpath.normpath(value)) if windows else posixpath.normpath(value)


def _wrapped(words):
    name = name_of(words[0].text)
    short, long, before = WRAPPERS[name]
    words = words[1:]
    while words and len(arg := words[0].text) > 1 and arg[0] == "-":
        words = words[1:]
        if arg == "--":
            break
        if name == "command" and arg[1] != "-" and {"v", "V"} & set(arg):
            return [], None
        option, equals, value = arg.partition("=") if arg.startswith("--") else (arg, "", "")
        at = next((index for index, letter in enumerate(arg) if letter in short), 0) if arg[1] != "-" else 0
        if at:
            option, equals, value = arg[at], arg[at + 1:], arg[at + 1:]
        if (at or option in long) and not equals:
            value, words = words[0].text if words else "", words[1:]
        if name == "env" and option in ("S", "--split-string"):
            return words, value
    return words[before:], None


def program_words(words):
    named = False
    while words:
        if ASSIGNMENT.fullmatch(words[0].text) or named and "=" in words[0].text:
            words = words[1:]
        elif (name := name_of(words[0].text)) in WRAPPERS:
            words, line = _wrapped(words)
            if line is not None:
                return words, line
            named = name in ("env", "sudo")
        else:
            break
    return words, None


def begun(words):
    while words and (words := program_words(words)[0]) and (words[0].text.lower() in PREFIXES or words[0].text in KEYWORDS):
        words = words[1:]
    return words


def _commands(command, here, windows, home, depth, floor=None, facts=None):
    pipes = set() if facts is not None else None
    inputs = {} if facts is not None else None
    bindings = {}
    downloaded, files = False, set()
    for position, segment in enumerate(split(command, windows, facts=facts, pipes=pipes, inputs=inputs)):
        piped = downloaded and position in pipes
        redirect = [index for index, token in enumerate(segment) if token.redirect]
        for index in redirect:
            if index + 1 < len(segment):
                yield "", [segment[index + 1]], here
            else:
                yield "", [Token(">", True)], here
        words = [token for index, token in enumerate(segment)
                 if not token.redirect and index - 1 not in redirect]
        if facts is not None and not windows and words:
            key, equals, value = words[0].text.partition("=")
            if equals and re.fullmatch(r"[A-Za-z_]\w*", key):
                if words[0].dynamic and value.startswith("$("):
                    bindings.pop(key, None)
                    words[0] = Token(value[2:])
                elif len(words) == 1:
                    bindings[key] = "" if words[0].dynamic else value
        if facts is not None and _deletes_inside(words):
            facts.add("delete")
        while words:
            words, line = program_words(words)
            if line is not None:
                if depth < DEPTH:
                    line = " ".join([line, *(shlex.quote(item.text) for item in words)])
                    yield from _commands(line, here, windows, home, depth + 1, floor, facts)
                elif facts is not None:
                    facts.add("unknown")
                words = []
            if not words or not (words[0].text.lower() in PREFIXES or facts is not None and words[0].text in KEYWORDS
                                 or words[0].text in ("&", ".")):
                break
            words = words[1:]
        if not words:
            continue
        program = words[0].text
        if (facts is not None and words[0].dynamic and _VARIABLE.fullmatch(program)
                and (not windows or segment[0].text in ("&", "."))):
            program = bindings.get(program[1:].strip("{}"))
            if not program:
                facts.add("unknown")
                continue
        name = name_of(program)
        rest = words[1:]
        if facts is not None:
            if not name:
                downloaded = False
                continue
            if files and _file(program, windows) in files:
                facts.add("execute")
            downloaded = _action(name, rest, facts, piped, files, windows, depth, here, _GIT_ELSEWHERE.search(command) is not None)
            if downloaded:
                outputs = [segment[i + 1] for i in redirect if i + 1 < len(segment)] + _targets(name, rest)
                for item in outputs:
                    if item.text == "-":
                        continue
                    downloaded = False
                    if item.text.lower() not in NOTHING and item.text != ".":
                        files.add(_file(item.text, windows))
        if name in CHANGE_DIRECTORY:
            positional, named = _options(rest)
            positional = [token for token in positional if token.text.lower() != "/d"]
            target = (named.get("path") or named.get("literalpath") or positional or [None])[0]
            if target is None or target.text.startswith("-") or (target.dynamic and floor is None):
                here = None
            else:
                try:
                    if floor is not None:
                        here = floor.path(target.text, here)
                    else:
                        here = resolved(target.text, here, home) if here is not None or os.path.isabs(target.text) else None
                except PathRefused:
                    here = None
            continue
        if name in SHELLS and depth < DEPTH:
            inner = name not in POSIX_SHELLS if facts is not None else windows
            if inputs is not None and position in inputs and _script(name, rest)[0] == "-":
                yield from _commands(inputs[position], here, inner, home, depth + 1, floor, facts)
                continue
            for position, token in enumerate(rest[:-1]):
                if token.text.lower() in SHELL_FLAGS:
                    args = rest[position + 1:]
                    nested = " ".join(item.text if len(args) == 1 or not re.search(r"\s", item.text)
                                      else '"' + item.text + '"' for item in args)
                    yield from _commands(nested, here, inner, home, depth + 1, floor, facts)
                    break
            continue
        yield name, rest, here


def _classify(command, cwd, reach, *, windows, home, depth, extra):
    windows = os.name == "nt" if windows is None else windows
    home = home or os.path.expanduser("~")
    outside, projects = [], []

    def judge(token, folder):
        text = token.text
        if text.lower() in NOTHING:
            return
        if token.dynamic:
            outside.append(text or "<variable>")
            return
        if text in ("", "."):
            text = "."
        if text.startswith("~") and text not in ("~",) and not text.startswith(("~/", "~\\")):
            outside.append(text)
            return
        prefix = 4 if text[:4] in ("\\\\?\\", "\\\\.\\") else 0
        wild = re.search(r"[*?\[]", text[prefix:])
        if wild:
            text = os.path.dirname(text[:prefix + wild.start()] + "x") or "."
        try:
            relative = not (os.path.isabs(text) or text.startswith(("~", "\\", "/")) or os.path.splitdrive(text)[0])
            if relative and folder is None:
                outside.append(text)
                return
            where = reach(resolved(text, folder, home))
            if where == PROJECT:
                projects.append(text)
            elif where != "inside":
                outside.append(text)
        except PathRefused:
            outside.append(text)

    for name, rest, here in _commands(command, cwd, windows, home, depth):
        if not name:
            if not extra:
                judge(rest[0], here)
            continue
        for token in (extra_targets if extra else _targets)(name, rest):
            judge(token, here)
    return projects, outside


def _classic_classify(command, cwd, reach, *, windows=None, home=None, depth=0):
    return _classify(command, cwd, reach, windows=windows, home=home, depth=depth, extra=False)


def _extra_classify(command, cwd, reach, *, windows=None, home=None, depth=0):
    return _classify(command, cwd, reach, windows=windows, home=home, depth=depth, extra=True)


def classify(command, cwd, reach, *, windows=None, home=None, depth=0):
    options = dict(windows=windows, home=home, depth=depth)
    projects, outside = _classic_classify(command, cwd, reach, **options)
    try:
        more_projects, more_outside = _extra_classify(command, cwd, reach, **options)
    except Exception as exc:
        logger.warning("The additional reading of a command failed: %s", type(exc).__name__)
        more_projects, more_outside = [], []
    return ([*projects, *(text for text in dict.fromkeys(more_projects) if text not in projects)],
            [*outside, *(text for text in dict.fromkeys(more_outside) if text not in outside)])


_DELETES = {"remove-item", "ri", "rm", "del", "erase", "rd", "rmdir"}
_RECURSE = re.compile(r"/s|--recursive|-recurse(?::\$true)?|-[firv]*r[firv]*", re.I)


_ACTIONS = {
    "delete": _DELETES | {"unlink", "shred", "clear-recyclebin"},
    "send": {"mail", "mailx", "sendmail", "msmtp", "mutt", "send-mailmessage"},
    "download": {*WEB, "curl", "wget", "fetch"},
    "run": SHELLS | {"iex", "invoke-expression", "python", "python3", "python2", "py", "node", "ruby", "perl", "php", "eval"},
    "transfer": {"scp", "rsync", "sftp"},
    "infrastructure": {"terraform", "terragrunt", "pulumi", "cdk", "tofu"},
    "git": {
        "push": lambda git: git.has("force", "force-with-lease", "delete", "mirror", "prune") or any(
            name.startswith(("+", ":")) for name in [*git.named, *(git.paths or [])]),
        "reset": lambda git: git.has("hard", "merge"),
        "checkout": lambda git: git.has("force") or git.checks_out_files(),
        "switch": lambda git: git.has("force", "discard-changes"),
        "restore": lambda git: git.has("worktree") or not git.sure("staged"),
        "branch": lambda git: git.has("delete-anyway") or git.has("delete") and git.has("force"),
        "worktree": lambda git: git.named[:1] == ["remove"] and git.has("force"),
        "rm": lambda git: git.has("force") and not git.sure("cached"),
        "clean": lambda git: git.has("force") and not git.sure("dry-run"),
        "stash": lambda git: git.named[:1] in (["drop"], ["clear"]),
    },
}


_GIT_CHECKOUT = ("conflict= detach force guess ignore-other-worktrees merge orphan= overwrite-ignore progress quiet "
                 "recurse-submodules track")
_GIT_FILES = "ignore-skip-worktree-bits ours overlay patch pathspec-file-nul pathspec-from-file= theirs"
_GIT_OPTIONS = {
    "push": ("all atomic branches delete dry-run exec= follow-tags force force-if-includes force-with-lease ipv4 ipv6 mirror "
             "porcelain progress prune push-option= quiet receive-pack= recurse-submodules= repo= set-upstream signed tags thin "
             "verbose verify", "d:delete f:force n:dry-run o:push-option="),
    "reset": ("hard intent-to-add inter-hunk-context= keep merge mixed patch pathspec-file-nul pathspec-from-file= quiet "
              "recurse-submodules refresh soft unified=", "U:unified="),
    "checkout": (f"{_GIT_CHECKOUT} {_GIT_FILES}", "b:new-branch= B:new-branch= d:detach f:force t:track"),
    "switch": (f"{_GIT_CHECKOUT} create= discard-changes force-create=", "c:create= C:force-create= d:detach f:force t:track"),
    "restore": (f"conflict= ignore-unmerged merge progress quiet recurse-submodules source= staged worktree {_GIT_FILES}",
                "s:source= S:staged W:worktree"),
    "branch": ("abbrev all color column contains copy create-reflog delete edit-description force format= ignore-case list merged "
               "move omit-empty points-at= quiet recurse-submodules remotes set-upstream set-upstream-to= show-current sort= "
               "track unset-upstream verbose with without", "d:delete D:delete-anyway f:force u:set-upstream-to="),
    "worktree": ("force", "f:force"),
    "rm": ("cached dry-run force ignore-unmatch pathspec-file-nul pathspec-from-file= quiet sparse", "f:force n:dry-run"),
    "clean": ("dry-run exclude= force interactive quiet", "e:exclude= f:force n:dry-run"),
    "stash": ("message=", "m:message="),
}


_GIT_SEPARATE = {"-C", "-c", "--config-env", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--attr-source", "--shallow-file"}
_GIT_ELSEWHERE = re.compile(r"\bGIT_(?:DIR|WORK_TREE|CONFIG\w*)\b")


class GitCall:
    def __init__(self, verb, args, here, elsewhere=False):
        self.verb, self.here, self.elsewhere = verb, here, elsewhere
        self.given, self.possible, self.named, self.paths = {}, set(), [], None
        names, letters = (options.split() for options in _GIT_OPTIONS.get(verb, ("", "")))
        self.valued = {name.rstrip("="): name.endswith("=") for name in names}
        self.letters = dict(letter.split(":") for letter in letters)
        rest = iter(args)
        for arg in rest:
            if arg == "--":
                self.paths = list(rest)
            elif arg.startswith("--"):
                self._long(arg[2:], rest)
            elif arg.startswith("-") and arg != "-":
                self._short(arg[1:], rest)
            else:
                self.named.append(arg)

    def _long(self, arg, rest):
        name, given, _ = arg.partition("=")
        meant = {(option, wanted) for start, wanted in ((name, True), *(((name[3:], False),) if name.startswith("no-") else ()))
                 for option in ([start] if start in self.valued else [option for option in self.valued if option.startswith(start)])}
        if len(meant) == 1:
            [(option, wanted)] = meant
            self.given[option] = wanted
            if wanted and self.valued[option] and not given:
                next(rest, None)
        else:
            self.possible |= {option for option, wanted in meant if wanted}

    def _short(self, arg, rest):
        for position, letter in enumerate(arg, 1):
            option = self.letters.get(letter, letter)
            self.given[option.rstrip("=")] = True
            if option.endswith("="):
                if position == len(arg):
                    next(rest, None)
                return

    def has(self, *names):
        return any(self.sure(name) or name in self.possible for name in names)

    def sure(self, name):
        return self.given.get(name, False)

    def checks_out_files(self):
        if self.paths is not None:
            return bool(self.paths)
        if any(self.sure(name) for name in ("new-branch", "orphan", "detach", "track")):
            return False
        return len(self.named) > 1 or self.has("pathspec-from-file") or bool(self.named and self._names_files(self.named[0]))

    def _names_files(self, name):
        if self.elsewhere or re.search(r"^[.:]|[*?\[]|/$", name):
            return True
        if self.here and os.path.isdir(self.here):
            return os.path.lexists(os.path.join(self.here, name))
        return bool(re.search(r"\.[A-Za-z]\w{0,7}$", name))


def _deletes_inside(words):
    programs = [program for token in words if token.dynamic and re.search(r"\$\(|\x60", token.text)
                for program in re.findall(r"(?:\$\(|\x60|[;|&])\s*([^\s;|&)\x60]+)", token.text)]
    return (any(name_of(program) in _ACTIONS["delete"] for program in programs)
            or any(re.search(r"(?i)(?:\]::|\.)delete(?:file|directory)?$", token.text) for token in words))


def _script(name, rest):
    words = iter(rest)
    for item in words:
        arg = item.text
        if arg == "-" or name in SHELLS and arg == "-s":
            break
        inline = arg.lower() in SHELL_FLAGS if name in SHELLS else arg in ("-c", "-e", "-m", "-p", "--eval", "--print")
        if inline:
            code = next(words, None)
            if arg.lower() == "-command" and code and code.text == "-":
                break
            return "", code
        if not arg.startswith("-"):
            return arg, item
    return "-", None


def _action(name, rest, facts, piped, files, windows, depth, here=None, elsewhere=False):
    args = [item.text for item in rest]
    if name in SHELLS:
        encoded = name in ("powershell", "pwsh") and any(arg.lower() in ("-enc", "-encodedcommand", "-e") for arg in args)
        if depth >= DEPTH or encoded or args and args[-1].lower() in SHELL_FLAGS:
            facts.add("unknown")
    if name in _ACTIONS["send"]:
        facts.add("send")
    handed = []
    if name == "find":
        handed = [program for flag, program in zip(args, args[1:]) if flag in ("-exec", "-execdir", "-ok", "-okdir")]
    elif name == "xargs":
        handed = [arg for arg in args if not re.match(r"-|\d+$|\{\}$", arg)][:1]
    if name == "find" and "-delete" in args or any(name_of(program) in _ACTIONS["delete"] for program in handed):
        facts.add("delete")
    if name == "git":
        index = 0
        while index < len(args) and args[index].startswith("-"):
            option, joined, value = args[index].partition("=")
            if option in _GIT_SEPARATE and not joined:
                index += 1
                value = args[index] if index < len(args) else ""
            index += 1
            if option == "-C" and here:
                here = os.path.join(here, os.path.expanduser(value))
            setting = value.lower() if option in ("-c", "--config-env") else ""
            elsewhere = elsewhere or option in ("--git-dir", "--work-tree") or setting.startswith("core.worktree")
            if setting.startswith(("alias.", "include.", "includeif.")):
                facts.add("unknown")
        if index < len(args):
            if args[index] == "send-email":
                facts.add("send")
            git = GitCall(args[index], args[index + 1:], here, elsewhere)
            if git.verb == "rm" and not git.sure("cached"):
                facts.add("delete")
            if (test := _ACTIONS["git"].get(git.verb)) and test(git):
                facts.add("destructive")
    if name in _ACTIONS["infrastructure"] and ("destroy" in args or "apply" in args and "-destroy" in args):
        facts.add("destructive")
    if name in _ACTIONS["transfer"] and args:
        target = args[-1]
        if name == "sftp" or (re.match(r"^(?:rsync://|[^/\\:]+:)", target) and not re.match(r"^[a-zA-Z]:[\\/]", target)):
            facts.add("upload")
    if name in _ACTIONS["download"]:
        if any(arg.lower().startswith(("smtp://", "smtps://")) for arg in args):
            facts.add("send")
        if any(re.match(r"(?i)^(?:-body|-infile|-form|--(?:data(?:-\w+)?|json|form|upload-file|post-data|post-file|body-data|body-file))(?:[=:]|$)", a)
               or name == "curl" and re.match(r"^-[a-zA-Z]*[dFT]", a) for a in args):
            facts.add("upload")
        return True
    if name == "start-process" and files:
        positional, named = _options(rest)
        if any(_file(item.text, windows) in files for item in (named.get("filepath") or positional[:1])):
            facts.add("execute")
    if name in _ACTIONS["run"] or re.fullmatch(r"python\d+(?:\.\d+)?", name):
        script, source = _script(name, rest)
        if script == "-" and piped or files and script and _file(script, windows) in files:
            facts.add("execute")
        if name in ("iex", "invoke-expression", "eval"):
            if _VARIABLE.fullmatch(script):
                facts.add("unknown")
            if name_of(script) in _ACTIONS["download"] or any(
                    arg.lower() in (".downloadstring", ".downloaddata") for arg in args):
                facts.add("execute")
        if script == "<" and len(args) > 1 and name_of(args[1]) in _ACTIONS["download"]:
            facts.add("execute")
        if source and source.dynamic and any(name_of(program) in _ACTIONS["download"]
                                            for program in re.findall(r"(?:\$\(|\x60)\s*([^\s)]+)", source.text)):
            facts.add("execute")
    return piped


def _content_targets(name, rest):
    given, _ = powershell_paths(rest, written(name))
    paths = given or _targets(name, rest)
    for index, item in enumerate(rest[:-1]):
        option = item.text.partition(":")[0].lower()
        if item.text.endswith(",") and (item in paths or option.startswith("-") and option[1:] in SOURCE_PARAMS):
            paths.append(rest[index + 1])
    return [Token(part.strip()) for path in paths for part in path.text.split(",") if part.strip()]


def action_facts(command, *, windows, protected=None, cwd=None):
    facts = set()
    for name, rest, _ in _commands(command, cwd, windows, os.path.expanduser("~"), 0, facts=facts):
        if name == "icacls":
            targets = rest[:1]
        elif name == "robocopy":
            targets = rest[1:2]
        elif name in ("set-content", "add-content", "out-file", "sc", "ac"):
            targets = _content_targets(name, rest)
        else:
            targets = [*_targets(name, rest), *extra_targets(name, rest)] if name else rest
        if targets and (windows or name in POWERSHELL):
            targets = [item for item in targets if not re.match(r"(?i)^(?:env:|\[[\w.]+\]::)", item.text)]
            if not targets:
                continue
        if name in _ACTIONS["delete"]:
            facts.add("delete")
        if protected:
            for item in targets:
                path = re.sub(r"(?i)\$\{?env:", "$", item.text)
                if protected(re.sub(r"\{\d+(?:,-?\d+)?:[^{}]*\}", "0", path)):
                    facts.add("protected")
                    break
    return facts


def refusal(command, cwd, floor, *, windows=None):
    if windows is None:
        windows = os.name == "nt" or bool(re.search(r"[a-z]:\\|%userprofile%|\$env:|[~}]\\|\\\*", command, re.I))
    if windows and "=" in command and "env:" in command.casefold():
        command = expand_variables(command, {"home": "~", "userprofile": "~"})
    for name, rest, here in _commands(command, cwd, windows, floor.home, 0, floor):
        if name in ("format-volume", "mkfs") or name.startswith("mkfs.") or (
                name in ("format", "format.com") and any(re.fullmatch(r"[a-z]:[\\/]?", item.text, re.I) for item in rest)):
            return FORMAT_WORDS
        if os.name == "nt" and name in ("set-content", "add-content", "clear-content", "remove-item", "sc", "ac", "clc", "ri") and any(
                re.fullmatch(r"-str(?:e(?:a(?:m)?)?)?(?::.*)?", item.text, re.I) for item in rest):
            return STREAM_WORDS
        delete = name in _DELETES
        recursive = delete and (name == "rmdir" or any(_RECURSE.fullmatch(item.text) for item in rest))
        targets = [*_targets(name, rest), *extra_targets(name, rest)] if name else rest
        for token in targets:
            if words := floor.refusal(token.text, here, delete=delete, recursive=recursive):
                return words
    return None
