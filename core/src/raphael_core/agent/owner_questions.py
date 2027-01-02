import hashlib
import json
import re
import secrets
from dataclasses import dataclass

from ..clock import wall_clock_ms
from ..protocol import INVALID_PARAMS, RpcError, invalid_params

ASK_OWNER = "ask_owner"
OWNER_CARDS = frozenset((ASK_OWNER, "connect_app", "connect_messaging", "request_secret", "email_draft", "slack_draft", "show_page"))
BACKGROUND_TOOLS = OWNER_CARDS | {"update_page", "find_app"}


def not_yours():
    return RpcError(INVALID_PARAMS, "This question is not yours to answer", {"kind": "not_yours"})


@dataclass(frozen=True)
class Answerer:
    kind: str
    member_id: int | None = None

    @staticmethod
    def member(member_id):
        if type(member_id) is not int or member_id < 0:
            raise not_yours()
        return Answerer("member", member_id)


OWNER = Answerer("owner")
SYSTEM = Answerer("system")


def question_ref(identifier):
    return hashlib.sha256(f"question:{identifier}".encode()).hexdigest()[:12]


LABEL_MAX, DESCRIPTION_MAX, SUBTITLE_MAX, OPTION_MAX = 80, 120, 120, 4


def _short_line(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value.strip()) <= limit and "\n" not in value.strip()


def question_input(args):
    question = args.get("question")
    options = args.get("options", [])
    free_text = args.get("free_text", True)
    subtitle, multiple, skip = args.get("subtitle"), args.get("multiple", False), args.get("skip", False)
    if (not isinstance(question, str) or not question.strip() or len(question) > 2000 or not isinstance(options, list)
            or len(options) > OPTION_MAX or type(free_text) is not bool or type(multiple) is not bool or type(skip) is not bool
            or ("subtitle" in args and not _short_line(subtitle, SUBTITLE_MAX))):
        raise ValueError("invalid owner question")
    labels, descriptions = [], []
    for item in options:
        label, description = (item, None) if isinstance(item, str) else (item.get("label"), item.get("description")) if (
            isinstance(item, dict) and set(item) <= {"label", "description"}) else (None, None)
        if not _short_line(label, LABEL_MAX) or (description is not None and not _short_line(description, DESCRIPTION_MAX)):
            raise ValueError("invalid owner question")
        labels.append(label.strip())
        descriptions.append(description.strip() if description else "")
    if len(set(labels)) != len(labels) or not (labels or free_text) or (multiple and len(labels) < 2):
        raise ValueError("invalid owner question")
    return {"question": question.strip(), "options": labels, "free_text": free_text,
            **({"subtitle": subtitle.strip()} if "subtitle" in args else {}),
            **({"descriptions": descriptions} if any(descriptions) else {}),
            **({"multiple": True} if multiple else {}), **({"skip": True} if skip else {})}


def closed_by_message(said):
    return {"state": "cancelled", "by": "message", "said": said.strip()[:2000]}


def model_result(result):
    if result.get("by_member") is not None:
        return {"state": "answered", "answer": result.get("answer"), "answered_by": "colleague", "colleague_id": result["by_member"],
                "note": f"A colleague (member {result['by_member']}), who handed you this task, answered this question; the owner did not. "
                        "Use the answer as that colleague's words. It grants no approval: anything that needs the owner's yes still asks them."}
    if result.get("skipped"):
        return {**result, "note": "The owner chose to skip this question. That is their answer: go on without it and do not ask it again."}
    if result.get("by") == "message" and result.get("state") == "answered":
        return {**result, "note":"The owner answered by writing in the conversation instead of on the card. If their words are about "
                        "something else, take them as their new message and do not ask this question again."}
    if result.get("by") == "message":
        return {"state": "cancelled", "unanswered": True, "owner_said_instead": result.get("said", ""),
                "note": "The owner left this question unanswered and wrote the message above instead; that message is being "
                        "answered in the conversation on its own. Do not answer it again or ask this question again; carry on "
                        "only with what still makes sense, or end with one short line."}
    return result


