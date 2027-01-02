import errno
import json
import sqlite3
import logging
import os
import re
import tempfile
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path

from ..slime_ids import current_avatar
from .conversation_cleanup import migrate as _conversation_cleanup, migrate_summary_progress
from .later_migrations import LATER_MIGRATIONS
from .mishearing import may_become_rule
from .room_scope import migrate as _migrate_room_scope
from .textnorm import replacement_key

logger = logging.getLogger(__name__)


def rows_for_turns(conn, table, turn_ids, *, order="rowid"):
    ids = sorted({int(identifier) for identifier in turn_ids if identifier is not None})
    for start in range(0, len(ids), 500):
        chunk = ids[start:start + 500]
        yield from conn.execute(f"SELECT * FROM {table} WHERE turn_id IN ({','.join('?' for _ in chunk)}) ORDER BY {order}", chunk)

_MIGRATION_V1 = """
BEGIN;
CREATE TABLE history (id INTEGER PRIMARY KEY, created_at_ms INTEGER NOT NULL, kind TEXT NOT NULL,
  raw_text TEXT NOT NULL, text TEXT NOT NULL, cleaned INTEGER NOT NULL, fallback_reason TEXT,
  target_app TEXT, audio_seconds REAL NOT NULL, stt_ms INTEGER NOT NULL, llm_ms INTEGER NOT NULL,
  model TEXT, cost_usd REAL NOT NULL DEFAULT 0);
CREATE INDEX history_created ON history(created_at_ms);
CREATE TABLE dictionary (id INTEGER PRIMARY KEY, word TEXT NOT NULL UNIQUE,
  misheard TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT 'manual',
  created_at_ms INTEGER NOT NULL);
CREATE TABLE dismissed_suggestions (word TEXT PRIMARY KEY);
CREATE TABLE spend (id INTEGER PRIMARY KEY, created_at_ms INTEGER NOT NULL, purpose TEXT NOT NULL,
  model TEXT, cost_usd REAL NOT NULL, prompt_tokens INTEGER NOT NULL,
  completion_tokens INTEGER NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
PRAGMA user_version = 1;
COMMIT;
"""

_MIGRATION_V2 = """
BEGIN;
ALTER TABLE history ADD COLUMN stt TEXT;
PRAGMA user_version = 2;
COMMIT;
"""


def _adopt_learned_evidence(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS dictionary_evidence (word_key TEXT NOT NULL,"
        " form_key TEXT NOT NULL, form TEXT NOT NULL, count INTEGER NOT NULL, status TEXT NOT NULL,"
        " updated_at_ms INTEGER NOT NULL, PRIMARY KEY (word_key, form_key))"
    )
    entries = conn.execute(
        "SELECT id, word, misheard, created_at_ms FROM dictionary WHERE source = 'learned'"
    ).fetchall()
    for entry_id, word, misheard, created_at_ms in entries:
        try:
            forms = json.loads(misheard)
        except ValueError:
            continue
        if not isinstance(forms, list) or not all(isinstance(form, str) for form in forms):
            continue
        kept: list[str] = []
        for form in forms:
            is_rule = may_become_rule(word, form)
            if is_rule:
                kept.append(form)
            conn.execute(
                "INSERT OR IGNORE INTO dictionary_evidence"
                " (word_key, form_key, form, count, status, updated_at_ms)"
                " VALUES (?, ?, ?, 1, ?, ?)",
                (
                    replacement_key(word),
                    replacement_key(form),
                    form,
                    "rule" if is_rule else "pending",
                    created_at_ms,
                ),
            )
        if kept != forms:
            conn.execute(
                "UPDATE dictionary SET misheard = ? WHERE id = ?",
                (json.dumps(kept, ensure_ascii=False), entry_id),
            )


def _migrate_v3(conn: sqlite3.Connection) -> None:
    conn.execute("BEGIN")
    _adopt_learned_evidence(conn)
    conn.execute("PRAGMA user_version = 3")
    conn.execute("COMMIT")


def _migrate_v4(conn: sqlite3.Connection) -> None:
    conn.execute("BEGIN")
    exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dictionary_evidence'"
    ).fetchone()
    if not exists:
        _adopt_learned_evidence(conn)
    conn.execute("PRAGMA user_version = 4")
    conn.execute("COMMIT")


_MIGRATION_V5 = """
BEGIN;
CREATE TABLE agent_turns (id INTEGER PRIMARY KEY, created_at_ms INTEGER NOT NULL,
  session_id TEXT NOT NULL, question TEXT NOT NULL, route TEXT NOT NULL, prefix TEXT NOT NULL,
  text TEXT NOT NULL, detail TEXT, status TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0);
CREATE INDEX agent_turns_created ON agent_turns(created_at_ms);
PRAGMA user_version = 5;
COMMIT;
"""

_MIGRATION_V6 = """
BEGIN;
PRAGMA user_version = 6;
COMMIT;
"""

_MIGRATION_V7 = """
BEGIN;
DROP TABLE IF EXISTS calendars;
PRAGMA user_version = 7;
COMMIT;
"""

_MIGRATION_V8 = """
BEGIN;
CREATE TABLE tool_audit (id INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, server TEXT NOT NULL,
  tool TEXT NOT NULL, tier TEXT, approver TEXT NOT NULL, outcome TEXT NOT NULL);
CREATE INDEX tool_audit_at ON tool_audit(at_ms);
PRAGMA user_version = 8;
COMMIT;
"""

_MIGRATION_V9 = """
BEGIN;
ALTER TABLE tool_audit ADD COLUMN task_id INTEGER;
CREATE TABLE worker_tasks (id INTEGER PRIMARY KEY, created_at_ms INTEGER NOT NULL,
  started_at_ms INTEGER, finished_at_ms INTEGER, state TEXT NOT NULL, session_id TEXT NOT NULL,
  turn_id INTEGER, language TEXT NOT NULL, text TEXT NOT NULL, report_prefix TEXT,
  report_text TEXT, report_detail TEXT, reason TEXT, model_calls INTEGER NOT NULL DEFAULT 0,
  tool_calls INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0);
CREATE INDEX worker_tasks_created ON worker_tasks(created_at_ms);
CREATE TABLE worker_steps (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, n INTEGER NOT NULL,
  at_ms INTEGER NOT NULL, kind TEXT NOT NULL, tool TEXT, server TEXT, tier TEXT,
  outcome TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0);
CREATE INDEX worker_steps_task ON worker_steps(task_id, n);
PRAGMA user_version = 9;
COMMIT;
"""

_MIGRATION_V10 = """
BEGIN;
CREATE TABLE open_targets (name_key TEXT PRIMARY KEY, url TEXT NOT NULL,
  uses INTEGER NOT NULL DEFAULT 1, last_used_ms INTEGER NOT NULL);
CREATE INDEX open_targets_used ON open_targets(last_used_ms);
PRAGMA user_version = 10;
COMMIT;
"""

_MIGRATION_V11 = """
BEGIN;
ALTER TABLE agent_turns ADD COLUMN source TEXT NOT NULL DEFAULT 'voice';
ALTER TABLE agent_turns ADD COLUMN model TEXT;
ALTER TABLE worker_steps ADD COLUMN reason TEXT;
CREATE TABLE agent_steps (id INTEGER PRIMARY KEY, turn_id INTEGER NOT NULL, n INTEGER NOT NULL,
  at_ms INTEGER NOT NULL, kind TEXT NOT NULL, tool TEXT NOT NULL, server TEXT,
  outcome TEXT NOT NULL, ms INTEGER NOT NULL DEFAULT 0, reason TEXT);
CREATE INDEX agent_steps_turn ON agent_steps(turn_id, n);
PRAGMA user_version = 11;
COMMIT;
"""

_MIGRATION_V12 = """
BEGIN;
ALTER TABLE worker_tasks ADD COLUMN announced INTEGER NOT NULL DEFAULT 1;
ALTER TABLE worker_tasks ADD COLUMN rerun_of INTEGER;
PRAGMA user_version = 12;
COMMIT;
"""

def create_turn_search(conn: sqlite3.Connection) -> None:
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS agent_turns_fts USING fts5(pairs, chars,"
            " tokenize = 'unicode61 remove_diacritics 0')"
        )
    except sqlite3.OperationalError:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS agent_turns_fts (rowid INTEGER PRIMARY KEY,"
            " pairs TEXT NOT NULL, chars TEXT NOT NULL)"
        )


def _migrate_v13(conn: sqlite3.Connection) -> None:
    from ..memory.terms import index_terms

    conn.execute("BEGIN")
    conn.execute(
        "CREATE TABLE agent_summary (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL,"
        " through_turn_id INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL)"
    )
    conn.execute("CREATE TABLE memory_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL)")
    create_turn_search(conn)
    rows = conn.execute("SELECT id, question, text, detail FROM agent_turns").fetchall()
    for turn_id, question, text, detail in rows:
        terms = index_terms(question, text, detail)
        conn.execute(
            "INSERT INTO agent_turns_fts (rowid, pairs, chars) VALUES (?, ?, ?)",
            (turn_id, terms.pairs, terms.chars),
        )
    conn.execute("PRAGMA user_version = 13")
    conn.execute("COMMIT")


_MIGRATION_V14 = """
BEGIN;
ALTER TABLE agent_turns ADD COLUMN attachments TEXT;
ALTER TABLE agent_steps ADD COLUMN detail TEXT;
ALTER TABLE worker_steps ADD COLUMN detail TEXT;
PRAGMA user_version = 14;
COMMIT;
"""

_MEMBERS_TABLES = (
    "CREATE TABLE IF NOT EXISTS member_groups (id INTEGER PRIMARY KEY AUTOINCREMENT,"
    " name TEXT NOT NULL, position INTEGER NOT NULL, sources TEXT NOT NULL DEFAULT '[]')",
    "CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY AUTOINCREMENT,"
    " name TEXT NOT NULL UNIQUE COLLATE NOCASE, role TEXT NOT NULL DEFAULT '',"
    " instructions TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '', group_id INTEGER,"
    " model TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL, created_at_ms INTEGER NOT NULL,"
    " tools TEXT)",
    "CREATE TABLE IF NOT EXISTS routines (id INTEGER PRIMARY KEY AUTOINCREMENT,"
    " member_id INTEGER NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL,"
    " schedule TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_run_ms INTEGER,"
    " next_run_ms INTEGER, created_at_ms INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS routines_member ON routines(member_id)",
    "CREATE TABLE IF NOT EXISTS member_unread (member_id INTEGER PRIMARY KEY)",
)

_SAFETY_TABLES = (
    "CREATE TABLE IF NOT EXISTS safety_rules (id INTEGER PRIMARY KEY, action TEXT NOT NULL,"
    " verdict TEXT NOT NULL, position INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS safety_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS worker_questions (id TEXT PRIMARY KEY, task_id INTEGER NOT NULL,"
    " member_id INTEGER NOT NULL DEFAULT 0, prefix TEXT NOT NULL, text TEXT NOT NULL, tier TEXT,"
    " created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, remaining_s REAL NOT NULL,"
    " state TEXT NOT NULL DEFAULT 'waiting', answered_at_ms INTEGER)",
    "CREATE INDEX IF NOT EXISTS worker_questions_task ON worker_questions(task_id)",
)


def _has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    return any(row[1] == column for row in conn.execute(f"PRAGMA table_info({table})"))


