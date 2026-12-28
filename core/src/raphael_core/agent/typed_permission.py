import asyncio
import json
from secrets import token_hex
from dataclasses import dataclass

from ..background import routine_offers
from ..computer.local_tools import command_scope, member_context
from ..computer.tools import ACT_FINAL
from .gate import protected_edit
from .permission_decision import judge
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


def candidates(service, member, conversation, chat=None):
    place = ("t.id IN (SELECT turn_id FROM agent_side_chat WHERE chat_id=?)" if chat is not None
             else "(t.scope='private' OR t.source='side')")
    sql = ("SELECT p.* FROM permission_cards p JOIN agent_turns t ON t.id=p.turn_id "
           f"WHERE p.state='pending' AND p.member_id=? AND t.conversation_id=? AND {place}")
    for row in service._conn.execute(sql, (member, conversation, *((chat,) if chat is not None else ()))):
        computer = service._computer and service._computer.for_question(row["id"])
        confirmations = computer._confirmations if computer else service._confirmations
        pending = confirmations.pending(row["id"])
        yield Candidate(row["id"], row["turn_id"], row["source"], pending, row["digest"],
                        changed=bool(row["descriptor_change"]), plain=bool(row["context_only"]))
    if chat is None:
        yield from routine_offers.candidates(service, member, conversation)
    background = service._background
    for paused in getattr(background, "_paused", {}).values():
        if paused.answer is not None:
            continue
        task = background._store.get(paused.task_id)
        turn = service._history.get(task.conversation_turn_id) if task and task.conversation_turn_id else None
        if turn and turn.owner_chat and (turn.member_id, turn.conversation_id, turn.chat_id) == (member, conversation, chat):
            p = paused.pending
            yield Candidate(p.id, turn.id, "background", p, p.digest, paused.task_id,
                            paused.waiting.screening.descriptor is not None)


def check(service, params):
    member = params.get("member_id")
    if (type(member) is not int or not isinstance(params.get("language"), str) or params.get("files")
            or params.get("quote") or params.get("source", "app") != "app"):
        return None, "hold"
    conversation = service.conversations.resolve(member, params.get("conversation_id"))
    choices = list(candidates(service, member, conversation, params.get("chat_id")))
    if not choices:
        return None, "hold" if params.get("id") else "message"
    questions = getattr(service._background, "owner_questions", None)
    if len(choices) != 1 or questions and questions.in_conversation(member_id=member, conversation_id=conversation, chat_id=params.get("chat_id")):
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


def receipt(service, card, text, request=None):
    host = service._history.get(card.turn)
    if host is None:
        return
    if host.source == "panel":
        with service._conn:
            service._conn.execute(
                "INSERT INTO agent_side_chat(member_id,conversation_id,chat_id,through_turn,at_ms,question,state) "
                "SELECT member_id,conversation_id,chat_id,through_turn,?,?,'done' FROM agent_side_chat WHERE turn_id=?",
                (service._now_ms(), text.strip(), host.id))
        service._turn_changed(host.id, host.member_id)
        return
    session = request or "permission:" + card.id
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


async def deliver(service, card, params, more):
    if not more:
        receipt(service, card, params["text"], params.get("request"))
        return
    from .service import _Ask
    host = service._history.get(card.turn)
    words = params["text"]
    notice = "[The permission card was allowed once. No other action was approved.]\n"
    if host.chat_id:
        if await service._steer_scope(host.lane, notice + words):
            receipt(service, card, words, params.get("request"))
        else:
            await service.side_chats.start(dict(member_id=host.member_id, conversation_id=host.conversation_id,
                                                chat_id=host.chat_id, question=words), from_main=0, notice=notice)
        return
    ask = _Ask(session_id=params.get("request") or "permission:" + card.id,
               history_generation=service._history_generation, source="app", conversation_id=host.conversation_id,
               draft_text=words, original_text=words, speaker=service._speaker(host.member_id),
               language=params["language"], words_loaded=True,
               text=notice + words)
    await service._queue_ask(ask)


async def answer(service, params):
    if "offer" in params:
        routine_offers.decide(service._background, params["offer"], params.get("id"), params.get("digest"), params.get("choice"))
        return {"route": "routine"}
    grants = vars(service).setdefault("_typed_grants", {})
    if "settle" in params:
        token = params["settle"]
        if token not in grants:
            return {"route": "hold"}
        card, original, more, accepted = grants[token]
        try:
            if await asyncio.wait_for(asyncio.shield(accepted), 5) and grants.pop(token, None):
                await deliver(service, card, original, more)
                return {"route": "answered"}
        except TimeoutError:
            pass
        finally:
            grants.pop(token, None)
        return {"route": "hold"}
    member = params.get("member_id")
    if (type(member) is not int or not isinstance(params.get("text"), str) or not isinstance(params.get("language"), str)
            or params.get("files") or params.get("quote") or params.get("source", "app") != "app"):
        return {"route": "hold"}
    conversation = service.conversations.resolve(member, params.get("conversation_id"))
    choices = list(candidates(service, member, conversation, params.get("chat_id")))
    if not choices:
        return {"route": "message"}
    card, route = check(service, params)
    target = card or next((c for c in choices if c.id == params.get("id")), choices[0])
    decision, more = await judge(service, member, conversation, target, params["text"], params.get("title"))
    if decision == "other":
        return {"route": "message"}
    if decision != "allow" or not card:
        return {"route": "hold"}
    current, now = check(service, params)
    if not current or (current.id, current.digest, current.turn, now) != (card.id, card.digest, card.turn, route):
        if not any(c.id == card.id for c in candidates(service, member, conversation, params.get("chat_id"))):
            if more:
                return {"route": "message"}
            receipt(service, card, params["text"], params.get("request"))
            return {"route": "answered"}
        return {"route": "hold"}
    if route == "ask":
        token = token_hex(24)
        loop = asyncio.get_running_loop()
        grants[token] = card, dict(params), more, loop.create_future()
        loop.call_later(15, grants.pop, token, None)
        return {"route": route, "token": token}
    if route == "routine":
        routine_offers.decide(service._background, card.task, card.id, card.digest, "allow")
    elif route == "background":
        reply = await service._background._answer({"task_id": card.task, "question_id": card.id, "approved": True, "digest": card.digest})
        if reply["status"] != "approved":
            return {"route": "hold"}
    elif route == "run":
        response = await service._permissions._allow({"id": card.id, "digest": card.digest})
        if not response["answered"]:
            return {"route": "hold"}
    else:
        return {"route": "hold"}
    await deliver(service, card, params, more)
    return {"route": route}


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
        grant = getattr(self, "_typed_grants", {}).get(typed.get("token")) if isinstance(typed, dict) else None
        if not grant or grant[3].done():
            raise invalid_params("Use the current permission card")
        original, words, _, accepted = grant
        card, route = check(self, words)
        if (route != "ask" or card.id != confirm_id or card.digest != original.digest or card.turn != original.turn
                or not approved or always or never or drafts or groups):
            accepted.set_result(False)
            raise invalid_params("Use the current permission card")
        digest = card.digest
        accepted.set_result(True)
    return approved, always, never, drafts, groups, digest
