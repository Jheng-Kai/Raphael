import os
import re
import stat
from itertools import islice
from pathlib import Path, PureWindowsPath

from ..agent.data_floor import DataFloor
from ..bots.homes import redact_secrets
from .skill_library import MAX_DISCOVERY_ENTRIES
from .store import MemberError

SECRET_FILE = re.compile(r"secret|credential|passw|token|vault|\.env|id_rsa|\.pem$|\.key$|\.db(?:-|$)|\.sqlite", re.I)


def safe_project_path(path, root):
    try:
        parts = path.relative_to(root).parts
        return (not any(SECRET_FILE.search(part) or PureWindowsPath(part).is_reserved() or part.endswith((".", " "))
                        or ":" in part or "\\" in part for part in parts)
                and path.resolve(strict=True) == path and not DataFloor().protected(path))
    except (OSError, ValueError, RuntimeError):
        return False


def read_project_text(path, folder, limit):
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
    return redact_secrets(text.replace("\r\n", "\n"))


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


def project_documents(project, other_projects, taken):
    from .capabilities import MAX_SKILL_BYTES, skill_metadata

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
                    text = read_project_text(path, skills, MAX_SKILL_BYTES)
                    name, description = skill_metadata(text)
                    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name) or name in taken:
                        continue
                except (OSError, UnicodeError, MemberError):
                    continue
                taken.add(name)
                yield {"name": name, "slash_name": name, "description": description, "source": "project", "enabled": True}, path
            if remaining == 0:
                return


def project_snapshot(folder):
    from .skill_sources import folder_snapshot

    try:
        files = folder_snapshot(folder, keep=lambda path: safe_project_path(path, folder)).finish()
    except OSError as error:
        raise MemberError("not_found", "skill files are unavailable") from error
    for name, data in files.items():
        try:
            text = data.decode("utf-8-sig" if name == "SKILL.md" else "utf-8")
        except UnicodeDecodeError:
            continue
        if "\x00" not in text:
            files[name] = redact_secrets(text).encode("utf-8")
    return files
