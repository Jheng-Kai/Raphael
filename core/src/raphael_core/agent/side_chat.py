import asyncio
import hashlib
import json
import logging
import uuid
from contextvars import Context
from types import SimpleNamespace
from weakref import WeakValueDictionary

from ..protocol import BUSY, RpcError, invalid_params
from . import interruption
from .asked import tell_asked
from .attachment_inputs import composer_files
from .quotes import quote_from_wire
from .side_answer import prepare
from .side_exchange import asked_main, asked_side, consult, state_of
from .side_place import SidePlace, continue_side, typed_here
from .tools import ToolResult

logger = logging.getLogger(__name__)

TYPED_MAX_CHARS = 100_000


class SideChats:
    def __init__(self, agent):
        self.agent = agent
        self.conn = agent._conn
        self.running = {}
        self.handed = {}
        self.activity_events = WeakValueDictionary()
        self.requests = {}
        self.emptied = set()
        with self.conn:
            self.conn.execute(
                "CREATE TABLE IF NOT EXISTS agent_side_chat (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                " conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,"
                " member_id INTEGER NOT NULL, chat_id TEXT NOT NULL, through_turn INTEGER NOT NULL,"
                " at_ms INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', state TEXT NOT NULL)"
            )
            columns = {row[1] for row in self.conn.execute("PRAGMA table_info(agent_side_chat)")}
            for name, default in (("attachments", "TEXT NOT NULL DEFAULT '[]'"), ("from_main", "INTEGER NOT NULL DEFAULT 0"),
                                  ("quote", "TEXT"), ("turn_id", "INTEGER")):
                if name not in columns:
                    self.conn.execute(f"ALTER TABLE agent_side_chat ADD COLUMN {name} {default}")
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS release_side_files AFTER DELETE ON agent_side_chat "
                "WHEN OLD.attachments <> '[]' BEGIN "
                "UPDATE attachment_owners SET scope='version:side:' || OLD.id WHERE scope='side:' || OLD.chat_id "
                "AND id IN (SELECT value ->> '$.id' FROM json_each(OLD.attachments)) "
                "AND id NOT IN (SELECT item.value ->> '$.id' FROM agent_side_chat s, json_each(s.attachments) item "
                "WHERE s.conversation_id=OLD.conversation_id AND s.chat_id=OLD.chat_id); END"
            )
            self.conn.execute("CREATE INDEX IF NOT EXISTS side_chat_scope ON agent_side_chat(conversation_id,chat_id,id)")
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS delete_conversation_side_chats AFTER DELETE ON conversations "
                "BEGIN DELETE FROM agent_side_chat WHERE conversation_id=OLD.id; END"
            )
            self.conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS side_chat_turn ON agent_side_chat(turn_id)")
            self.conn.execute(
                "CREATE TRIGGER IF NOT EXISTS delete_side_turn AFTER DELETE ON agent_side_chat "
                "WHEN OLD.turn_id IS NOT NULL BEGIN "
                "DELETE FROM agent_turns WHERE id=OLD.turn_id AND source='panel'; END"
            )
            self.conn.execute("UPDATE agent_side_chat SET state='stopped' WHERE state='running' AND turn_id IS NULL")

    def offer(self, snapshot, ask):
        if ask.side and ask.side.typed:
            snapshot.offer_chat("ask_main")
        if (not ask.side and ask.scope == "private" and not ask.background_owner and not ask.nested
                and not ask.exchange_speakers and self._saved(ask.speaker.id, ask.conversation_id)):
            snapshot.offer_chat("side_chats")
        else:
            snapshot.work.pop("side_chats", None)
            snapshot.refs.pop("side_chats", None)

    def _saved(self, member, conversation):
        return self.conn.execute("SELECT 1 FROM agent_side_chat WHERE member_id=? AND conversation_id=? LIMIT 1",
                                 (member, conversation)).fetchone()

    def _reach(self, task):
        from .service import _AT_THIS_COMPUTER

        turn = self.agent.turn(task.conversation_turn_id) if task.conversation_turn_id else None
        if turn is None:
            return None, None, None
        if not turn.chat_id:
            here = turn.scope == "private" and turn.source in _AT_THIS_COMPUTER and self._saved(turn.member_id, turn.conversation_id)
            return turn, None, "side_chats" if here else None
        row = typed_here(self.conn, turn)
        side = SidePlace(chat=turn.chat_id, conversation_id=turn.conversation_id, row=row) if row else None
        return turn, side, "ask_main" if side else None

    def offer_task(self, snapshot, task):
        if name := self._reach(task)[2]:
            snapshot.offer_chat(name)

    async def from_task(self, task, name, args):
        turn, side, allowed = self._reach(task)
        speaker = self.agent._speaker(task.member_id)
        if name != allowed or speaker is None:
            return ToolResult(name, False, None, "blocked")
        said = await consult(self, SimpleNamespace(side=side, speaker=speaker, conversation_id=turn.conversation_id, turn_id=turn.id), args)
        return ToolResult(name, said.ok, json.loads(said.content) if said.ok else None, said.kind, untrusted=True,
                          instruction=None if said.ok else said.content)

    def link(self, request, turn):
        if request.relay:
            self.exchanged(request.row, turn)
        elif not self.conn.execute("UPDATE agent_side_chat SET turn_id=? WHERE id=?", (turn, request.row)).rowcount:
            raise invalid_params("The side chat was deleted.")

    def changed(self, turn_id):
        row = self.conn.execute("SELECT id,chat_id,conversation_id,member_id FROM agent_side_chat WHERE turn_id=?", (turn_id,)).fetchone()
        if row is not None:
            self._wake(row["id"])
            if self.agent._notify:
                self.agent._notify("agent.turn", {"turn_id": turn_id, "member_id": row["member_id"],
                                                  "conversation_id": row["conversation_id"], "chat_id": row["chat_id"]})

        return row is not None

    def exchanged(self, row, turn=0):
        with self.conn:
            self.conn.execute("UPDATE agent_side_chat SET through_turn=max(through_turn,?) WHERE id=?", (turn, row))
        self._wake(row)

    def takes(self, turn):
        if turn.source == "panel":
            self.changed(turn.id)
            return True
        if turn.source == "side":
            _, chat, row, _ = turn.session_id.split(":", 3)
            self._wake(int(row))
            if found := self.conn.execute("SELECT turn_id FROM agent_side_chat WHERE id=?", (int(row),)).fetchone():
                self.tell(found["turn_id"] or 0, turn.member_id, turn.conversation_id, chat)
        return False

    def _wake(self, row):
        if event := self.activity_events.get(row):
            event.set()

    def follow(self, scope, loop):
        self.requests.pop(scope, None)
        loop.remember_request = lambda record: self.requests.update({scope: record})

    def register(self, router):
        router.register("agent.history.side.list", self.list)
        router.register("agent.history.side.read", self.read)
        router.register("agent.history.side.ask", self.ask)
        router.register("agent.history.side.delete", self.delete)

    def _scope(self, params):
        member = params.get("member_id")
        if type(member) is not int or member < 0 or self.agent._speaker(member) is None:
            raise invalid_params("A member is required.")
        if any(key in params for key in ("room_id", "thread_id", "peer_id")):
            raise invalid_params("Side chats belong to a private conversation.")
        conversation = self.agent.conversations.resolve(member, params.get("conversation_id"))
        self.agent._expire(self.agent._confirmations.sweep())
        return member, conversation

    async def list(self, params):
        scope = self._scope(params)
        rows = self.conn.execute(
            "SELECT chat_id,substr(question,1,200) AS question,latest AS at_ms FROM ("
            "SELECT chat_id,coalesce(nullif(question,''),json_extract(attachments,'$[0].name')) AS question,"
            "max(at_ms) OVER chat AS latest,max(id) OVER chat AS recent,"
            "row_number() OVER (PARTITION BY chat_id ORDER BY id) AS position "
            "FROM agent_side_chat WHERE member_id=? AND conversation_id=?"
            " AND NOT EXISTS (SELECT 1 FROM agent_turns t WHERE t.id=agent_side_chat.turn_id AND t.status='withdrawn')"
            " WINDOW chat AS (PARTITION BY chat_id)) "
            "WHERE position=1 ORDER BY recent DESC", scope)
        chats = [dict(row) for row in rows]
        waiting = {card["chat_id"]: card["kind"] for card in self.waiting(*scope)}
        for item in chats:
            if kind := waiting.get(item["chat_id"]):
                item["waiting"] = kind
        return {"chats": chats}

    def waiting(self, member=None, conversation=None, chat=None):
        from .side_waiting import waiting_cards
        return waiting_cards(self.conn, self.agent._now_ms(), member, conversation, chat)

    def _messages(self, scope, chat):
        if not isinstance(chat, str):
            raise invalid_params("A side chat is required.")
        rows = self.conn.execute(
            "SELECT id,at_ms,question,answer,state,attachments,from_main,quote,turn_id FROM agent_side_chat "
            "WHERE member_id=? AND conversation_id=? AND chat_id=? ORDER BY id", (*scope, chat))
        messages = [{**dict(row), "attachments": json.loads(row["attachments"]), "from_main": bool(row["from_main"]),
                     "quote": json.loads(row["quote"]) if row["quote"] else None}
                    for row in rows]
        if not messages and (*scope, chat) not in self.emptied:
            raise invalid_params("There is no such side chat in this conversation.")
        turns = self.agent._history.get_many([item["turn_id"] for item in messages if item["turn_id"]])
        messages = [item for item in messages
                    if not (item["turn_id"] in turns and turns[item["turn_id"]].status == "withdrawn")]
        turns = {item["turn_id"]: turns[item["turn_id"]] for item in messages if item["turn_id"] in turns}
        waiting = {card["turn_id"]: card["kind"] for card in self.waiting(*scope, chat)}
        views = {view["id"]: view for view in self.agent._turn_views(list(turns.values()))} if turns else {}
        for item in messages:
            key = item.pop("turn_id")
            if view := views.get(key):
                if item["from_main"]:
                    view.pop("unfinished_cause", None)
                item["turn"] = {**view, "scope": "side", "question": item["question"]}
                item["answer"] = view["detail"] or view["text"]
                item["state"] = state_of(view, waiting.get(key))
        return messages

    @staticmethod
    def _heard(messages):
        return [item for item in messages if "queue_seq" not in item.get("turn", {})
                and item.get("turn", {}).get("status") != "queued"]

    def owns(self, turn):
        return turn.chat_id is not None and self.conn.execute(
            "SELECT 1 FROM agent_side_chat WHERE turn_id=? AND from_main=0", (turn.id,)).fetchone() is not None

    def admitted(self, ask, turn_id):
        files = [] if ask.resume_turn_id else [file.metadata() for file in ask.attachments]
        question = "" if ask.resume_turn_id else ask.original_text if ask.original_text is not None else ask.text
        quote = json.dumps(ask.quote, ensure_ascii=False) if ask.quote and not ask.resume_turn_id else None
        values = self.agent._now_ms(), question, json.dumps(files), quote
        found = self.conn.execute("SELECT id FROM agent_side_chat WHERE turn_id=?", (turn_id,)).fetchone()
        scope = ask.speaker.id, ask.conversation_id
        if found:
            ask.side.row = found["id"]
            self.conn.execute("UPDATE agent_side_chat SET at_ms=?,question=?,attachments=?,quote=?,state='running'"
                              " WHERE id=?", (*values, found["id"]))
        else:
            ask.side.row = self.conn.execute(
                "INSERT INTO agent_side_chat(member_id,conversation_id,chat_id,through_turn,at_ms,question,attachments,quote,state,turn_id)"
                " VALUES (?,?,?,0,?,?,?,?,'running',?)", (*scope, ask.side.chat, *values, turn_id)).lastrowid
        self.emptied.discard((*scope, ask.side.chat))

    def row_of(self, turn_id):
        found = self.conn.execute("SELECT id FROM agent_side_chat WHERE turn_id=?", (turn_id,)).fetchone()
        return found[0] if found else 0

    def question(self, ask):
        scope = ask.speaker.id, ask.conversation_id
        chain = set()
        if ask.resume_turn_id:
            origin = self.agent._history.get(ask.resume_turn_id)
            chain = {turn.id for turn in interruption.attempts(self.agent._history, origin)}
        earlier = [item for item in self._heard(self._messages(scope, ask.side.chat))
                   if item["id"] != ask.side.row and item.get("turn", {}).get("id") not in chain
                   and not (ask.side.edited and item["id"] > ask.side.row)]
        request, through = prepare(self.agent, *scope, ask.text, earlier, ask.side.chat, ask.attachments, False, ask.quote)
        request.row, request.edited = ask.side.row, ask.side.edited
        with self.conn:
            self.conn.execute("UPDATE agent_side_chat SET through_turn=? WHERE id=?", (through, request.row))
        return request

    def settle(self, turn):
        current = self.agent._history.get(turn.id)
        with self.conn:
            if current is not None:
                self.conn.execute(
                    "UPDATE agent_side_chat SET question=?,attachments=?,quote=? WHERE turn_id=? AND from_main=0"
                    " AND (question!='' OR attachments!='[]')",
                    (current.question, json.dumps(current.attachments or []),
                     json.dumps(current.quote, ensure_ascii=False) if current.quote else None, turn.id))
                return
            gone = self.conn.execute("DELETE FROM agent_side_chat WHERE turn_id=? RETURNING id", (turn.id,)).fetchall()
        for row in gone:
            self._wake(row[0])
        self._note_emptied(turn.member_id, turn.conversation_id, turn.chat_id)

    def _note_emptied(self, member, conversation, chat):
        if not self.conn.execute("SELECT 1 FROM agent_side_chat WHERE member_id=? AND conversation_id=? AND chat_id=?",
                                 (member, conversation, chat)).fetchone():
            self.emptied.add((member, conversation, chat))

    def cut(self, turn, turn_ids):
        removed = json.dumps(turn_ids)
        place = turn.member_id, turn.conversation_id, turn.chat_id
        rows = self.conn.execute(
            "SELECT id,turn_id FROM agent_side_chat WHERE member_id=? AND conversation_id=? AND chat_id=?"
            " AND (turn_id IN (SELECT value FROM json_each(?)) OR turn_id IS NULL AND id>?)",
            (*place, removed, self.row_of(turn.id) or 0)).fetchall()
        if discard := getattr(self.agent._background, "discard_side_jobs", None):
            discard(turn_ids)
        for row, key in rows:
            self.conn.execute("DELETE FROM agent_side_chat WHERE id=?", (row,))
            self._wake(row)
        self._note_emptied(*place)

    def tell(self, turn_id, member, conversation, chat):
        if self.agent._notify:
            self.agent._notify("agent.turn", {"turn_id": turn_id, "member_id": member,
                                              "conversation_id": conversation, "chat_id": chat})

    async def read(self, params):
        scope, chat = self._scope(params), params.get("chat_id")
        answer = self._shown(scope, chat)
        row = params.get("wait_id")
        if (row and answer["seen"] == params.get("seen", answer["seen"])
                and any(entry["id"] == row and entry["state"] == "running" for entry in answer["messages"])):
            event = self.activity_events.setdefault(row, asyncio.Event())
            event.clear()
            try:
                await asyncio.wait_for(event.wait(), 5)
            except TimeoutError:
                pass
            answer = self._shown(scope, chat)
        return answer

    def _shown(self, scope, chat):
        messages, asked = self._messages(scope, chat), asked_main(self.agent, scope[1], chat)
        for item in messages:
            item["handoffs"] = asked.get(item["id"], [])
        commands = getattr(self.agent._background, "command_lines", None)
        activity = commands(scope[1], chat) if commands and hasattr(self.agent._background, "command_source") else {}
        return {"messages": messages, **activity, "seen": hashlib.sha256(json.dumps([messages, activity]).encode()).hexdigest()}

    def asked_from(self, turn_ids):
        found = {}
        for row in self.conn.execute(
                "SELECT s.from_main,s.id,s.at_ms,s.question,coalesce(t.status,s.state) AS state,"
                "coalesce(nullif(t.detail,''),t.text,s.answer) AS answer FROM agent_side_chat s "
                "LEFT JOIN agent_turns t ON t.id=s.turn_id WHERE s.from_main IN (SELECT value FROM json_each(?)) ORDER BY s.id",
                (json.dumps(list(turn_ids)),)):
            found.setdefault(row["from_main"], []).append(asked_side(row))
        return found

    async def ask(self, params):
        scope = self._scope(params)
        agent = self.agent
        request = params.get("request_id")
        if not isinstance(request, str) or not request:
            raise invalid_params("request_id must be text")
        chat = params.get("chat_id")
        messages = [] if chat is None else self._messages(scope, chat)
        resume, replacement = params.get("resume_turn_id"), params.get("replace_turn_id")
        if any(value is not None and (type(value) is not int or chat is None) for value in (resume, replacement)):
            raise invalid_params("there is no such message in this side chat")
        if chat is None:
            chat = uuid.uuid4().hex
        session = f"panel:{chat}:{request}"
        return await agent._taking(session, "app", lambda: self._take(params, scope, chat, messages, session))

    async def _take(self, params, scope, chat, messages, session):
        from .service import TYPED
        agent = self.agent
        files = composer_files(params.get("attachments"), agent._attachment_store)
        question = params.get("question", "")
        resume, replacement = params.get("resume_turn_id"), params.get("replace_turn_id")
        if not isinstance(question, str) or len(question) > TYPED_MAX_CHARS or not (question.strip() or files or resume is not None):
            raise invalid_params(f"A side question needs text or a file, with at most {TYPED_MAX_CHARS} characters.")
        question = question.strip()
        quote = quote_from_wire(params.get("quote"))
        resumption = place = replacing = None
        if resume is not None:
            if question or files or quote or replacement is not None:
                raise invalid_params("a continuation needs only the unfinished turn")
            question, quote, files, resumption = await agent._continued(resume, *scope, chat)
        if replacement is not None:
            place, replacing = agent._replaced(replacement, *scope, chat)
        if messages and resume is None and agent._speaker(scope[0]) is not None:
            questions = getattr(agent._background, "owner_questions", None)
            if questions and questions.close_for_message(said=question, member_id=scope[0], conversation_id=scope[1],
                                                         chat_id=chat, source="app" if not files else None):
                return {"chat_id": chat, "id": messages[-1]["id"], "at_ms": messages[-1]["at_ms"], "answered": True}
        await agent.ask(session, question, agent.language, TYPED, attachments=files, member_id=scope[0], quote=quote,
                        conversation_id=scope[1], resumption=resumption, place=place, replacing_session=replacing,
                        side=SidePlace(chat=chat, conversation_id=scope[1], edited=place is not None))
        row = self.conn.execute(
            "SELECT s.id,s.at_ms,s.attachments,s.turn_id FROM agent_turns t JOIN agent_side_chat s ON s.turn_id=t.id"
            " WHERE t.session_id=? ORDER BY t.id DESC LIMIT 1", (session,)).fetchone()
        if row is None:
            return {"chat_id": chat, "id": 0, "at_ms": agent._now_ms(), "session_id": session, "turn_id": 0,
                    "attachments": [file.metadata() for file in files]}
        return {"chat_id": chat, "id": row["id"], "at_ms": row["at_ms"], "session_id": session, "turn_id": row["turn_id"],
                "attachments": json.loads(row["attachments"])}

    async def start(self, params, *, from_main):
        scope = self._scope(params)
        chat = params.get("chat_id")
        messages = self._messages(scope, chat)
        if any(item["state"] == "running" for item in messages):
            raise RpcError(BUSY, "This side chat is already answering.")
        question = params.get("question", "")
        if not isinstance(question, str) or not question.strip() or len(question) > 16000:
            raise invalid_params("A side question needs text, with at most 16000 characters.")
        question = question.strip()
        request, through = prepare(self.agent, *scope, question, self._heard(messages), chat, [], True, None)
        now = self.agent._now_ms()
        with self.conn:
            row = self.conn.execute(
                "INSERT INTO agent_side_chat(member_id,conversation_id,chat_id,through_turn,at_ms,question,state,from_main)"
                " VALUES (?,?,?,?,?,?,'running',?)", (*scope, chat, through, now, question, from_main)).lastrowid
        request.row = row
        task = asyncio.create_task(self._run(request), context=Context())
        self.running[row] = task

        def finished(_):
            self.running.pop(row, None)
            self._wake(row)
            self.agent._turn_changed(from_main, scope[0])

        task.add_done_callback(finished)
        self.agent._turn_changed(from_main, scope[0])
        if self.agent._notify:
            self.agent._notify("agent.turn", {"turn_id": 0, "member_id": scope[0]})
        return {"chat_id": chat, "id": row, "at_ms": now}

    def page_place(self, turn_id):
        source = self.agent.turn(turn_id)
        if source and source.chat_id:
            with self.conn:
                row = continue_side(self.conn, source.id, None, self.agent._now_ms())
            return SidePlace(chat=source.chat_id, conversation_id=source.conversation_id, row=row)

    async def resume(self, origin, resumption):
        scope = origin.member_id, origin.conversation_id
        relay = origin.source == "side"
        if relay:
            _, chat, row, _ = origin.session_id.split(":", 3)
            messages = []
        else:
            chat = origin.chat_id
            messages = self._heard(self._messages(scope, chat))
            with self.conn:
                row = continue_side(self.conn, origin.id, None, self.agent._now_ms())
        request, _ = prepare(self.agent, *scope, origin.question, messages, chat, [], False, None, relay=relay)
        request.row = int(row)
        return await self.execute(request, resumption)

    async def execute(self, request, resumption=None):
        from .service import _Ask, TYPED
        agent = self.agent
        key = request.session()
        ask = _Ask(session_id=key, speaker=request.speaker, text=request.question, language=request.language,
                   source=TYPED, conversation_id=request.conversation_id, attachments=request.attachments,
                   history_generation=agent._history_generation, quote=request.quote, draft_text=request.question,
                   words_loaded=True, side=request, resumption=resumption,
                   source_turn_id=resumption.turn_id if resumption else None)
        result = await agent._run_ask(ask)
        tell_asked(agent._notify, key, ask.speaker.id, ask.conversation_id, result)
        return result

    def hand_over(self, request):
        task = asyncio.create_task(self._handed(request), context=Context())
        self.handed[task] = request
        task.add_done_callback(self.handed.pop)

    async def _handed(self, request):
        try:
            await self.execute(request)
        except Exception as error:
            logger.warning("Work handed over by a side chat failed (%s)", type(error).__name__)

    async def stop_handed(self, session):
        await self.agent._stop_work(None, [session])
        return {"stopped": True}

    def _handed_here(self, member=None, conversation=None):
        return [task for task, request in self.handed.items()
                if member in (None, request.speaker.id) and conversation in (None, request.conversation_id)]

    async def _run(self, request):
        state, text = "stopped", ""
        try:
            result = await self.execute(request)
            state = result.get("status", "failed")
            text = result.get("text", "")
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("Side chat failed (%s)", type(error).__name__)
            state = "failed"
        finally:
            with self.conn:
                self.conn.execute("UPDATE agent_side_chat SET state=?,answer=? WHERE id=? AND state='running'",
                                  (state, text, request.row))

    async def close_cards(self, turn):
        for card in list(self.waiting(*turn.lane)):
            if card["turn_id"] != turn.id:
                continue
            if card["kind"] in ("connect", "key", "computer"):
                await self.agent.close_waiting_card({"id": card["id"]})
            elif card["kind"] == "draft":
                await self.agent._drafts._discard({"id": card["id"]})
            elif card["kind"] == "pairing":
                await self.agent._secret_cards.messaging.cards.answer({"id": card["id"], "approve": False})

    async def _end(self, item):
        if (info := item.get("turn")) and (turn := self.agent.turn(info["id"])):
            await self.agent._stop_work(turn.lane, [turn.session_id])
            await self.close_cards(turn)
        if task := self.running.get(item["id"]):
            if not item.get("turn"):
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def _halt_admitting(self, member, conversation, chat):
        for ask in self.agent._admitting:
            if (ask.side and member in (None, ask.speaker.id) and conversation in (None, ask.conversation_id)
                    and chat in (None, ask.side.chat)):
                ask.admission_stopped = True
                self.agent._stop_loading(ask)

    async def delete(self, params):
        scope = self._scope(params)
        chat = params.get("chat_id")
        self._messages(scope, chat)
        self._halt_admitting(*scope, chat)
        await self.agent._discard_inbox((*scope, chat))
        for item in self._messages(scope, chat):
            if item["state"] in ("running", "waiting"):
                await self._end(item)
        with self.conn:
            self.clear(*scope, chat=chat)
        return {"deleted": True}

    def clear(self, member=None, conversation=None, *, chat=None, since=None):
        if since is None:
            self._halt_admitting(member, conversation, chat)
        if chat is None:
            for scope in list(self.requests):
                if member in (None, scope[0]) and conversation in (None, scope[1]):
                    self.requests.pop(scope)
            if since is None:
                for task in self._handed_here(member, conversation):
                    task.cancel()
        self.emptied = {place for place in self.emptied if not (
            member in (None, place[0]) and conversation in (None, place[1]) and chat in (None, place[2]))}
        where = []
        args = []
        for field, value in (("member_id=?", member), ("conversation_id=?", conversation),
                             ("chat_id=?", chat), ("through_turn>=?", since)):
            if value is not None:
                where.append(field)
                args.append(value)
        rows = self.conn.execute("DELETE FROM agent_side_chat WHERE " + (" AND ".join(where) or "1") + " RETURNING id,turn_id", args).fetchall()
        if rows and (discard := getattr(self.agent._background, "discard_side_jobs", None)):
            discard([turn for _, turn in rows if turn])
        for row, _ in rows:
            self._wake(row)
            if task := self.running.get(row):
                task.cancel()

    async def aclose(self, member=None):
        active = list(self.running.values())
        if member is not None:
            rows = self.conn.execute("SELECT id FROM agent_side_chat WHERE member_id=? AND state='running'", (member,))
            active = [self.running[row[0]] for row in rows if row[0] in self.running]
        active += self._handed_here(member)
        for task in active:
            task.cancel()
        await asyncio.gather(*active, return_exceptions=True)
