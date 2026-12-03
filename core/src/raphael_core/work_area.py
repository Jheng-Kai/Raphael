import os
import re
import sys

from .folders import choice, default_folders, path_key

_DRIVE = re.compile(r"^[A-Za-z]:(?:\\|$)")
_RESERVED = re.compile(r"^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$", re.I)
_FOLDS = os.name == "nt" or sys.platform == "darwin"


class PathRefused(ValueError):
    pass


def _key(path):
    text = str(path).replace("\\", "/").rstrip("/")
    return text.casefold() if _FOLDS else text


def absolute(text, base=None, home=None):
    if not isinstance(text, str) or "\x00" in text or not text.strip():
        raise PathRefused("bad_path")
    text = text.strip()
    if home is not None and (text == "~" or text.startswith(("~/", "~\\"))):
        text = str(home) + text[1:]
    if os.name == "nt":
        text = text.replace("/", "\\")
        if text.startswith(("\\\\?\\", "\\\\.\\")):
            rest = text[4:]
            if _DRIVE.match(rest):
                text = rest
            elif rest[:4].lower() == "unc\\":
                text = "\\\\" + rest[4:]
            else:
                raise PathRefused("device_path")
        if any(_RESERVED.match(part) for part in text.split("\\")):
            raise PathRefused("device_name")
    try:
        return os.path.abspath(os.path.join(str(base), text) if base is not None else text)
    except (OSError, ValueError):
        raise PathRefused("bad_path") from None


def resolved(text, base=None, home=None):
    path = absolute(text, base, home)
    try:
        return os.path.realpath(path)
    except (OSError, ValueError):
        raise PathRefused("bad_path") from None


def _identity(path):
    try:
        info = os.stat(path)
    except (OSError, ValueError):
        return None
    return (info.st_dev, info.st_ino) if info.st_ino else None


def _within(path, root):
    root = resolved(root)
    wanted = _identity(root)
    if wanted is None:
        here, there = _key(path), _key(root)
        return here == there or here.startswith(there + "/")
    here = path
    while True:
        if _identity(here) == wanted:
            return True
        parent = os.path.dirname(here)
        if parent == here:
            return False
        here = parent


def inside(path, roots):
    try:
        return any(_within(path, root) for root in roots)
    except PathRefused:
        return False


def area(settings, member, folders=default_folders):
    chosen = choice(settings, member) if settings is not None else None
    return [str(chosen)] if chosen else [str(folder) for folder in folders(member)]


TEAM_FILE_GUIDANCE = (" In the team folder use context/ for durable background, meetings/ for meeting notes and projects/ for deliverables. "
                     "Cite the exact path after a successful write.")
UNCHOSEN_WORDS = ("Nothing was written: this path is in one of the owner's projects that is not chosen for you, so it is never "
                  "written, in any permission mode and with or without a yes. Write in your work folder, or tell the owner "
                  "plainly that they can choose this project for you in the folder menu under the message box.")
UNCHECKED_WORDS = ("Nothing was done: Raphael could not check whether this call reaches one of the owner's projects that is "
                   "not chosen for you, so it was held. Try it once more; if it is held again, tell the owner what you meant to "
                   "change and where.")
INSIDE, PROJECT, OUTSIDE = "inside", "project", "outside"


def unchosen(settings, member):
    if settings is None:
        return []
    chosen = choice(settings, member)
    chosen_key = path_key(chosen) if chosen else None
    return [str(folder) for folder in settings.get("project_folders") or [] if path_key(folder) != chosen_key]


def reach(settings, member, path, folders=default_folders):
    if inside(path, area(settings, member, folders)):
        return INSIDE
    return PROJECT if inside(path, unchosen(settings, member)) else OUTSIDE


def shown(path, limit=150):
    text = str(path)
    return text if len(text) <= limit else text[:60] + "…" + text[-(limit - 61):]
