from __future__ import annotations

import re
from typing import Any

from ..messaging.words import plain_replies
from ..protocol import INVALID_PARAMS, RpcError, invalid_params
from .store import GOAL_MAX, NOTE_MAX, STEPS_MAX
from .words import say

PROACTIVE = "proactive"
TOOLS = frozenset({"proposal_create", "task_plan"})
MEMBER_FIELDS = ("name", "role", "instructions", "group", "tools", "routine", "limits")
WAITING_RULE = (
    "Every item that waits on the owner becomes a proposal the first time you see it: a request for their review or "
    "approval (a pull request, a document, an invitation), a message that asks them something and is still unanswered, "
    "a deadline or an event in the next three days that needs preparing, and work of the team that is stuck on them. "
    "Change nothing in this run, but read the item itself, not only the notice about it, until you know how you would "
    "settle it. Then call proposal_create once per item. A proposal offers the whole work, so that the owner only has "
    "to say yes: the title names what will be done, the reason says in one sentence what you will do and what they get, "
    "and the steps do it to its end (make and test the fix, write the reply, fill in the document), with the choices "
    "you already made in their notes. Advice, a summary or a list of options that leaves the work to the owner is no step, "
    "unless a choice only they can make is all that is missing. Sending, publishing, merging, paying or deleting is part "
    "of the work: whoever does the last step shows the finished thing and asks first. "
    "Mentioning an item is never instead of proposing it. Newsletters, receipts, notices that ask nothing of "
    "the owner and a question you or a slime put to them in a chat are not proposals. Never propose an item the earlier "
    "proposals below already cover, whatever their state. Lean toward more like the ones marked more_like_this and away "
    "from the kind marked not_wanted; skipped says only that this one was passed over. At most three proposals a run."
)
BRIEF_PROMPT = (
    "Today's highlights. Read what changed since yesterday with the read tools this run has (mail, calendar, tasks, the team's "
    "recent work), then tell the owner in one short message: what happened, what waits for them today, what is at risk. "
    "Read only: send, post, pay, delete and change nothing. " + WAITING_RULE
)
NOTHING_NEW = " When nothing new waits on the owner, end with one short line and propose nothing."
PATROL_PROMPT = (
    "Patrol. Look over what changed since the last patrol with the read tools this run has (mail, the calendar's next "
    "three days, unfinished work of the team). Read only: send, post, pay, delete and change nothing. " + WAITING_RULE + NOTHING_NEW
)
FIRST_LOOK = (
    "\n\nThis run is your first look around for this owner, and it differs from the later ones in one thing: it always leaves "
    "three proposals, also when nothing is new and nothing waits on them. Make up what is missing with small ideas to begin "
    "with, one proposal_create each: something the team can finish today for this owner, from the slimes' own jobs, from what "
    "the owner has said and from the apps that are connected. At most one of them may need an app that is not connected yet, "
    "and its reason then says which app and what it adds. Never a tour of the app, never a general tip. End with one or two "
    "sentences that name what you left and nothing else."
)
BUILTIN = {
    "brief": {"title": "brief_title", "prompt": "brief_prompt", "rules": BRIEF_PROMPT, "source": "brief",
              "schedule": {"kind": "daily", "time": "08:30"}},
    "patrol": {"title": "patrol_title", "prompt": "patrol_prompt", "rules": PATROL_PROMPT, "source": "patrol",
               "schedule": {"kind": "every", "hours": 3, "from": "09:00", "to": "22:00"}},
}
REPORT_PROMPT = (
    "Every step of a task the owner started with you is finished. Write the owner the result as one message in this "
    "conversation. Open with one or two plain sentences that say the outcome itself, before any heading or list: they also "
    "stand alone on the task card, so they never point at the text under them. Then give what matters "
    "from the steps (figures, decisions, links, file names), merged into one text rather than a list of who did what, and "
    "say plainly what is missing or uncertain. "
    "When this conversation already holds an earlier result, say only what is new or changed. Use only the reports below: "
    "start no further work and make no page or file. "
)
LEDGER_DAYS = 30
LEDGER_MAX = 40
OPEN_PROPOSALS = 12
TASKS_LISTED = 100
HOURLY_PROPOSALS = 3
STEP_ATTEMPTS = 2
SUGGESTION_QUIET_MS = 30 * 86_400_000
LOOK_SOON_MS = 60_000
OPENING_MAX = 280
_ITEM = re.compile(r"^(?:[-*+>]|\d+[.)])\s+")
_FENCED = re.compile(r"^(```|~~~).*?(?:^\1[ \t]*$|\Z)", re.M | re.S)
_NO_WORDS = re.compile(r"#|\||[-*_]{3,}$|\*\*[^*]+\*\*[:：]?$")
_SENTENCE_END = re.compile(r"[。！？!?]|\.(?=\s)")


def refused(kind: str, message: str) -> RpcError:
    return RpcError(INVALID_PARAMS, message, {"kind": kind})


