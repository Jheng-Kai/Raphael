import json
import os
import re
import stat
from itertools import islice
from pathlib import Path, PureWindowsPath

from ..agent.data_floor import DataFloor
from ..bots.homes import redact_secrets
from ..memory.terms import estimate_tokens
from ..worker.guards import neutralize
from .skill_library import MAX_DISCOVERY_ENTRIES
from .store import MemberError

RULE_FILES = ("AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md")
MAX_RULE_BYTES = 256 * 1024
RULES_CUT = "\n[... not all of this file is here; read the rest of it before you rely on it ...]"
RULES_LEFT_OUT = ("[{count} more rule files of this project are not here: look for AGENTS.md and CLAUDE.md in the chosen folder and the "
                  "folders above it.]")
SECRET_FILE = re.compile(r"secret|credential|passw|token|vault|\.env|id_rsa|\.pem$|\.key$|\.db(?:-|$)|\.sqlite", re.I)


def safe_project_path(path, root):
    try:
        parts = path.relative_to(root).parts
        return (not any(SECRET_FILE.search(part) or PureWindowsPath(part).is_reserved() or part.endswith((".", " "))
                        or ":" in part or "\\" in part for part in parts)
                and path.resolve(strict=True) == path and not DataFloor().protected(path))
    except (OSError, ValueError, RuntimeError):
        return False


def read_project_text(path, folder, limit, withhold=str):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not safe_project_path(path, folder):
        raise FileNotFoundError
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(info, opened) or opened.st_nlink != 1:
            raise FileNotFoundError
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise MemberError("size", "the skill file is too large")
    text = data.decode("utf-8-sig")
    if "\x00" in text:
        raise MemberError("skill", "the skill file is not text")
    return redact_secrets(withhold(text.replace("\r\n", "\n")))


def project_directories(project, other_projects):
    try:
        start = Path(project).resolve(strict=True)
        parents = [start, *start.parents]
        root = next((folder for folder in parents if (folder / ".git").exists()), start)
        excluded = [Path(other).resolve() for other in other_projects]
    except (OSError, ValueError, RuntimeError):
        return []
    return [folder for folder in parents[:parents.index(root) + 1]
            if folder == start or not any(folder.is_relative_to(other) for other in excluded)]


def whole_lines(text, limit, tokens):
    if len(text) <= limit and estimate_tokens(text) <= tokens:
        return text
    kept = 0
    for line in text.splitlines(keepends=True):
        limit, tokens = limit - len(line), tokens - estimate_tokens(line)
        if limit < 0 or tokens < 0:
            break
        kept += len(line)
    return text[:kept].rstrip("\n")


def rule_block(path, text, cut):
    return f"<project_rules file={json.dumps(path, ensure_ascii=False)}>\n{text}{RULES_CUT if cut else ''}\n</project_rules>"


def project_rules(project, other_projects, limit, tokens, withhold=str):
    files, seen = [], set()
    for folder in reversed(project_directories(project, other_projects)):
        for name in RULE_FILES:
            path = folder / name
            try:
                text = read_project_text(path, folder, MAX_RULE_BYTES, withhold)
                if path.resolve(strict=True).name != path.name:
                    continue
            except (OSError, UnicodeError):
                continue
            except MemberError:
                files.append((withhold(str(path)), None))
                continue
            text = "\n".join(line for line in text.strip().split("\n") if line.strip() not in ("@AGENTS.md", "@../AGENTS.md"))
            if not text.strip() or text in seen:
                continue
            seen.add(text)
            files.append((withhold(str(path)), neutralize(text)))
    left_out = RULES_LEFT_OUT.format(count=len(files))
    limit, tokens, fitting = limit - len(left_out), tokens - estimate_tokens(left_out), []
    for path, text in files:
        frame = rule_block(path, "", True) + "\n"
        if len(frame) <= limit and estimate_tokens(frame) <= tokens:
            limit, tokens = limit - len(frame), tokens - estimate_tokens(frame)
            fitting.append((path, text))
    found = []
    for path, text in fitting:
        kept = whole_lines(text or "", limit, tokens)
        limit, tokens = limit - len(kept), tokens - estimate_tokens(kept)
        found.append(rule_block(path, kept, kept != text))
    if len(fitting) < len(files):
        found.append(RULES_LEFT_OUT.format(count=len(files) - len(fitting)))
    return found


def project_documents(project, other_projects, taken, withhold=str):
    from .capabilities import MAX_SKILL_BYTES, parse_skill

    remaining = MAX_DISCOVERY_ENTRIES
    for folder in project_directories(project, other_projects):
        for source in (".agents", ".claude"):
            skills = folder / source / "skills"
            if not safe_project_path(skills, folder):
                continue
            try:
                with os.scandir(skills) as entries:
                    names = []
                    for entry in islice(entries, remaining):
                        remaining -= 1
                        if entry.is_dir(follow_symlinks=False) and not entry.name.startswith("."):
                            names.append(entry.name)
            except OSError:
                continue
            for directory in sorted(names):
                path = skills / directory / "SKILL.md"
                try:
                    text = read_project_text(path, skills, MAX_SKILL_BYTES, withhold)
                    if path.resolve(strict=True).name != "SKILL.md":
                        continue
                    metadata = parse_skill(text)
                    name = metadata.name
                    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name) or name in taken:
                        continue
                except (OSError, UnicodeError, MemberError):
                    continue
                taken.add(name)
                yield {**metadata._asdict(), "slash_name": name, "source": "project", "enabled": True}, path
            if remaining == 0:
                return