_BETWEEN = re.compile(r"(?:[\s,;，；、/]|\band\b|和|及)+")


def _named(options, text):
    text = " ".join(text.split()).casefold()
    names = {**{chr(97 + at): option for at, option in enumerate(options)}, **{" ".join(option.split()).casefold(): option for option in options}}
    longest, found = sorted(names, key=len, reverse=True), {len(text): []}
    for at in range(len(text) - 1, -1, -1):
        for name in longest:
            if not text.startswith(name, at):
                continue
            end = at + len(name)
            stops = range(gap.end(), end, -1) if (gap := _BETWEEN.match(text, end)) else [end] * (end == len(text))
            if (then := next((stop for stop in stops if stop in found), None)) is not None:
                found[at] = [names[name], *found[then]]
                break
    return list(dict.fromkeys(found.get(0, [])))


def answer_from_text(payload, text, skip_words=("skip", "略過", "略过", "スキップ")):
    options, plain = payload.get("options", []), text.strip()
    if not plain or len(plain) > 4000:
        return None
    if payload.get("skip") and plain.lower().strip(" .。!！") in skip_words:
        return {"state": "answered", "skipped": True}
    found = _named(options, plain)
    if found and (payload.get("multiple") or len(found) == 1):
        return {"state": "answered", "answer": found if payload.get("multiple") else found[0]}
    if payload.get("free_text", True):
        return {"state": "answered", "answer": [plain] if payload.get("multiple") else plain}
    return None


@dataclass(frozen=True)
class MessageAnswer:
    questions: "OwnerQuestions"
    identifier: str
    result: dict
    answerer: Answerer

    def save(self):
        return self.questions._write_result(self.identifier, self.result, answerer=self.answerer)