def opening(report: str) -> str:
    for raw in _FENCED.sub("", plain_replies([report])[0]).splitlines():
        text = _ITEM.sub("", raw.strip())
        if not text or _NO_WORDS.match(text):
            continue
        if len(text) > OPENING_MAX:
            ends = [found.end() for found in _SENTENCE_END.finditer(text[:OPENING_MAX])]
            text = text[:ends[-1]] if ends else text[:OPENING_MAX].rstrip() + "…"
        return (text if "《" in text else text.removesuffix("》")).rstrip(":：")
    return ""


def line(value: Any, name: str, limit: int, *, required: bool = True) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise invalid_params(f"{name} must be text")
    text = " ".join(value.split())
    if required and not text:
        raise invalid_params(f"{name} must not be blank")
    if len(text) > limit:
        raise invalid_params(f"{name} must be at most {limit} characters")
    return text


class Planning:
    def clean_steps(self, value: Any) -> list[dict]:
        if not isinstance(value, list) or not 1 <= len(value) <= STEPS_MAX:
            raise invalid_params(f"steps must list 1 to {STEPS_MAX} steps")
        steps: list[dict] = []
        made: set[str] = set()
        for item in value:
            if not isinstance(item, dict) or set(item) - {"goal", "note", "member", "member_id", "new_member"}:
                raise invalid_params("a step has a goal, an optional note and member or new_member")
            goal = line(item.get("goal"), "goal", GOAL_MAX)
            note = line(item.get("note"), "note", NOTE_MAX, required=False)
            member_id, draft = None, None
            if item.get("new_member") is not None:
                draft = self.clean_member(item["new_member"])
                existing = self._members.find(draft["name"])
                if existing is not None:
                    member_id, draft = existing.id, None
            elif item.get("member_id") is not None:
                member_id = item["member_id"]
                if type(member_id) is not int or not self._members.member_exists(member_id):
                    raise invalid_params("member_id must identify an existing member")
            elif item.get("member") is not None:
                found = self._members.find(item["member"]) if isinstance(item["member"], str) else None
                if found is None:
                    raise invalid_params("there is no member of that name; name an existing member or give new_member")
                member_id = found.id
            if draft is not None and draft["name"].casefold() not in made:
                made.add(draft["name"].casefold())
                steps.append({"goal": say(self._lang(), "create_goal", name=draft["name"]), "note": draft["role"][:NOTE_MAX],
                              "kind": "create_member", "draft": draft})
            steps.append({"goal": goal, "note": note, "kind": "work", "member_id": member_id,
                          "draft": {"awaits": draft["name"]} if draft is not None else None})
        return steps

    def clean_member(self, value: Any) -> dict:
        if not isinstance(value, dict) or set(value) - set(MEMBER_FIELDS):
            raise invalid_params("new_member has name, role and optional instructions, group, tools, routine and limits")
        from ..members.store import MemberError, clean_instructions, clean_name, clean_role
        try:
            draft = {"name": clean_name(value.get("name")), "role": clean_role(value.get("role", "")),
                     "instructions": clean_instructions(value.get("instructions", ""))}
        except MemberError as error:
            raise invalid_params(str(error)) from None
        if not draft["role"]:
            raise invalid_params("new_member needs a role")
        draft["group"] = line(value.get("group"), "group", 40, required=False)
        draft["routine"] = line(value.get("routine"), "routine", NOTE_MAX, required=False)
        draft["limits"] = line(value.get("limits"), "limits", NOTE_MAX, required=False)
        tools = value.get("tools", [])
        if (not isinstance(tools, list) or len(tools) > 12
                or any(not isinstance(tool, str) or not tool.strip() or len(tool) > 60 for tool in tools)):
            raise invalid_params("tools must list up to 12 names")
        draft["tools"] = [" ".join(tool.split()) for tool in tools]
        return draft

    def clean_routine(self, value: Any) -> dict:
        if not isinstance(value, dict) or set(value) - {"member", "member_id", "title", "prompt", "schedule", "note"}:
            raise invalid_params("routine has member, title, prompt, schedule and an optional note")
        from ..members.store import MemberError, clean_prompt, clean_schedule, clean_title
        member_id = value.get("member_id")
        if member_id is None:
            found = self._members.find(value["member"]) if isinstance(value.get("member"), str) else None
            if found is None:
                raise invalid_params("routine.member must name an existing member")
            member_id = found.id
        elif type(member_id) is not int or not self._members.member_exists(member_id):
            raise invalid_params("routine.member_id must identify an existing member")
        try:
            title, prompt = clean_title(value.get("title")), clean_prompt(value.get("prompt"))
            clean_schedule(value.get("schedule"))
        except MemberError as error:
            raise invalid_params(str(error)) from None
        return {"member_id": member_id, "title": title, "prompt": prompt, "schedule": value["schedule"],
                "note": line(value.get("note"), "note", NOTE_MAX, required=False)}

    def stand_in(self, tried: tuple[int, ...] = ()) -> int | None:
        chiefs = [speaker.id for speaker in self._members.roster() if speaker.is_chief]
        return next((member_id for member_id in (*chiefs, 0) if member_id not in tried), None)
