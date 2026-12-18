from __future__ import annotations

import logging
from typing import Any

from ..background.tasks import FINAL_STATES, Refused
from ..protocol import RpcError
from .planning import PROACTIVE
from .store import RESULT_MAX, Job, Step
from .words import say

logger = logging.getLogger(__name__)


class Running:
    def advance(self, job_id: int) -> None:
        job = self.store.job(job_id)
        if job is None or job.state not in ("running", "needs"):
            return
        steps = self.store.steps(job_id)
        waits = any(step.state in ("wait", "fail") for step in steps)
        if waits or any(step.state == "running" for step in steps):
            self.set_state(job, "needs" if waits else "running")
            return
        following = next((step for step in steps if step.state == "todo"), None)
        if following is None:
            self.finish(job, steps)
            return
        self.set_state(job, "running")
        self.begin(job, following)

    def set_state(self, job: Job, state: str) -> None:
        if job.state != state:
            with self._conn:
                self.store.set_job(job.id, state=state)
            if state == "needs":
                self.feed(job, "needs")
                self._members.needs_input(0)
        found = self.store.job(job.id)
        assert found is not None
        self.changed(found)

    def begin(self, job: Job, step: Step) -> None:
        if step.kind == "create_member":
            existing = self._members.find(step.draft["name"])
            if existing is not None:
                self.member_ready(job, step, existing.id)
            elif self._settings.get("action_mode") == "bypass":
                self.create_member(job, step)
            else:
                with self._conn:
                    self.store.set_step(step.id, state="wait")
                self.advance(job.id)
            return
        member_id = step.member_id
        if member_id is None or self._members.speaker(member_id) is None:
            member_id = self.pick(step, set())
        self.dispatch(job, step, member_id)

    def brief(self, job: Job, step: Step, steps: list[Step]) -> str:
        work = [item for item in steps if item.kind == "work"]
        earlier = [f"- {item.goal}: {item.result}" for item in work
                   if item.position < step.position and item.state == "done" and item.result]
        return "\n".join([
            "Raphael assigned you one step of a larger task that the owner started.",
            f"Task: {job.title}",
            *([f"Why: {job.goal}"] if job.goal else []),
            f"Your step ({sum(item.position <= step.position for item in work)} of {len(work)}): {step.goal}",
            *([f"Notes: {step.note}"] if step.note else []),
            *(["Results of the earlier steps:", *earlier] if earlier else []),
            "Do only this step. End with a short report of what you did and its concrete result (figures, links, file paths). "
            "If you cannot finish it, say plainly why.",
        ])

    def dispatch(self, job: Job, step: Step, member_id: int | None) -> None:
        language = self._lang()
        speaker = self._members.speaker(member_id) if member_id is not None else None
        if speaker is None:
            self.stuck(job, step, say(language, "nobody"))
            return
        attempt = step.attempts + 1
        session = f"proactive:{job.id}:{step.id}:{attempt}"
        main = self._conversations.main(member_id)
        made: list[int] = []

        def prepare(*, status: str = "running", report: str = "") -> int:
            made.append(self._history.add(
                session_id=session, question=step.goal, route="routine", prefix="", text=report, status=status,
                source="routine", member_id=member_id, conversation_id=main, in_transaction=True))
            return made[-1]

        model = speaker.model or self._settings.get("agent_model")
        model = model.strip() if isinstance(model, str) and model.strip() else ""
        with self._conn:
            self.store.set_step(step.id, state="running", member_id=member_id, attempts=attempt,
                                tried=(*step.tried, member_id), worker_task_id=None)
        try:
            worker = self._background.submit(
                session_id=session, text=self.brief(job, step, self.store.steps(job.id)), language=language, model=model,
                member_id=member_id, prepare_routine_turn=prepare)
        except Refused as error:
            logger.info("A task step could not start: %s", error.kind)
            current = self.store.step(step.id)
            assert current is not None
            self.failed(job, current, say(language, "reason_failed"))
            return
        with self._conn:
            self.store.set_step(step.id, worker_task_id=worker)
        if made:
            self._members.turn_arrived(made[-1])
            if self._notify is not None:
                self._notify("agent.turn", {"turn_id": made[-1], "member_id": member_id})
        found = self.store.job(job.id)
        assert found is not None
        self.changed(found)

    def worker_changed(self, worker_task_id: Any, state: Any) -> None:
        if type(worker_task_id) is not int:
            return
        step = self.store.step_of_worker(worker_task_id)
        if step is None:
            return
        job = self.store.job(step.task_id)
        if job is None or job.state not in ("running", "needs"):
            return
        if state in FINAL_STATES:
            self.ended(job, step, worker_task_id, state)
        elif state == "running" and step.state == "wait":
            with self._conn:
                self.store.set_step(step.id, state="running")
            self.advance(job.id)

    def worker_waiting(self, worker_task_id: Any) -> None:
        if type(worker_task_id) is not int:
            return
        step = self.store.step_of_worker(worker_task_id)
        if step is None or step.state != "running":
            return
        job = self.store.job(step.task_id)
        if job is None or job.state not in ("running", "needs"):
            return
        with self._conn:
            self.store.set_step(step.id, state="wait")
        self.advance(job.id)

    def ended(self, job: Job, step: Step, worker_task_id: int, state: str) -> None:
        language = self._lang()
        task = self._background.task(worker_task_id)
        report = " ".join(((task.full_report if task is not None else "") or "").split())
        gave_up = False
        if state == "done" and task is not None and task.turn_id:
            from ..agent.history import gave_up_words
            turn = self._history.get(task.turn_id)
            gave_up = turn is not None and gave_up_words(turn)
        if state == "done" and not gave_up:
            with self._conn:
                self.store.set_step(step.id, state="done", result=report[:RESULT_MAX], worker_task_id=None)
            self.advance(job.id)
            return
        self.failed(job, step, say(language, f"reason_{state}" if state in ("limit", "cancelled", "interrupted") else "reason_failed"))

    def failed(self, job: Job, step: Step, reason: str) -> None:
        language = self._lang()
        allowed = step.attempts < self._settings.get("proactive_step_attempts")
        candidate = self.pick(step, set(step.tried)) if allowed else None
        if candidate is None:
            self.stuck(job, step, reason)
            return
        note = say(language, "reassigned", before=self._name(step.member_id), after=self._name(candidate))
        with self._conn:
            self.store.set_step(step.id, state="todo", result=note, worker_task_id=None)
        current = self.store.step(step.id)
        assert current is not None
        self.dispatch(job, current, candidate)

    def stuck(self, job: Job, step: Step, reason: str) -> None:
        with self._conn:
            self.store.set_step(step.id, state="fail", result=reason[:RESULT_MAX], worker_task_id=None)
        self.advance(job.id)

    def member_ready(self, job: Job, step: Step, member_id: int) -> None:
        name = step.draft["name"]
        with self._conn:
            self.store.set_step(step.id, state="done", member_id=member_id, result=say(self._lang(), "created", name=name))
            for other in self.store.steps(job.id):
                if other.kind == "work" and other.member_id is None and other.draft.get("awaits", "").casefold() == name.casefold():
                    self.store.set_step(other.id, member_id=member_id)
        self.advance(job.id)

    def create_member(self, job: Job, step: Step) -> None:
        draft = step.draft
        instructions = "\n".join(part for part in (draft.get("instructions", ""), draft.get("limits", "")) if part)
        from ..members.store import MemberError
        try:
            speaker = self._members.create(name=draft["name"], role=draft["role"], instructions=instructions,
                                           group=draft.get("group", ""))
        except (MemberError, RpcError) as error:
            logger.info("A member for a task could not be created: %s", type(error).__name__)
            self.stuck(job, step, say(self._lang(), "reason_failed"))
            return
        self.member_ready(job, step, speaker.id)

    def finish(self, job: Job, steps: list[Step]) -> None:
        language = self._lang()
        work = [step for step in steps if step.kind == "work"] or steps
        report = {
            "summary": say(language, "report_summary", done=sum(step.state == "done" for step in steps), total=len(steps)),
            "sections": [{
                "kind": "table", "heading": say(language, "report_steps")[:24],
                "columns": [say(language, "report_step"), say(language, "report_who"), say(language, "report_result")],
                "rows": [{"cells": [step.goal[:160], self._name(step.member_id)[:160] or "-", (step.result or "-")[:160]],
                          "status": "done"} for step in work]}],
        }
        with self._conn:
            turn_id = self.say_turn(job.conversation_id, f"proactive:{job.id}:done", say(language, "finished"))
        page_id = None
        try:
            from ..agent.report_page import checked_report, report_fallback, report_html
            title = say(language, "report_title", title=job.title)[:80]
            checked = checked_report(report, exists=self._members.member_exists, as_of_ms=self._now_ms())
            page = self._pages.store.write(
                turn_id=turn_id, member_id=0, conversation_id=job.conversation_id, title=title,
                html=report_html(title, checked, self._name), fallback_text=report_fallback(title, checked)[:1500],
                tool_input={"report": checked})
            page_id = page["id"]
        except Exception as error:
            logger.warning("A task's result page could not be made: %s", type(error).__name__)
        with self._conn:
            self.store.set_job(job.id, state="done", finished_at_ms=self._now_ms(), page_id=page_id)
        found = self.store.job(job.id)
        assert found is not None
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": turn_id, "member_id": 0, "activity_only": True})
        self.feed(found, "done")
        self.changed(found)

    async def stop(self, job: Job) -> Job:
        language = self._lang()
        planned = job.state == "planned"
        running = [step for step in self.store.steps(job.id) if step.state in ("running", "wait") and step.worker_task_id]
        with self._conn:
            self.drop_next_step(job)
            for step in self.store.steps(job.id):
                if step.state in ("running", "wait"):
                    self.store.set_step(step.id, state="todo", worker_task_id=None)
            turn_id = self.say_turn(
                job.conversation_id, f"proactive:{job.id}:stop", say(language, "shelved" if planned else "stopped"),
                question=say(language, "not_now") if planned else "", source="app" if planned else PROACTIVE)
            self.store.set_job(job.id, state="stopped", finished_at_ms=self._now_ms())
        for step in running:
            await self._background.cancel_session(f"proactive:{job.id}:{step.id}:{step.attempts}")
        found = self.store.job(job.id)
        assert found is not None
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": turn_id, "member_id": 0, "activity_only": True})
        self.changed(found)
        return found

    def recover(self) -> None:
        for job in self.store.jobs(("running", "needs")):
            for step in self.store.steps(job.id):
                if step.state in ("running", "wait") and step.worker_task_id is not None:
                    task = self._background.task(step.worker_task_id)
                    if task is None or task.state in FINAL_STATES:
                        self.worker_changed(step.worker_task_id, task.state if task is not None else "interrupted")
