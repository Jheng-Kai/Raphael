from . import colleague_notes, interruption, rewind
from .history import Turn
from .reactions import private_reactions_for_turns
from .side_place import sent_here
from .steps import step_view

SETUP_PREFIX = "setup-"
RESUMED = "connector"


class TurnViews:
    def _turn_views(self, turns: list[Turn]) -> list[dict]:
        ids = [turn.id for turn in turns if turn.id is not None]
        from ..members.store import run_triggers
        triggers = run_triggers(self._conn, ids)
        steps = self._history.steps(ids)
        held, acknowledgements = set(), {}
        messages = self._history.messages(ids, held=held, acknowledgements=acknowledgements)
        tasks = self._background.tasks_for_turns(ids)
        asked = self._history.asked_from(ids)
        resumed = [turn.source_turn_id for turn in turns if turn.source == RESUMED and turn.source_turn_id]
        cards = self._cards.views([*ids, *resumed]) if self._cards is not None else {}
        keys = self._secret_cards.views([*ids, *resumed]) if self._secret_cards is not None else {}
        proposals = self._connection_proposals.views(ids) if self._connection_proposals else {}
        hands = self._handbacks.views([*ids, *resumed]) if self._handbacks is not None else {}
        permitted = self._confirmation_cards.views(ids)
        drafted = self._drafts.views(ids) if self._drafts is not None else {}
        template_cards = getattr(self._team, "template_cards", None)
        templates = template_cards.views(ids) if template_cards else {}
        messaging = getattr(self._secret_cards, "messaging", None)
        pairings = messaging.cards.views(ids) if messaging and messaging.cards else {}
        pages = self.pages.store.shown_in(ids)
        reactions = private_reactions_for_turns(self._conn, ids)
        questions = self._background.owner_questions.for_turns(ids) if hasattr(self._background, "owner_questions") else {}
        handoffs_by_turn = self._background.handoff_views_for_turns(ids)
        side_asks = self.side_chats.asked_from(ids)
        side_sent = sent_here(self._conn, [turn.id for turn in turns if turn.source == "panel"])
        delegates_by_turn = getattr(self._background, "delegate_views_for_turns", lambda turn_ids: {})(ids)
        edited = self._history.version_counts(ids)
        steps_of_tasks = self.proactive.step_origins(turns) if self.proactive is not None else {}
        messages = self.proactive.current_cards(messages, turns) if self.proactive is not None else messages
        work_ids = {int(turn.session_id.removeprefix("handoff:")) for turn in turns
                    if turn.scope == "exchange" and turn.session_id.startswith("handoff:")
                    and turn.session_id.removeprefix("handoff:").isdigit()}
        works = self._history.get_many(work_ids)
        views = []
        for turn in turns:
            task, task_steps = tasks.get(turn.id or 0, (None, []))
            turn_steps = task_steps if turn.route == "routine" and task else (
                [step_view(step) for step in steps.get(turn.id or 0, [])] + task_steps)
            handoffs = colleague_notes.events(self, turn, asked.get(turn.id or 0, []),
                                              [*handoffs_by_turn.get(turn.id, []), *side_asks.get(turn.id, [])])
            shown = cards.get(turn.id or 0)
            successful_resume = turn.source == RESUMED and not turn.session_id.startswith("failure-")
            waited = [card for card in cards.get(turn.source_turn_id or 0, [])
                      if card["state"] == "connected"] if successful_resume else None
            asked_keys = keys.get(turn.id or 0)
            saved_keys = [card for card in keys.get(turn.source_turn_id or 0, [])
                          if card["state"] in {"saved", "resuming", "resumed"}] if successful_resume else None
            asked_hands = hands.get(turn.id or 0)
            given_back = hands.get(turn.source_turn_id or 0) if successful_resume else None
            views.append(
                {
                    "id": turn.id,
                    "created_at_ms": turn.created_at_ms,
                    **({"rewind_candidate": True} if rewind.candidate(turn, side_sent) else {}),
                    **({"steering": True} if turn.steering else {}),
                    **({"queue_seq": turn.queue_seq} if turn.queue_seq is not None else {}),
                    **({"read_id": turn.read_id} if turn.read_id is not None else {}),
                    **self._exchange_order(turn, works=works, messages=messages.get(turn.id, [])),
                    "session_id": turn.session_id,
                    "source": turn.source,
                    "question": "" if interruption.continues(turn) else turn.question,
                    **({"setup": True} if turn.session_id.startswith(SETUP_PREFIX) else {}),
                    **({"routine": triggers[turn.id]} if triggers.get(turn.id) else {}),
                    "route": turn.route,
                    "prefix": turn.prefix,
                    "text": turn.text,
                    "detail": turn.detail,
                    "status": "running" if turn.status == "queued" and turn.read_id is not None else turn.status,
                    "failure": turn.failure,
                    **({"unfinished_cause": why} if not task and (why := interruption.cause(turn)) else {}),
                    "cost_usd": turn.cost_usd,
                    "model": turn.model,
                    "member_id": turn.member_id,
                    "conversation_id": turn.conversation_id,
                    "scope": turn.scope,
                    "room_id": turn.room_id,
                    "thread_id": turn.thread_id,
                    "reactions": reactions.get(turn.id, {}),
                    **({"member_reactions": acknowledgements[turn.id]} if turn.id in acknowledgements else {}),
                    "peer_id": turn.peer_id,
                    "attachments": list(turn.attachments or []),
                    **({"quote": turn.quote} if turn.quote else {}),
                    **({"version": edited[turn.id], "versions": edited[turn.id]} if edited.get(turn.id) else {}),
                    "steps": turn_steps,
                    "task": task,
                    **({"handoffs": handoffs} if handoffs else {}),
                    **({"delegates": delegates_by_turn[turn.id]} if delegates_by_turn.get(turn.id) else {}),
                    **({"connectors": shown} if shown else {}),
                    **({"resumed_apps": [card["app"] for card in waited]} if waited else {}),
                    **({"resumed_app_names": [card["name"] for card in waited]} if waited else {}),
                    **({"resumed_app_logos": [card["logo"] for card in waited]} if waited else {}),
                    **({"secrets": asked_keys} if asked_keys else {}),
                    **({"connection_proposals": proposals[turn.id]} if proposals.get(turn.id) else {}),
                    **({"resumed_secrets": list(dict.fromkeys(card["name"] for card in saved_keys))} if saved_keys else {}),
                    **({"computers": asked_hands} if asked_hands else {}),
                    **({"resumed_computers": list(dict.fromkeys(card["app"] for card in given_back))} if given_back else {}),
                    **({"permissions": permitted[turn.id or 0]} if permitted.get(turn.id or 0) else {}),
                    **({"drafts": drafted[turn.id or 0]} if drafted.get(turn.id or 0) else {}),
                    "pages": pages.get(turn.id or 0, []),
                    **({"templates": templates[turn.id]} if templates.get(turn.id) else {}),
                    **({"pairings": pairings[turn.id]} if pairings.get(turn.id) else {}),
                    **({"owner_questions": questions[turn.id]} if questions.get(turn.id) else {}),
                    **({"task_step": steps_of_tasks[turn.id]} if turn.id in steps_of_tasks else {}),
                    **({"held_media": True} if turn.id in held else {}),
                    "messages": messages.get(turn.id or 0, []),
                }
            )
            if turn.source in {"panel", "side"} and turn.status == "confirm":
                for card in permitted.get(turn.id, ()):
                    if card["state"] == "pending" and (pending := self._confirmations.pending(card["id"])):
                        args = pending.action.args
                        if pending.action.tool == "team_admin_batch" and args.get("drafts"):
                            views[-1]["review"] = {"id": pending.id, "drafts": args["drafts"], "groups": args["groups"]}
        return views

    def _exchange_order(self, turn, *, works=None, messages=None):
        if turn.scope != "exchange" or not turn.session_id.startswith("handoff:"):
            return {}
        work_id = turn.session_id.removeprefix("handoff:")
        if not work_id.isdigit():
            return {}
        work = self._history.get(int(work_id)) if works is None else works.get(int(work_id))
        if work is not None and (work.scope != "private" or work.source != "worker"
                or work.member_id != turn.member_id or work.source_turn_id != turn.source_turn_id):
            work = None
        messages = self._history.messages([turn.id]).get(turn.id, []) if messages is None else messages
        return {"brief_at_ms":turn.created_at_ms,"work_turn_id":work.id if work else None,
                "work_created_at_ms":work.created_at_ms if work else None,
                "report_at_ms":max((m["at_ms"] for m in messages if m["kind"] == "reply"), default=None)}
