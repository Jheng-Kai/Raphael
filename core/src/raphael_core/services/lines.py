import json

LINE_LIMIT = 2000
LINE_CHARS = 2000
READ_CHARS = 60_000


def shown(line: str, keep: int = LINE_CHARS) -> tuple[str, bool]:
    if len(line) <= keep:
        return line, False
    return f"{line[:keep]}… [{len(line) - keep:,} more characters]", True


def read_lines(text: str, *, offset: int = 1, limit: int | None = None, first: int = 1, total: int | None = None,
               partial: bool = False, again: str = "read_file", room: int = READ_CHARS) -> dict:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    known = first - 1 + len(lines)
    total = known if total is None else total
    rows, used, cut, keep = [], 0, [], LINE_CHARS
    for index in range(max(offset, first) - first, min(len(lines), offset - first + (limit or LINE_LIMIT))):
        while True:
            line, was_cut = shown(lines[index].removesuffix("\r"), keep)
            row = f"{first + index:>6}\t{line}"
            size = len(json.dumps(row, ensure_ascii=False))
            if rows or size <= room or not keep:
                break
            keep //= 2
        if rows and used + size > room:
            break
        rows.append(row)
        used += size
        if was_cut:
            cut.append((first + index, keep))
        keep = LINE_CHARS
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
        notes.append(f"{len(cut)} line{'s' if len(cut) > 1 else ''} longer than {min(keep for _, keep in cut):,} characters "
                     f"{'were' if len(cut) > 1 else 'was'} cut where it says so.")
        result["cut_lines"] = [number for number, _ in cut]
    if not reached and rows:
        result["next_offset"] = last + 1
        notes.append(f"Lines {offset:,}-{last:,} of {total:,} are shown. Read on with {again} (offset {last + 1}).")
    if notes:
        result["note"] = "[" + " ".join(notes) + "]"
    return result