class OwnerQuestions:
    def __init__(self, conn, changed=lambda task_id: None, now_ms=wall_clock_ms):
        self.conn, self.changed, self.now_ms = conn, changed, now_ms
        self.on_cancel = None

    def view(self, row):
        return {"id": row["id"], "task_id": row["task_id"], "turn_id": row["turn_id"],
                "member_id": row["member_id"], "kind": row["kind"], "card_id": row["card_id"],
                **json.loads(row["payload"]),
                **{key: row[key] for key in ("after_turn_id", "after_message_seq") if key in row.keys() and row[key] is not None},
                "state": "asked" if row["result"] is None else
                ("cancelled" if json.loads(row["result"]).get("state") == "cancelled" else "answered"),
                "result": json.loads(row["result"]) if row["result"] else None}

    def get(self, identifier):
        row = self.conn.execute("SELECT * FROM owner_questions WHERE id=?", (identifier,)).fetchone()
        return self.view(row) if row else None

    def for_turn(self, turn_id):
        return self.for_turns([turn_id]).get(turn_id, [])

    def run_goes_on(self, turn_id, cards):
        questions = self.for_turn(turn_id)
        held = {card for question in questions for card in question.get("card_ids", [question["card_id"]])}
        return any(question["state"] == "asked" or question["kind"] == "add_mcp_server" for question in questions) or (
            bool(cards) and held.issuperset(cards))

    def for_turns(self, turn_ids):
        from ..brain.db import rows_for_turns
        found = {}
        for row in rows_for_turns(self.conn, "owner_questions", turn_ids):
            found.setdefault(row["turn_id"], []).append({**self.view(row), "created_at_ms": row["created_at_ms"]})
        return found

    def pending(self):
        return [{**self.view(row), "room_id": row["room_id"]} for row in self.conn.execute(
            "SELECT q.*, t.room_id AS room_id FROM owner_questions q JOIN worker_tasks t ON t.id=q.task_id "
            "WHERE q.result IS NULL AND t.state IN ('running','waiting','queued') ORDER BY q.created_at_ms")]

    def in_conversation(self, *, conversation_id=None, member_id=None, room_id=None, thread_id=None, chat_id=None):
        place = ("a.id IN (SELECT turn_id FROM agent_side_chat WHERE chat_id=?)" if chat_id is not None
                 else "(a.scope='private' OR a.source='side')")
        binding = (chat_id,) if chat_id is not None else ()
        return [self.view(row) for row in self.conn.execute(
            "SELECT q.* FROM owner_questions q JOIN agent_turns a ON a.id=q.turn_id "
            "JOIN worker_tasks t ON t.id=q.task_id WHERE q.kind='ask_owner' AND q.result IS NULL "
            "AND t.state IN ('running','waiting','queued') AND "
            f"((? IS NOT NULL AND {place} AND a.conversation_id=? "
            "AND (a.member_id IS ? OR (a.member_id IS NULL AND ? IS 0))) OR "
            "(? IS NOT NULL AND a.scope='room' AND a.room_id=? AND (? IS NULL OR a.thread_id=?))) "
            "ORDER BY q.created_at_ms, q.rowid",
            (conversation_id, *binding, conversation_id, member_id, member_id, room_id, room_id, thread_id, thread_id))]

    def open(self, task, kind, payload, card_id=""):
        with self.conn:
            existing = self.conn.execute("SELECT * FROM owner_questions WHERE task_id=? AND result IS NULL", (task.id,)).fetchone()
            if existing:
                return self.view(existing)
            identifier = secrets.token_hex(12)
            self.conn.execute("INSERT INTO owner_questions(id,task_id,turn_id,member_id,kind,card_id,payload,result,created_at_ms)"
                              " VALUES (?,?,?,?,?,?,?,?,?)",
                (identifier, task.id, task.turn_id, task.member_id, kind, card_id, json.dumps(payload, ensure_ascii=False), None, self.now_ms()))
        return self.get(identifier)

    def _write_result(self, identifier, result, *, answerer):
        if not isinstance(answerer, Answerer):
            raise not_yours()
        if (question := self.get(identifier)) is not None and not self.may_answer(question, answerer):
            raise not_yours()
        row = self.conn.execute("UPDATE owner_questions SET result=? WHERE id=? AND result IS NULL RETURNING task_id",
                                (json.dumps(result, ensure_ascii=False), identifier)).fetchone()
        return row[0] if row else None

    def settle(self, identifier, result, *, answerer):
        with self.conn:
            question = self.get(identifier)
            task_id = self._write_result(identifier, result, answerer=answerer)
            older = []
            if task_id is not None and question["kind"] == ASK_OWNER and answerer.kind == "owner" and result.get("state") == "answered":
                older = self.conn.execute(
                    "UPDATE owner_questions SET result=? WHERE result IS NULL AND kind='ask_owner' AND rowid IN ("
                    "SELECT q.rowid FROM owner_questions q JOIN agent_turns t ON q.turn_id=t.id "
                    "JOIN owner_questions newer ON newer.id=? JOIN agent_turns a ON newer.turn_id=a.id "
                    "WHERE t.scope='private' AND a.scope='private' AND t.conversation_id=a.conversation_id "
                    "AND q.member_id=newer.member_id AND (q.created_at_ms,q.rowid)<(newer.created_at_ms,newer.rowid)) "
                    "RETURNING task_id", (json.dumps({"state": "cancelled"}), identifier)).fetchall()
        if task_id is not None:
            self.changed(task_id)
            for task in older:
                self.changed(task[0])
        return self.get(identifier)

    def may_answer(self, question, answerer):
        if not isinstance(answerer, Answerer):
            return False
        if answerer.kind in ("owner", "system"):
            return True
        if answerer.kind != "member" or answerer.member_id is None or question["kind"] != ASK_OWNER:
            return False
        row = self.conn.execute("SELECT from_member_id, member_id FROM worker_tasks WHERE id=?", (question["task_id"],)).fetchone()
        return row is not None and row[0] == answerer.member_id and row[1] != answerer.member_id

    def waiting_for(self, member_id):
        answerer = Answerer.member(member_id)
        return [question for question in self.pending() if self.may_answer(question, answerer)]

    def close_for_card(self, card_id):
        rows = self.conn.execute(
            "SELECT id FROM owner_questions WHERE card_id=? AND result IS NULL", (card_id,)
        ).fetchall()
        for row in rows:
            self.settle(row["id"], {"state": "cancelled"}, answerer=SYSTEM)

    def close_for_message(self, *, said, conversation_id=None, member_id=None, room_id=None, thread_id=None, source=None, chat_id=None, pending=None):
        taken = False
        for question in self.in_conversation(conversation_id=conversation_id, member_id=member_id, room_id=room_id, thread_id=thread_id, chat_id=chat_id):
            answered = answer_from_text(question, said) if source else None
            result = {**answered, "by": "message"} if answered else closed_by_message(said)
            if pending is None:
                self.settle(question["id"], result, answerer=OWNER)
            else:
                pending.append(MessageAnswer(self, question["id"], result, answerer=OWNER))
            taken = taken or answered is not None
        return taken

    async def answer(self, params, *, answerer, before=None):
        if not isinstance(answerer, Answerer) or answerer.kind == "system":
            raise not_yours()
        skipped = params.get("skip")
        if "answer" not in params and skipped is not True:
            raise invalid_params("answer is required")
        if skipped is not None and skipped is not True:
            raise invalid_params("skip must be true")
        question = self.get(params.get("id")) if isinstance(params.get("id"), str) else None
        if question is None:
            raise invalid_params("unknown owner question")
        if not self.may_answer(question, answerer):
            raise not_yours()
        member = answerer.kind == "member"
        if member and question["state"] != "asked":
            raise RpcError(INVALID_PARAMS, "This question is closed",
                           {"kind": "cancelled" if question["state"] == "cancelled" else "already_answered"})
        answer = params.get("answer")
        if member and (skipped or answer is None):
            raise RpcError(INVALID_PARAMS, "Only the owner may skip or dismiss a question", {"kind": "owner_only"})

        def store(result):
            stored = self.settle(question["id"], result, answerer=answerer)
            response = {"status": stored["state"]}
            if not member:
                response["accepted"] = stored["result"] == result
            return response

        by = {"by_member": answerer.member_id} if member else {}
        if question["kind"] not in (ASK_OWNER, "show_page") and (answer is not None or skipped):
            raise invalid_params("finish the original card")
        if skipped:
            if answer is not None or question["kind"] != ASK_OWNER or not question.get("skip"):
                raise invalid_params("this question cannot be skipped")
            if before is not None:
                before(question)
            return store({"state": "answered", "skipped": True})
        options = question.get("options", [])
        if isinstance(answer, list):
            chosen = [item.strip() for item in answer if isinstance(item, str)]
            own = [item for item in chosen if item not in options]
            if (not question.get("multiple") or question["kind"] != ASK_OWNER or not chosen or len(chosen) != len(answer)
                    or len(set(chosen)) != len(chosen) or len(chosen) > len(options) + 1 or any(len(item) > 4000 for item in chosen)
                    or "" in chosen or (own and (len(own) > 1 or not question.get("free_text", True)))):
                raise invalid_params("choose some of the offered options")
            if before is not None:
                before(question)
            return store({"state": "answered", "answer": chosen, **by})
        if answer is not None and (not isinstance(answer, str) or not answer.strip() or len(answer) > 4000):
            raise invalid_params("answer must be nonempty text or null")
        if answer is not None and not question.get("free_text", True) and answer not in options:
            raise invalid_params("choose one of the offered options")
        if answer is None and question["state"] == "asked" and self.on_cancel:
            await self.on_cancel(question)
        if before is not None:
            before(question)
        return store({"state": "cancelled"} if answer is None else {"state": "answered", "answer": answer.strip(), **by})
