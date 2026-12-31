import json
import re

_BLOCK = re.compile(r"<handback>\s*(.*?)\s*</handback>", re.S | re.I)
_OPEN = re.compile(r"<handback>\s*(.*)\Z", re.S | re.I)
_STRAY = re.compile(r"</?handback>", re.I)
LIMIT = 1000


def paragraphs(text: str) -> str:
    return "\n\n".join(" ".join(part.split()) for part in re.split(r"\n\s*\n", text) if part.strip())


def split(text: str) -> tuple[str, str]:
    if not text:
        return text, ""
    found = _BLOCK.findall(text)
    cleaned = _BLOCK.sub("", text)
    if tail := _OPEN.search(cleaned):
        found.append(tail.group(1))
        cleaned = cleaned[:tail.start()]
    cleaned = _STRAY.sub("", cleaned)
    words = paragraphs(found[-1]) if found else ""
    return cleaned.strip(), words if len(words) <= LIMIT else words[:LIMIT - 3] + "..."


def _salutation(owner: str) -> re.Pattern[str] | None:
    names = [name for name in {owner.strip(), "主人", "Owner", "owner"} if name]
    if not names:
        return None
    return re.compile(r"^(?:" + "|".join(re.escape(name) for name in sorted(names, key=len, reverse=True)) + r")\s*[，,:：、]\s*")


def unaddressed(text: str, owner: str = "") -> str:
    pattern = _salutation(owner)
    return pattern.sub("", text, count=1) if pattern and text else text


def fallback(report: str, owner: str = "") -> str:
    text = " ".join((report or "").split())
    first = unaddressed(re.split(r"(?<=[.!?。！？])\s+|(?<=[。！？])", text, maxsplit=1)[0], owner)
    return first if len(first) <= 240 else first[:237] + "..."


TITLE_CHARS = 40
_LABEL = re.compile(r"^(?:[\[(]\s*(?:[A-Za-z]{1,6}[-_ ]?)?\d+(?:[-._]\d+)*\s*[\])]\s*[:：.\-–—]?|(?:[A-Za-z]{1,6}[-_ ]?)?\d+(?:[-._]\d+)*\s*[:：.)\-–—])\s*")
_INTERNAL_ID = re.compile(
    r"(?<![A-Za-z0-9])[A-Z]{1,3}\d{0,2}-\d{1,3}(?![A-Za-z0-9])"
    r"|(?i:(?<![a-z])(?:task|stage)[ _#-]?(?:id|number|no\.?)?\s*[#:]?\s*\d+(?!\d)|stage_id)"
    r"|(?:任務|任务|タスク)\s*[#＃]?\d+")


def title(request: str) -> str:
    line = " ".join(((request or "").strip().splitlines() or [""])[0].split())
    line = _LABEL.sub("", line, count=1)
    first = re.split(r"(?<=[.!?。！？;；])\s*", line, maxsplit=1)[0] or line
    return first if len(first) <= TITLE_CHARS else first[:TITLE_CHARS - 1].rstrip() + "…"


def waits_for_work(task):
    return task.dispatch_policy == "alarm" and "work" in json.loads(task.schedule_provenance or "{}")


def stoppable_task(task, jobs):
    command = task.dispatch_policy == "alarm" and (task.idempotency_key or "").startswith("command:")
    name = json.loads(task.schedule_provenance)["description"] if command else title(task.text)
    state = "running" if task.idempotency_key in jobs else task.state
    return {"task_id": task.id, "title": name, "state": state, "member_id": task.member_id}


def internal_ids(text: str) -> list[str]:
    return [match.group(0) for match in _INTERNAL_ID.finditer(text or "")]
