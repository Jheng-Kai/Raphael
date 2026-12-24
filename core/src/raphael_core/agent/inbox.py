# Adapted from NousResearch/hermes-agent (MIT).

import json
import logging
import sqlite3
import uuid
from contextlib import contextmanager

from .interruption import CLOSED, CONTINUATION
from .persona import PREFIXES, fixed_language, phrase
from .receipts import ChannelReceipts

logger = logging.getLogger(__name__)


class AgentInbox:
    def __init__(self, conn, history, now_ms):
        self.conn, self.history, self.now_ms = conn, history, now_ms
        self.boot_id = uuid.uuid4().hex
        self.receipts = ChannelReceipts(conn, now_ms)
        self.failed_saves = {}
        self._pending_settlements = {}

    def record_result(self, turn_id, session_id, *, status, **fields):
        if status in ("running", "confirm"):
            self.history.resolve(turn_id, status=status, **fields)
            return status
        for attempt in range(2):
            try:
                self.history.resolve(turn_id, status=status, **fields)
                return status
            except sqlite3.Error as error:
                logger.warning("Could not save the turn ending on attempt %d: %s", attempt + 1, type(error).__name__)
        self.fail_save(turn_id, session_id)
        return "error"

    def fail_save(self, turn_id, session_id):
        self.failed_saves[turn_id] = session_id
        self._close_failed_turn(turn_id, session_id)

    def _close_failed_turn(self, turn_id, session):
        try:
            with self.conn:
                changed = self.conn.execute(
                    "UPDATE agent_turns SET status='error' WHERE id=? AND session_id=?"
                    " AND status IN ('queued','running','confirm') RETURNING member_id,conversation_id",
                    (turn_id, session),
                ).fetchone()
                if changed:
                    self.conn.execute(
                        "UPDATE agent_inbox SET state='terminal',outcome='failed',settled_at_ms=?"
                        " WHERE turn_id=? AND state='started' AND boot_id=?",
                        (self.now_ms(), turn_id, self.boot_id),
                    )
        except sqlite3.Error:
            return None
        del self.failed_saves[turn_id]
        return tuple(changed) if changed else None

    def retry_failed_saves(self):
        recovered = set()
        for turn_id, session in list(self.failed_saves.items()):
            if scope := self._close_failed_turn(turn_id, session):
                recovered.add(scope)
        for turn_id, (outcome, claim) in list(self._pending_settlements.items()):
            if self.settle(turn_id, outcome, claim=claim):
                recovered.add((claim["member_id"], claim["conversation_id"]))
        return recovered

    def find(self, member, conversation, request):
        return self.conn.execute(
            "SELECT * FROM agent_inbox WHERE member_id=? AND conversation_id=? AND request_id=? AND state!='terminal'",
            (member, conversation, request),
        ).fetchone()

    @contextmanager
    def message_transaction(self, ask):
        notify = []
        with self.conn:
            yield
            for answer in ask.pending_answers:
                if (task_id := answer.save()) is not None:
                    notify.append((answer.questions.changed, task_id))
        ask.pending_answers.clear()
        for changed, task_id in notify:
            changed(task_id)

    def admit(self, ask, payload, claim_files=None):
        existing = self.find(ask.speaker.id, ask.conversation_id, ask.session_id)
        if existing and not ask.place and ask.source not in ("telegram", "slack", "discord"):
            return existing, False
        with self.message_transaction(ask):
            question = ask.original_text if ask.original_text is not None else ask.text
            turn_id = self.history.add(
                session_id=ask.session_id, question=question,
                route="answer", prefix="", text="", status="queued", source=CONTINUATION if ask.resume_turn_id else ask.source,
                source_turn_id=ask.source_turn_id,
                member_id=ask.speaker.id, conversation_id=ask.conversation_id,
                attachments=[a.metadata() for a in ask.attachments], quote=ask.quote,
                admission=json.dumps(payload, ensure_ascii=False), place=ask.place,
                request_id=uuid.uuid4().hex if existing and not ask.place else ask.session_id,
                replacing_session=ask.replacing_session, keep_answer=ask.keep_answer,
                in_transaction=True,
            )
            if ask.channel_key:
                self.receipts.claim(ask.channel_key, turn_id)
            if claim_files is not None:
                claim_files(turn_id)
        return self.get(turn_id), True

    def get(self, turn_id):
        return self.conn.execute("SELECT * FROM agent_inbox WHERE turn_id=?", (turn_id,)).fetchone()

    def _mark_read(self, turn_id):
        self.conn.execute("UPDATE agent_turn_sequence SET last_id=last_id+1")
        self.conn.execute(
            "UPDATE agent_inbox SET payload_json=json_set(payload_json,'$.read_id',"
            "COALESCE(json_extract(payload_json,'$.original_read_id'),(SELECT last_id FROM agent_turn_sequence)))"
            " WHERE turn_id=?", (turn_id,),
        )

    def queued(self, scope):
        return self.conn.execute(
            "SELECT * FROM agent_inbox WHERE member_id=? AND conversation_id=? AND state='queued' ORDER BY seq", scope,
        )

    def claim(self, scope, *, aside=()):
        aside = sorted(aside)
        with self.conn:
            row = self.queued(scope).fetchone()
            if not row:
                return None
            apart = f" AND turn_id NOT IN ({','.join('?' * len(aside))})" if aside else ""
            claimed = self.conn.execute(
                "UPDATE agent_inbox SET state='started',boot_id=?,claimed_at_ms=? WHERE turn_id=? AND state='queued'"
                " AND NOT EXISTS (SELECT 1 FROM agent_inbox WHERE member_id=? AND conversation_id=?"
                f" AND (state='started' OR state='steering'{apart}))",
                (self.boot_id, self.now_ms(), row['turn_id'], *scope, *aside),
            )
            if not claimed.rowcount:
                return None
            self._mark_read(row['turn_id'])
            return self.get(row['turn_id'])

    def promote(self, turn_id):
        with self.conn:
            row = self.get(turn_id)
            if not row or row['state'] != 'queued':
                return False
            first = self.conn.execute(
                "SELECT MIN(seq) FROM agent_inbox WHERE member_id=? AND conversation_id=? AND state='queued'",
                (row['member_id'], row['conversation_id']),
            ).fetchone()[0]
            if first < row['seq']:
                self.conn.execute("UPDATE agent_inbox SET seq=? WHERE turn_id=?", (first - 1, turn_id))
            return True

    def transfer(self, turn_id):
        with self.conn:
            if not self.conn.execute(
                "UPDATE agent_inbox SET state='steering',boot_id=? WHERE turn_id=? AND state='queued'"
                " AND json_extract(payload_json,'$.original_read_id') IS NULL", (self.boot_id, turn_id),
            ).rowcount:
                return False
            self.conn.execute("UPDATE agent_turns SET status='done',route='owner_input' WHERE id=?", (turn_id,))
            return True

    def settle(self, turn_id, outcome, *, claim=None):
        if turn_id in self.failed_saves:
            return False
        condition = "state!='terminal'"
        params = (outcome, self.now_ms(), turn_id)
        if claim is not None:
            condition = "state='started' AND request_id=? AND boot_id=?"
            params += (claim["request_id"], claim["boot_id"])
        try:
            with self.conn:
                settled = self.conn.execute(
                    "UPDATE agent_inbox SET state='terminal',outcome=?,settled_at_ms=? "
                    f"WHERE turn_id=? AND {condition}", params,
                ).rowcount
        except sqlite3.Error as error:
            if claim is None:
                raise
            logger.warning("Could not settle a finished request: %s", type(error).__name__)
            self._pending_settlements[turn_id] = outcome, {
                key: claim[key] for key in ("member_id", "conversation_id", "request_id", "boot_id")
            }
            return False
        self._pending_settlements.pop(turn_id, None)
        return bool(settled)

    def stopping(self, session_id, *, turn_id=None):
        with self.conn:
            self.conn.execute(
                "UPDATE agent_inbox SET outcome='stopping' WHERE state='started'"
                " AND turn_id IN (SELECT id FROM agent_turns WHERE session_id=? AND (? IS NULL OR id=?))", (session_id, turn_id, turn_id),
            )

    def settle_steer(self, turn_id, host_turn):
        with self.conn:
            settled = self.conn.execute(
                "UPDATE agent_inbox SET state='terminal',outcome='steered',settled_at_ms=?,steered_into=? "
                "WHERE turn_id=? AND state='steering'",
                (self.now_ms(), host_turn, turn_id),
            )
            if settled.rowcount:
                self._mark_read(turn_id)
            return bool(settled.rowcount)

    def refused_steer(self, turn_id):
        with self.conn:
            self._requeue(turn_id, True, settled=True)

    def requeue(self, turn_id, *, front=False):
        with self.conn:
            self._requeue(turn_id, front)

    def _requeue(self, turn_id, front, *, settled=False):
        row = self.get(turn_id)
        if not row or (row['outcome'] != 'steered' if settled else row['state'] != 'steering'):
            return
        seq = row['seq']
        if front:
            first = self.conn.execute(
                "SELECT MIN(seq) FROM agent_inbox WHERE member_id=? AND conversation_id=? AND state='queued'",
                (row['member_id'], row['conversation_id']),
            ).fetchone()[0]
            if first is not None and first <= seq:
                seq = first - 1
        request = row['request_id']
        if settled and self.find(row['member_id'], row['conversation_id'], request):
            request = uuid.uuid4().hex
        self.conn.execute(
            "UPDATE agent_inbox SET state='queued',boot_id=NULL,seq=?,request_id=?,"
            "payload_json=json_remove(payload_json,'$.read_id'),"
            "outcome=NULL,settled_at_ms=NULL,steered_into=NULL WHERE turn_id=?", (seq, request, turn_id),
        )
        self.conn.execute("UPDATE agent_turns SET status='queued',route='answer' WHERE id=?", (turn_id,))

    def recover(self):
        with self.conn:
            self.conn.execute(
                "UPDATE agent_turns SET status='cancelled' WHERE status IN ('running','confirm','queued') AND id IN"
                " (SELECT turn_id FROM agent_inbox WHERE state='started' AND outcome='stopping')"
            )
            steers = self.conn.execute(
                "SELECT i.turn_id,i.state FROM agent_inbox i LEFT JOIN agent_turns t ON t.id=i.steered_into "
                "WHERE i.state='steering' OR (i.outcome='steered' "
                "AND (t.status IN ('running','confirm','queued') "
                "OR (t.status='error' AND EXISTS (SELECT 1 FROM worker_tasks w WHERE w.turn_id=t.id "
                "AND w.state='interrupted' AND w.reason='restart'))) "
                "AND NOT EXISTS (SELECT 1 FROM worker_tasks w WHERE w.turn_id=t.id "
                "AND w.state IN ('waiting','queued','running') AND w.continuation IS NOT NULL)) ORDER BY i.seq DESC"
            ).fetchall()
            self.conn.execute(
                "UPDATE agent_inbox AS i SET state='terminal', settled_at_ms=?, outcome=CASE t.status"
                " WHEN 'error' THEN 'failed' WHEN 'expired' THEN 'failed' WHEN 'cancelled' THEN 'cancelled'"
                " WHEN 'superseded' THEN 'cancelled' WHEN 'denied' THEN 'cancelled' WHEN 'withdrawn' THEN 'cancelled'"
                " ELSE 'completed' END"
                " FROM agent_turns AS t WHERE i.turn_id=t.id AND i.state='started'"
                " AND (t.status IN ('done','error','expired','cancelled','superseded','denied','withdrawn')"
                " OR EXISTS (SELECT 1 FROM worker_tasks w WHERE w.turn_id=t.id"
                " AND w.state IN ('waiting','queued') AND w.continuation IS NOT NULL))", (self.now_ms(),),
            )
            for row in self.conn.execute(
                "SELECT i.turn_id, i.payload_json, (SELECT COUNT(*) FROM turn_tool_events e WHERE e.turn_id=i.turn_id) AS calls"
                " FROM agent_inbox i JOIN agent_turns t ON t.id=i.turn_id WHERE i.state='started' AND t.text=''"
            ).fetchall():
                language = json.loads(row['payload_json']).get('language') or 'en'
                self.conn.execute(
                    "UPDATE agent_turns SET prefix=?, text=? WHERE id=?",
                    (PREFIXES[fixed_language(language)].notice, phrase(language, 'worker_interrupted', steps=str(row['calls'])), row['turn_id']),
                )
            self.conn.execute("UPDATE agent_turns SET status='expired',failure=? WHERE id IN "
                              "(SELECT turn_id FROM agent_inbox WHERE state='started')", (CLOSED,))
            self.conn.execute("UPDATE agent_inbox SET state='terminal',outcome='lost',settled_at_ms=? WHERE state='started'", (self.now_ms(),))
            self.conn.execute("UPDATE agent_turns SET failure=? WHERE status='expired' AND failure IS NULL "
                              "AND id IN (SELECT turn_id FROM agent_inbox WHERE outcome='lost')", (CLOSED,))
            for row in steers:
                self._requeue(row['turn_id'], True, settled=row['state'] == 'terminal')

    def scopes(self):
        return [tuple(row) for row in self.conn.execute("SELECT DISTINCT member_id,conversation_id FROM agent_inbox WHERE state='queued'")]

    def cancel_scope(self, scope):
        rows = self.conn.execute(
            "SELECT * FROM agent_inbox WHERE member_id=? AND conversation_id=? AND state IN ('queued','steering') ORDER BY seq", scope,
        ).fetchall()
        for row in rows:
            self.settle(row['turn_id'], 'cancelled')
            self.history.resolve(row['turn_id'], prefix='', text='', detail=None, status='denied', cost_usd=0)
        return rows
