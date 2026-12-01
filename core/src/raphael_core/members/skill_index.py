import os
from pathlib import Path

LISTED = 80
LOOKED = 5000
HIDDEN = (".raphael-source.json", ".raphael-commands")
ENTRY_POINTS = ("commands", "agents", "hooks", "scripts", "bin")
_SKIPPED_FOLDERS = frozenset({"node_modules", "__pycache__", ".git", ".claude-plugin", ".codex-plugin", ".cursor-plugin"})


def size_of(size):
    for unit, limit in (("B", 1024), ("KB", 1024**2), ("MB", 1024**3)):
        if size < limit:
            return f"{size} B" if unit == "B" else f"{size * 1024 / limit:.1f} {unit}"
    return f"{size / 1024**3:.1f} GB"


def is_binary(path):
    try:
        with open(path, "rb") as stream:
            head = stream.read(1024)
    except OSError:
        return False
    if b"\0" in head:
        return True
    try:
        head.decode("utf-8")
    except UnicodeDecodeError as error:
        return error.start < len(head) - 4
    return False


def files_below(folder, *, skip=(), keep=None):
    folder = Path(folder)
    found, seen = [], 0
    pending = [folder]
    while pending:
        directory = pending.pop()
        try:
            with os.scandir(directory) as entries:
                for entry in sorted(entries, key=lambda item: item.name):
                    seen += 1
                    if seen > LOOKED:
                        return sorted(found), False
                    if entry.is_symlink() or entry.name in HIDDEN or entry.name in _SKIPPED_FOLDERS:
                        continue
                    relative = Path(entry.path).relative_to(folder).as_posix()
                    if entry.is_dir(follow_symlinks=False):
                        pending.append(Path(entry.path))
                    elif relative not in skip and (keep is None or keep(relative)):
                        found.append((relative, entry.stat(follow_symlinks=False).st_size))
        except OSError:
            continue
    return sorted(found), True


def listing(folder, files, whole, *, binary=True, limit=LISTED):
    lines = []
    for relative, size in files[:limit]:
        note = ", binary" if binary and is_binary(Path(folder) / relative) else ""
        lines.append(f"- {relative} ({size_of(size)}{note})")
    if len(files) > limit or not whole:
        rest = {}
        for relative, _ in files[limit:]:
            top = relative.split("/")[0] + "/" if "/" in relative else "."
            rest[top] = rest.get(top, 0) + 1
        where = ", ".join(f"{count} in {top}" for top, count in sorted(rest.items(), key=lambda item: -item[1])[:6])
        lines.append(f"- and more: {'over ' if not whole else ''}{len(files)} files in all{f' ({where})' if where else ''}; "
                     "the rest are the files the document names")
    return lines


def skill_files(folder, inlined):
    files, whole = files_below(folder, skip={"SKILL.md", *inlined})
    return listing(folder, files, whole)


def plugin_entry_points(root, document=""):
    from .skill_references import mentions

    files, whole = files_below(Path(root))
    lines, rest = [], {}
    for relative, size in files:
        top = relative.split("/")[0] if "/" in relative else "."
        if top not in ENTRY_POINTS and top != "skills":
            rest.setdefault(top, []).append(size)
    pointed = [name for name in sorted(rest) if name != "." and document and mentions(document, name)]
    for name in (*ENTRY_POINTS, *pointed):
        group = [(relative, size) for relative, size in files if relative.split("/")[0] == name and "/" in relative]
        if group:
            lines.append(f"{name}:")
            lines += ["  " + line for line in listing(root, group, True)]
    for name, sizes in sorted(rest.items(), key=lambda item: (item[0] == ".", item[0])):
        if name in pointed:
            continue
        lines.append(f"{'files at the top' if name == '.' else name + '/'}: {len(sizes)} file{'s' if len(sizes) != 1 else ''}, {size_of(sum(sizes))}")
    if not whole:
        lines.append("and more files: the plugin holds too many to list")
    return lines
