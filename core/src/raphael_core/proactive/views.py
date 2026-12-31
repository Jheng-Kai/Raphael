from __future__ import annotations

import json

from ..agent.attribution import is_task_step, performer
from ..agent.history import Turn
from ..agent.speaker import RAPHAEL_NAMES
from .planning import BUILTIN, MEMBER_FIELDS, PROACTIVE, opening
from .store import Job, Proposal, Step
from .words import say

RESULT_SHOWN = 400


class Views:
    def _name(self, member_id: int | None) -> str:
        if not member_id:
            return RAPHAEL_NAMES[self._lang()]
        return self._members.name_of(member_id) or ""

    def step_view(self, step: Step) -> dict:
        if step.kind == "create_member":
            who = step.draft.get("name", "")
        elif step.member_id is None:
            who = step.draft.get("awaits", "")
        else:
            who = self._name(step.member_id)
        return {"id": step.id, "position": step.position, "goal": step.goal, "note": step.note, "kind": step.kind,
                "state": step.state, "result": step.result[:RESULT_SHOWN], "member_id": step.member_id, "member_name": who,
                "attempts": step.attempts}

    def waiting_view(self, job: Job, steps: list[Step]) -> dict | None:
        if job.state != "needs":
            return None
        language = self._lang()
        for step in steps:
            if step.state == "wait" and step.kind == "create_member":
                draft = step.draft
                return {"kind": "create_member", "step_id": step.id, "text": say(language, "create_ask", name=draft["name"]),
                        "fields": {field: draft.get(field) or ([] if field == "tools" else "") for field in MEMBER_FIELDS}}
            if step.state == "wait" and step.worker_task_id is not None:
                who = {"step_id": step.id, "member_id": step.member_id, "member_name": self._name(step.member_id)}
                for question in self._background.waiting_questions():
                    if question.get("task_id") == step.worker_task_id:
                        return {"kind": "question", **who, "question": question}
                task = self._background.task(step.worker_task_id)
                turn = self._history.get(task.turn_id) if task is not None and task.turn_id else None
                here = turn is not None and turn.conversation_id == job.conversation_id
                asked = next((opening(item["question"]) for item in self._background.owner_questions.pending()
                              if item["task_id"] == step.worker_task_id and item["kind"] == "ask_owner"), "")
                return {"kind": "card" if here else "elsewhere", **who, **({"text": asked} if asked else {})}
            if step.state == "fail":
                tried = set(step.tried)
                candidates = [] if step.kind != "work" else [
                    {"id": speaker.id, "name": speaker.name, "tried": speaker.id in tried}
                    for speaker in self._members.roster()][:6]
                return {"kind": "stuck", "step_id": step.id, "step_kind": step.kind,
                        "text": say(language, "stuck" if candidates else "stopped", step=step.goal,
                                    reason=step.result or say(language, "reason_failed")),
                        "candidates": candidates}
        return None

    def job_view(self, job: Job, steps: list[Step] | None = None, *, full: bool = True) -> dict:
        steps = self.store.steps(job.id) if steps is None else steps
        people = list(dict.fromkeys(step.member_id for step in steps if step.kind == "work" and step.member_id is not None))
        view = {"id": job.id, "title": job.title, "goal": job.goal, "state": job.state, "conversation_id": job.conversation_id,
                "proposal_id": job.proposal_id, "plan_turn_id": job.plan_turn_id, "run_turn_id": job.run_turn_id,
                "report_turn_id": job.report_turn_id,
                "created_at_ms": job.created_at_ms, "started_at_ms": job.started_at_ms, "finished_at_ms": job.finished_at_ms,
                "done": sum(step.state == "done" for step in steps), "total": len(steps),
                "members": [{"id": member_id, "name": self._name(member_id)} for member_id in people],
                "out": next((step.member_id for step in steps if step.member_id and step.kind == "work"
                             and step.state in ("running", "wait")), None)}
        if full:
            view["steps"] = [self.step_view(step) for step in steps]
            if (found := self.waiting_view(job, steps)) is not None:
                view["waiting"] = found
        else:
            view["status"] = self.stands(job, steps)
        return view

    def proposal_view(self, proposal: Proposal) -> dict:
        view = {"id": proposal.id, "kind": proposal.kind, "title": proposal.title, "reason": proposal.reason,
                "source": proposal.source, "created_at_ms": proposal.created_at_ms, "liked": proposal.liked_at_ms is not None}
        if proposal.kind == "task":
            view["steps"] = [
                {"goal": step["goal"], "note": step.get("note", ""), "kind": step.get("kind", "work"),
                 "member_id": step.get("member_id"),
                 "member_name": (step.get("draft") or {}).get("name") or (step.get("draft") or {}).get("awaits")
                                or (self._name(step["member_id"]) if step.get("member_id") is not None else "")}
                for step in proposal.plan.get("steps", [])]
        else:
            routine = proposal.plan["routine"]
            view["routine"] = {**routine, "member_name": self._name(routine["member_id"])}
        return view

    def plan_of(self, conversation_id: int | None) -> dict | None:
        job = self.store.job_of_conversation(conversation_id) if conversation_id is not None else None
        return None if job is None else self.job_view(job)

    def step_origins(self, turns: list[Turn]) -> dict[int, dict]:
        jobs = {turn.id: int(job) for turn in turns if is_task_step(turn) and (job := turn.session_id.split(":")[1]).isdecimal()}
        conversations = self.store.conversations_of(set(jobs.values())) if jobs else {}
        by = {turn.id: performer(turn) for turn in turns}
        return {turn_id: {"task_id": job_id, "conversation_id": conversations.get(job_id), "member_id": by[turn_id],
                          "member_name": self._name(by[turn_id])} for turn_id, job_id in jobs.items()}

    def _task_card(self, job: Job) -> dict:
        return {"type": "task_card", "task_id": job.id, "conversation_id": job.conversation_id, "title": job.title,
                "state": job.state, "text": job.title, "reason": job.goal}

    def current_cards(self, messages: dict[int, list[dict]], turns: list[Turn]) -> dict[int, list[dict]]:
        unasked = {turn.id for turn in turns if turn.source in ("routine", PROACTIVE)}
        cards = {(turn_id, message["seq"]): json.loads(message["text"]) for turn_id, lines in messages.items() for message in lines
                 if message["kind"] == "event" and message["text"].startswith(('{"type": "proposal_card"', '{"type": "task_card"'))}
        if not cards:
            return messages
        proposals = {card["proposal_id"] for card in cards.values() if card["type"] == "proposal_card"}
        gone = self.store.put_away(proposals)
        jobs = self.store.card_jobs({card["task_id"] for card in cards.values() if card["type"] == "task_card"}, proposals)
        started = {job.proposal_id: job for job in jobs.values() if job.proposal_id is not None}
        shown: dict[int, list[dict]] = {}
        for turn_id, lines in messages.items():
            shown[turn_id] = []
            for message in lines:
                card = cards.get((turn_id, message["seq"]), {})
                if card.get("proposal_id") in gone or (turn_id in unasked and card.get("type") == "proposal_card"):
                    continue
                if card.get("type") == "task_card" and card["task_id"] not in jobs:
                    continue
                if card:
                    if card["type"] == "task_card":
                        card = {**card, "state": jobs[card["task_id"]].state}
                    elif card["proposal_id"] in started:
                        card = {**card, **self._task_card(started[card["proposal_id"]])}
                    message = {**message, "text": json.dumps(card, ensure_ascii=False)}
                shown[turn_id].append(message)
        return shown

    def waiting_cards(self) -> list[tuple[int, str, int | None]]:
        return [(0, f"proactive:{job.id}", job.conversation_id) for job in self.store.jobs(("needs",))]

    def builtin_views(self) -> list[dict]:
        saved = self._settings.get("proactive_routines")
        language = self._lang()
        views = []
        for key, spec in BUILTIN.items():
            routine = self._members.store.routine(saved[key]) if key in saved else None
            views.append({"key": key, "title": routine.title if routine else say(language, spec["title"]),
                          "schedule": routine.schedule.to_json() if routine and routine.schedule else spec["schedule"],
                          "prompt": routine.prompt if routine else say(language, spec["prompt"]),
                          "enabled": bool(routine and routine.enabled), "routine_id": routine.id if routine else None})
        return views
