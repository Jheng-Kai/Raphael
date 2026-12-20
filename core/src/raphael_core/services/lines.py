import json

LINE_LIMIT = 2000
LINE_CHARS = 2000
READ_CHARS = 60_000


def shown(line: str) -> tuple[str, bool]:
    if len(line) <= LINE_CHARS:
        return line, False
    return f"{line[:LINE_CHARS]}… [{len(line) - LINE_CHARS:,} more characters]", True


def read_lines(text: str, *, offset: int = 1, limit: int | None = None, first: int = 1, total: int | None = None,
               partial: bool = False, again: str = "read_file", room: int = READ_CHARS) -> dict:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    known = first - 1 + len(lines)
    total = known if total is None else total
    rows, used, cut = [], 0, 0
    for index in range(max(offset, first) - first, min(len(lines), offset - first + (limit or LINE_LIMIT))):
        line, was_cut = shown(lines[index].removesuffix("\r"))
        row = f"{first + index:>6}\t{line}"
        size = len(json.dumps(row, ensure_ascii=False))
        if rows and used + size > room:
            break
        rows.append(row)
        used += size
        cut += was_cut
    last = offset - 1 + len(rows)
    reached = last >= total and not (partial and last >= known)
    result = {"text": "\n".join(rows), "offset": offset, "lines": len(rows), "total_lines": total,
              "end_reached": reached}
    notes = []
    if not total:
        notes.append("The file is empty.")
    elif offset > total:
        notes.append(f"The file has {total:,} lines; offset {offset:,} is past its end.")
    if cut:
        notes.append(f"{cut} line{'s' if cut > 1 else ''} longer than {LINE_CHARS:,} characters {'were' if cut > 1 else 'was'} "
                     "cut where it says so.")
    if not reached and rows:
        result["next_offset"] = last + 1
        notes.append(f"Lines {offset:,}-{last:,} of {total:,} are shown. Read on with {again} (offset {last + 1}).")
    if notes:
        result["note"] = "[" + " ".join(notes) + "]"
    return result