def _has_table(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone()
    return row is not None


def _add_members(conn: sqlite3.Connection) -> None:
    for table, column, decl in (
        ("agent_turns", "member_id", "INTEGER NOT NULL DEFAULT 0"),
        ("agent_turns", "peer_id", "INTEGER"),
        ("worker_tasks", "member_id", "INTEGER NOT NULL DEFAULT 0"),
        ("worker_tasks", "routine_id", "INTEGER"),
    ):
        if not _has_column(conn, table, column):
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
    conn.execute("CREATE INDEX IF NOT EXISTS agent_turns_member ON agent_turns(member_id, id)")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS conversation_summaries (member_id INTEGER PRIMARY KEY,"
        " text TEXT NOT NULL, through_turn_id INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL)"
    )
    if _has_table(conn, "agent_summary"):
        conn.execute(
            "INSERT OR IGNORE INTO conversation_summaries"
            " (member_id, text, through_turn_id, updated_at_ms)"
            " SELECT 0, text, through_turn_id, updated_at_ms FROM agent_summary"
        )
        conn.execute("DROP TABLE agent_summary")
    for statement in _MEMBERS_TABLES:
        conn.execute(statement)


def _add_safety(conn: sqlite3.Connection) -> None:
    for statement in _SAFETY_TABLES:
        conn.execute(statement)


def _migrate_v15(conn: sqlite3.Connection) -> None:
    conn.execute("BEGIN")
    _add_members(conn)
    conn.execute("PRAGMA user_version = 15")
    conn.execute("COMMIT")


def _migrate_v16(conn: sqlite3.Connection) -> None:
    conn.execute("BEGIN")
    _add_members(conn)
    _add_safety(conn)
    conn.execute("PRAGMA user_version = 16")
    conn.execute("COMMIT")


def _migrate_v20(conn: sqlite3.Connection) -> None:
    from dataclasses import asdict
    from .stats_recovery import estimate_recovery

    conn.execute("BEGIN")
    conn.execute(
        "CREATE TABLE dictation_daily (day TEXT PRIMARY KEY NOT NULL,"
        " dictations INTEGER NOT NULL DEFAULT 0, words INTEGER NOT NULL DEFAULT 0,"
        " audio_seconds REAL NOT NULL DEFAULT 0, processing_ms INTEGER NOT NULL DEFAULT 0,"
        " estimated INTEGER NOT NULL DEFAULT 0, estimated_words INTEGER NOT NULL DEFAULT 0,"
        " estimated_dictations INTEGER NOT NULL DEFAULT 0)"
    )
    plan = estimate_recovery(conn)
    conn.executemany(
        "INSERT INTO dictation_daily (day, dictations, words, audio_seconds, processing_ms,"
        " estimated, estimated_words, estimated_dictations) VALUES"
        " (:day, :dictations, :words, :audio_seconds, :processing_ms,"
        " :estimated, :estimated_words, :estimated_dictations)",
        [asdict(day) for day in plan.days.values()],
    )
    conn.execute("PRAGMA user_version = 20")
    conn.commit()


_MIGRATIONS: dict[int, str | Callable[[sqlite3.Connection], None]] = {
    1: _MIGRATION_V1,
    2: _MIGRATION_V2,
    3: _migrate_v3,
    4: _migrate_v4,
    5: _MIGRATION_V5,
    6: _MIGRATION_V6,
    7: _MIGRATION_V7,
    8: _MIGRATION_V8,
    9: _MIGRATION_V9,
    10: _MIGRATION_V10,
    11: _MIGRATION_V11,
    12: _MIGRATION_V12,
    13: _migrate_v13,
    14: _MIGRATION_V14,
    15: _migrate_v15,
    16: _migrate_v16,
    17: """
BEGIN;
CREATE TABLE agent_messages (
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('progress', 'reply', 'event')),
    text TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY (turn_id, seq)
);
PRAGMA user_version = 17;
COMMIT;
""",
    18: """
BEGIN;
ALTER TABLE agent_messages RENAME TO agent_messages_v17;
CREATE TABLE agent_messages (
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('progress', 'reply', 'event', 'thinking', 'media')),
    text TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY (turn_id, seq)
);
INSERT INTO agent_messages SELECT * FROM agent_messages_v17;
DROP TABLE agent_messages_v17;
PRAGMA user_version = 18;
COMMIT;
""",
    19: """
BEGIN;
ALTER TABLE members ADD COLUMN personality TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 19;
COMMIT;
""",
    20: _migrate_v20,
    21: """
BEGIN;
ALTER TABLE agent_turns ADD COLUMN quote TEXT;
PRAGMA user_version = 21;
COMMIT;
""",
    22: """
BEGIN;
ALTER TABLE members ADD COLUMN blurb TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN reply_style TEXT NOT NULL DEFAULT 'full' CHECK (reply_style IN ('full', 'conversational'));
ALTER TABLE members ADD COLUMN voice TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN read_aloud INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN notify INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN ask_before_members INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
CREATE TABLE member_skills (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL, source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(member_id, name));
CREATE INDEX member_skills_member ON member_skills(member_id);
CREATE TABLE member_commands (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id INTEGER NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL, template TEXT NOT NULL,
  UNIQUE(member_id, name));
CREATE INDEX member_commands_member ON member_commands(member_id);
PRAGMA user_version = 22;
COMMIT;
""",
}
_MIGRATIONS[23] = """
BEGIN;
CREATE TABLE routine_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    started INTEGER NOT NULL,
    scheduled INTEGER,
    finished INTEGER,
    status TEXT NOT NULL,
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    summary TEXT NOT NULL DEFAULT '',
    cost REAL NOT NULL DEFAULT 0
);
CREATE INDEX routine_runs_routine ON routine_runs(routine_id, id);
CREATE TABLE rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    group_id INTEGER REFERENCES member_groups(id) ON DELETE SET NULL,
    created INTEGER NOT NULL,
    is_team INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX rooms_team ON rooms(is_team) WHERE is_team = 1;
CREATE TABLE room_members (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    PRIMARY KEY(room_id, member_id)
);
CREATE TABLE room_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    member_id INTEGER,
    text TEXT NOT NULL,
    created INTEGER NOT NULL,
    request_id TEXT,
    attachments TEXT,
    reply_to INTEGER REFERENCES room_messages(id) ON DELETE CASCADE,
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    UNIQUE(room_id, request_id),
    UNIQUE(reply_to, member_id)
);
CREATE INDEX room_messages_room ON room_messages(room_id, id);
PRAGMA user_version = 23;
COMMIT;
"""
_MIGRATIONS[24] = """
BEGIN;
CREATE TABLE conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX conversations_member ON conversations(member_id, updated_at_ms DESC);
CREATE UNIQUE INDEX conversations_default ON conversations(member_id) WHERE is_default = 1;
INSERT INTO conversations (member_id, title, created_at_ms, updated_at_ms, is_default)
SELECT m.id,
       COALESCE((SELECT substr(trim(replace(replace(replace(question, char(10), ' '), char(13), ' '), char(9), ' ')), 1, 80) FROM agent_turns WHERE member_id = m.id ORDER BY id LIMIT 1), ''),
       COALESCE((SELECT MIN(created_at_ms) FROM agent_turns WHERE member_id = m.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000),
       COALESCE((SELECT MAX(created_at_ms) FROM agent_turns WHERE member_id = m.id), CAST(strftime('%s', 'now') AS INTEGER) * 1000), 1
FROM (SELECT 0 AS id UNION SELECT id FROM members UNION SELECT member_id FROM agent_turns) m;
ALTER TABLE agent_turns ADD COLUMN conversation_id INTEGER REFERENCES conversations(id);
UPDATE agent_turns SET conversation_id = (SELECT id FROM conversations WHERE member_id = agent_turns.member_id AND is_default = 1);
CREATE INDEX agent_turns_conversation ON agent_turns(conversation_id, id);
CREATE TABLE conversation_context_summaries (
    conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    through_turn_id INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TABLE agent_conversation_cli_sessions (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    brain TEXT NOT NULL,
    session_id TEXT NOT NULL,
    PRIMARY KEY(conversation_id, brain)
);
CREATE TRIGGER delete_member_conversations AFTER DELETE ON members
BEGIN
    DELETE FROM conversation_context_summaries WHERE conversation_id IN (SELECT id FROM conversations WHERE member_id = OLD.id);
    DELETE FROM agent_conversation_cli_sessions WHERE conversation_id IN (SELECT id FROM conversations WHERE member_id = OLD.id);
    DELETE FROM conversations WHERE member_id = OLD.id;
END;
CREATE TABLE subscription_quotas (
    provider TEXT PRIMARY KEY NOT NULL,
    reset_at_ms INTEGER,
    updated_at_ms INTEGER NOT NULL
);
PRAGMA user_version = 24;
COMMIT;
"""
_MIGRATIONS[25] = """
BEGIN;
CREATE TABLE run_metrics (kind TEXT NOT NULL CHECK(kind IN ('turn','task')), run_id INTEGER NOT NULL,
  started_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, tokens INTEGER NOT NULL DEFAULT 0,
  ai_steps INTEGER NOT NULL DEFAULT 0, model_spans TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(kind,run_id));
CREATE TRIGGER clear_turn_metrics AFTER DELETE ON agent_turns BEGIN
  DELETE FROM run_metrics WHERE kind='turn' AND run_id=OLD.id;
END;
CREATE TRIGGER clear_task_metrics AFTER DELETE ON worker_tasks BEGIN
  DELETE FROM run_metrics WHERE kind='task' AND run_id=OLD.id;
END;
PRAGMA user_version = 25;
COMMIT;
"""
_MIGRATIONS[26] = """
BEGIN;
CREATE TABLE subscription_allowances (
    provider TEXT NOT NULL,
    period TEXT NOT NULL,
    remaining_percent REAL,
    resets_at INTEGER,
    status TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY(provider, period)
);
PRAGMA user_version = 26;
COMMIT;
"""
_MIGRATIONS[27] = """
BEGIN;
ALTER TABLE room_messages ADD COLUMN reply_to_member INTEGER;
ALTER TABLE room_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message' CHECK(kind IN ('message','wrapup'));
ALTER TABLE room_messages ADD COLUMN origin_message_id INTEGER REFERENCES room_messages(id) ON DELETE CASCADE;
ALTER TABLE room_messages ADD COLUMN exchange_settled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN default_responder TEXT NOT NULL DEFAULT 'auto';
CREATE TABLE room_exchanges (
    origin_message_id INTEGER PRIMARY KEY REFERENCES room_messages(id) ON DELETE CASCADE,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('queued','running','done','stopped')),
    language TEXT NOT NULL,
    pending TEXT,
    active_turn INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    turns_taken INTEGER NOT NULL DEFAULT 0,
    spoken TEXT NOT NULL DEFAULT '[]',
    hops INTEGER NOT NULL DEFAULT 0,
    chime_ins INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    stop_requested INTEGER NOT NULL DEFAULT 0,
    wrapup_sent INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX room_exchanges_room ON room_exchanges(room_id, origin_message_id);
PRAGMA user_version = 27;
COMMIT;
"""
_MIGRATIONS[28] = """
BEGIN;
ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard'
    CHECK(kind IN ('standard', 'quick'));
CREATE UNIQUE INDEX one_quick_conversation ON conversations(kind) WHERE kind = 'quick';
CREATE TRIGGER quick_owner_insert BEFORE INSERT ON conversations
WHEN NEW.kind = 'quick' AND (NEW.member_id != 0 OR NEW.is_default != 0)
BEGIN SELECT RAISE(ABORT, 'quick conversations belong to Raphael'); END;
CREATE TRIGGER quick_owner_update BEFORE UPDATE ON conversations
WHEN NEW.kind = 'quick' AND (NEW.member_id != 0 OR NEW.is_default != 0)
BEGIN SELECT RAISE(ABORT, 'quick conversations belong to Raphael'); END;
PRAGMA user_version = 28;
COMMIT;
"""
_MIGRATIONS[29] = _migrate_room_scope
_MIGRATIONS[30] = """
BEGIN;
ALTER TABLE rooms ADD COLUMN roles TEXT NOT NULL DEFAULT '{}';
ALTER TABLE room_exchanges ADD COLUMN routing TEXT NOT NULL DEFAULT '{}';
CREATE TABLE room_reply_intents (
    id INTEGER PRIMARY KEY,
    origin_message_id INTEGER NOT NULL REFERENCES room_exchanges(origin_message_id) ON DELETE CASCADE,
    source_message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL,
    recipient_name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','done','blocked')),
    reason TEXT NOT NULL DEFAULT '',
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    UNIQUE(origin_message_id, source_message_id, recipient_id)
);
INSERT OR IGNORE INTO room_reply_intents
    (origin_message_id, source_message_id, recipient_id, recipient_name, state, turn_id)
SELECT e.origin_message_id, m.reply_to, m.member_id, COALESCE(p.name, 'Raphael'), 'running', m.turn_id
FROM room_exchanges e JOIN room_messages m ON m.turn_id=e.active_turn
LEFT JOIN members p ON p.id=m.member_id
WHERE e.state IN ('queued','running') AND m.reply_to IS NOT NULL AND m.kind='message';
INSERT OR IGNORE INTO room_reply_intents
    (origin_message_id, source_message_id, recipient_id, recipient_name)
SELECT e.origin_message_id, COALESCE(json_extract(q.value,'$.reply_to'),e.origin_message_id),
       json_extract(q.value,'$.member'), COALESCE(p.name,'Raphael')
FROM room_exchanges e, json_each(CASE WHEN json_valid(e.pending) THEN e.pending ELSE '[]' END) q
LEFT JOIN members p ON p.id=json_extract(q.value,'$.member')
WHERE e.state IN ('queued','running') AND json_type(q.value,'$.member')='integer'
  AND EXISTS(SELECT 1 FROM room_messages s WHERE s.id=COALESCE(json_extract(q.value,'$.reply_to'),e.origin_message_id)
             AND s.room_id=e.room_id AND s.member_id IS NOT json_extract(q.value,'$.member'));
PRAGMA user_version = 30;
COMMIT;
"""
_MIGRATIONS[31] = """
BEGIN;
ALTER TABLE worker_tasks ADD COLUMN parent_task_id INTEGER;
ALTER TABLE worker_tasks ADD COLUMN root_task_id INTEGER;
ALTER TABLE worker_tasks ADD COLUMN stage_id TEXT;
ALTER TABLE worker_tasks ADD COLUMN from_member_id INTEGER;
ALTER TABLE worker_tasks ADD COLUMN source_turn_id INTEGER;
ALTER TABLE worker_tasks ADD COLUMN model_ref TEXT;
ALTER TABLE worker_tasks ADD COLUMN mode TEXT;
ALTER TABLE worker_tasks ADD COLUMN done_when TEXT NOT NULL DEFAULT '';
ALTER TABLE worker_tasks ADD COLUMN idempotency_key TEXT;
ALTER TABLE worker_tasks ADD COLUMN ready_at_ms INTEGER;
ALTER TABLE worker_tasks ADD COLUMN dispatch_policy TEXT NOT NULL DEFAULT 'immediate';
ALTER TABLE worker_tasks ADD COLUMN schedule_provenance TEXT NOT NULL DEFAULT '{}';
ALTER TABLE worker_tasks ADD COLUMN continuation TEXT;
CREATE UNIQUE INDEX worker_handoff_key ON worker_tasks(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX worker_task_parent ON worker_tasks(parent_task_id, state);
CREATE TABLE task_executions (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES worker_tasks(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL, state TEXT NOT NULL, effective_model TEXT,
    started_at_ms INTEGER NOT NULL, ended_at_ms INTEGER, outcome TEXT,
    UNIQUE(task_id, attempt)
);
CREATE UNIQUE INDEX task_one_execution ON task_executions(task_id) WHERE state='running';
CREATE TABLE task_outbox (
    event_id TEXT PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES worker_tasks(id) ON DELETE CASCADE,
    type TEXT NOT NULL, destination_turn_id INTEGER NOT NULL, room_id INTEGER, thread_id INTEGER,
    created_at_ms INTEGER NOT NULL, delivered_at_ms INTEGER, disposition TEXT
);
CREATE TABLE task_inbox (
    event_id TEXT PRIMARY KEY REFERENCES task_outbox(event_id) ON DELETE CASCADE,
    parent_task_id INTEGER REFERENCES worker_tasks(id) ON DELETE CASCADE,
    consumed_at_ms INTEGER
);
CREATE TABLE task_evidence (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES worker_tasks(id) ON DELETE CASCADE,
    tool_call_id TEXT NOT NULL, kind TEXT NOT NULL, uri TEXT NOT NULL, digest TEXT NOT NULL,
    mime TEXT NOT NULL, scope TEXT NOT NULL, verified_at_ms INTEGER NOT NULL, verdict TEXT NOT NULL,
    UNIQUE(task_id, tool_call_id, uri)
);
PRAGMA user_version = 31;
COMMIT;
"""
_MIGRATIONS[32] = """
BEGIN;
ALTER TABLE worker_tasks ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_evidence ADD COLUMN workspace TEXT;
CREATE TABLE task_stage_owners (
    scope_key TEXT NOT NULL, stage_id TEXT NOT NULL, owner_task_id INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued', reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(scope_key, stage_id)
);
PRAGMA user_version = 32;
COMMIT;
"""
_MIGRATIONS[33] = """
BEGIN;
CREATE TABLE room_messages_v33 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    member_id INTEGER, text TEXT NOT NULL, created INTEGER NOT NULL,
    request_id TEXT, attachments TEXT, reply_to INTEGER,
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    reply_to_member INTEGER,
    kind TEXT NOT NULL DEFAULT 'message' CHECK(kind IN ('message','wrapup')),
    origin_message_id INTEGER, exchange_settled INTEGER NOT NULL DEFAULT 0,
    thread_id INTEGER REFERENCES room_threads(id),
    UNIQUE(room_id,request_id)
);
INSERT INTO room_messages_v33 SELECT * FROM room_messages;
UPDATE sqlite_sequence SET seq=MAX(seq,(SELECT seq FROM sqlite_sequence WHERE name='room_messages'))
WHERE name='room_messages_v33' AND EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='room_messages');
DROP TABLE room_messages;
ALTER TABLE room_messages_v33 RENAME TO room_messages;
CREATE INDEX room_messages_room ON room_messages(room_id,id);
CREATE TRIGGER room_message_thread AFTER INSERT ON room_messages WHEN NEW.thread_id IS NULL BEGIN
    UPDATE room_messages SET thread_id=(SELECT id FROM room_threads WHERE room_id=NEW.room_id ORDER BY id LIMIT 1) WHERE id=NEW.id;
END;
CREATE TRIGGER room_message_scope_insert BEFORE INSERT ON room_messages
WHEN NEW.thread_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM room_threads WHERE id=NEW.thread_id AND room_id=NEW.room_id)
BEGIN SELECT RAISE(ABORT,'cross-scope room thread'); END;
CREATE TRIGGER room_reply_insert BEFORE INSERT ON room_messages WHEN NEW.reply_to IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM room_messages s WHERE s.id=NEW.reply_to AND s.room_id=NEW.room_id
    AND (NEW.thread_id IS NULL OR s.thread_id=NEW.thread_id) AND s.member_id IS NOT NEW.member_id)
BEGIN SELECT RAISE(ABORT,'invalid room reply'); END;
CREATE TRIGGER room_message_scope_update BEFORE UPDATE OF room_id, thread_id, reply_to, member_id ON room_messages
WHEN NOT EXISTS(SELECT 1 FROM room_threads WHERE id=NEW.thread_id AND room_id=NEW.room_id)
OR (NEW.reply_to IS NOT NULL AND NOT EXISTS(SELECT 1 FROM room_messages s WHERE s.id=NEW.reply_to
    AND s.room_id=NEW.room_id AND s.thread_id=NEW.thread_id AND s.member_id IS NOT NEW.member_id))
BEGIN SELECT RAISE(ABORT,'invalid room message scope or reply'); END;
PRAGMA user_version = 33;
COMMIT;
"""
_MIGRATIONS[34] = """
BEGIN;
ALTER TABLE rooms ADD COLUMN meeting_pending INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 34;
COMMIT;
"""
_MIGRATIONS[35] = """
BEGIN;
ALTER TABLE room_exchanges ADD COLUMN meeting INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 35;
COMMIT;
"""
_MIGRATIONS[36] = """
BEGIN;
CREATE TABLE connect_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    app TEXT NOT NULL,
    language TEXT NOT NULL,
    reconnect INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK(state IN ('pending','authorizing','connected','failed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    tool_count INTEGER,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, app)
);
PRAGMA user_version = 36;
COMMIT;
"""
_MIGRATIONS[37] = """
BEGIN;
CREATE TABLE secret_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    server_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('env','header')),
    secret TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','failed','saved','resuming','resumed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, server_id, kind, secret)
);
CREATE TABLE handback_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    run_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    app TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('control','returning','done','stopped','expired','failed')),
    error TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    returned_at_ms INTEGER,
    UNIQUE(turn_id, seq)
);
CREATE TRIGGER clear_secret_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM secret_cards WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_handback_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM handback_cards WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 37;
COMMIT;
"""
_MIGRATIONS[38] = """
BEGIN;
ALTER TABLE safety_rules ADD COLUMN scope TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN draft_first INTEGER NOT NULL DEFAULT 1;
CREATE TABLE permission_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    source TEXT NOT NULL CHECK(source IN ('ask','run')),
    kind TEXT NOT NULL CHECK(kind IN ('tool','app','step')),
    service TEXT NOT NULL DEFAULT '',
    tool TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    digest TEXT NOT NULL,
    always INTEGER NOT NULL DEFAULT 0,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','allowed','always','denied','expired','cancelled')),
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
);
CREATE INDEX permission_cards_by_turn ON permission_cards(turn_id);
CREATE TABLE email_drafts (
    id TEXT PRIMARY KEY,
    author_id INTEGER NOT NULL,
    holder_id INTEGER NOT NULL,
    conversation_id INTEGER,
    turn_id INTEGER NOT NULL,
    origin_turn_id INTEGER NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','sending','sent','failed','discarded')),
    version INTEGER NOT NULL,
    digest TEXT NOT NULL,
    send_via TEXT NOT NULL DEFAULT '',
    to_addr TEXT NOT NULL DEFAULT '',
    cc_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    offer_to INTEGER,
    offer_state TEXT NOT NULL DEFAULT '' CHECK(offer_state IN ('','pending','declined')),
    error TEXT NOT NULL DEFAULT '',
    sent_digest TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    sent_at_ms INTEGER
);
CREATE INDEX email_drafts_by_turn ON email_drafts(turn_id);
CREATE INDEX email_drafts_by_origin ON email_drafts(origin_turn_id);
CREATE TABLE email_draft_versions (
    draft_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    digest TEXT NOT NULL,
    send_via TEXT NOT NULL DEFAULT '',
    to_addr TEXT NOT NULL DEFAULT '',
    cc_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    by_owner INTEGER NOT NULL DEFAULT 0,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY(draft_id, version)
);
CREATE TRIGGER clear_permission_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM permission_cards WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_email_drafts AFTER DELETE ON agent_turns BEGIN
  DELETE FROM email_draft_versions WHERE draft_id IN
    (SELECT id FROM email_drafts WHERE turn_id=OLD.id OR origin_turn_id=OLD.id);
  DELETE FROM email_drafts WHERE turn_id=OLD.id OR origin_turn_id=OLD.id;
END;
PRAGMA user_version = 38;
COMMIT;
"""
_MIGRATIONS[39] = """
BEGIN;
ALTER TABLE members ADD COLUMN primary_contact INTEGER NOT NULL DEFAULT 0 CHECK (primary_contact IN (0, 1));
CREATE UNIQUE INDEX one_primary_contact ON members(primary_contact) WHERE primary_contact = 1;
PRAGMA user_version = 39;
COMMIT;
"""

_MIGRATIONS[40] = _conversation_cleanup
_MIGRATIONS[41] = """
BEGIN;
DROP TRIGGER room_chief_required;
CREATE TRIGGER room_chief_required BEFORE DELETE ON room_members
WHEN OLD.member_id=COALESCE((SELECT id FROM members WHERE primary_contact=1),0)
AND EXISTS(SELECT 1 FROM rooms WHERE id=OLD.room_id AND is_team=0)
BEGIN SELECT RAISE(ABORT,'The chief cannot leave a room'); END;
PRAGMA user_version = 41;
COMMIT;
"""
_MIGRATIONS[42] = """
BEGIN;
ALTER TABLE connect_cards ADD COLUMN app_name TEXT NOT NULL DEFAULT '';
ALTER TABLE connect_cards ADD COLUMN provider TEXT NOT NULL DEFAULT 'google';
PRAGMA user_version = 42;
COMMIT;
"""
_MIGRATIONS[43] = """
BEGIN;
ALTER TABLE connect_cards ADD COLUMN app_logo TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 43;
COMMIT;
"""
_MIGRATIONS[44] = """
BEGIN;
ALTER TABLE rooms ADD COLUMN read_message_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 44;
COMMIT;
"""
_MIGRATIONS[45] = """
BEGIN;
CREATE TABLE computer_grants (
    member_id INTEGER PRIMARY KEY,
    granted INTEGER NOT NULL CHECK(granted IN (0, 1)),
    updated_at_ms INTEGER NOT NULL
);
CREATE TRIGGER clear_computer_grant AFTER DELETE ON members BEGIN
  DELETE FROM computer_grants WHERE member_id=OLD.id;
END;
PRAGMA user_version = 45;
COMMIT;
"""
_MIGRATIONS[46] = """
BEGIN;
CREATE TABLE pages (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    fallback TEXT NOT NULL,
    height INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('html', 'mcp')),
    server TEXT,
    tool TEXT,
    tool_input TEXT NOT NULL,
    tool_result TEXT NOT NULL,
    network TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX pages_by_turn ON pages(turn_id);
CREATE TABLE page_revisions (
    page_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    PRIMARY KEY(page_id, rev)
);
CREATE TRIGGER clear_page_revisions AFTER DELETE ON pages BEGIN
  DELETE FROM page_revisions WHERE page_id=OLD.id;
END;
CREATE TRIGGER clear_turn_pages AFTER DELETE ON agent_turns BEGIN
  DELETE FROM pages WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_conversation_pages AFTER DELETE ON conversations BEGIN
  DELETE FROM pages WHERE conversation_id=OLD.id;
END;
CREATE TRIGGER clear_member_pages AFTER DELETE ON members BEGIN
  DELETE FROM pages WHERE member_id=OLD.id;
END;
PRAGMA user_version = 46;
COMMIT;
"""
_MIGRATIONS[47] = """
BEGIN;
UPDATE members SET model = '';
PRAGMA user_version = 47;
COMMIT;
"""
_MIGRATIONS[48] = """
BEGIN;
CREATE TABLE calendar_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  start_ms INTEGER,
  end_ms INTEGER,
  start_date TEXT,
  end_date TEXT,
  notes TEXT NOT NULL DEFAULT '',
  added_by INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX calendar_events_timed ON calendar_events(start_ms);
CREATE INDEX calendar_events_all_day ON calendar_events(start_date);
PRAGMA user_version = 48;
COMMIT;
"""

_MIGRATIONS[49] = """
BEGIN;
CREATE TABLE owner_questions (
    id TEXT PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES worker_tasks(id) ON DELETE CASCADE,
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    card_id TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL,
    result TEXT,
    created_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX owner_question_wait ON owner_questions(task_id) WHERE result IS NULL;
CREATE INDEX owner_question_turn ON owner_questions(turn_id);
CREATE TRIGGER clear_turn_owner_questions AFTER DELETE ON agent_turns BEGIN
  DELETE FROM owner_questions WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_task_owner_questions AFTER DELETE ON worker_tasks BEGIN
  DELETE FROM owner_questions WHERE task_id=OLD.id;
END;
PRAGMA user_version = 49;
COMMIT;
"""

_MIGRATIONS[50] = """
BEGIN;
ALTER TABLE routines ADD COLUMN when_json TEXT;
ALTER TABLE routines ADD COLUMN app_name TEXT NOT NULL DEFAULT '';
ALTER TABLE routines ADD COLUMN last_checked_ms INTEGER;
ALTER TABLE routines ADD COLUMN last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE routines ADD COLUMN poll_initialized INTEGER NOT NULL DEFAULT 0;
ALTER TABLE routines ADD COLUMN poll_failures INTEGER NOT NULL DEFAULT 0;
CREATE TABLE routine_receipts (
  routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  item TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  PRIMARY KEY(routine_id,item_id)
);
CREATE TRIGGER clear_routine_receipts AFTER DELETE ON routines BEGIN
  DELETE FROM routine_receipts WHERE routine_id=OLD.id;
END;
PRAGMA user_version = 50;
COMMIT;
"""

_MIGRATIONS[51] = """
BEGIN;
UPDATE members SET model = COALESCE((SELECT json_extract(value, '$') FROM settings WHERE key = 'agent_model'), '')
WHERE model = '';
PRAGMA user_version = 51;
COMMIT;
"""

_MIGRATIONS[52] = """
BEGIN;
DROP TRIGGER clear_secret_cards;
ALTER TABLE secret_cards RENAME TO secret_cards_previous;
CREATE TABLE secret_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    server_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('env','header','login')),
    secret TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','failed','saved','resuming','resumed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, server_id, kind, secret)
);
INSERT INTO secret_cards SELECT * FROM secret_cards_previous;
DROP TABLE secret_cards_previous;
CREATE TRIGGER clear_secret_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM secret_cards WHERE turn_id=OLD.id;
END;
CREATE TABLE computer_logins (
    member_id INTEGER NOT NULL,
    origin TEXT NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    PRIMARY KEY(member_id, origin)
);
PRAGMA user_version = 52;
COMMIT;
"""

_MIGRATIONS[53] = """
BEGIN;
CREATE TABLE connection_proposals (
  id TEXT PRIMARY KEY,
  turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL,
  conversation_id INTEGER,
  language TEXT NOT NULL,
  server_id TEXT NOT NULL,
  fields TEXT NOT NULL,
  external INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  tested_digest TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  done TEXT NOT NULL DEFAULT '[]'
);
CREATE TRIGGER clear_connection_proposals AFTER DELETE ON agent_turns BEGIN
  DELETE FROM connection_proposals WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 53;
COMMIT;
"""

def _merge_daily_windows(conn):
    import json
    import re
    from ..clock import wall_clock_ms
    from ..members.schedule import next_run, parse_schedule, ScheduleError

    groups = {}
    cursor = conn.execute("SELECT * FROM routines ORDER BY id")
    cursor.row_factory = sqlite3.Row
    for row in cursor.fetchall():
        try:
            schedule = parse_schedule(json.loads(row["schedule"]))
        except (ValueError, TypeError, ScheduleError):
            continue
        if schedule.kind != "daily" or schedule.start_date or schedule.until or schedule.max_runs or row["when_json"]:
            continue
        key = (row["member_id"], row["prompt"], row["app_name"], row["enabled"])
        groups.setdefault(key, []).append((row, schedule.time))
    with conn:
        for rows in groups.values():
            times = sorted(int(time[:2]) * 60 + int(time[3:]) for _, time in rows)
            if len(times) < 2:
                continue
            step = times[1] - times[0]
            if step <= 0 or step % 60 or any(b - a != step for a, b in zip(times, times[1:])):
                continue
            kept = rows[0][0]
            schedule = parse_schedule({"kind": "every", "hours": step // 60,
                                       "from": f"{times[0] // 60:02}:{times[0] % 60:02}",
                                       "to": f"{times[-1] // 60:02}:{times[-1] % 60:02}"})
            last = max((row["last_run_ms"] for row, _ in rows if row["last_run_ms"] is not None), default=None)
            title = re.sub(r"\s*[（(]\d{1,2}:\d{2}[）)]\s*$", "", kept["title"])
            conn.execute("UPDATE routines SET schedule=?,title=?,last_run_ms=?,next_run_ms=? WHERE id=?",
                         (json.dumps(schedule.to_json()), title, last, next_run(schedule, wall_clock_ms()) if kept["enabled"] else None, kept["id"]))
            for row, _ in rows[1:]:
                rid = row["id"]
                conn.execute("UPDATE routine_runs SET routine_id=? WHERE routine_id=?", (kept["id"], rid))
                conn.execute(
                    "INSERT INTO routine_receipts(routine_id,item_id,item,state) SELECT ?,item_id,item,state FROM routine_receipts WHERE routine_id=?"
                    " ON CONFLICT(routine_id,item_id) DO UPDATE SET item=excluded.item,state=excluded.state"
                    " WHERE (CASE excluded.state WHEN 'fired' THEN 2 WHEN 'pending' THEN 1 ELSE 0 END)"
                    " > (CASE routine_receipts.state WHEN 'fired' THEN 2 WHEN 'pending' THEN 1 ELSE 0 END)", (kept["id"], rid))
                conn.execute("DELETE FROM routine_receipts WHERE routine_id=?", (rid,))
                conn.execute("DELETE FROM routines WHERE id=?", (rid,))
        conn.execute("PRAGMA user_version = 54")


_MIGRATIONS[54] = _merge_daily_windows

_MIGRATIONS[55] = """
BEGIN;
ALTER TABLE routine_runs ADD COLUMN trigger_json TEXT NOT NULL DEFAULT '{}';
PRAGMA user_version = 55;
COMMIT;
"""

_MIGRATIONS[56] = """
BEGIN;
ALTER TABLE permission_cards ADD COLUMN message TEXT NOT NULL DEFAULT '{}';
PRAGMA user_version = 56;
COMMIT;
"""

_MIGRATIONS[57] = """
BEGIN;
ALTER TABLE member_unread ADD COLUMN unread_from INTEGER;
PRAGMA user_version = 57;
COMMIT;
"""

_MIGRATIONS[58] = """
BEGIN;
CREATE TABLE agent_inbox (
    turn_id INTEGER PRIMARY KEY REFERENCES agent_turns(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','steering','started','terminal')),
    outcome TEXT,
    payload_json TEXT NOT NULL,
    boot_id TEXT,
    created_at_ms INTEGER NOT NULL,
    claimed_at_ms INTEGER,
    settled_at_ms INTEGER
);
CREATE UNIQUE INDEX agent_inbox_request ON agent_inbox(member_id, conversation_id, request_id) WHERE state!='terminal';
CREATE INDEX agent_inbox_scope ON agent_inbox(member_id, conversation_id, state, seq);
CREATE UNIQUE INDEX agent_inbox_started ON agent_inbox(member_id, conversation_id) WHERE state='started';
CREATE TRIGGER agent_inbox_delete AFTER DELETE ON agent_turns BEGIN
    DELETE FROM agent_inbox WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 58;
COMMIT;
"""

_MIGRATIONS[59] = """
BEGIN;
ALTER TABLE worker_tasks ADD COLUMN requires_artifact INTEGER NOT NULL DEFAULT 0 CHECK (requires_artifact IN (0,1));
PRAGMA user_version = 59;
COMMIT;
"""

_ROOM_MEETING_SCHEMA = """
BEGIN;
CREATE TABLE room_messages_meeting (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    member_id INTEGER, text TEXT NOT NULL, created INTEGER NOT NULL,
    request_id TEXT, attachments TEXT, reply_to INTEGER,
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE SET NULL,
    reply_to_member INTEGER,
    kind TEXT NOT NULL DEFAULT 'message' CHECK(kind IN ('message','wrapup','report','decision')),
    origin_message_id INTEGER, exchange_settled INTEGER NOT NULL DEFAULT 0,
    thread_id INTEGER REFERENCES room_threads(id),
    UNIQUE(room_id,request_id)
);
INSERT INTO room_messages_meeting SELECT * FROM room_messages;
UPDATE sqlite_sequence SET seq=MAX(seq,(SELECT seq FROM sqlite_sequence WHERE name='room_messages'))
WHERE name='room_messages_meeting' AND EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='room_messages');
DROP TABLE room_messages;
ALTER TABLE room_messages_meeting RENAME TO room_messages;
CREATE INDEX room_messages_room ON room_messages(room_id,id);
CREATE TRIGGER room_message_thread AFTER INSERT ON room_messages WHEN NEW.thread_id IS NULL BEGIN
    UPDATE room_messages SET thread_id=(SELECT id FROM room_threads WHERE room_id=NEW.room_id ORDER BY id LIMIT 1) WHERE id=NEW.id;
END;
CREATE TRIGGER room_message_scope_insert BEFORE INSERT ON room_messages
WHEN NEW.thread_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM room_threads WHERE id=NEW.thread_id AND room_id=NEW.room_id)
BEGIN SELECT RAISE(ABORT,'cross-scope room thread'); END;
CREATE TRIGGER room_reply_insert BEFORE INSERT ON room_messages WHEN NEW.reply_to IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM room_messages s WHERE s.id=NEW.reply_to AND s.room_id=NEW.room_id
    AND (NEW.thread_id IS NULL OR s.thread_id=NEW.thread_id) AND s.member_id IS NOT NEW.member_id)
BEGIN SELECT RAISE(ABORT,'invalid room reply'); END;
CREATE TRIGGER room_message_scope_update BEFORE UPDATE OF room_id, thread_id, reply_to, member_id ON room_messages
WHEN NOT EXISTS(SELECT 1 FROM room_threads WHERE id=NEW.thread_id AND room_id=NEW.room_id)
OR (NEW.reply_to IS NOT NULL AND NOT EXISTS(SELECT 1 FROM room_messages s WHERE s.id=NEW.reply_to
    AND s.room_id=NEW.room_id AND s.thread_id=NEW.thread_id AND s.member_id IS NOT NEW.member_id))
BEGIN SELECT RAISE(ABORT,'invalid room message scope or reply'); END;
ALTER TABLE worker_tasks ADD COLUMN report_room_id INTEGER;
ALTER TABLE worker_tasks ADD COLUMN report_thread_id INTEGER;
ALTER TABLE room_messages ADD COLUMN seen_through INTEGER;
ALTER TABLE room_messages ADD COLUMN report_task_id INTEGER;
ALTER TABLE room_reply_intents ADD COLUMN restart_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE room_exchange_turns (
    origin_message_id INTEGER NOT NULL REFERENCES room_exchanges(origin_message_id) ON DELETE CASCADE,
    turn_id INTEGER PRIMARY KEY REFERENCES agent_turns(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    seen_through INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'running'
);
INSERT INTO room_exchange_turns(origin_message_id,turn_id,member_id,round,seen_through)
SELECT e.origin_message_id,e.active_turn,t.member_id,e.chime_ins,e.origin_message_id
FROM room_exchanges e JOIN agent_turns t ON t.id=e.active_turn;
CREATE TABLE room_member_cursor (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    thread_id INTEGER NOT NULL REFERENCES room_threads(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    seen_message_id INTEGER NOT NULL,
    PRIMARY KEY(room_id,thread_id,member_id)
);
CREATE TABLE room_digest_requests (
    message_id INTEGER PRIMARY KEY REFERENCES room_messages(id) ON DELETE CASCADE
);
CREATE INDEX worker_report_room ON worker_tasks(report_room_id,report_thread_id);
PRAGMA user_version = 60;
COMMIT;
"""

def _meeting_migration(conn):
    foreign_keys = conn.execute('PRAGMA foreign_keys').fetchone()[0]
    conn.execute('PRAGMA foreign_keys=OFF')
    try:
        conn.executescript(_ROOM_MEETING_SCHEMA)
    finally:
        if conn.in_transaction:
            conn.rollback()
        conn.execute(f'PRAGMA foreign_keys={foreign_keys}')


_MIGRATIONS[60] = _meeting_migration

_MIGRATIONS[61] = """
BEGIN;
CREATE TABLE member_skill_grants (
    member_id INTEGER NOT NULL,
    skill_id INTEGER NOT NULL REFERENCES member_skills(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    PRIMARY KEY(member_id, skill_id)
);
CREATE TRIGGER delete_member_skill_grants AFTER DELETE ON members BEGIN
    DELETE FROM member_skill_grants WHERE member_id=OLD.id;
END;
CREATE TRIGGER delete_shared_skill_grants AFTER DELETE ON member_skills BEGIN
    DELETE FROM member_skill_grants WHERE skill_id=OLD.id;
END;
PRAGMA user_version = 61;
COMMIT;
"""

_MIGRATIONS[62] = """
BEGIN;
CREATE TABLE skill_marketplaces (
    repo TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    catalog TEXT NOT NULL
);
CREATE TABLE skill_sets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identity TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    source TEXT NOT NULL,
    description TEXT NOT NULL,
    folder TEXT NOT NULL,
    metadata TEXT NOT NULL
);
ALTER TABLE member_skills ADD COLUMN set_id INTEGER REFERENCES skill_sets(id) ON DELETE CASCADE;
ALTER TABLE member_skills ADD COLUMN set_key TEXT;
ALTER TABLE member_skills ADD COLUMN set_kind TEXT;
CREATE UNIQUE INDEX skill_set_key ON member_skills(set_id,set_key);
PRAGMA user_version = 62;
COMMIT;
"""

_MIGRATIONS[63] = """
BEGIN;
CREATE TABLE vault_entries (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('login','contact','card')),
    label TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '',
    members TEXT NOT NULL,
    credential TEXT NOT NULL
);
CREATE TABLE computer_payment_holds (target TEXT PRIMARY KEY);
INSERT INTO vault_entries(id,kind,label,origin,members,credential)
SELECT reference,'login',origin,origin,json_array(member_id),'computer-login:' || reference FROM computer_logins;
PRAGMA user_version = 63;
COMMIT;
"""

_MIGRATIONS[64] = """
BEGIN;
ALTER TABLE room_threads ADD COLUMN parent_message_id INTEGER REFERENCES room_messages(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX room_thread_parent ON room_threads(parent_message_id) WHERE parent_message_id IS NOT NULL;
CREATE TABLE message_reactions (
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    message_key TEXT NOT NULL,
    emoji TEXT NOT NULL CHECK(emoji IN ('👍','❤','✓','?')),
    PRIMARY KEY(turn_id, message_key, emoji)
);
CREATE TABLE room_reactions (
    message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL CHECK(emoji IN ('👍','❤','✓','?')),
    PRIMARY KEY(message_id, emoji)
);
CREATE TRIGGER clear_message_reactions AFTER DELETE ON agent_turns BEGIN
    DELETE FROM message_reactions WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_room_reactions AFTER DELETE ON room_messages BEGIN
    DELETE FROM room_reactions WHERE message_id=OLD.id;
    UPDATE room_threads SET parent_message_id=NULL WHERE parent_message_id=OLD.id;
END;
ALTER TABLE email_drafts ADD COLUMN kind TEXT NOT NULL DEFAULT 'email' CHECK(kind IN ('email','slack'));
ALTER TABLE members ADD COLUMN voice_memo INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 64;
COMMIT;
"""

_MIGRATIONS[67] = """
BEGIN;
CREATE TABLE voice_calls (
    id TEXT PRIMARY KEY,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    started_at_ms INTEGER NOT NULL,
    ended_at_ms INTEGER,
    summary_id INTEGER REFERENCES agent_turns(id) ON DELETE CASCADE,
    failure TEXT,
    rating TEXT CHECK(rating IN ('good','bad'))
);
CREATE TABLE voice_call_turns (
    call_id TEXT NOT NULL REFERENCES voice_calls(id) ON DELETE CASCADE,
    turn_id INTEGER NOT NULL UNIQUE REFERENCES agent_turns(id) ON DELETE CASCADE,
    PRIMARY KEY(call_id,turn_id)
);
CREATE TRIGGER clear_conversation_voice_calls AFTER DELETE ON conversations BEGIN
    DELETE FROM voice_calls WHERE conversation_id=OLD.id;
END;
CREATE TRIGGER clear_voice_call_turns AFTER DELETE ON voice_calls BEGIN
    DELETE FROM voice_call_turns WHERE call_id=OLD.id;
END;
CREATE TRIGGER clear_turn_voice_calls AFTER DELETE ON agent_turns BEGIN
    DELETE FROM voice_call_turns WHERE turn_id=OLD.id;
    DELETE FROM voice_calls WHERE summary_id=OLD.id;
END;
PRAGMA user_version = 67;
COMMIT;
"""

_MIGRATIONS[68] = """
BEGIN;
CREATE TEMP TABLE conversation_fold AS
SELECT id AS source_id, member_id,
       FIRST_VALUE(id) OVER (
           PARTITION BY member_id ORDER BY is_default DESC, updated_at_ms DESC, id DESC
       ) AS target_id
FROM conversations WHERE kind = 'standard';

-- Prefer the target's admission, then the earliest admitted folded request.
CREATE TEMP TABLE conversation_fold_cancelled AS
SELECT turn_id FROM (
    SELECT i.turn_id, ROW_NUMBER() OVER (
        PARTITION BY i.member_id, f.target_id, i.request_id
        ORDER BY (f.source_id = f.target_id) DESC, i.turn_id
    ) AS position
    FROM agent_inbox i JOIN conversation_fold f ON f.source_id = i.conversation_id
    WHERE i.state != 'terminal'
) WHERE position > 1;
INSERT INTO conversation_fold_cancelled
SELECT turn_id FROM (
    SELECT i.turn_id, ROW_NUMBER() OVER (
        PARTITION BY i.member_id, f.target_id
        ORDER BY (f.source_id = f.target_id) DESC, i.turn_id
    ) AS position
    FROM agent_inbox i JOIN conversation_fold f ON f.source_id = i.conversation_id
    WHERE i.state = 'started' AND i.turn_id NOT IN (SELECT turn_id FROM conversation_fold_cancelled)
) WHERE position > 1;
UPDATE agent_turns SET status = 'denied'
WHERE id IN (SELECT turn_id FROM conversation_fold_cancelled);
UPDATE agent_inbox SET state = 'terminal', outcome = 'cancelled',
    settled_at_ms = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE turn_id IN (SELECT turn_id FROM conversation_fold_cancelled);

-- Per-conversation sequence numbers overlap; retain admission order in the merged FIFO.
CREATE TEMP TABLE conversation_fold_sequence AS
SELECT i.turn_id, ROW_NUMBER() OVER (PARTITION BY i.member_id, f.target_id ORDER BY i.turn_id) AS seq
FROM agent_inbox i JOIN conversation_fold f ON f.source_id = i.conversation_id
WHERE f.target_id IN (SELECT target_id FROM conversation_fold WHERE source_id != target_id);
UPDATE agent_inbox SET seq = (SELECT seq FROM conversation_fold_sequence s WHERE s.turn_id = agent_inbox.turn_id)
WHERE turn_id IN (SELECT turn_id FROM conversation_fold_sequence);

UPDATE agent_turns SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE voice_calls SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE connect_cards SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE secret_cards SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE handback_cards SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE permission_cards SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE email_drafts SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE pages SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE connection_proposals SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE agent_inbox SET conversation_id = (SELECT target_id FROM conversation_fold WHERE source_id = conversation_id)
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);

DELETE FROM conversation_context_summaries
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
DELETE FROM agent_conversation_cli_sessions
WHERE conversation_id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
UPDATE conversations SET is_default = 1, updated_at_ms = (
    SELECT MAX(c.updated_at_ms) FROM conversations c
    JOIN conversation_fold f ON f.source_id = c.id WHERE f.target_id = conversations.id
)
WHERE id IN (SELECT target_id FROM conversation_fold);
DELETE FROM conversations WHERE id IN (SELECT source_id FROM conversation_fold WHERE source_id != target_id);
CREATE UNIQUE INDEX one_standard_conversation ON conversations(member_id) WHERE kind = 'standard';
DROP TABLE conversation_fold_sequence;
DROP TABLE conversation_fold_cancelled;
DROP TABLE conversation_fold;
PRAGMA user_version = 68;
COMMIT;
"""

_MIGRATIONS[69] = """
BEGIN;
DROP TRIGGER clear_message_reactions;
DROP TRIGGER clear_room_reactions;
CREATE TABLE message_reactions_v69 (
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    message_key TEXT NOT NULL,
    emoji TEXT NOT NULL,
    PRIMARY KEY(turn_id, message_key, emoji)
);
INSERT INTO message_reactions_v69 SELECT turn_id,message_key,emoji FROM message_reactions;
DROP TABLE message_reactions;
ALTER TABLE message_reactions_v69 RENAME TO message_reactions;
CREATE TABLE room_reactions_v69 (
    message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    PRIMARY KEY(message_id, emoji)
);
INSERT INTO room_reactions_v69 SELECT message_id,emoji FROM room_reactions;
DROP TABLE room_reactions;
ALTER TABLE room_reactions_v69 RENAME TO room_reactions;
CREATE TRIGGER clear_message_reactions AFTER DELETE ON agent_turns BEGIN
    DELETE FROM message_reactions WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_room_reactions AFTER DELETE ON room_messages BEGIN
    DELETE FROM room_reactions WHERE message_id=OLD.id;
    UPDATE room_threads SET parent_message_id=NULL WHERE parent_message_id=OLD.id;
END;
PRAGMA user_version = 69;
COMMIT;
"""

_MIGRATIONS[70] = """
BEGIN;
DROP TRIGGER clear_secret_cards;
ALTER TABLE secret_cards RENAME TO secret_cards_previous;
CREATE TABLE secret_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    server_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('env','header','login','messaging')),
    secret TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','failed','saved','resuming','resumed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, server_id, kind, secret)
);
INSERT INTO secret_cards SELECT * FROM secret_cards_previous;
DROP TABLE secret_cards_previous;
CREATE TRIGGER clear_secret_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM secret_cards WHERE turn_id=OLD.id;
END;
CREATE TABLE messaging_card_accounts (
    account TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES secret_cards(id) ON DELETE CASCADE
);
CREATE TABLE messaging_pairing_cards (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES secret_cards(id) ON DELETE CASCADE,
    account TEXT NOT NULL,
    platform TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    code TEXT NOT NULL,
    who TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired'))
);
CREATE TABLE member_template_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    template TEXT NOT NULL,
    findings TEXT NOT NULL,
    avatar TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','saved','published')),
    url TEXT
);
CREATE TRIGGER clear_conversation_cards AFTER DELETE ON agent_turns BEGIN
    DELETE FROM messaging_pairing_cards WHERE card_id IN (SELECT id FROM secret_cards WHERE turn_id=OLD.id);
    DELETE FROM messaging_card_accounts WHERE card_id IN (SELECT id FROM secret_cards WHERE turn_id=OLD.id);
    DELETE FROM member_template_cards WHERE turn_id=OLD.id;
END;
CREATE TRIGGER clear_messaging_card_links AFTER DELETE ON secret_cards BEGIN
    DELETE FROM messaging_card_accounts WHERE card_id=OLD.id;
    DELETE FROM messaging_pairing_cards WHERE card_id=OLD.id;
END;
PRAGMA user_version = 70;
COMMIT;
"""

_MIGRATIONS[71] = """
BEGIN;
DROP TRIGGER clear_conversation_cards;
DROP TRIGGER clear_messaging_card_links;
ALTER TABLE messaging_card_accounts RENAME TO messaging_card_accounts_previous;
ALTER TABLE messaging_pairing_cards RENAME TO messaging_pairing_cards_previous;
CREATE TABLE messaging_card_accounts (
    account TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE
);
INSERT INTO messaging_card_accounts
    SELECT a.account,c.turn_id FROM messaging_card_accounts_previous a JOIN secret_cards c ON c.id=a.card_id;
CREATE TABLE messaging_pairing_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    account TEXT NOT NULL,
    platform TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    code TEXT NOT NULL,
    who TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected','expired'))
);
INSERT INTO messaging_pairing_cards
    SELECT p.id,c.turn_id,p.account,p.platform,p.member_id,p.code,p.who,p.expires_at_ms,p.state
    FROM messaging_pairing_cards_previous p JOIN secret_cards c ON c.id=p.card_id;
DROP TABLE messaging_card_accounts_previous;
DROP TABLE messaging_pairing_cards_previous;
CREATE TRIGGER clear_conversation_cards AFTER DELETE ON agent_turns BEGIN
    DELETE FROM messaging_pairing_cards WHERE turn_id=OLD.id;
    DELETE FROM messaging_card_accounts WHERE turn_id=OLD.id;
    DELETE FROM member_template_cards WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 71;
COMMIT;
"""

_MIGRATIONS[72] = """
BEGIN;
ALTER TABLE permission_cards ADD COLUMN context_only INTEGER NOT NULL DEFAULT 0 CHECK(context_only IN (0,1));
PRAGMA user_version = 72;
COMMIT;
"""

_MIGRATIONS[73] = """
BEGIN;
CREATE TABLE turn_tool_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    call_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    redacted_args TEXT NOT NULL,
    redacted_result TEXT NOT NULL,
    outcome TEXT NOT NULL,
    external INTEGER NOT NULL DEFAULT 0 CHECK(external IN (0,1)),
    created_at_ms INTEGER NOT NULL,
    UNIQUE(turn_id,call_id)
);
CREATE INDEX turn_tool_events_by_turn ON turn_tool_events(turn_id,id);
CREATE TRIGGER clear_turn_tool_events AFTER DELETE ON agent_turns BEGIN
    DELETE FROM turn_tool_events WHERE turn_id=OLD.id;
END;
CREATE TABLE memory_search_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('log','room')),
    source_key TEXT NOT NULL,
    member_id INTEGER NOT NULL DEFAULT -1,
    room_id INTEGER,
    body TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    UNIQUE(kind,source_key,member_id)
);
CREATE INDEX memory_search_documents_by_owner ON memory_search_documents(member_id,kind);
CREATE TRIGGER memory_document_insert AFTER INSERT ON memory_search_documents BEGIN
    INSERT INTO agent_turns_fts(rowid,pairs,chars)
        VALUES(-NEW.id,raphael_search_pairs(NEW.body),raphael_search_chars(NEW.body));
END;
CREATE TRIGGER memory_document_update AFTER UPDATE ON memory_search_documents BEGIN
    DELETE FROM agent_turns_fts WHERE rowid=-OLD.id;
    INSERT INTO agent_turns_fts(rowid,pairs,chars)
        VALUES(-NEW.id,raphael_search_pairs(NEW.body),raphael_search_chars(NEW.body));
END;
CREATE TRIGGER memory_document_delete AFTER DELETE ON memory_search_documents BEGIN
    DELETE FROM agent_turns_fts WHERE rowid=-OLD.id;
END;
CREATE TRIGGER memory_room_insert AFTER INSERT ON room_messages BEGIN
    INSERT INTO memory_search_documents(kind,source_key,room_id,body,updated_at_ms)
        VALUES('room',CAST(NEW.id AS TEXT),NEW.room_id,NEW.text,NEW.created);
END;
CREATE TRIGGER memory_room_update AFTER UPDATE OF text,room_id,created ON room_messages BEGIN
    UPDATE memory_search_documents SET body=NEW.text,room_id=NEW.room_id,updated_at_ms=NEW.created
        WHERE kind='room' AND source_key=CAST(NEW.id AS TEXT);
END;
CREATE TRIGGER memory_room_delete AFTER DELETE ON room_messages BEGIN
    DELETE FROM memory_search_documents WHERE kind='room' AND source_key=CAST(OLD.id AS TEXT);
END;
INSERT INTO memory_search_documents(kind,source_key,room_id,body,updated_at_ms)
    SELECT 'room',CAST(id AS TEXT),room_id,text,created FROM room_messages;
CREATE TABLE memory_entry_metadata (
    scope TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    until_date TEXT,
    created_at_ms INTEGER NOT NULL,
    last_recalled_at_ms INTEGER,
    PRIMARY KEY(scope,entry_id)
);
PRAGMA user_version = 73;
COMMIT;
"""

_MIGRATIONS[74] = """
BEGIN;
ALTER TABLE agent_turns ADD COLUMN failure TEXT;
PRAGMA user_version = 74;
COMMIT;
"""

_MIGRATIONS[75] = """
BEGIN;
ALTER TABLE worker_tasks ADD COLUMN handback TEXT;
PRAGMA user_version = 75;
COMMIT;
"""

_MIGRATIONS[76] = """
BEGIN;
ALTER TABLE spend ADD COLUMN job TEXT;
ALTER TABLE spend ADD COLUMN billing TEXT;
ALTER TABLE spend ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spend ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spend ADD COLUMN cache_write_long_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spend ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spend ADD COLUMN reported_cost_usd REAL;
ALTER TABLE spend ADD COLUMN member_id INTEGER;
PRAGMA user_version = 76;
COMMIT;
"""

_MIGRATIONS[77] = """
BEGIN;
CREATE INDEX worker_tasks_source_handoff ON worker_tasks(source_turn_id) WHERE mode IS NOT NULL;
CREATE INDEX worker_tasks_member_state ON worker_tasks(member_id, state);
CREATE INDEX worker_tasks_turn ON worker_tasks(turn_id);
CREATE INDEX worker_tasks_room_handoff ON worker_tasks(COALESCE(report_room_id,room_id), COALESCE(report_thread_id,thread_id)) WHERE mode IS NOT NULL;
PRAGMA user_version = 77;
COMMIT;
"""

_MIGRATIONS[78] = """
BEGIN;
CREATE INDEX routine_runs_turn ON routine_runs(turn_id);
CREATE INDEX routine_runs_home_finished ON routine_runs(status,finished,turn_id,routine_id);
CREATE INDEX worker_tasks_home_finished ON worker_tasks(state,finished_at_ms,member_id,turn_id);
CREATE INDEX agent_turns_home_status ON agent_turns(status,source,created_at_ms,member_id);
PRAGMA user_version = 78;
COMMIT;
"""

_MIGRATIONS[79] = """
BEGIN;
CREATE TABLE room_cli_sessions (
    room_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    brain TEXT NOT NULL,
    session_id TEXT NOT NULL,
    state TEXT,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY(room_id, thread_id, member_id, brain)
);
CREATE TABLE room_thread_summaries (
    room_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    through_message_id INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY(room_id, thread_id)
);
CREATE INDEX room_cli_sessions_member ON room_cli_sessions(member_id);
CREATE TRIGGER room_sessions_with_room AFTER DELETE ON rooms BEGIN
    DELETE FROM room_cli_sessions WHERE room_id=OLD.id;
    DELETE FROM room_thread_summaries WHERE room_id=OLD.id;
END;
CREATE TRIGGER room_sessions_with_thread AFTER DELETE ON room_threads BEGIN
    DELETE FROM room_cli_sessions WHERE thread_id=OLD.id;
    DELETE FROM room_thread_summaries WHERE thread_id=OLD.id;
END;
CREATE TRIGGER room_sessions_with_member AFTER DELETE ON members BEGIN
    DELETE FROM room_cli_sessions WHERE member_id=OLD.id;
END;
PRAGMA user_version = 79;
COMMIT;
"""

_MIGRATIONS[80] = """
BEGIN;
CREATE TABLE computer_data (
    host TEXT NOT NULL,
    key TEXT NOT NULL,
    owed INTEGER NOT NULL DEFAULT 0 CHECK(owed IN (0, 1)),
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(host, key)
);
PRAGMA user_version = 80;
COMMIT;
"""

_MIGRATIONS[81] = """
BEGIN;
CREATE TABLE computer_seats (
    host TEXT NOT NULL,
    member_id INTEGER NOT NULL,
    seat INTEGER NOT NULL,
    used REAL NOT NULL,
    PRIMARY KEY(host, member_id),
    UNIQUE(host, seat)
);
PRAGMA user_version = 81;
COMMIT;
"""

_MIGRATIONS[82] = """
BEGIN;
DROP TRIGGER clear_message_reactions;
DROP TRIGGER clear_room_reactions;
CREATE TABLE message_reactions_v82 (
    turn_id INTEGER NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
    message_key TEXT NOT NULL,
    emoji TEXT NOT NULL,
    PRIMARY KEY(turn_id, message_key)
);
INSERT INTO message_reactions_v82 SELECT turn_id,message_key,emoji FROM message_reactions
WHERE rowid IN (SELECT MAX(rowid) FROM message_reactions GROUP BY turn_id,message_key);
DROP TABLE message_reactions;
ALTER TABLE message_reactions_v82 RENAME TO message_reactions;
CREATE TABLE room_reactions_v82 (
    message_id INTEGER NOT NULL PRIMARY KEY REFERENCES room_messages(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL
);
INSERT INTO room_reactions_v82 SELECT message_id,emoji FROM room_reactions
WHERE rowid IN (SELECT MAX(rowid) FROM room_reactions GROUP BY message_id);
DROP TABLE room_reactions;
ALTER TABLE room_reactions_v82 RENAME TO room_reactions;
CREATE TABLE reaction_asks (
    kind TEXT NOT NULL CHECK(kind IN ('turn','room')),
    ref TEXT NOT NULL,
    PRIMARY KEY(kind, ref)
);
CREATE TRIGGER clear_message_reactions AFTER DELETE ON agent_turns BEGIN
    DELETE FROM message_reactions WHERE turn_id=OLD.id;
    DELETE FROM reaction_asks WHERE kind='turn' AND ref LIKE OLD.id || ':%';
END;
CREATE TRIGGER clear_room_reactions AFTER DELETE ON room_messages BEGIN
    DELETE FROM room_reactions WHERE message_id=OLD.id;
    DELETE FROM reaction_asks WHERE kind='room' AND ref=CAST(OLD.id AS TEXT);
    UPDATE room_threads SET parent_message_id=NULL WHERE parent_message_id=OLD.id;
END;
PRAGMA user_version = 82;
COMMIT;
"""

_MIGRATIONS[83] = """
BEGIN;
DROP TRIGGER clear_message_reactions;
DROP TRIGGER clear_room_reactions;
CREATE TABLE reaction_asks_v83 (
    kind TEXT NOT NULL CHECK(kind IN ('turn','room')),
    ref TEXT NOT NULL,
    emoji TEXT NOT NULL,
    PRIMARY KEY(kind, ref, emoji)
);
INSERT INTO reaction_asks_v83 SELECT kind, ref, '👎' FROM reaction_asks;
DROP TABLE reaction_asks;
ALTER TABLE reaction_asks_v83 RENAME TO reaction_asks;
CREATE TRIGGER clear_message_reactions AFTER DELETE ON agent_turns BEGIN
    DELETE FROM message_reactions WHERE turn_id=OLD.id;
    DELETE FROM reaction_asks WHERE kind='turn' AND ref LIKE OLD.id || ':%';
END;
CREATE TRIGGER clear_room_reactions AFTER DELETE ON room_messages BEGIN
    DELETE FROM room_reactions WHERE message_id=OLD.id;
    DELETE FROM reaction_asks WHERE kind='room' AND ref=CAST(OLD.id AS TEXT);
    UPDATE room_threads SET parent_message_id=NULL WHERE parent_message_id=OLD.id;
END;
PRAGMA user_version = 83;
COMMIT;
"""

_MIGRATIONS[84] = """
BEGIN;
ALTER TABLE routines ADD COLUMN precheck_json TEXT;
ALTER TABLE routines ADD COLUMN precheck_hash TEXT;
ALTER TABLE routines ADD COLUMN last_skipped_ms INTEGER;
PRAGMA user_version = 84;
COMMIT;
"""

_MIGRATIONS[85] = """
BEGIN;
DROP TRIGGER clear_secret_cards;
ALTER TABLE secret_cards RENAME TO secret_cards_previous;
CREATE TABLE secret_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    server_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('env','header','login','messaging','key')),
    secret TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','failed','saved','resuming','resumed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, server_id, kind, secret)
);
INSERT INTO secret_cards SELECT * FROM secret_cards_previous;
DROP TABLE secret_cards_previous;
CREATE TRIGGER clear_secret_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM secret_cards WHERE turn_id=OLD.id;
END;
ALTER TABLE vault_entries RENAME TO vault_entries_previous;
CREATE TABLE vault_entries (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('login','contact','card','key')),
    label TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '',
    members TEXT NOT NULL,
    credential TEXT NOT NULL
);
INSERT INTO vault_entries SELECT * FROM vault_entries_previous;
DROP TABLE vault_entries_previous;
PRAGMA user_version = 85;
COMMIT;
"""


def _rename_slimes(conn):
    with conn:
        for table in ("members", "member_template_cards"):
            for row in conn.execute(f"SELECT rowid, avatar FROM {table} WHERE avatar LIKE 'slime:%'").fetchall():
                renamed = current_avatar(row[1])
                if renamed != row[1]:
                    conn.execute(f"UPDATE {table} SET avatar=? WHERE rowid=?", (renamed, row[0]))
        conn.execute("PRAGMA user_version = 86")


_MIGRATIONS[86] = _rename_slimes

_MIGRATIONS[87] = """
BEGIN;
CREATE TABLE agent_turn_versions (
    turn_id INTEGER NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    created_at_ms INTEGER NOT NULL,
    replaced_at_ms INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    question TEXT NOT NULL,
    attachments TEXT,
    quote TEXT,
    source TEXT NOT NULL,
    route TEXT NOT NULL,
    prefix TEXT NOT NULL,
    text TEXT NOT NULL,
    detail TEXT,
    status TEXT NOT NULL,
    model TEXT,
    failure TEXT,
    messages TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (turn_id, version)
);
CREATE TRIGGER agent_turn_versions_delete AFTER DELETE ON agent_turns BEGIN
    DELETE FROM agent_turn_versions WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 87;
COMMIT;
"""


def _member_folders(conn):
    with conn:
        row = conn.execute("SELECT value FROM settings WHERE key='owner_write_folders'").fetchone()
        shared = json.loads(row[0]) if row else []
        if isinstance(shared, list) and any(isinstance(item, str) and item.strip() for item in shared):
            saved = conn.execute("SELECT value FROM settings WHERE key='owner_output_folder'").fetchone()
            output = json.loads(saved[0]) if saved else ""
            folders = list(dict.fromkeys(item.strip() for item in (output, *shared) if isinstance(item, str) and item.strip()))[:50]
            members = sorted({0, *(member for (member,) in conn.execute("SELECT id FROM members"))})
            conn.execute("INSERT INTO settings (key, value) VALUES ('member_write_folders', ?)"
                         " ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                         (json.dumps({str(member): folders for member in members}),))
        conn.execute("DELETE FROM settings WHERE key='owner_write_folders'")
        conn.execute("PRAGMA user_version = 88")


_MIGRATIONS[88] = _member_folders

def _template_card_links(conn):
    with conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(member_template_cards)")}
        for column in ("link", "link_token"):
            if column not in columns:
                conn.execute(f"ALTER TABLE member_template_cards ADD COLUMN {column} TEXT")
        conn.execute("PRAGMA user_version = 89")


_MIGRATIONS[89] = _template_card_links

_MIGRATIONS[90] = """
BEGIN;
CREATE TABLE IF NOT EXISTS page_state (
    page_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS clear_page_state AFTER DELETE ON pages BEGIN
  DELETE FROM page_state WHERE page_id=OLD.id;
END;
PRAGMA user_version = 90;
COMMIT;
"""

_MIGRATIONS[91] = """
BEGIN;
DROP TRIGGER clear_secret_cards;
ALTER TABLE secret_cards RENAME TO secret_cards_previous;
CREATE TABLE secret_cards (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    server_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('env','header','login','messaging','key','composio')),
    secret TEXT NOT NULL,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','failed','saved','resuming','resumed','cancelled','expired')),
    error TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    resumed_at_ms INTEGER,
    UNIQUE(turn_id, server_id, kind, secret)
);
INSERT INTO secret_cards SELECT * FROM secret_cards_previous;
DROP TABLE secret_cards_previous;
CREATE TRIGGER clear_secret_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM secret_cards WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 91;
COMMIT;
"""

_SKILL_PACKAGES = """
BEGIN;
CREATE TABLE skill_packages (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, access TEXT NOT NULL DEFAULT '"all"',
    origin TEXT NOT NULL DEFAULT 'source'
);
ALTER TABLE member_skills ADD COLUMN package_key TEXT REFERENCES skill_packages(key);
INSERT INTO skill_packages(key,name,source) SELECT 'set:'||id,name,source FROM skill_sets;
INSERT INTO skill_packages(key,name,source)
    SELECT 'skill:'||id,name,source FROM member_skills WHERE member_id=-1 AND set_id IS NULL;
UPDATE member_skills SET package_key=CASE WHEN set_id IS NULL THEN 'skill:'||id ELSE 'set:'||set_id END
    WHERE member_id=-1;
CREATE INDEX member_skill_package ON member_skills(package_key);
UPDATE skill_packages AS p SET access=(
    SELECT json_group_array(id) FROM (SELECT m.id FROM members m WHERE NOT EXISTS (
        SELECT 1 FROM member_skill_grants g JOIN member_skills s ON s.id=g.skill_id
        WHERE s.package_key=p.key AND g.member_id=m.id AND g.enabled=0) ORDER BY m.id))
    WHERE EXISTS (SELECT 1 FROM member_skill_grants g JOIN member_skills s ON s.id=g.skill_id
                  WHERE s.package_key=p.key AND g.enabled=0);
DROP TRIGGER delete_member_skill_grants;
DROP TRIGGER delete_shared_skill_grants;
DROP TABLE member_skill_grants;
CREATE TRIGGER remove_skill_package_member AFTER DELETE ON members BEGIN
    UPDATE skill_packages SET access=(SELECT json_group_array(value) FROM json_each(access) WHERE value<>OLD.id)
    WHERE json_type(access)='array' AND OLD.id IN (SELECT value FROM json_each(access));
END;
CREATE TRIGGER register_skill_set AFTER INSERT ON skill_sets BEGIN
    INSERT INTO skill_packages(key,name,source,access) VALUES ('set:'||NEW.id,NEW.name,NEW.source,'[]');
END;
CREATE TRIGGER register_shared_skill AFTER INSERT ON member_skills
WHEN NEW.member_id=-1 AND NEW.package_key IS NULL BEGIN
    INSERT INTO skill_packages(key,name,source) SELECT 'skill:'||NEW.id,NEW.name,NEW.source WHERE NEW.set_id IS NULL;
    UPDATE member_skills SET package_key=CASE WHEN NEW.set_id IS NULL THEN 'skill:'||NEW.id ELSE 'set:'||NEW.set_id END
        WHERE id=NEW.id;
END;
CREATE TRIGGER remove_empty_skill_package AFTER DELETE ON member_skills
WHEN OLD.package_key IS NOT NULL AND OLD.set_id IS NULL BEGIN
    DELETE FROM skill_packages WHERE key=OLD.package_key AND NOT EXISTS
        (SELECT 1 FROM member_skills WHERE package_key=OLD.package_key);
END;
CREATE TRIGGER remove_skill_set_package AFTER DELETE ON skill_sets BEGIN
    DELETE FROM skill_packages WHERE key='set:'||OLD.id;
END;
PRAGMA user_version = 92;
COMMIT;
"""


def _skill_package_migration(conn):
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='skill_packages'").fetchone():
        conn.execute("PRAGMA user_version = 92")
        conn.commit()
        return
    conn.executescript(_SKILL_PACKAGES)


_MIGRATIONS[92] = _skill_package_migration

_MIGRATIONS[93] = """
BEGIN;
DROP TRIGGER clear_handback_cards;
CREATE TABLE handback_cards_next (
    id TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    conversation_id INTEGER,
    run_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    app TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('control','returning','done','stopped','expired','failed','cancelled')),
    error TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    done TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    returned_at_ms INTEGER,
    UNIQUE(turn_id, seq)
);
INSERT INTO handback_cards_next SELECT * FROM handback_cards;
DROP TABLE handback_cards;
ALTER TABLE handback_cards_next RENAME TO handback_cards;
CREATE TRIGGER clear_handback_cards AFTER DELETE ON agent_turns BEGIN
  DELETE FROM handback_cards WHERE turn_id=OLD.id;
END;
PRAGMA user_version = 93;
COMMIT;
"""

_MIGRATIONS[94] = """
BEGIN;
ALTER TABLE member_unread RENAME TO member_unread_previous;
CREATE TABLE member_unread (
    member_id INTEGER NOT NULL,
    conversation_id INTEGER NOT NULL DEFAULT 0,
    unread_from INTEGER,
    PRIMARY KEY (member_id, conversation_id)
);
INSERT INTO member_unread (member_id, conversation_id, unread_from)
SELECT m.member_id, coalesce(t.conversation_id, 0), m.unread_from
FROM member_unread_previous m LEFT JOIN agent_turns t ON t.id = m.unread_from AND t.member_id = m.member_id;
DROP TABLE member_unread_previous;
CREATE TRIGGER clear_conversation_unread AFTER DELETE ON conversations BEGIN
    DELETE FROM member_unread WHERE conversation_id = OLD.id;
END;
PRAGMA user_version = 94;
COMMIT;
"""

_MIGRATIONS[95] = """
BEGIN;
ALTER TABLE members ADD COLUMN computer_mode TEXT NOT NULL DEFAULT 'host' CHECK (computer_mode IN ('host', 'docker'));
ALTER TABLE members ADD COLUMN desktop_control INTEGER NOT NULL DEFAULT 0 CHECK (desktop_control IN (0, 1));
PRAGMA user_version = 95;
COMMIT;
"""

_MIGRATIONS[96] = """
BEGIN;
PRAGMA user_version = 96;
COMMIT;
"""

_MIGRATIONS[97] = """
BEGIN;
ALTER TABLE members DROP COLUMN desktop_control;
DELETE FROM settings WHERE key = 'raphael_desktop_control';
PRAGMA user_version = 97;
COMMIT;
"""


def _restore_computer_choice(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(members)")}
    add = ("ALTER TABLE members ADD COLUMN computer_mode TEXT NOT NULL DEFAULT 'host' "
           "CHECK (computer_mode IN ('host', 'docker'));") if "computer_mode" not in columns else ""
    conn.executescript(f"""
BEGIN;
{add}
CREATE TABLE computer_suggestions (
    turn_id INTEGER PRIMARY KEY REFERENCES agent_turns(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    language TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dismissed', 'switched')),
    installed INTEGER NOT NULL CHECK (installed IN (0, 1))
);
PRAGMA user_version = 98;
COMMIT;
""")


_MIGRATIONS[98] = _restore_computer_choice


def _project_folders(conn):
    from ..folders import PROJECT_LIMIT, path_key, project_paths

    rows = dict(conn.execute("SELECT key, value FROM settings WHERE key IN ('owner_output_folder','member_write_folders')"))
    def old_value(key):
        try:
            return json.loads(rows.get(key, "null"))
        except (TypeError, ValueError):
            return None

    output = old_value("owner_output_folder")
    previous = old_value("member_write_folders")
    member_paths = {member: list(project_paths(paths, ignore_invalid=True).values())
                    for member, paths in previous.items() if isinstance(paths, list)} if isinstance(previous, dict) else {}
    paths = project_paths([output, *(path for paths in member_paths.values() for path in paths)], ignore_invalid=True)
    projects = list(paths.values())[:PROJECT_LIMIT]
    kept = {path_key(path): path for path in projects}
    selections = {member: kept[key] for member, paths in member_paths.items()
                  if paths and (key := path_key(paths[0])) in kept}
    values = [(key, json.dumps(value)) for key, value in (("project_folders", projects), ("member_work_folder", selections)) if value]
    with conn:
        conn.executemany("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", values)
        conn.execute("DELETE FROM settings WHERE key IN ('owner_output_folder','member_write_folders')")
        conn.execute("PRAGMA user_version = 99")


_MIGRATIONS[99] = _project_folders


_MIGRATIONS[100] = """
BEGIN;
ALTER TABLE computer_suggestions ADD COLUMN target TEXT NOT NULL DEFAULT 'docker' CHECK (target IN ('host', 'docker'));
PRAGMA user_version = 100;
COMMIT;
"""


def _separate_raphael(conn):
    from .raphael_split import separate

    separate(conn)


_MIGRATIONS[101] = _separate_raphael


def _fold_raphael_conversations(conn):
    from .raphael_one import fold

    fold(conn)


_MIGRATIONS[102] = _fold_raphael_conversations


NEXT_AGENT_TURN_ID = "(SELECT last_id + 1 FROM agent_turn_sequence)"
_MIGRATIONS[103] = """
BEGIN;
CREATE TABLE agent_turn_sequence (last_id INTEGER NOT NULL);
INSERT INTO agent_turn_sequence SELECT COALESCE(MAX(id), 0) FROM agent_turns;
CREATE TRIGGER track_agent_turn_id AFTER INSERT ON agent_turns BEGIN
    UPDATE agent_turn_sequence SET last_id = NEW.id WHERE last_id < NEW.id;
END;

ALTER TABLE agent_messages ADD COLUMN after_turn_id INTEGER;
CREATE TRIGGER place_agent_message AFTER INSERT ON agent_messages
WHEN NEW.after_turn_id IS NULL BEGIN
    UPDATE agent_messages SET after_turn_id = (SELECT last_id FROM agent_turn_sequence)
    WHERE turn_id = NEW.turn_id AND seq = NEW.seq;
END;

ALTER TABLE owner_questions ADD COLUMN after_turn_id INTEGER;
ALTER TABLE owner_questions ADD COLUMN after_message_seq INTEGER;
CREATE TRIGGER place_owner_question AFTER INSERT ON owner_questions BEGIN
    UPDATE owner_questions SET after_turn_id = (SELECT last_id FROM agent_turn_sequence),
        after_message_seq = (SELECT COALESCE(MAX(seq), -1) FROM agent_messages WHERE turn_id = NEW.turn_id)
    WHERE id = NEW.id;
END;

CREATE TABLE room_arrival_sequence (last_id INTEGER NOT NULL);
INSERT INTO room_arrival_sequence SELECT COALESCE(MAX(id), 0) FROM room_messages;
ALTER TABLE room_messages ADD COLUMN arrival_id INTEGER;
UPDATE room_messages SET arrival_id = id;
CREATE INDEX room_message_arrivals ON room_messages(room_id, arrival_id);
CREATE TRIGGER place_room_message AFTER INSERT ON room_messages BEGIN
    UPDATE room_arrival_sequence SET last_id = last_id + 1;
    UPDATE room_messages SET arrival_id = (SELECT last_id FROM room_arrival_sequence) WHERE id = NEW.id;
END;

-- The running placeholder is visible before there is a reply. Give the reply its own arrival
-- position while keeping the room message id used by quotes, reactions and side threads.
CREATE TRIGGER place_finished_room_reply AFTER UPDATE OF status ON agent_turns
WHEN NEW.scope = 'room' AND NEW.status = 'done' AND OLD.status <> 'done'
    AND EXISTS (SELECT 1 FROM room_messages WHERE turn_id = NEW.id AND kind <> 'report') BEGIN
    UPDATE room_arrival_sequence SET last_id = last_id + 1;
    UPDATE room_messages SET arrival_id = (SELECT last_id FROM room_arrival_sequence)
    WHERE turn_id = NEW.id AND kind <> 'report';
END;

ALTER TABLE worker_tasks ADD COLUMN after_room_message_id INTEGER;
CREATE TRIGGER place_room_handoff AFTER UPDATE OF report_room_id ON worker_tasks
WHEN NEW.report_room_id IS NOT NULL AND NEW.after_room_message_id IS NULL BEGIN
    UPDATE worker_tasks SET after_room_message_id = (SELECT last_id FROM room_arrival_sequence) WHERE id = NEW.id;
END;
PRAGMA user_version = 103;
COMMIT;
"""


_MIGRATIONS[104] = """
BEGIN;
CREATE TABLE routine_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    scheduled INTEGER NOT NULL,
    run_id INTEGER UNIQUE,
    skipped_at INTEGER,
    reason TEXT,
    UNIQUE (routine_id, scheduled)
);
CREATE INDEX routine_slots_pending ON routine_slots(scheduled, id) WHERE run_id IS NULL AND skipped_at IS NULL;
PRAGMA user_version = 104;
COMMIT;
"""


_MIGRATIONS[107] = """
BEGIN;
ALTER TABLE agent_turns ADD COLUMN plan_input TEXT;
CREATE TRIGGER clear_later_plan_input AFTER DELETE ON agent_turns
WHEN OLD.conversation_id IS NOT NULL BEGIN
    UPDATE agent_turns SET plan_input = NULL
    WHERE conversation_id = OLD.conversation_id AND id > OLD.id AND plan_input IS NOT NULL;
END;
PRAGMA user_version = 107;
COMMIT;
"""


_MIGRATIONS[108] = """
BEGIN;
CREATE TABLE IF NOT EXISTS channel_receipts (
    channel_key TEXT PRIMARY KEY,
    turn_id INTEGER NOT NULL,
    received_at_ms INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'given_up')),
    units INTEGER NOT NULL DEFAULT 0,
    sent_at_ms INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS channel_receipts_turn ON channel_receipts(turn_id);
CREATE INDEX IF NOT EXISTS channel_receipts_pending ON channel_receipts(received_at_ms) WHERE state = 'pending';
CREATE TRIGGER IF NOT EXISTS channel_receipts_delete AFTER DELETE ON agent_turns BEGIN
    DELETE FROM channel_receipts WHERE turn_id = OLD.id;
END;
PRAGMA user_version = 108;
COMMIT;
"""


_MIGRATIONS[109] = """
BEGIN;
ALTER TABLE agent_inbox ADD COLUMN steered_into INTEGER;
CREATE INDEX agent_inbox_steered_into ON agent_inbox(steered_into, seq) WHERE steered_into IS NOT NULL;
CREATE TRIGGER agent_inbox_forget_steers AFTER DELETE ON agent_turns BEGIN
    UPDATE agent_inbox SET steered_into=NULL WHERE steered_into=OLD.id;
END;
PRAGMA user_version = 109;
COMMIT;
"""


_MIGRATIONS[110] = """
BEGIN;
CREATE TABLE IF NOT EXISTS tool_effects (
    turn_key TEXT NOT NULL,
    call_id TEXT NOT NULL,
    turn_id INTEGER REFERENCES agent_turns(id) ON DELETE CASCADE,
    task_id INTEGER REFERENCES worker_tasks(id) ON DELETE CASCADE,
    tool TEXT NOT NULL,
    digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('approved','started','not_sent','refused','failed_before_effect',
        'outcome_unknown','done','done_readback_failed')),
    approval TEXT,
    result TEXT,
    PRIMARY KEY (turn_key, call_id)
);
CREATE INDEX IF NOT EXISTS tool_effects_turn ON tool_effects(turn_id);
CREATE INDEX IF NOT EXISTS tool_effects_task ON tool_effects(task_id);
CREATE INDEX IF NOT EXISTS tool_effects_unfinished ON tool_effects(state) WHERE state IN ('approved','started');
CREATE TRIGGER IF NOT EXISTS clear_turn_tool_effects AFTER DELETE ON agent_turns BEGIN
    DELETE FROM tool_effects WHERE turn_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS clear_task_tool_effects AFTER DELETE ON worker_tasks BEGIN
    DELETE FROM tool_effects WHERE task_id=OLD.id;
END;
ALTER TABLE tool_effects ADD COLUMN idempotency_key TEXT;
PRAGMA user_version = 110;
COMMIT;
"""


_MIGRATIONS[111] = """
BEGIN;
ALTER TABLE spend ADD COLUMN request_id TEXT;
ALTER TABLE spend ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX spend_request_id ON spend(request_id);
CREATE TABLE pending_spend (
    request_id TEXT PRIMARY KEY,
    created_at_ms INTEGER NOT NULL,
    estimate TEXT NOT NULL,
    receipt TEXT,
    sent INTEGER NOT NULL DEFAULT 0
);
PRAGMA user_version = 111;
COMMIT;
"""


_MIGRATIONS[112] = """
BEGIN;
ALTER TABLE permission_cards ADD COLUMN descriptor_change INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 112;
COMMIT;
"""


_MIGRATIONS[113] = migrate_summary_progress


_MIGRATIONS[114] = """
BEGIN;
ALTER TABLE spend ADD COLUMN stop_reason TEXT;
ALTER TABLE spend ADD COLUMN duration_ms INTEGER;
ALTER TABLE spend ADD COLUMN retry_of TEXT;
UPDATE pending_spend SET estimate = json_insert(estimate, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL),
    receipt = json_insert(receipt, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL);
PRAGMA user_version = 114;
COMMIT;
"""


_MIGRATIONS[115] = """
BEGIN;
ALTER TABLE spend ADD COLUMN conversation_id INTEGER;
ALTER TABLE spend ADD COLUMN turn_id INTEGER;
ALTER TABLE spend ADD COLUMN task_id INTEGER;
ALTER TABLE spend ADD COLUMN context_window INTEGER;
ALTER TABLE spend ADD COLUMN makeup TEXT;
ALTER TABLE spend ADD COLUMN grain TEXT;
CREATE INDEX spend_conversation ON spend(conversation_id, created_at_ms);
UPDATE pending_spend SET estimate = json_insert(estimate, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL,
        '$[#]', NULL, '$[#]', 'request'),
    receipt = json_insert(receipt, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL, '$[#]', NULL,
        '$[#]', 'request');
PRAGMA user_version = 115;
COMMIT;
"""


_MIGRATIONS[116] = """
BEGIN;
CREATE TABLE attachment_owners (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    legacy_name TEXT,
    source_turn INTEGER
);
CREATE INDEX attachment_owners_scope ON attachment_owners(scope);
CREATE TABLE attachment_shares (
    id TEXT NOT NULL REFERENCES attachment_owners(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    metadata TEXT NOT NULL,
    PRIMARY KEY(scope, id)
);
CREATE TEMP TABLE attachment_occurrences AS
WITH turns AS (
    SELECT t.*, CASE
        WHEN t.status = 'withdrawn' THEN 'version:' || t.id
        WHEN t.scope = 'room' AND t.room_id IS NOT NULL THEN 'room:' || t.room_id || ':' || coalesce(t.thread_id, 0)
        WHEN t.scope = 'private' AND t.conversation_id IS NOT NULL THEN 'conversation:' || t.conversation_id
        ELSE 'turn:' || t.id END AS file_scope
    FROM agent_turns t
), uses AS (
    SELECT a.value AS metadata, t.file_scope AS scope, t.id AS source_turn, t.created_at_ms AS used_at,
           0 AS kind, t.id AS position
    FROM turns t, json_each(CASE WHEN json_valid(t.attachments) THEN t.attachments END) a WHERE a.type = 'object'
    UNION ALL
    SELECT a.value, 'room:' || m.room_id || ':' || coalesce(m.thread_id, 0), NULL, m.created, 1, m.id
    FROM room_messages m, json_each(CASE WHEN json_valid(m.attachments) THEN m.attachments END) a WHERE a.type = 'object'
    UNION ALL
    SELECT json_extract(CASE WHEN json_valid(m.text) THEN m.text END, '$.attachment'), t.file_scope, t.id, m.at_ms, 2, m.rowid
    FROM agent_messages m JOIN turns t ON t.id = m.turn_id WHERE m.kind = 'media'
    UNION ALL
    SELECT a.value, 'version:' || v.turn_id, NULL, v.created_at_ms, 3, v.version
    FROM agent_turn_versions v, json_each(CASE WHEN json_valid(v.attachments) THEN v.attachments END) a WHERE a.type = 'object'
    UNION ALL
    SELECT json_extract(CASE WHEN json_valid(m.value ->> '$.text') THEN m.value ->> '$.text' END, '$.attachment'),
           'version:' || v.turn_id, NULL, coalesce(m.value ->> '$.at_ms', v.created_at_ms), 4, v.version
    FROM agent_turn_versions v, json_each(CASE WHEN json_valid(v.messages) THEN v.messages END) m
    WHERE m.type = 'object' AND m.value ->> '$.kind' = 'media'
)
SELECT json_extract(metadata, '$.id') AS id, metadata, scope, source_turn, used_at, kind, position
FROM uses WHERE json_type(CASE WHEN json_valid(metadata) THEN metadata END, '$.id') = 'text';
INSERT OR IGNORE INTO attachment_owners(id, scope, legacy_name, source_turn)
SELECT id, scope, json_extract(metadata, '$.name'), source_turn
FROM attachment_occurrences ORDER BY used_at, kind, position;
INSERT OR IGNORE INTO attachment_shares(id, scope, metadata)
SELECT u.id, u.scope, u.metadata FROM attachment_occurrences u JOIN attachment_owners o ON o.id=u.id
WHERE u.scope <> o.scope AND u.scope NOT LIKE 'version:%' ORDER BY u.used_at, u.kind, u.position;
DROP TABLE attachment_occurrences;
CREATE TRIGGER attachment_turn_deleted AFTER DELETE ON agent_turns BEGIN
    UPDATE attachment_owners SET scope='version:' || OLD.id, source_turn=NULL
    WHERE source_turn=OLD.id OR scope='turn:' || OLD.id;
    DELETE FROM attachment_shares WHERE scope='turn:' || OLD.id;
END;
CREATE TRIGGER attachment_turn_withdrawn AFTER UPDATE OF status ON agent_turns
WHEN NEW.status='withdrawn' AND OLD.status<>'withdrawn' BEGIN
    UPDATE attachment_owners SET scope='version:' || OLD.id, source_turn=NULL
    WHERE source_turn=OLD.id OR scope='turn:' || OLD.id;
    DELETE FROM attachment_shares WHERE scope='turn:' || OLD.id OR
        scope IN (SELECT 'task:' || id FROM worker_tasks WHERE turn_id=OLD.id);
END;
CREATE TRIGGER attachment_task_detached AFTER UPDATE OF turn_id ON worker_tasks
WHEN OLD.turn_id IS NOT NULL AND NEW.turn_id IS NULL BEGIN
    DELETE FROM attachment_shares WHERE scope='task:' || OLD.id;
END;
CREATE TRIGGER attachment_task_deleted AFTER DELETE ON worker_tasks BEGIN
    UPDATE attachment_owners SET scope='version:task:' || OLD.id WHERE scope='task:' || OLD.id;
    DELETE FROM attachment_shares WHERE scope='task:' || OLD.id;
END;
CREATE TRIGGER attachment_task_retried AFTER INSERT ON worker_tasks WHEN NEW.rerun_of IS NOT NULL BEGIN
    INSERT INTO attachment_shares(id, scope, metadata)
    SELECT id, 'task:' || NEW.id, metadata FROM attachment_shares WHERE scope='task:' || NEW.rerun_of;
END;
PRAGMA user_version = 116;
COMMIT;
"""

_MIGRATIONS[117] = """
BEGIN;
ALTER TABLE attachment_owners ADD COLUMN result_call TEXT;
CREATE UNIQUE INDEX attachment_result_call ON attachment_owners(scope, COALESCE(source_turn, 0), result_call)
WHERE result_call IS NOT NULL;
PRAGMA user_version = 117;
COMMIT;
"""

_MIGRATIONS[118] = """
BEGIN;
ALTER TABLE connect_cards ADD COLUMN guide TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 118;
COMMIT;
"""

_MIGRATIONS[119] = """
BEGIN;
ALTER TABLE member_skills ADD COLUMN disable_model_invocation INTEGER DEFAULT 0;
ALTER TABLE member_skills ADD COLUMN user_invocable INTEGER DEFAULT 1;
UPDATE member_skills SET disable_model_invocation=NULL,user_invocable=NULL;
PRAGMA user_version = 119;
COMMIT;
"""

_MIGRATIONS[120] = """
BEGIN;
ALTER TABLE permission_cards ADD COLUMN explain TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 120;
COMMIT;
"""

_MIGRATIONS[121] = """
BEGIN;
ALTER TABLE vault_entries ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
PRAGMA user_version = 121;
COMMIT;
"""


def _forget_saved_cli_windows(conn):
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    clear = "".join(f"UPDATE {table} SET state=json_remove(state, '$.window') WHERE json_valid(state);\n"
                    for table in ("agent_conversation_cli_contexts", "room_cli_sessions") if table in tables)
    conn.executescript(f"BEGIN;\n{clear}PRAGMA user_version = 122;\nCOMMIT;\n")


_MIGRATIONS[122] = _forget_saved_cli_windows

_NEON_WINDOW = """
UPDATE spend SET context_window=1048576
WHERE context_window IS NOT 1048576 AND model LIKE 'cli:gemini:gemini-4-neon%'
  AND substr(model, 1, instr(model || '?', '?') - 1) IN (
    'cli:gemini:gemini-4-neon', 'cli:gemini:gemini-4-neon-none', 'cli:gemini:gemini-4-neon-minimal',
    'cli:gemini:gemini-4-neon-low', 'cli:gemini:gemini-4-neon-medium', 'cli:gemini:gemini-4-neon-high',
    'cli:gemini:gemini-4-neon-xhigh', 'cli:gemini:gemini-4-neon-max');
"""

_MIGRATIONS[123] = f"""
BEGIN;
{_NEON_WINDOW}
PRAGMA user_version = 123;
COMMIT;
"""

_MIGRATIONS[124] = _MIGRATIONS[123].replace("user_version = 123", "user_version = 124")

_MIGRATIONS[125] = f"""
BEGIN;
ALTER TABLE vault_entries RENAME TO vault_entries_previous;
CREATE TABLE vault_entries (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('login','contact','card','key')),
    label TEXT NOT NULL,
    hint TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL DEFAULT '',
    credential TEXT NOT NULL
);
INSERT INTO vault_entries(rowid,id,kind,label,hint,origin,credential)
SELECT rowid,id,kind,label,hint,origin,credential FROM vault_entries_previous;
DROP TABLE vault_entries_previous;
{_NEON_WINDOW}
PRAGMA user_version = 125;
COMMIT;
"""

_MIGRATIONS[126] = """
BEGIN;
DROP TABLE IF EXISTS calendar_events;
PRAGMA user_version = 126;
COMMIT;
"""

_MIGRATIONS[129] = """
BEGIN;
ALTER TABLE conversations ADD COLUMN task INTEGER NOT NULL DEFAULT 0 CHECK(task IN (0, 1));
DROP INDEX one_standard_conversation;
CREATE UNIQUE INDEX one_standard_conversation ON conversations(member_id) WHERE kind = 'standard' AND task = 0;
CREATE TRIGGER task_owner_insert BEFORE INSERT ON conversations
WHEN NEW.task = 1 AND (NEW.member_id != 0 OR NEW.is_default != 0 OR NEW.kind != 'standard')
BEGIN SELECT RAISE(ABORT, 'task conversations belong to Raphael'); END;
CREATE TRIGGER task_owner_update BEFORE UPDATE ON conversations
WHEN NEW.task = 1 AND (NEW.member_id != 0 OR NEW.is_default != 0 OR NEW.kind != 'standard')
BEGIN SELECT RAISE(ABORT, 'task conversations belong to Raphael'); END;
CREATE TABLE proactive_proposals (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('task', 'routine', 'connect')),
    title TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'chat' CHECK(source IN ('chat', 'patrol', 'brief')),
    plan TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'accepted', 'dismissed')),
    task_id INTEGER,
    created_at_ms INTEGER NOT NULL,
    settled_at_ms INTEGER
);
CREATE INDEX proactive_proposals_state ON proactive_proposals(state, created_at_ms DESC);
CREATE TABLE proactive_tasks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    proposal_id INTEGER,
    state TEXT NOT NULL DEFAULT 'planned' CHECK(state IN ('planned', 'running', 'needs', 'done', 'stopped')),
    plan_turn_id INTEGER,
    run_turn_id INTEGER,
    page_id TEXT,
    created_at_ms INTEGER NOT NULL,
    started_at_ms INTEGER,
    finished_at_ms INTEGER
);
CREATE INDEX proactive_tasks_state ON proactive_tasks(state, created_at_ms DESC);
CREATE INDEX proactive_tasks_plan_turn ON proactive_tasks(plan_turn_id) WHERE plan_turn_id IS NOT NULL;
CREATE INDEX proactive_tasks_run_turn ON proactive_tasks(run_turn_id) WHERE run_turn_id IS NOT NULL;
CREATE TABLE proactive_steps (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES proactive_tasks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    goal TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'work' CHECK(kind IN ('work', 'create_member')),
    member_id INTEGER,
    draft TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'todo' CHECK(state IN ('todo', 'running', 'wait', 'done', 'fail')),
    result TEXT NOT NULL DEFAULT '',
    worker_task_id INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    tried TEXT NOT NULL DEFAULT '[]',
    UNIQUE(task_id, position)
);
CREATE INDEX proactive_steps_worker ON proactive_steps(worker_task_id) WHERE worker_task_id IS NOT NULL;
CREATE TRIGGER clear_task_conversation AFTER DELETE ON proactive_tasks BEGIN
  DELETE FROM conversations WHERE id = OLD.conversation_id AND task = 1;
END;
CREATE TABLE connector_suggestions (
    app TEXT PRIMARY KEY,
    dismissed_at_ms INTEGER NOT NULL
);
ALTER TABLE connect_cards ADD COLUMN suggested INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 129;
COMMIT;
"""

_MIGRATIONS[130] = """
BEGIN;
ALTER TABLE proactive_proposals ADD COLUMN liked_at_ms INTEGER;
UPDATE proactive_proposals SET state = 'open', task_id = NULL, settled_at_ms = NULL
WHERE id IN (SELECT proposal_id FROM proactive_tasks WHERE state = 'planned' AND proposal_id IS NOT NULL);
INSERT INTO proactive_proposals (kind, title, reason, source, plan, created_at_ms)
SELECT 'task', t.title, t.goal, 'chat', json_object('steps', (
    SELECT json_group_array(json_object('goal', s.goal, 'note', s.note, 'kind', s.kind, 'member_id', s.member_id,
                                        'draft', CASE WHEN s.draft = '' THEN NULL ELSE json(s.draft) END))
    FROM (SELECT * FROM proactive_steps WHERE task_id = t.id ORDER BY position) AS s)), t.created_at_ms
FROM proactive_tasks AS t WHERE t.state = 'planned' AND t.proposal_id IS NULL;
DELETE FROM proactive_steps WHERE task_id IN (SELECT id FROM proactive_tasks WHERE state = 'planned');
DELETE FROM proactive_tasks WHERE state = 'planned';
PRAGMA user_version = 130;
COMMIT;
"""

_MIGRATIONS[131] = """
BEGIN;
CREATE TABLE proactive_proposals_next (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('task', 'routine', 'connect')),
    title TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'chat' CHECK(source IN ('chat', 'patrol', 'brief')),
    plan TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'accepted', 'skipped', 'dismissed')),
    task_id INTEGER,
    created_at_ms INTEGER NOT NULL,
    settled_at_ms INTEGER,
    liked_at_ms INTEGER
);
INSERT INTO proactive_proposals_next (id, kind, title, reason, source, plan, state, task_id, created_at_ms, settled_at_ms, liked_at_ms)
SELECT id, kind, title, reason, source, plan, state, task_id, created_at_ms, settled_at_ms, liked_at_ms FROM proactive_proposals;
DROP TABLE proactive_proposals;
ALTER TABLE proactive_proposals_next RENAME TO proactive_proposals;
CREATE INDEX proactive_proposals_state ON proactive_proposals(state, created_at_ms DESC);
CREATE TABLE proactive_tasks_next (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
    proposal_id INTEGER,
    state TEXT NOT NULL DEFAULT 'running' CHECK(state IN ('running', 'needs', 'review', 'done', 'cancelled')),
    plan_turn_id INTEGER,
    run_turn_id INTEGER,
    report_turn_id INTEGER,
    created_at_ms INTEGER NOT NULL,
    started_at_ms INTEGER,
    finished_at_ms INTEGER
);
INSERT INTO proactive_tasks_next (id, title, goal, conversation_id, proposal_id, state, plan_turn_id, run_turn_id,
                                  created_at_ms, started_at_ms, finished_at_ms)
SELECT id, title, goal, conversation_id, proposal_id, CASE WHEN state IN ('planned', 'stopped') THEN 'cancelled' ELSE state END,
       plan_turn_id, run_turn_id, created_at_ms, started_at_ms, finished_at_ms FROM proactive_tasks;
DROP TABLE proactive_tasks;
ALTER TABLE proactive_tasks_next RENAME TO proactive_tasks;
CREATE INDEX proactive_tasks_state ON proactive_tasks(state, created_at_ms DESC);
CREATE INDEX proactive_tasks_plan_turn ON proactive_tasks(plan_turn_id) WHERE plan_turn_id IS NOT NULL;
CREATE INDEX proactive_tasks_run_turn ON proactive_tasks(run_turn_id) WHERE run_turn_id IS NOT NULL;
CREATE TRIGGER clear_task_conversation AFTER DELETE ON proactive_tasks BEGIN
  DELETE FROM conversations WHERE id = OLD.conversation_id AND task = 1;
END;
PRAGMA user_version = 131;
COMMIT;
"""

_MIGRATIONS[132] = """
BEGIN;
UPDATE proactive_tasks SET state = 'review', finished_at_ms = NULL WHERE state = 'cancelled';
DELETE FROM agent_messages WHERE kind = 'event' AND CASE WHEN json_valid(text) THEN CASE json_extract(text, '$.type')
    WHEN 'proposal_card' THEN json_extract(text, '$.proposal_id') NOT IN (SELECT id FROM proactive_proposals)
    WHEN 'task_card' THEN json_extract(text, '$.task_id') NOT IN (SELECT id FROM proactive_tasks) END END;
PRAGMA user_version = 132;
COMMIT;
"""

_MIGRATIONS.update(LATER_MIGRATIONS)
LATEST_VERSION = max(_MIGRATIONS)
RECOVERY_POINTS_KEPT = 3


class NewerDatabaseError(RuntimeError):
    pass


class DatabaseRecoveryError(RuntimeError):
    def __init__(self, path: Path, backup: Path | None, reason: str):
        super().__init__(f"Database startup failed: {reason}")
        self.path, self.backup = path, backup


class DatabaseBackupError(DatabaseRecoveryError):
    def __init__(self, path: Path):
        super().__init__(path, None, "backup")


def _sqlite_code(error: BaseException) -> int:
    return getattr(error, "sqlite_errorcode", 0) & 0xff


_RETRYABLE_CODES = frozenset({
    sqlite3.SQLITE_IOERR, sqlite3.SQLITE_FULL, sqlite3.SQLITE_CANTOPEN, sqlite3.SQLITE_READONLY,
    sqlite3.SQLITE_PERM, sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED, sqlite3.SQLITE_NOMEM, sqlite3.SQLITE_INTERRUPT,
})


_RETRYABLE_BACKUP_CODES = frozenset({
    sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED, sqlite3.SQLITE_IOERR, sqlite3.SQLITE_NOMEM, sqlite3.SQLITE_INTERRUPT,
})


_DISK_ERRNOS = frozenset(
    code for name in ("EIO", "ENOSPC", "EDQUOT", "EROFS", "EBUSY", "EAGAIN", "EINTR", "ENOMEM", "EMFILE", "ENFILE",
                      "ETIMEDOUT", "ENODEV", "ENXIO")
    if (code := getattr(errno, name, None)) is not None
)


def _of_the_database_folder(error: OSError, folder: Path) -> bool:
    names = [name for name in (error.filename, error.filename2) if name is not None]
    try:
        return any(folder in Path(os.fsdecode(name)).absolute().parents for name in names)
    except (OSError, ValueError):
        return False


def _retryable_failure(error: BaseException, database: Path | None = None) -> bool:
    if isinstance(error, OSError):
        return error.errno in _DISK_ERRNOS or (database is not None and _of_the_database_folder(error, database.parent))
    return _sqlite_code(error) in _RETRYABLE_CODES


def _recovery_points(path: Path) -> list[Path]:
    pattern = re.compile(re.escape(path.name) + r"\.recovery-\d{20}\.sqlite3")
    try:
        return sorted((file for file in path.parent.iterdir() if pattern.fullmatch(file.name) and file.is_file()),
                      reverse=True)
    except OSError:
        return []


def _recovery_error(path: Path, reason: str) -> DatabaseRecoveryError:
    backups = _recovery_points(path)
    return DatabaseRecoveryError(path, backups[0] if backups else None, reason)


def _clean_recovery_drafts(path: Path) -> None:
    pattern = re.compile(r"(?:\." + re.escape(path.name) + r")?\.recovery-[a-z0-9_]{8}\.tmp(?:-journal|-wal|-shm)?")
    try:
        drafts = [draft for draft in path.parent.iterdir() if pattern.fullmatch(draft.name)]
    except OSError:
        return
    for draft in drafts:
        try:
            draft.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove an unfinished database recovery point")


def _backup_database(conn: sqlite3.Connection, path: Path) -> Path | None:
    if _supported_version(conn) == 0 and conn.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone() is None:
        return None
    previous = _recovery_points(path)
    newest = int(previous[0].name[len(path.name) + len(".recovery-"):-len(".sqlite3")]) if previous else 0
    backup = path.with_name(f"{path.name}.recovery-{max(time.time_ns(), newest + 1):020d}.sqlite3")
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.recovery-", suffix=".tmp", dir=path.parent)
    os.close(descriptor)
    draft = Path(temporary)
    try:
        with closing(sqlite3.connect(draft)) as target:
            conn.backup(target)
            target.execute("PRAGMA journal_mode=DELETE")
        draft.replace(backup)
    finally:
        draft.unlink(missing_ok=True)
    for older in previous[RECOVERY_POINTS_KEPT - 1:]:
        try:
            older.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not rotate a database recovery point")
    return backup


def _supported_version(conn: sqlite3.Connection) -> int:
    (version,) = conn.execute("PRAGMA user_version").fetchone()
    if version > LATEST_VERSION:
        raise NewerDatabaseError(f"Database schema {version} exceeds supported schema {LATEST_VERSION}")
    return version


def connect(path: Path | str, *, reconcile_spend: bool = False) -> sqlite3.Connection:
    file = Path(path).absolute() if path != ":memory:" else None
    conn = None
    try:
        if file is not None:
            _clean_recovery_drafts(file)
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        _supported_version(conn)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA cache_size=-16384")
        migrate(conn)
        if reconcile_spend:
            from .spend import SpendTracker

            SpendTracker(conn).reconcile()
    except BaseException as error:
        if conn is not None:
            conn.close()
        if file is not None and _sqlite_code(error) in (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB):
            raise _recovery_error(file, "integrity") from error
        raise
    return conn


def migrate(conn: sqlite3.Connection) -> None:
    version = _supported_version(conn)
    from ..memory.terms import index_terms
    conn.create_function("raphael_search_pairs", 1, lambda text: index_terms(text or "", "", "").pairs, deterministic=True)
    conn.create_function("raphael_search_chars", 1, lambda text: index_terms(text or "", "", "").chars, deterministic=True)
    backup = None
    if version < LATEST_VERSION:
        filename = conn.execute("PRAGMA database_list").fetchone()[2]
        if filename:
            file = Path(filename)
            conn.commit()
            try:
                backup = _backup_database(conn, file)
            except Exception as error:
                if _sqlite_code(error) in _RETRYABLE_BACKUP_CODES:
                    raise
                raise DatabaseBackupError(file) from error
    for target in sorted(target for target in _MIGRATIONS if version < target <= LATEST_VERSION):
        step = _MIGRATIONS[target]
        began = time.perf_counter()
        try:
            if callable(step):
                step(conn)
            else:
                conn.executescript(step)
        except Exception as error:
            conn.rollback()
            if filename and not _retryable_failure(error, file):
                raise DatabaseRecoveryError(file, backup, f"migration {target}") from error
            raise
        except BaseException:
            conn.rollback()
            raise
        logger.info("Startup migration=%d elapsed_ms=%.1f", target, (time.perf_counter() - began) * 1000)
