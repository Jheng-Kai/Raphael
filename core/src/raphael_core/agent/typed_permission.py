import json
from dataclasses import dataclass

from ..background import routine_offers
from ..computer.local_tools import command_scope, member_context
from ..computer.tools import ACT_FINAL
from .gate import protected_edit
from .permission_words import affirmative
from .policy import Tier


@dataclass
class Candidate:
    id: str
    turn: int
    source: str
    pending: object
    digest: str
    task: int | None = None
    changed: bool = False
    plain: bool = False
    press_only: bool = False


def press_required(gate, pending):
    action = pending.action
    name, args = action.tool, action.args
    return (pending.tier >= Tier.T3 or action.descriptor_approval or pending.digest != action.digest
            or gate.firm_confirmation(name, args) or gate.destructive_change(name, args)
            or gate.tier_now(name, args) == Tier.T3 or name.startswith("mcp:media/")
            or name == ACT_FINAL or name.endswith(("/fill_card", "/fill_login", "/fill_secret", "/fill_password"))
            or bool(args.get("keys")) or protected_edit(gate.edit_path(name, args))
            or protected_edit(args.get("path")) or bool(gate.command_facts(name, args) & {"protected", "destructive", "delete"}))


def candidates(service, member, conversation):
    sql = ("SELECT p.* FROM permission_cards p JOIN agent_turns t ON t.id=p.turn_id "
           "WHERE p.state='pending' AND t.scope='private' AND p.member_id=? AND t.conversation_id=?")
    for row in service._conn.execute(sql, (member, conversation)):
        computer = service._computer and service._computer.for_question(row["id"])
        confirmations = computer._confirmations if computer else service._confirmations
        pending = confirmations.pending(row["id"])
        yield Candidate(row["id"], row["turn_id"], row["source"], pending, row["digest"],
                        changed=bool(row["descriptor_change"]), plain=bool(row["context_only"]))
    yield from routine_offers.candidates(service, member, conversation)
    background = service._background
    for paused in getattr(background, "_paused", {}).values():
        if paused.answer is not None:
            continue
        task = background._store.get(paused.task_id)
        turn = service._history.get(task.turn_id) if task and task.turn_id else None
        if turn and turn.scope == "private" and turn.member_id == member and turn.conversation_id == conversation:
            p = paused.pending
            yield Candidate(p.id, turn.id, "background", p, p.digest, paused.task_id,
                            paused.waiting.screening.descriptor is not None)


def check(service, params):
    member = params.get("member_id")
    if (type(member) is not int or not isinstance(params.get("language"), str) or params.get("files")
            or params.get("quote") or params.get("source", "app") != "app"):
        return None, "hold"
    conversation = service.conversations.resolve(member, params.get("conversation_id"))
    choices = list(candidates(service, member, conversation))
    languages = [c.pending.language for c in choices if c.pending]
    if not affirmative(params.get("text"), params["language"], *languages):
        return None, "message"
    if not choices:
        return None, "hold" if params.get("id") else "message"
    questions = getattr(service._background, "owner_questions", None)
    if len(choices) != 1 or questions and questions.in_conversation(member_id=member, conversation_id=conversation):
        return None, "hold"
    card = choices[0]
    p = card.pending
    if (not p or service._clock() < p.created_at + 0.6 or card.changed or card.press_only or card.id != params.get("id") or (card.digest != params.get("digest") and not (card.plain and not params.get("digest")))
            or (card.source != "routine" and card.digest != p.digest) or params.get("armed") is not True):
        return None, "hold"
    with command_scope(member_context(member)):
        if press_required(service._gate, p):
            return None, "hold"
    return card, card.source


def receipt(service, card, text):
    host = service._history.get(card.turn)
    session = "permission:" + card.id
    inbox = service._inbox
    with service._conn:
        turn = service._history.add(session_id=session, member_id=host.member_id, conversation_id=host.conversation_id,
                                    source="app", question=text.strip(), route="owner_input", prefix="", text="",
                                    source_turn_id=host.id, status="done", admission=json.dumps({"permission": card.id}),
                                    in_transaction=True)
        service._conn.execute("UPDATE agent_inbox SET state='terminal',outcome='card_answer',settled_at_ms=?,"
                              "steered_into=? WHERE turn_id=?", (service._now_ms(), host.id, turn))
        inbox._mark_read(turn)
    service._turn_changed(turn, host.member_id)


async def answer(service, params):
    if "offer" in params:
        routine_offers.decide(service._background, params["offer"], params.get("id"), params.get("digest"), params.get("choice"))
        return {"route": "routine"}
    card, route = check(service, params)
    if card and route == "routine":
        routine_offers.decide(service._background, card.task, card.id, card.digest, "allow")
        receipt(service, card, params["text"])
    elif card and route == "background":
        reply = await service._background._answer({"task_id": card.task, "question_id": card.id, "approved": True, "digest": card.digest})
        if reply["status"] != "approved":
            return {"route": "hold"}
        receipt(service, card, params["text"])
    elif card and route == "run":
        response = await service._permissions._allow({"id": card.id, "digest": card.digest})
        if not response["answered"]:
            return {"route": "hold"}
        receipt(service, card, params["text"])
    return {"route": route, "digest": card.digest if card else None}


def confirmation(self, confirm_id, params):
    from ..protocol import invalid_params
    approved = params.get("approved")
    if type(approved) is not bool:
        raise invalid_params("approved must be true or false")
    always = params.get("always", False)
    never = params.get("never", False)
    if type(never) is not bool:
        raise invalid_params("never must be true or false")
    if type(always) is not bool:
        raise invalid_params("always must be true or false")
    drafts = params.get("drafts")
    if drafts is not None and (not isinstance(drafts, list) or not all(isinstance(item, dict) for item in drafts)):
        raise invalid_params("drafts must be a list of objects")
    groups = params.get("groups")
    if groups is not None and (not isinstance(groups, list) or not all(isinstance(item, dict) for item in groups)):
        raise invalid_params("groups must be a list of objects")
    digest = params.get("digest")
    if digest is not None and not isinstance(digest, str):
        raise invalid_params("digest must be text")
    if (typed := params.get("typed")) is not None:
        card, route = check(self, typed)
        if route != "ask" or card.id != confirm_id or not approved or always or never or drafts or groups:
            raise invalid_params("Use the current permission card")
        digest = card.digest
        receipt(self, card, typed["text"])
    return approved, always, never, drafts, groups, digest
