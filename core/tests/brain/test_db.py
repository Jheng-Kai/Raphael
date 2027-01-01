import errno
import json
import logging
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import pytest

from raphael_core.brain import db
from raphael_core.brain.dictionary import DictionaryStore, Learned
from raphael_core.brain.history import HistoryStore
from raphael_core.brain.settings import SettingsStore

from .conftest import item


def test_migration_has_reopenable_recovery_point(tmp_path, monkeypatch):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        with conn:
            conn.execute("CREATE TABLE recovery_sample(value TEXT)")
            conn.execute("INSERT INTO recovery_sample VALUES ('preserve me')")

    previous = set(tmp_path.glob("memory.db.recovery-*.sqlite3"))

    def failed_migration(conn):
        conn.execute("INSERT INTO recovery_sample VALUES ('migration write')")
        raise sqlite3.OperationalError("forced migration failure")

    monkeypatch.setitem(db._MIGRATIONS, version + 1, failed_migration)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.connect(path)
    backups = list(set(tmp_path.glob("memory.db.recovery-*.sqlite3")) - previous)
    assert len(backups) == 1
    assert failure.value.backup == backups[0]
    with closing(sqlite3.connect(backups[0])) as backup:
        assert backup.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        assert backup.execute("PRAGMA user_version").fetchone()[0] == version
        assert backup.execute("SELECT value FROM recovery_sample").fetchall() == [("preserve me",)]


def test_each_migration_keeps_only_the_three_newest_recovery_points(tmp_path, monkeypatch):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    def fail(conn):
        raise sqlite3.OperationalError("Migration could not finish")

    monkeypatch.setitem(db._MIGRATIONS, version + 1, fail)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    made = []
    for _ in range(5):
        with pytest.raises(db.DatabaseRecoveryError) as failure:
            db.connect(path)
        made.append(failure.value.backup)
    assert sorted(tmp_path.glob("memory.db.recovery-*.sqlite3")) == sorted(made[-3:])


@pytest.mark.parametrize("precreate", [False, True])
def test_fresh_database_creates_no_recovery_point(tmp_path, precreate):
    path = tmp_path / "memory.db"
    if precreate:
        path.touch()

    with closing(db.connect(path)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION

    assert not list(tmp_path.glob("memory.db.recovery-*.sqlite3"))


def test_corrupt_database_refuses_to_open_without_touching_files(tmp_path):
    path = tmp_path / "memory.db"
    original = b"not a valid SQLite database"
    path.write_bytes(original)

    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.connect(path)
    assert failure.value.path == path
    assert failure.value.backup is None
    assert {file.name: file.read_bytes() for file in tmp_path.iterdir()} == {path.name: original}


def test_locked_database_can_be_retried_after_the_writer_releases_it(tmp_path, monkeypatch):
    path = tmp_path / "memory.db"
    original_connect = sqlite3.connect
    with closing(original_connect(path)) as writer:
        writer.execute(f"PRAGMA user_version={db.LATEST_VERSION}")
        writer.execute("BEGIN EXCLUSIVE")
        monkeypatch.setattr(sqlite3, "connect", lambda source, **kwargs: original_connect(source, timeout=0, **kwargs))
        with pytest.raises(sqlite3.OperationalError) as failure:
            db.connect(path)
        assert failure.value.sqlite_errorcode == sqlite3.SQLITE_BUSY
        writer.rollback()
    with closing(db.connect(path)) as reopened:
        assert reopened.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION


def _failing_migration(tmp_path, monkeypatch, code):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    def migration(conn):
        error = sqlite3.OperationalError("migration failed")
        if code is not None:
            error.sqlite_errorcode = code
        raise error

    monkeypatch.setitem(db._MIGRATIONS, version + 1, migration)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    return path


@pytest.mark.parametrize("code", [
    sqlite3.SQLITE_IOERR, sqlite3.SQLITE_IOERR_WRITE, sqlite3.SQLITE_FULL, sqlite3.SQLITE_CANTOPEN,
    sqlite3.SQLITE_READONLY, sqlite3.SQLITE_PERM, sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED,
])
def test_a_transient_migration_error_remains_retryable(tmp_path, monkeypatch, code):
    path = _failing_migration(tmp_path, monkeypatch, code)
    with pytest.raises(sqlite3.OperationalError) as failure:
        db.connect(path)
    assert not isinstance(failure.value, db.DatabaseRecoveryError)
    assert failure.value.sqlite_errorcode == code


@pytest.mark.parametrize("code", [
    None, sqlite3.SQLITE_ERROR, sqlite3.SQLITE_CONSTRAINT, sqlite3.SQLITE_CONSTRAINT_UNIQUE,
    sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB,
])
def test_a_logic_or_corruption_migration_error_needs_recovery(tmp_path, monkeypatch, code):
    path = _failing_migration(tmp_path, monkeypatch, code)
    with pytest.raises(db.DatabaseRecoveryError):
        db.connect(path)


def _migration_raising(tmp_path, monkeypatch, make_error):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    def migration(conn):
        raise make_error(path)

    monkeypatch.setitem(db._MIGRATIONS, version + 1, migration)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    return path


@pytest.mark.parametrize("make_error", [
    lambda path: OSError(errno.EIO, "Input/output error"),
    lambda path: OSError(errno.ENOSPC, "No space left on device"),
    lambda path: PermissionError(errno.EACCES, "Permission denied", str(path)),
    lambda path: FileNotFoundError(errno.ENOENT, "No such file", str(path.with_name(path.name + "-wal"))),
], ids=["io", "full", "denied-database-file", "missing-database-sidecar"])
def test_a_disk_error_of_the_database_during_a_migration_remains_retryable(tmp_path, monkeypatch, make_error):
    path = _migration_raising(tmp_path, monkeypatch, make_error)
    with pytest.raises(OSError) as failure:
        db.connect(path)
    assert not isinstance(failure.value, db.DatabaseRecoveryError)


@pytest.mark.parametrize("make_error", [
    lambda path: FileNotFoundError(errno.ENOENT, "No such file", "elsewhere/data.json"),
    lambda path: PermissionError(errno.EACCES, "Permission denied", "elsewhere/data.json"),
    lambda path: OSError("a bug of the migration"),
], ids=["missing-other-file", "denied-other-file", "no-errno"])
def test_an_os_error_of_the_migration_code_needs_recovery(tmp_path, monkeypatch, make_error):
    path = _migration_raising(tmp_path, monkeypatch, make_error)
    with pytest.raises(db.DatabaseRecoveryError):
        db.connect(path)


def test_startup_removes_stale_recovery_drafts(tmp_path):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)):
        pass
    drafts = [
        tmp_path / ".recovery-1234_abz.tmp",
        tmp_path / ".recovery-1234_abz.tmp-journal",
        tmp_path / ".memory.db.recovery-1234_abz.tmp",
        tmp_path / ".memory.db.recovery-1234_abz.tmp-wal",
    ]
    other = tmp_path / ".recovery-not-a-draft.tmp"
    for file in (*drafts, other):
        file.write_bytes(b"example")

    with closing(db.connect(path)):
        pass

    assert [draft for draft in drafts if draft.exists()] == []
    assert other.read_bytes() == b"example"


def test_backup_write_failure_leaves_the_schema_untouched(tmp_path, monkeypatch):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    original_connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def backup(self, *args, **kwargs):
            raise OSError("Backup disk is full")

    def open_connection(source, **kwargs):
        if source == path:
            kwargs["factory"] = Connection
        return original_connect(source, **kwargs)

    def migration(conn):
        pytest.fail("A migration began without a backup")

    monkeypatch.setattr(sqlite3, "connect", open_connection)
    monkeypatch.setitem(db._MIGRATIONS, version + 1, migration)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    with pytest.raises(db.DatabaseBackupError) as failure:
        db.connect(path)
    assert failure.value.path == path and failure.value.backup is None
    assert isinstance(failure.value, db.DatabaseRecoveryError)
    assert isinstance(failure.value.__cause__, OSError) and "Backup disk is full" in str(failure.value.__cause__)
    with closing(original_connect(path)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == version


def _backup_failing_with(tmp_path, monkeypatch, code):
    path = tmp_path / "memory.db"
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    original_connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def backup(self, *args, **kwargs):
            error = sqlite3.OperationalError("the backup failed")
            error.sqlite_errorcode = code
            raise error

    def open_connection(source, **kwargs):
        if source == path:
            kwargs["factory"] = Connection
        return original_connect(source, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", open_connection)
    monkeypatch.setitem(db._MIGRATIONS, version + 1, lambda conn: None)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    return path


@pytest.mark.parametrize("code", [
    sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED, sqlite3.SQLITE_IOERR, sqlite3.SQLITE_IOERR_WRITE,
    sqlite3.SQLITE_NOMEM, sqlite3.SQLITE_INTERRUPT,
])
def test_a_backup_that_meets_a_lock_remains_retryable(tmp_path, monkeypatch, code):
    path = _backup_failing_with(tmp_path, monkeypatch, code)
    with pytest.raises(sqlite3.OperationalError) as failure:
        db.connect(path)
    assert not isinstance(failure.value, db.DatabaseRecoveryError)


@pytest.mark.parametrize("code", [sqlite3.SQLITE_FULL, sqlite3.SQLITE_READONLY, sqlite3.SQLITE_CANTOPEN])
def test_a_backup_that_cannot_be_written_shows_the_backup_screen(tmp_path, monkeypatch, code):
    path = _backup_failing_with(tmp_path, monkeypatch, code)
    with pytest.raises(db.DatabaseBackupError) as failure:
        db.connect(path)
    assert failure.value.path == path and failure.value.backup is None


def test_os_open_error_remains_retryable(tmp_path):
    path = tmp_path / "memory.db"
    path.mkdir()
    with pytest.raises(sqlite3.OperationalError) as failure:
        db.connect(path)
    assert not isinstance(failure.value, db.DatabaseRecoveryError)
    assert db._sqlite_code(failure.value) == sqlite3.SQLITE_CANTOPEN
    path.rmdir()
    with closing(db.connect(path)) as reopened:
        assert reopened.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION


@pytest.mark.parametrize("extended_path", [False, pytest.param(True, marks=pytest.mark.skipif(
    sys.platform != "win32", reason="Windows extended paths"
))])
def test_newer_database_is_refused_before_switching_to_wal(tmp_path, extended_path):
    path = tmp_path / "newer.db"
    with closing(sqlite3.connect(path)) as conn:
        conn.execute(f"PRAGMA user_version = {db.LATEST_VERSION + 1}")
        with pytest.raises(db.NewerDatabaseError):
            db.migrate(conn)

    original = path.read_bytes()
    open_path = Path("\\\\?\\" + str(path)) if extended_path else path
    with pytest.raises(db.NewerDatabaseError):
        db.connect(open_path)
    assert list(tmp_path.iterdir()) == [path]
    assert path.read_bytes() == original


def test_newer_schema_still_in_the_write_ahead_log_is_refused(tmp_path):
    path = tmp_path / "newer.db"
    with closing(sqlite3.connect(path)) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute(f"PRAGMA user_version = {db.LATEST_VERSION + 1}")
        assert int.from_bytes(path.read_bytes()[60:64], "big") <= db.LATEST_VERSION
        with pytest.raises(db.NewerDatabaseError):
            db.connect(path)
    with closing(sqlite3.connect(path)) as reader:
        assert reader.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION + 1


def test_startup_migration_logging_only_records_executed_steps(caplog, tmp_path):
    path = tmp_path / 'startup.db'
    with caplog.at_level(logging.INFO, logger=db.__name__):
        conn = db.connect(path)
        conn.close()
        logs = [record for record in caplog.records if record.msg.startswith('Startup migration=')]
        assert [record.args[0] for record in logs] == sorted(db._MIGRATIONS)
        assert all(record.args[1] >= 0 for record in logs)
        caplog.clear()
        conn = db.connect(path)
        conn.close()
        assert not caplog.records


@pytest.mark.parametrize('query,params', [
    ("SELECT id FROM worker_tasks WHERE mode IS NOT NULL AND source_turn_id IN (?,?) ORDER BY id", (1, 2)),
    ("SELECT id FROM worker_tasks WHERE mode IS NOT NULL AND source_turn_id=? ORDER BY id", (1,)),
    ("SELECT id FROM worker_tasks WHERE member_id=? AND state IN ('queued','running','waiting')", (1,)),
    ("SELECT id FROM worker_tasks WHERE member_id IN (?,?) AND state IN ('queued','running','waiting') ORDER BY id", (0, 1)),
    ("SELECT id FROM worker_tasks WHERE mode IS NOT NULL AND COALESCE(report_room_id,room_id)=? ORDER BY id", (1,)),
    ("SELECT id FROM worker_tasks WHERE mode IS NOT NULL AND COALESCE(report_room_id,room_id)=? AND COALESCE(report_thread_id,thread_id)=? ORDER BY id", (1, 2)),
    ("SELECT id FROM worker_tasks WHERE turn_id IN (?,?)", (1, 2)),
])
def test_startup_task_lookups_use_indexes_after_upgrade(monkeypatch, query, params):
    with monkeypatch.context() as old:
        old.setattr(db, 'LATEST_VERSION', 76)
        conn = db.connect(':memory:')
    with conn:
        conn.execute("INSERT INTO worker_tasks(created_at_ms,state,session_id,language,text) VALUES (1,'done','synthetic','en','untouched')")
    db.migrate(conn)
    try:
        plan = [row['detail'] for row in conn.execute('EXPLAIN QUERY PLAN ' + query, params)]
        assert any('SEARCH worker_tasks USING' in detail for detail in plan), plan
        assert not any('SCAN worker_tasks' in detail for detail in plan), plan
        assert conn.execute('SELECT text FROM worker_tasks').fetchone()[0] == 'untouched'
    finally:
        conn.close()


def test_unread_boundary_migration_preserves_existing_unread_members(monkeypatch, tmp_path):
    path = tmp_path / "unread-before-boundaries.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 56)
        conn = db.connect(path)
    conn.execute("INSERT INTO member_unread(member_id) VALUES (3)")
    conn.commit()
    conn.close()
    conn = db.connect(path)
    assert tuple(conn.execute("SELECT member_id, unread_from FROM member_unread").fetchone()) == (3, None)
    conn.execute("UPDATE member_unread SET unread_from=42 WHERE member_id=3")
    conn.commit()
    db.migrate(conn)
    conn.close()
    conn = db.connect(path)
    assert tuple(conn.execute("SELECT member_id, unread_from FROM member_unread").fetchone()) == (3, 42)
    conn.close()


def test_message_preview_migration_preserves_existing_permission_rows(monkeypatch):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 54)
        conn = db.connect(":memory:")
    with conn:
        conn.execute("INSERT INTO permission_cards(id,turn_id,member_id,source,kind,summary,digest,language,state,created_at_ms,updated_at_ms,expires_at_ms) VALUES ('sample',1,0,'ask','tool','Sample action','sample-digest','en','allowed',1,1,0)")
    db.migrate(conn)
    row = conn.execute("SELECT summary,digest,state,message,descriptor_change FROM permission_cards WHERE id='sample'").fetchone()
    assert tuple(row) == ("Sample action", "sample-digest", "allowed", "{}", 0)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION
    db.migrate(conn)
    assert conn.execute("SELECT COUNT(*) FROM permission_cards").fetchone()[0] == 1
    conn.close()

SCHEMA_V1 = {
    "history": [
        "id INTEGER PK",
        "created_at_ms INTEGER NOT NULL",
        "kind TEXT NOT NULL",
        "raw_text TEXT NOT NULL",
        "text TEXT NOT NULL",
        "cleaned INTEGER NOT NULL",
        "fallback_reason TEXT",
        "target_app TEXT",
        "audio_seconds REAL NOT NULL",
        "stt_ms INTEGER NOT NULL",
        "llm_ms INTEGER NOT NULL",
        "model TEXT",
        "cost_usd REAL NOT NULL DEFAULT 0",
    ],
    "dictionary": [
        "id INTEGER PK",
        "word TEXT NOT NULL",
        "misheard TEXT NOT NULL DEFAULT '[]'",
        "source TEXT NOT NULL DEFAULT 'manual'",
        "created_at_ms INTEGER NOT NULL",
    ],
    "dismissed_suggestions": ["word TEXT PK"],
    "spend": [
        "id INTEGER PK",
        "created_at_ms INTEGER NOT NULL",
        "purpose TEXT NOT NULL",
        "model TEXT",
        "cost_usd REAL NOT NULL",
        "prompt_tokens INTEGER NOT NULL",
        "completion_tokens INTEGER NOT NULL",
    ],
    "settings": ["key TEXT PK", "value TEXT NOT NULL"],
}
SCHEMA_V2 = {**SCHEMA_V1, "history": [*SCHEMA_V1["history"], "stt TEXT"]}
SCHEMA_V3 = {
    **SCHEMA_V2,
    "dictionary_evidence": [
        "word_key TEXT PK NOT NULL",
        "form_key TEXT PK NOT NULL",
        "form TEXT NOT NULL",
        "count INTEGER NOT NULL",
        "status TEXT NOT NULL",
        "updated_at_ms INTEGER NOT NULL",
    ],
}
SCHEMA_V5 = {
    **SCHEMA_V3,
    "agent_turns": [
        "id INTEGER PK",
        "created_at_ms INTEGER NOT NULL",
        "session_id TEXT NOT NULL",
        "question TEXT NOT NULL",
        "route TEXT NOT NULL",
        "prefix TEXT NOT NULL",
        "text TEXT NOT NULL",
        "detail TEXT",
        "status TEXT NOT NULL",
        "cost_usd REAL NOT NULL DEFAULT 0",
    ],
}
SCHEMA_V8 = {
    **SCHEMA_V5,
    "tool_audit": [
        "id INTEGER PK",
        "at_ms INTEGER NOT NULL",
        "server TEXT NOT NULL",
        "tool TEXT NOT NULL",
        "tier TEXT",
        "approver TEXT NOT NULL",
        "outcome TEXT NOT NULL",
    ],
}
SCHEMA_V9 = {
    **{**SCHEMA_V8, "tool_audit": [*SCHEMA_V8["tool_audit"], "task_id INTEGER"]},
    "worker_tasks": [
        "id INTEGER PK",
        "created_at_ms INTEGER NOT NULL",
        "started_at_ms INTEGER",
        "finished_at_ms INTEGER",
        "state TEXT NOT NULL",
        "session_id TEXT NOT NULL",
        "turn_id INTEGER",
        "language TEXT NOT NULL",
        "text TEXT NOT NULL",
        "report_prefix TEXT",
        "report_text TEXT",
        "report_detail TEXT",
        "reason TEXT",
        "model_calls INTEGER NOT NULL DEFAULT 0",
        "tool_calls INTEGER NOT NULL DEFAULT 0",
        "cost_usd REAL NOT NULL DEFAULT 0",
    ],
    "worker_steps": [
        "id INTEGER PK",
        "task_id INTEGER NOT NULL",
        "n INTEGER NOT NULL",
        "at_ms INTEGER NOT NULL",
        "kind TEXT NOT NULL",
        "tool TEXT",
        "server TEXT",
        "tier TEXT",
        "outcome TEXT NOT NULL",
        "cost_usd REAL NOT NULL DEFAULT 0",
        "ms INTEGER NOT NULL DEFAULT 0",
    ],
}
SCHEMA_V10 = {
    **SCHEMA_V9,
    "open_targets": [
        "name_key TEXT PK",
        "url TEXT NOT NULL",
        "uses INTEGER NOT NULL DEFAULT 1",
        "last_used_ms INTEGER NOT NULL",
    ],
}
SCHEMA_V11 = {
    **SCHEMA_V10,
    "agent_turns": [
        *SCHEMA_V10["agent_turns"],
        "source TEXT NOT NULL DEFAULT 'voice'",
        "model TEXT",
    ],
    "worker_steps": [*SCHEMA_V10["worker_steps"], "reason TEXT"],
    "agent_steps": [
        "id INTEGER PK",
        "turn_id INTEGER NOT NULL",
        "n INTEGER NOT NULL",
        "at_ms INTEGER NOT NULL",
        "kind TEXT NOT NULL",
        "tool TEXT NOT NULL",
        "server TEXT",
        "outcome TEXT NOT NULL",
        "ms INTEGER NOT NULL DEFAULT 0",
        "reason TEXT",
    ],
}
SCHEMA_V12 = {
    **SCHEMA_V11,
    "worker_tasks": [
        *SCHEMA_V11["worker_tasks"],
        "announced INTEGER NOT NULL DEFAULT 1",
        "rerun_of INTEGER",
    ],
}
SCHEMA_V13 = {
    **SCHEMA_V12,
    "agent_summary": [
        "id INTEGER PK",
        "text TEXT NOT NULL",
        "through_turn_id INTEGER NOT NULL",
        "updated_at_ms INTEGER NOT NULL",
    ],
    "memory_state": ["key TEXT PK", "value INTEGER NOT NULL"],
    "agent_turns_fts": [" ", " "],
}
SCHEMA_V14 = {
    **SCHEMA_V13,
    "agent_turns": [*SCHEMA_V13["agent_turns"], "attachments TEXT"],
    "agent_steps": [*SCHEMA_V13["agent_steps"], "detail TEXT"],
    "worker_steps": [*SCHEMA_V13["worker_steps"], "detail TEXT"],
}
SCHEMA_V15 = {
    **{name: columns for name, columns in SCHEMA_V14.items() if name != "agent_summary"},
    "agent_turns": [
        *SCHEMA_V14["agent_turns"],
        "member_id INTEGER NOT NULL DEFAULT 0",
        "peer_id INTEGER",
    ],
    "worker_tasks": [
        *SCHEMA_V14["worker_tasks"],
        "member_id INTEGER NOT NULL DEFAULT 0",
        "routine_id INTEGER",
    ],
    "conversation_summaries": [
        "member_id INTEGER PK",
        "text TEXT NOT NULL",
        "through_turn_id INTEGER NOT NULL",
        "updated_at_ms INTEGER NOT NULL",
    ],
    "member_groups": [
        "id INTEGER PK",
        "name TEXT NOT NULL",
        "position INTEGER NOT NULL",
        "sources TEXT NOT NULL DEFAULT '[]'",
    ],
    "members": [
        "id INTEGER PK",
        "name TEXT NOT NULL",
        "role TEXT NOT NULL DEFAULT ''",
        "instructions TEXT NOT NULL DEFAULT ''",
        "avatar TEXT NOT NULL DEFAULT ''",
        "group_id INTEGER",
        "model TEXT NOT NULL DEFAULT ''",
        "position INTEGER NOT NULL",
        "created_at_ms INTEGER NOT NULL",
        "tools TEXT",
    ],
    "routines": [
        "id INTEGER PK",
        "member_id INTEGER NOT NULL",
        "title TEXT NOT NULL",
        "prompt TEXT NOT NULL",
        "schedule TEXT NOT NULL",
        "enabled INTEGER NOT NULL DEFAULT 1",
        "last_run_ms INTEGER",
        "next_run_ms INTEGER",
        "created_at_ms INTEGER NOT NULL",
    ],
    "member_unread": ["member_id INTEGER PK"],
}
SEQUENCE = {"sqlite_sequence"}
SCHEMA_V16 = {
    **SCHEMA_V15,
    "safety_rules": [
        "id INTEGER PK",
        "action TEXT NOT NULL",
        "verdict TEXT NOT NULL",
        "position INTEGER NOT NULL",
    ],
    "safety_state": ["key TEXT PK", "value INTEGER NOT NULL"],
    "worker_questions": [
        "id TEXT PK",
        "task_id INTEGER NOT NULL",
        "member_id INTEGER NOT NULL DEFAULT 0",
        "prefix TEXT NOT NULL",
        "text TEXT NOT NULL",
        "tier TEXT",
        "created_at_ms INTEGER NOT NULL",
        "expires_at_ms INTEGER NOT NULL",
        "remaining_s REAL NOT NULL",
        "state TEXT NOT NULL DEFAULT 'waiting'",
        "answered_at_ms INTEGER",
    ],
}
FTS_SHADOWS = {f"agent_turns_fts_{part}" for part in ("data", "idx", "content", "docsize", "config")}
SCHEMA_V17 = {
    **SCHEMA_V16,
    "agent_messages": ["turn_id INTEGER PK NOT NULL", "seq INTEGER PK NOT NULL", "kind TEXT NOT NULL", "text TEXT NOT NULL", "at_ms INTEGER NOT NULL"],
}
SCHEMA_V19 = {**SCHEMA_V17, "members": [*SCHEMA_V17["members"], "personality TEXT NOT NULL DEFAULT ''"]}
SCHEMA_V20 = {**SCHEMA_V19, "dictation_daily": [
    "day TEXT PK NOT NULL", "dictations INTEGER NOT NULL DEFAULT 0", "words INTEGER NOT NULL DEFAULT 0",
    "audio_seconds REAL NOT NULL DEFAULT 0", "processing_ms INTEGER NOT NULL DEFAULT 0",
    "estimated INTEGER NOT NULL DEFAULT 0", "estimated_words INTEGER NOT NULL DEFAULT 0",
    "estimated_dictations INTEGER NOT NULL DEFAULT 0",
]}
SCHEMA_V21 = {**SCHEMA_V20, "agent_turns": [*SCHEMA_V20["agent_turns"], "quote TEXT"]}
SCHEMA_V22 = {
    **SCHEMA_V21,
    "members": [*SCHEMA_V21["members"], "blurb TEXT NOT NULL DEFAULT ''",
                "reply_style TEXT NOT NULL DEFAULT 'full'", "voice TEXT NOT NULL DEFAULT ''",
                *[f"{field} INTEGER NOT NULL DEFAULT 0" for field in
                  ("read_aloud", "notify", "ask_before_members", "pinned", "hidden")]],
    "member_skills": ["id INTEGER PK", "member_id INTEGER NOT NULL", "name TEXT NOT NULL",
                      "description TEXT NOT NULL", "source TEXT NOT NULL", "enabled INTEGER NOT NULL DEFAULT 1"],
    "member_commands": ["id INTEGER PK", "member_id INTEGER NOT NULL", "name TEXT NOT NULL",
                        "description TEXT NOT NULL", "template TEXT NOT NULL"],
}
SCHEMA_V23 = {**SCHEMA_V22,
    "routine_runs": ["id INTEGER PK", "routine_id INTEGER NOT NULL", "started INTEGER NOT NULL", "scheduled INTEGER", "finished INTEGER", "status TEXT NOT NULL", "turn_id INTEGER", "summary TEXT NOT NULL DEFAULT ''", "cost REAL NOT NULL DEFAULT 0"],
    "rooms": ["id INTEGER PK", "name TEXT NOT NULL", "group_id INTEGER", "created INTEGER NOT NULL", "is_team INTEGER NOT NULL DEFAULT 0"],
    "room_members": ["room_id INTEGER PK NOT NULL", "member_id INTEGER PK NOT NULL"],
    "room_messages": ["id INTEGER PK", "room_id INTEGER NOT NULL", "member_id INTEGER", "text TEXT NOT NULL", "created INTEGER NOT NULL", "request_id TEXT", "attachments TEXT", "reply_to INTEGER", "turn_id INTEGER"],
}
SCHEMA_V24 = {
    **SCHEMA_V23,
    "agent_turns": [*SCHEMA_V23["agent_turns"], "conversation_id INTEGER"],
    "conversations": ["id INTEGER PK", "member_id INTEGER NOT NULL", "title TEXT NOT NULL DEFAULT ''", "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL", "is_default INTEGER NOT NULL DEFAULT 0"],
    "conversation_context_summaries": ["conversation_id INTEGER PK", "text TEXT NOT NULL", "through_turn_id INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL"],
    "agent_conversation_cli_sessions": ["conversation_id INTEGER PK NOT NULL", "brain TEXT PK NOT NULL", "session_id TEXT NOT NULL"],
    "subscription_quotas": ["provider TEXT PK NOT NULL", "reset_at_ms INTEGER", "updated_at_ms INTEGER NOT NULL"],
}
SCHEMA_V25 = {**SCHEMA_V24, "run_metrics": [
    "kind TEXT PK NOT NULL", "run_id INTEGER PK NOT NULL", "started_at_ms INTEGER NOT NULL",
    "finished_at_ms INTEGER", "tokens INTEGER NOT NULL DEFAULT 0", "ai_steps INTEGER NOT NULL DEFAULT 0",
    "model_spans TEXT NOT NULL DEFAULT '[]'",
]}
SCHEMA_V26 = {**SCHEMA_V25, "subscription_allowances": [
    "provider TEXT PK NOT NULL", "period TEXT PK NOT NULL", "remaining_percent REAL", "resets_at INTEGER",
    "status TEXT NOT NULL", "updated_at_ms INTEGER NOT NULL",
]}
SCHEMA_V27 = {
    **SCHEMA_V26,
    "rooms": [*SCHEMA_V26["rooms"], "default_responder TEXT NOT NULL DEFAULT 'auto'"],
    "room_messages": [*SCHEMA_V26["room_messages"], "reply_to_member INTEGER", "kind TEXT NOT NULL DEFAULT 'message'", "origin_message_id INTEGER", "exchange_settled INTEGER NOT NULL DEFAULT 0"],
    "room_exchanges": [
        "origin_message_id INTEGER PK", "room_id INTEGER NOT NULL", "state TEXT NOT NULL", "language TEXT NOT NULL",
        "pending TEXT", "active_turn INTEGER", "turns_taken INTEGER NOT NULL DEFAULT 0", "spoken TEXT NOT NULL DEFAULT '[]'",
        "hops INTEGER NOT NULL DEFAULT 0", "chime_ins INTEGER NOT NULL DEFAULT 0", "cost REAL NOT NULL DEFAULT 0",
        "stop_requested INTEGER NOT NULL DEFAULT 0", "wrapup_sent INTEGER NOT NULL DEFAULT 0", "reason TEXT NOT NULL DEFAULT ''",
    ],
}
LATEST = 135


def test_v122_forgets_every_saved_cli_window_and_keeps_the_rest_of_each_saved_context(monkeypatch, tmp_path):
    path = tmp_path / "guessed-windows.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 121)
        conn = db.connect(path)
    conn.execute("CREATE TABLE agent_conversation_cli_contexts (conversation_id INTEGER, brain TEXT, session_id TEXT, state TEXT)")
    conn.executemany("INSERT INTO agent_conversation_cli_contexts VALUES (?, ?, ?, ?)", [
        (1, "cli:gemini:gemini-4-neon-medium", "old", json.dumps({"turn": 9, "tokens": 70_000, "window": 64_000})),
        (2, "cli:claude:opus", "kept", json.dumps({"turn": 3, "tokens": 1_000}))])
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    states = {row[0]: json.loads(row[1]) for row in upgraded.execute("SELECT session_id, state FROM agent_conversation_cli_contexts")}
    assert states == {"old": {"turn": 9, "tokens": 70_000}, "kept": {"turn": 3, "tokens": 1_000}}
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    upgraded.close()


def test_v123_every_neon_request_through_antigravity_reads_the_1m_window_and_no_other_request_changes(monkeypatch, tmp_path):
    path = tmp_path / "api-window.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 122)
        conn = db.connect(path)
    conn.executemany("INSERT INTO spend (created_at_ms, purpose, model, cost_usd, prompt_tokens, completion_tokens, context_window) VALUES (1, 'agent', ?, 0, 10, 1, ?)", [
        ("cli:gemini:gemini-4-neon-xhigh", 1_048_576), ("cli:gemini:gemini-4-neon-medium", 64_000), ("cli:gemini:gemini-4-neon-high", None),
        ("api:google:gemini-4-neon", 1_048_576), ("cli:gemini:gemini-4-carbon-high", 1_048_576), ("cli:claude:opus", 1_000_000)])
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    assert dict(upgraded.execute("SELECT model, context_window FROM spend").fetchall()) == {
        "cli:gemini:gemini-4-neon-xhigh": 1_048_576, "cli:gemini:gemini-4-neon-medium": 1_048_576, "cli:gemini:gemini-4-neon-high": 1_048_576,
        "api:google:gemini-4-neon": 1_048_576, "cli:gemini:gemini-4-carbon-high": 1_048_576, "cli:claude:opus": 1_000_000}
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    upgraded.close()


def test_v124_brings_neon_requests_an_earlier_123_set_to_512k_back_to_1m_and_no_other_request_changes(monkeypatch, tmp_path):
    path = tmp_path / "earlier-123.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 123)
        conn = db.connect(path)
    conn.executemany("INSERT INTO spend (created_at_ms, purpose, model, cost_usd, prompt_tokens, completion_tokens, context_window) VALUES (1, 'agent', ?, 0, 10, 1, ?)", [
        ("cli:gemini:gemini-4-neon-xhigh", 524_288), ("cli:gemini:gemini-4-neon-high", 524_288),
        ("api:google:gemini-4-neon", 1_048_576), ("cli:gemini:gemini-4-carbon-medium", 1_048_576), ("cli:codex:gpt-6-sol", 1_050_000)])
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    assert dict(upgraded.execute("SELECT model, context_window FROM spend").fetchall()) == {
        "cli:gemini:gemini-4-neon-xhigh": 1_048_576, "cli:gemini:gemini-4-neon-high": 1_048_576,
        "api:google:gemini-4-neon": 1_048_576, "cli:gemini:gemini-4-carbon-medium": 1_048_576, "cli:codex:gpt-6-sol": 1_050_000}
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    upgraded.close()


def test_v125_every_vault_entry_becomes_the_whole_teams_with_its_saved_value_and_no_switch(monkeypatch, tmp_path):
    path = tmp_path / "per-member-vault.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 124)
        conn = db.connect(path)
    conn.executemany("INSERT INTO vault_entries(id,kind,label,hint,origin,members,credential,enabled) VALUES (?,?,?,?,?,?,?,?)", [
        ("raphael-key", "key", "N8N_API_KEY", "Workflows", "", "[0]", "computer-entry:raphael-key", 1),
        ("off-login", "login", "Shop", "Buying", "https://shop.example", '"all"', "computer-entry:off-login", 0),
        ("chosen-card", "card", "Company", "", "", "[3, 5]", "computer-entry:chosen-card", 1)])
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert describe_columns(upgraded, "vault_entries") == SCHEMA_V125["vault_entries"]
    assert [tuple(row) for row in upgraded.execute("SELECT id,kind,label,hint,origin,credential FROM vault_entries ORDER BY id")] == [
        ("chosen-card", "card", "Company", "", "", "computer-entry:chosen-card"),
        ("off-login", "login", "Shop", "Buying", "https://shop.example", "computer-entry:off-login"),
        ("raphael-key", "key", "N8N_API_KEY", "Workflows", "", "computer-entry:raphael-key")]
    upgraded.close()


@pytest.mark.parametrize("version", range(120, 125))
def test_v125_keeps_vault_key_order_and_spend_on_disk(monkeypatch, tmp_path, version, memory_keyring):
    from raphael_core.computer.vault_entries import VaultEntries
    from raphael_core.integrations.vault import CredentialVault

    path = tmp_path / "team.db"
    vault = CredentialVault()
    rows = [("z", "key", "TEAM_KEY"), ("a", "key", "TEAM_KEY"), ("b", "key", "OTHER_KEY"),
            ("c", "login", "TEAM_KEY"), ("d", "contact", "TEAM_KEY"), ("e", "card", "TEAM_KEY")]
    values = {"z": {"value": "prior"}, "a": {"value": "latest"}, "b": {"value": "other"},
              "c": {"username": "operator", "password": "fixture-password"},
              "d": {"name": "Office", "address": "1 Road", "phone": "", "email": ""},
              "e": {"name": "Travel", "number": "fixture-number", "expiry": "", "cvc": ""}}
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", version)
        with closing(db.connect(path)) as conn, conn:
            for index, (identifier, kind, label) in enumerate(rows):
                vault.set(identifier, json.dumps(values[identifier]))
                conn.execute("INSERT INTO vault_entries(id,kind,label,members,credential) VALUES (?,?,?,?,?)",
                             (identifier, kind, label, json.dumps([index]), identifier))
            if version >= 121:
                conn.execute("UPDATE vault_entries SET enabled=0 WHERE id='a'")
            conn.executemany("INSERT INTO spend(created_at_ms,purpose,model,cost_usd,context_window,prompt_tokens,completion_tokens) VALUES (1,'agent',?,0.5,?,12,3)",
                             [("cli:gemini:gemini-4-neon-medium", 1_048_576 if version == 124 else 524_288),
                              ("cli:claude:opus", 200_000)])
    with closing(sqlite3.connect(path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA reverse_unordered_selects=ON")
        db.migrate(conn)
        assert [(r["id"], r["credential"]) for r in conn.execute("SELECT * FROM vault_entries ORDER BY rowid")] == [
            (identifier, identifier) for identifier, _, _ in rows]
    for _ in range(2):
        with closing(db.connect(path)) as conn:
            entries = VaultEntries(vault, conn=conn)
            assert entries.key_entry("TEAM_KEY")["id"] == "a"
            assert {row["id"] for row in entries.entries()} == set("abcde")
            assert not vault.has("z") and len(memory_keyring.credentials) == 5
            assert all(entries.reveal(key) == values[key] for key in "abcde")
            assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
            assert list(map(tuple, conn.execute("SELECT cost_usd,context_window FROM spend ORDER BY id"))) == [
                (0.5, 1_048_576), (0.5, 200_000)]


@pytest.mark.parametrize("version", [122, 123, 124])
def test_saved_neon_window_matches_the_model_as_well_as_its_effort(monkeypatch, tmp_path, version):
    path = tmp_path / "neon.db"
    models = ["cli:gemini:gemini-4-neon", "cli:gemini:gemini-4-neon?effort=low", "cli:gemini:gemini-4-neon-pro"]
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", version)
        with closing(db.connect(path)) as conn, conn:
            conn.executemany("INSERT INTO spend(created_at_ms,purpose,model,cost_usd,context_window,prompt_tokens,completion_tokens) VALUES (1,'agent',?,0,?,12,3)",
                             zip(models, (524_288, 524_288, 2_000_000)))
    with closing(db.connect(path)) as conn:
        assert dict(conn.execute("SELECT model,context_window FROM spend")) == dict(zip(models, (1_048_576, 1_048_576, 2_000_000)))


def test_v59_existing_tasks_default_to_no_artifact_and_keep_their_reports(monkeypatch, tmp_path):
    from raphael_core.background.tasks import TaskStore
    path = tmp_path / "before-artifact-flag.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 58)
        conn = db.connect(path)
    task_id = conn.execute("INSERT INTO worker_tasks(created_at_ms,state,session_id,language,text,done_when,report_text) "
                          "VALUES (1,'done','sample','en','Review','Read the file','Existing review')").lastrowid
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    task = TaskStore(upgraded).get(task_id)
    assert not task.requires_artifact and task.report_text == "Existing review" and task.state == "done"
    upgraded.close()
    reopened = db.connect(path)
    assert not TaskStore(reopened).get(task_id).requires_artifact
    reopened.close()


def test_v41_room_membership_guard_follows_the_unique_chief(conn):
    from raphael_core.members.store import MemberStore
    store = MemberStore(conn)
    chief = store.create_member(name="Alice")
    with conn:
        room = conn.execute("INSERT INTO rooms(name,created) VALUES ('Review',1)").lastrowid
        conn.executemany("INSERT INTO room_members(room_id,member_id) VALUES (?,?)", [(room, 0), (room, chief.id)])
    store.set_primary(chief.id)
    with conn:
        conn.execute("DELETE FROM room_members WHERE room_id=? AND member_id=0", (room,))
    with pytest.raises(sqlite3.IntegrityError, match="chief cannot leave"):
        with conn:
            conn.execute("DELETE FROM room_members WHERE room_id=? AND member_id=?", (room, chief.id))
    assert store.delete_member(chief.id)
    assert store.primary_id() == 0


def test_v25_preserves_conversations_and_quotas_and_cleans_deleted_run_metrics(tmp_path):
    path = tmp_path / "v24.db"
    raw = sqlite3.connect(path)
    for version in range(1, 25):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO subscription_quotas VALUES ('claude', 9999999999999, 100)")
    raw.execute("INSERT INTO agent_turns (session_id,question,route,prefix,text,status,created_at_ms,conversation_id) SELECT 's','Kept','answer','','ok','done',100,id FROM conversations WHERE member_id=0")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert migrated.execute("SELECT provider FROM subscription_quotas").fetchone()[0] == "claude"
    turn = migrated.execute("SELECT id,conversation_id FROM agent_turns").fetchone()
    assert migrated.execute("SELECT id FROM conversations WHERE id=?", (turn[1],)).fetchone()
    migrated.execute("INSERT INTO run_metrics VALUES('turn',?,100,200,5,1,'[]')", (turn[0],))
    migrated.execute("DELETE FROM agent_turns WHERE id=?", (turn[0],))
    assert migrated.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 0
    migrated.close()


SCHEMA_V28 = {**SCHEMA_V27, "conversations": [*SCHEMA_V27["conversations"], "kind TEXT NOT NULL DEFAULT 'standard'"]}
SCHEMA_V29 = {
    **SCHEMA_V28,
    "rooms": [*SCHEMA_V28["rooms"], "membership_state TEXT NOT NULL DEFAULT 'ready'", "creation_request_id TEXT"],
    "room_messages": [*SCHEMA_V28["room_messages"], "thread_id INTEGER"],
    "agent_turns": [*SCHEMA_V28["agent_turns"], "scope TEXT NOT NULL DEFAULT 'private'", "room_id INTEGER", "thread_id INTEGER", "source_turn_id INTEGER"],
    "worker_tasks": [*SCHEMA_V28["worker_tasks"], "scope TEXT NOT NULL DEFAULT 'private'", "room_id INTEGER", "thread_id INTEGER"],
    "room_threads": ["id INTEGER PK", "room_id INTEGER NOT NULL", "title TEXT NOT NULL DEFAULT ''", "created INTEGER NOT NULL"],
    "scope_migrations": ["turn_id INTEGER PK", "original TEXT NOT NULL", "disposition TEXT NOT NULL", "reason TEXT NOT NULL"],
    "room_membership_migrations": ["room_id INTEGER PK", "original_members TEXT NOT NULL", "disposition TEXT NOT NULL"],
    "scope_context_archive": ["kind TEXT NOT NULL", "original TEXT NOT NULL"],
}
SCHEMA_V30 = {
    **SCHEMA_V29,
    "rooms": [*SCHEMA_V29["rooms"], "roles TEXT NOT NULL DEFAULT '{}'"],
    "room_exchanges": [*SCHEMA_V29["room_exchanges"], "routing TEXT NOT NULL DEFAULT '{}'"],
    "room_reply_intents": [
        "id INTEGER PK", "origin_message_id INTEGER NOT NULL", "source_message_id INTEGER NOT NULL",
        "recipient_id INTEGER NOT NULL", "recipient_name TEXT NOT NULL", "state TEXT NOT NULL DEFAULT 'queued'",
        "reason TEXT NOT NULL DEFAULT ''", "turn_id INTEGER",
    ],
}
SCHEMA_V31 = {
    **SCHEMA_V30,
    'worker_tasks': [*SCHEMA_V30['worker_tasks'], 'parent_task_id INTEGER','root_task_id INTEGER',
        'stage_id TEXT','from_member_id INTEGER','source_turn_id INTEGER','model_ref TEXT','mode TEXT',
        "done_when TEXT NOT NULL DEFAULT ''",'idempotency_key TEXT','ready_at_ms INTEGER',
        "dispatch_policy TEXT NOT NULL DEFAULT 'immediate'","schedule_provenance TEXT NOT NULL DEFAULT '{}'",'continuation TEXT'],
    'task_executions': ['id INTEGER PK','task_id INTEGER NOT NULL','attempt INTEGER NOT NULL','state TEXT NOT NULL',
        'effective_model TEXT','started_at_ms INTEGER NOT NULL','ended_at_ms INTEGER','outcome TEXT'],
    'task_outbox': ['event_id TEXT PK','task_id INTEGER NOT NULL','type TEXT NOT NULL','destination_turn_id INTEGER NOT NULL',
        'room_id INTEGER','thread_id INTEGER','created_at_ms INTEGER NOT NULL','delivered_at_ms INTEGER','disposition TEXT'],
    'task_inbox': ['event_id TEXT PK','parent_task_id INTEGER','consumed_at_ms INTEGER'],
    'task_evidence': ['id INTEGER PK','task_id INTEGER NOT NULL','tool_call_id TEXT NOT NULL','kind TEXT NOT NULL',
        'uri TEXT NOT NULL','digest TEXT NOT NULL','mime TEXT NOT NULL','scope TEXT NOT NULL','verified_at_ms INTEGER NOT NULL','verdict TEXT NOT NULL'],
}


SCHEMA_V32 = {
    **SCHEMA_V31,
    'worker_tasks': [*SCHEMA_V31['worker_tasks'], 'generation INTEGER NOT NULL DEFAULT 0'],
    'task_evidence': [*SCHEMA_V31['task_evidence'], 'workspace TEXT'],
    'task_stage_owners': ['scope_key TEXT PK NOT NULL', 'stage_id TEXT PK NOT NULL',
        'owner_task_id INTEGER NOT NULL', "state TEXT NOT NULL DEFAULT 'queued'", "reason TEXT NOT NULL DEFAULT ''"],
}
SCHEMA_V33 = SCHEMA_V32
SCHEMA_V34 = {**SCHEMA_V33, "rooms": [*SCHEMA_V33["rooms"], "meeting_pending INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V35 = {**SCHEMA_V34, "room_exchanges": [*SCHEMA_V34["room_exchanges"], "meeting INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V36 = {**SCHEMA_V35, "connect_cards": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER",
    "app TEXT NOT NULL", "language TEXT NOT NULL", "reconnect INTEGER NOT NULL DEFAULT 0", "state TEXT NOT NULL",
    "error TEXT NOT NULL DEFAULT ''", "tool_count INTEGER", "done TEXT NOT NULL DEFAULT '[]'",
    "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL", "expires_at_ms INTEGER NOT NULL",
    "resumed_at_ms INTEGER"]}
SCHEMA_V37 = {**SCHEMA_V36, "secret_cards": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER",
    "server_id TEXT NOT NULL", "kind TEXT NOT NULL", "secret TEXT NOT NULL", "name TEXT NOT NULL",
    "language TEXT NOT NULL", "state TEXT NOT NULL", "error TEXT NOT NULL DEFAULT ''",
    "attempts INTEGER NOT NULL DEFAULT 0", "done TEXT NOT NULL DEFAULT '[]'",
    "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL", "expires_at_ms INTEGER NOT NULL",
    "resumed_at_ms INTEGER"],
    "handback_cards": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "seq INTEGER NOT NULL", "member_id INTEGER NOT NULL",
    "conversation_id INTEGER", "run_id TEXT NOT NULL", "reason TEXT NOT NULL", "app TEXT NOT NULL DEFAULT ''",
    "language TEXT NOT NULL", "state TEXT NOT NULL", "error TEXT NOT NULL DEFAULT ''",
    "note TEXT NOT NULL DEFAULT ''", "done TEXT NOT NULL DEFAULT '[]'", "created_at_ms INTEGER NOT NULL",
    "updated_at_ms INTEGER NOT NULL", "expires_at_ms INTEGER NOT NULL", "returned_at_ms INTEGER"]}
SCHEMA_V38 = {**SCHEMA_V37,
    "safety_rules": [*SCHEMA_V37["safety_rules"], "scope TEXT NOT NULL DEFAULT ''"],
    "members": [*SCHEMA_V37["members"], "draft_first INTEGER NOT NULL DEFAULT 1"],
    "permission_cards": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER",
    "source TEXT NOT NULL", "kind TEXT NOT NULL", "service TEXT NOT NULL DEFAULT ''", "tool TEXT NOT NULL DEFAULT ''",
    "summary TEXT NOT NULL", "reason TEXT NOT NULL DEFAULT ''", "digest TEXT NOT NULL", "always INTEGER NOT NULL DEFAULT 0",
    "language TEXT NOT NULL", "state TEXT NOT NULL", "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL",
    "expires_at_ms INTEGER NOT NULL"],
    "email_drafts": [
    "id TEXT PK", "author_id INTEGER NOT NULL", "holder_id INTEGER NOT NULL", "conversation_id INTEGER",
    "turn_id INTEGER NOT NULL", "origin_turn_id INTEGER NOT NULL", "language TEXT NOT NULL", "state TEXT NOT NULL",
    "version INTEGER NOT NULL", "digest TEXT NOT NULL", "send_via TEXT NOT NULL DEFAULT ''", "to_addr TEXT NOT NULL DEFAULT ''",
    "cc_addr TEXT NOT NULL DEFAULT ''", "subject TEXT NOT NULL DEFAULT ''", "body TEXT NOT NULL DEFAULT ''",
    "offer_to INTEGER", "offer_state TEXT NOT NULL DEFAULT ''", "error TEXT NOT NULL DEFAULT ''",
    "sent_digest TEXT NOT NULL DEFAULT ''", "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL",
    "sent_at_ms INTEGER"],
    "email_draft_versions": [
    "draft_id TEXT PK NOT NULL", "version INTEGER PK NOT NULL", "digest TEXT NOT NULL", "send_via TEXT NOT NULL DEFAULT ''",
    "to_addr TEXT NOT NULL DEFAULT ''", "cc_addr TEXT NOT NULL DEFAULT ''", "subject TEXT NOT NULL DEFAULT ''",
    "body TEXT NOT NULL DEFAULT ''", "by_owner INTEGER NOT NULL DEFAULT 0", "at_ms INTEGER NOT NULL"]}

SCHEMA_V39 = {**SCHEMA_V38, "members": [*SCHEMA_V38["members"], "primary_contact INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V42 = {**SCHEMA_V39, "connect_cards": [*SCHEMA_V39["connect_cards"],
    "app_name TEXT NOT NULL DEFAULT ''", "provider TEXT NOT NULL DEFAULT 'google'"]}
SCHEMA_V43 = {**SCHEMA_V42, "connect_cards": [*SCHEMA_V42["connect_cards"], "app_logo TEXT NOT NULL DEFAULT ''"]}
SCHEMA_V44 = {**SCHEMA_V43, "rooms": [*SCHEMA_V43["rooms"], "read_message_id INTEGER NOT NULL DEFAULT 0", "pinned INTEGER NOT NULL DEFAULT 0", "hidden INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V45 = {**SCHEMA_V44, "computer_grants": [
    "member_id INTEGER PK", "granted INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL"]}

SCHEMA_V46 = {**SCHEMA_V45, "pages": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER",
    "title TEXT NOT NULL", "html TEXT NOT NULL", "fallback TEXT NOT NULL", "height INTEGER NOT NULL",
    "rev INTEGER NOT NULL", "source TEXT NOT NULL", "server TEXT", "tool TEXT", "tool_input TEXT NOT NULL",
    "tool_result TEXT NOT NULL", "network TEXT NOT NULL", "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL"],
    "page_revisions": ["page_id TEXT PK NOT NULL", "rev INTEGER PK NOT NULL", "title TEXT NOT NULL",
                       "html TEXT NOT NULL", "at_ms INTEGER NOT NULL"]}

SCHEMA_V48 = {**SCHEMA_V46, "calendar_events": [
    "id INTEGER PK", "title TEXT NOT NULL", "all_day INTEGER NOT NULL DEFAULT 0", "start_ms INTEGER", "end_ms INTEGER",
    "start_date TEXT", "end_date TEXT", "notes TEXT NOT NULL DEFAULT ''", "added_by INTEGER",
    "created_at_ms INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL"]}

SCHEMA_V49 = {**SCHEMA_V48, "owner_questions": [
    "id TEXT PK", "task_id INTEGER NOT NULL", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL",
    "kind TEXT NOT NULL", "card_id TEXT NOT NULL DEFAULT ''", "payload TEXT NOT NULL", "result TEXT",
    "created_at_ms INTEGER NOT NULL"]}

SCHEMA_V50 = {**SCHEMA_V49,
    "routines": [*SCHEMA_V49["routines"], "when_json TEXT", "app_name TEXT NOT NULL DEFAULT ''",
                 "last_checked_ms INTEGER", "last_error TEXT NOT NULL DEFAULT ''",
                 "poll_initialized INTEGER NOT NULL DEFAULT 0", "poll_failures INTEGER NOT NULL DEFAULT 0"],
    "routine_receipts": ["routine_id INTEGER PK NOT NULL", "item_id TEXT PK NOT NULL",
                         "item TEXT NOT NULL DEFAULT ''", "state TEXT NOT NULL"],
}
SCHEMA_V52 = {**SCHEMA_V50, "computer_logins": [
    "member_id INTEGER PK NOT NULL", "origin TEXT PK NOT NULL", "reference TEXT NOT NULL"]}

SCHEMA_V53 = {**SCHEMA_V52, "connection_proposals": [
    "id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER",
    "language TEXT NOT NULL", "server_id TEXT NOT NULL", "fields TEXT NOT NULL", "external INTEGER NOT NULL DEFAULT 1", "state TEXT NOT NULL",
    "revision INTEGER NOT NULL DEFAULT 1", "tested_digest TEXT NOT NULL DEFAULT ''", "error TEXT NOT NULL DEFAULT ''",
    "done TEXT NOT NULL DEFAULT '[]'",
]}

SCHEMA_V55 = {**SCHEMA_V53, "routine_runs": [*SCHEMA_V53["routine_runs"], "trigger_json TEXT NOT NULL DEFAULT '{}'"]}


SCHEMA_V56 = {**SCHEMA_V55, "permission_cards": [*SCHEMA_V55["permission_cards"], "message TEXT NOT NULL DEFAULT '{}'"]}
SCHEMA_V57 = {**SCHEMA_V56, "member_unread": ["member_id INTEGER PK", "unread_from INTEGER"]}
SCHEMA_V58 = {**SCHEMA_V57, "agent_inbox": [
    "turn_id INTEGER PK",
    "request_id TEXT NOT NULL", "member_id INTEGER NOT NULL", "conversation_id INTEGER NOT NULL",
    "seq INTEGER NOT NULL", "state TEXT NOT NULL",
    "outcome TEXT", "payload_json TEXT NOT NULL", "boot_id TEXT", "created_at_ms INTEGER NOT NULL",
    "claimed_at_ms INTEGER", "settled_at_ms INTEGER"]}
SCHEMA_V59 = {**SCHEMA_V58, "worker_tasks": [*SCHEMA_V58["worker_tasks"], "requires_artifact INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V60 = {
    **SCHEMA_V59,
    "worker_tasks": [*SCHEMA_V59["worker_tasks"], "report_room_id INTEGER", "report_thread_id INTEGER"],
    "room_messages": [*SCHEMA_V59["room_messages"], "seen_through INTEGER", "report_task_id INTEGER"],
    "room_reply_intents": [*SCHEMA_V59["room_reply_intents"], "restart_count INTEGER NOT NULL DEFAULT 0"],
    "room_exchange_turns": ["origin_message_id INTEGER NOT NULL", "turn_id INTEGER PK", "member_id INTEGER NOT NULL",
                            "round INTEGER NOT NULL", "seen_through INTEGER NOT NULL", "state TEXT NOT NULL DEFAULT 'running'"],
    "room_member_cursor": ["room_id INTEGER PK NOT NULL", "thread_id INTEGER PK NOT NULL", "member_id INTEGER PK NOT NULL", "seen_message_id INTEGER NOT NULL"],
    "room_digest_requests": ["message_id INTEGER PK"],
}
SCHEMA_V61 = {**SCHEMA_V60, "member_skill_grants": ["member_id INTEGER PK NOT NULL", "skill_id INTEGER PK NOT NULL", "enabled INTEGER NOT NULL"]}
SCHEMA_V62 = {
    **SCHEMA_V61,
    "skill_marketplaces": ["repo TEXT PK", "name TEXT NOT NULL", "catalog TEXT NOT NULL"],
    "skill_sets": ["id INTEGER PK", "identity TEXT NOT NULL", "name TEXT NOT NULL", "version TEXT NOT NULL", "source TEXT NOT NULL", "description TEXT NOT NULL", "folder TEXT NOT NULL", "metadata TEXT NOT NULL"],
    "member_skills": [*SCHEMA_V61["member_skills"], "set_id INTEGER", "set_key TEXT", "set_kind TEXT"],
}
SCHEMA_V63 = {
    **SCHEMA_V62,
    "vault_entries": ["id TEXT PK", "kind TEXT NOT NULL", "label TEXT NOT NULL", "hint TEXT NOT NULL DEFAULT ''",
                      "origin TEXT NOT NULL DEFAULT ''", "members TEXT NOT NULL", "credential TEXT NOT NULL"],
    "computer_payment_holds": ["target TEXT PK"],
}
SCHEMA_V64 = {
    **SCHEMA_V63,
    "room_threads": [*SCHEMA_V63["room_threads"], "parent_message_id INTEGER"],
    "message_reactions": ["turn_id INTEGER PK NOT NULL", "message_key TEXT PK NOT NULL", "emoji TEXT PK NOT NULL"],
    "room_reactions": ["message_id INTEGER PK NOT NULL", "emoji TEXT PK NOT NULL"],
    "email_drafts": [*SCHEMA_V63["email_drafts"], "kind TEXT NOT NULL DEFAULT 'email'"],
    "members": [*SCHEMA_V63["members"], "voice_memo INTEGER NOT NULL DEFAULT 0"],
}


SCHEMA_V67 = {
    **SCHEMA_V64,
    "voice_calls": ["id TEXT PK", "member_id INTEGER NOT NULL", "conversation_id INTEGER NOT NULL",
                    "started_at_ms INTEGER NOT NULL", "ended_at_ms INTEGER", "summary_id INTEGER", "failure TEXT", "rating TEXT"],
    "voice_call_turns": ["call_id TEXT PK NOT NULL", "turn_id INTEGER PK NOT NULL"],
}


SCHEMA_V70 = {
    **SCHEMA_V67,
    "messaging_card_accounts": ["account TEXT PK", "card_id TEXT NOT NULL"],
    "messaging_pairing_cards": ["id TEXT PK", "card_id TEXT NOT NULL", "account TEXT NOT NULL", "platform TEXT NOT NULL",
                              "member_id INTEGER NOT NULL", "code TEXT NOT NULL", "who TEXT NOT NULL",
                              "expires_at_ms INTEGER NOT NULL", "state TEXT NOT NULL"],
    "member_template_cards": ["id TEXT PK", "turn_id INTEGER NOT NULL", "member_id INTEGER NOT NULL", "template TEXT NOT NULL",
                              "findings TEXT NOT NULL", "avatar TEXT NOT NULL", "state TEXT NOT NULL", "url TEXT"],
}


SCHEMA_V71 = {
    **SCHEMA_V70,
    "messaging_card_accounts": ["account TEXT PK", "turn_id INTEGER NOT NULL"],
    "messaging_pairing_cards": ["id TEXT PK", "turn_id INTEGER NOT NULL", *SCHEMA_V70["messaging_pairing_cards"][2:]],
}


SCHEMA_V72 = {**SCHEMA_V71, "permission_cards": [*SCHEMA_V71["permission_cards"], "context_only INTEGER NOT NULL DEFAULT 0"]}

SCHEMA_V73 = {
    **SCHEMA_V72,
    "turn_tool_events": ["id INTEGER PK", "turn_id INTEGER NOT NULL", "call_id TEXT NOT NULL", "tool TEXT NOT NULL",
                         "redacted_args TEXT NOT NULL", "redacted_result TEXT NOT NULL", "outcome TEXT NOT NULL",
                         "external INTEGER NOT NULL DEFAULT 0", "created_at_ms INTEGER NOT NULL"],
    "memory_search_documents": ["id INTEGER PK", "kind TEXT NOT NULL", "source_key TEXT NOT NULL",
                                "member_id INTEGER NOT NULL DEFAULT -1", "room_id INTEGER", "body TEXT NOT NULL", "updated_at_ms INTEGER NOT NULL"],
    "memory_entry_metadata": ["scope TEXT PK NOT NULL", "entry_id TEXT PK NOT NULL", "until_date TEXT",
                              "created_at_ms INTEGER NOT NULL", "last_recalled_at_ms INTEGER"],
}


SCHEMA_V74 = {**SCHEMA_V73, "agent_turns": [*SCHEMA_V73["agent_turns"], "failure TEXT"]}
SCHEMA_V75 = {**SCHEMA_V74, "worker_tasks": [*SCHEMA_V74["worker_tasks"], "handback TEXT"]}
SCHEMA_V76 = {**SCHEMA_V75, "spend": [*SCHEMA_V75["spend"], "job TEXT", "billing TEXT", "cache_read_tokens INTEGER NOT NULL DEFAULT 0", "cache_write_tokens INTEGER NOT NULL DEFAULT 0", "cache_write_long_tokens INTEGER NOT NULL DEFAULT 0", "reasoning_tokens INTEGER NOT NULL DEFAULT 0", "reported_cost_usd REAL", "member_id INTEGER"]}

SCHEMA_V79 = {**SCHEMA_V76,
    "room_cli_sessions": ["room_id INTEGER PK NOT NULL", "thread_id INTEGER PK NOT NULL", "member_id INTEGER PK NOT NULL", "brain TEXT PK NOT NULL",
                          "session_id TEXT NOT NULL", "state TEXT", "updated_at_ms INTEGER NOT NULL"],
    "room_thread_summaries": ["room_id INTEGER PK NOT NULL", "thread_id INTEGER PK NOT NULL", "text TEXT NOT NULL",
                              "through_message_id INTEGER NOT NULL", "updated_at_ms INTEGER NOT NULL"]}
SCHEMA_V80 = {**SCHEMA_V79,
    "computer_data": ["host TEXT PK NOT NULL", "key TEXT PK NOT NULL", "owed INTEGER NOT NULL DEFAULT 0", "attempts INTEGER NOT NULL DEFAULT 0"]}
SCHEMA_V81 = {**SCHEMA_V80,
    "computer_seats": ["host TEXT PK NOT NULL", "member_id INTEGER PK NOT NULL", "seat INTEGER NOT NULL", "used REAL NOT NULL"]}
SCHEMA_V82 = {**SCHEMA_V81,
    "message_reactions": ["turn_id INTEGER PK NOT NULL", "message_key TEXT PK NOT NULL", "emoji TEXT NOT NULL"],
    "room_reactions": ["message_id INTEGER PK NOT NULL", "emoji TEXT NOT NULL"],
    "reaction_asks": ["kind TEXT PK NOT NULL", "ref TEXT PK NOT NULL"]}
SCHEMA_V83 = {**SCHEMA_V82,
    "reaction_asks": ["kind TEXT PK NOT NULL", "ref TEXT PK NOT NULL", "emoji TEXT PK NOT NULL"]}
SCHEMA_V84 = {**SCHEMA_V83,
    "routines": [*SCHEMA_V83["routines"], "precheck_json TEXT", "precheck_hash TEXT", "last_skipped_ms INTEGER"]}
SCHEMA_V85 = SCHEMA_V84
SCHEMA_V86 = SCHEMA_V85
SCHEMA_V87 = {**SCHEMA_V86, "agent_turn_versions": [
    "turn_id INTEGER PK NOT NULL", "version INTEGER PK NOT NULL", "created_at_ms INTEGER NOT NULL", "replaced_at_ms INTEGER NOT NULL",
    "session_id TEXT NOT NULL", "question TEXT NOT NULL", "attachments TEXT", "quote TEXT", "source TEXT NOT NULL", "route TEXT NOT NULL",
    "prefix TEXT NOT NULL", "text TEXT NOT NULL", "detail TEXT", "status TEXT NOT NULL", "model TEXT", "failure TEXT",
    "messages TEXT NOT NULL DEFAULT '[]'"]}
SCHEMA_V88 = SCHEMA_V87
SCHEMA_V89 = {**SCHEMA_V88, "member_template_cards": [*SCHEMA_V88["member_template_cards"], "link TEXT", "link_token TEXT"]}
SCHEMA_V90 = {**SCHEMA_V89, "page_state": ["page_id TEXT PK", "state TEXT NOT NULL", "updated_at_ms INTEGER NOT NULL"]}

SCHEMA_V92 = {k: v for k, v in SCHEMA_V90.items() if k != "member_skill_grants"}
SCHEMA_V92["member_skills"] = [*SCHEMA_V90["member_skills"], "package_key TEXT"]
SCHEMA_V92["skill_packages"] = ["key TEXT PK", "name TEXT NOT NULL", "source TEXT NOT NULL",
    "enabled INTEGER NOT NULL DEFAULT 1", """access TEXT NOT NULL DEFAULT '"all"'""", "origin TEXT NOT NULL DEFAULT 'source'"]


SCHEMA_V94 = {**SCHEMA_V92, "member_unread": [
    "member_id INTEGER PK NOT NULL", "conversation_id INTEGER PK NOT NULL DEFAULT 0", "unread_from INTEGER",
]}


SCHEMA_V98 = {**SCHEMA_V94, "members": [*SCHEMA_V94["members"], "computer_mode TEXT NOT NULL DEFAULT 'host'"],
    "computer_suggestions": ["turn_id INTEGER PK", "member_id INTEGER NOT NULL", "reason TEXT NOT NULL", "language TEXT NOT NULL",
                             "state TEXT NOT NULL DEFAULT 'pending'", "installed INTEGER NOT NULL"]}

SCHEMA_V100 = {**SCHEMA_V98, "computer_suggestions": [*SCHEMA_V98["computer_suggestions"], "target TEXT NOT NULL DEFAULT 'docker'"]}
SCHEMA_V103 = {
    **SCHEMA_V100,
    "agent_turn_sequence": ["last_id INTEGER NOT NULL"],
    "agent_messages": [*SCHEMA_V100["agent_messages"], "after_turn_id INTEGER"],
    "owner_questions": [*SCHEMA_V100["owner_questions"], "after_turn_id INTEGER", "after_message_seq INTEGER"],
    "room_arrival_sequence": ["last_id INTEGER NOT NULL"],
    "room_messages": [*SCHEMA_V100["room_messages"], "arrival_id INTEGER"],
    "worker_tasks": [*SCHEMA_V100["worker_tasks"], "after_room_message_id INTEGER"],
}

SCHEMA_V104 = {**SCHEMA_V103, "routine_slots": [
    "id INTEGER PK", "routine_id INTEGER NOT NULL", "scheduled INTEGER NOT NULL", "run_id INTEGER",
    "skipped_at INTEGER", "reason TEXT",
]}

SCHEMA_V107 = {**SCHEMA_V104, "agent_turns": [*SCHEMA_V104["agent_turns"], "plan_input TEXT"]}

SCHEMA_V108 = {**SCHEMA_V107, "channel_receipts": [
    "channel_key TEXT PK", "turn_id INTEGER NOT NULL", "received_at_ms INTEGER NOT NULL",
    "state TEXT NOT NULL DEFAULT 'pending'", "units INTEGER NOT NULL DEFAULT 0", "sent_at_ms INTEGER",
    "attempts INTEGER NOT NULL DEFAULT 0", "retry_at_ms INTEGER",
]}

SCHEMA_V109 = {**SCHEMA_V108, "agent_inbox": [*SCHEMA_V108["agent_inbox"], "steered_into INTEGER"]}

SCHEMA_V110 = {**SCHEMA_V109, "tool_effects": [
    "turn_key TEXT PK NOT NULL", "call_id TEXT PK NOT NULL", "turn_id INTEGER", "task_id INTEGER",
    "tool TEXT NOT NULL", "digest TEXT NOT NULL", "state TEXT NOT NULL", "approval TEXT", "result TEXT",
    "idempotency_key TEXT",
]}

SCHEMA_V111 = {
    **SCHEMA_V110,
    "spend": [*SCHEMA_V110["spend"], "request_id TEXT", "estimated INTEGER NOT NULL DEFAULT 0"],
    "pending_spend": ["request_id TEXT PK", "created_at_ms INTEGER NOT NULL", "estimate TEXT NOT NULL", "receipt TEXT", "sent INTEGER NOT NULL DEFAULT 0"],
}

SCHEMA_V112 = {**SCHEMA_V111, "permission_cards": [
    *SCHEMA_V111["permission_cards"], "descriptor_change INTEGER NOT NULL DEFAULT 0",
]}

SCHEMA_V113 = SCHEMA_V112

SCHEMA_V114 = {**SCHEMA_V113, "spend": [
    *SCHEMA_V113["spend"], "stop_reason TEXT", "duration_ms INTEGER", "retry_of TEXT",
]}

SCHEMA_V115 = {**SCHEMA_V114, "spend": [
    *SCHEMA_V114["spend"], "conversation_id INTEGER", "turn_id INTEGER", "task_id INTEGER", "context_window INTEGER",
    "makeup TEXT", "grain TEXT",
]}

SCHEMA_V116 = {**SCHEMA_V115,
               "attachment_owners": ["id TEXT PK", "scope TEXT NOT NULL", "legacy_name TEXT", "source_turn INTEGER"],
               "attachment_shares": ["id TEXT PK NOT NULL", "scope TEXT PK NOT NULL", "metadata TEXT NOT NULL"]}

SCHEMA_V117 = {**SCHEMA_V116,
               "attachment_owners": [*SCHEMA_V116["attachment_owners"], "result_call TEXT"]}

SCHEMA_V118 = {**SCHEMA_V117,
               "connect_cards": [*SCHEMA_V117["connect_cards"], "guide TEXT NOT NULL DEFAULT ''"]}

SCHEMA_V119 = {**SCHEMA_V118, "member_skills": [*SCHEMA_V118["member_skills"],
               "disable_model_invocation INTEGER DEFAULT 0", "user_invocable INTEGER DEFAULT 1"]}

SCHEMA_V120 = {**SCHEMA_V119, "permission_cards": [*SCHEMA_V119["permission_cards"], "explain TEXT NOT NULL DEFAULT ''"]}

SCHEMA_V121 = {**SCHEMA_V120, "vault_entries": [*SCHEMA_V120["vault_entries"], "enabled INTEGER NOT NULL DEFAULT 1"]}
SCHEMA_V125 = {**SCHEMA_V121, "vault_entries": ["id TEXT PK", "kind TEXT NOT NULL", "label TEXT NOT NULL", "hint TEXT NOT NULL DEFAULT ''",
                                                 "origin TEXT NOT NULL DEFAULT ''", "credential TEXT NOT NULL"]}
SCHEMA_V127 = {table: [*columns, *["version INTEGER"] * (table == "pages")] for table, columns in SCHEMA_V125.items() if table != "calendar_events"}
SCHEMA_V129 = {
    **SCHEMA_V127,
    "conversations": [*SCHEMA_V127["conversations"], "task INTEGER NOT NULL DEFAULT 0"],
    "connect_cards": [*SCHEMA_V127["connect_cards"], "suggested INTEGER NOT NULL DEFAULT 0"],
    "proactive_proposals": [
        "id INTEGER PK", "kind TEXT NOT NULL", "title TEXT NOT NULL", "reason TEXT NOT NULL DEFAULT ''", "source TEXT NOT NULL DEFAULT 'chat'",
        "plan TEXT NOT NULL DEFAULT '{}'", "state TEXT NOT NULL DEFAULT 'open'", "task_id INTEGER", "created_at_ms INTEGER NOT NULL",
        "settled_at_ms INTEGER"],
    "proactive_tasks": [
        "id INTEGER PK", "title TEXT NOT NULL", "goal TEXT NOT NULL DEFAULT ''", "conversation_id INTEGER NOT NULL", "proposal_id INTEGER",
        "state TEXT NOT NULL DEFAULT 'planned'", "plan_turn_id INTEGER", "run_turn_id INTEGER", "page_id TEXT", "created_at_ms INTEGER NOT NULL",
        "started_at_ms INTEGER", "finished_at_ms INTEGER"],
    "proactive_steps": [
        "id INTEGER PK", "task_id INTEGER NOT NULL", "position INTEGER NOT NULL", "goal TEXT NOT NULL", "note TEXT NOT NULL DEFAULT ''",
        "kind TEXT NOT NULL DEFAULT 'work'", "member_id INTEGER", "draft TEXT NOT NULL DEFAULT ''", "state TEXT NOT NULL DEFAULT 'todo'",
        "result TEXT NOT NULL DEFAULT ''", "worker_task_id INTEGER", "attempts INTEGER NOT NULL DEFAULT 0", "tried TEXT NOT NULL DEFAULT '[]'"],
    "connector_suggestions": ["app TEXT PK", "dismissed_at_ms INTEGER NOT NULL"],
}
SCHEMA_V130 = {**SCHEMA_V129, "proactive_proposals": [*SCHEMA_V129["proactive_proposals"], "liked_at_ms INTEGER"]}
SCHEMA_V135 = {**SCHEMA_V130, "skill_packages": [*SCHEMA_V130["skill_packages"], "deleted_skills TEXT NOT NULL DEFAULT '[]'"],
    "proactive_tasks": ["id INTEGER PK", "title TEXT NOT NULL", "goal TEXT NOT NULL DEFAULT ''", "conversation_id INTEGER NOT NULL", "proposal_id INTEGER",
    "state TEXT NOT NULL DEFAULT 'running'", "plan_turn_id INTEGER", "run_turn_id INTEGER", "report_turn_id INTEGER",
    "created_at_ms INTEGER NOT NULL", "started_at_ms INTEGER", "finished_at_ms INTEGER"],
    "computer_private_pages": [*(f"{name} TEXT PK NOT NULL" for name in ("host", "unit", "seat", "page", "tab")),
                               "origins TEXT NOT NULL", "refs TEXT NOT NULL", "window_id INTEGER"]}
PENDING_UPGRADES = (63, 64, *range(67, 105), *range(107, 136))

def test_effect_receipts_are_migrated_after_schema_109(monkeypatch, tmp_path, caplog):
    path = tmp_path / "v109.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 109)
        conn = db.connect(path)
    with closing(conn):
        with conn:
            turn_id = conn.execute(
                "INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status, plan_input) "
                "VALUES (1, 'sample', 'Save a note', 'answer', '', '', 'running', 'Sample plan')"
            ).lastrowid
            task_id = conn.execute(
                "INSERT INTO worker_tasks (created_at_ms, state, session_id, language, text, turn_id) "
                "VALUES (1, 'running', 'sample', 'en', 'Save a note', ?)", (turn_id,)
            ).lastrowid
        turn_before = tuple(conn.execute("SELECT * FROM agent_turns WHERE id=?", (turn_id,)).fetchone())
        task_before = tuple(conn.execute("SELECT * FROM worker_tasks WHERE id=?", (task_id,)).fetchone())
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 109

    monkeypatch.setattr(db, "LATEST_VERSION", 110)
    with caplog.at_level(logging.INFO, logger=db.__name__):
        with closing(db.connect(path)) as upgraded:
            assert "tool_effects" in schema_names(upgraded, "table")
            assert describe_columns(upgraded, "tool_effects") == SCHEMA_V110["tool_effects"]
            assert upgraded.execute("PRAGMA user_version").fetchone()[0] == 110
            assert "tool_effects_logical_call" not in schema_names(upgraded, "index")
            assert tuple(upgraded.execute("SELECT * FROM agent_turns WHERE id=?", (turn_id,)).fetchone()) == turn_before
            assert tuple(upgraded.execute("SELECT * FROM worker_tasks WHERE id=?", (task_id,)).fetchone()) == task_before
        with closing(db.connect(path)) as reopened:
            assert reopened.execute("PRAGMA user_version").fetchone()[0] == 110
    assert [record.args[0] for record in caplog.records if record.msg.startswith("Startup migration=")] == [110]


def test_upgrade_keeps_spend_rows_written_before_requests_had_ids(monkeypatch, tmp_path):
    path = tmp_path / "legacy-spend.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 110)
        with closing(db.connect(path)) as conn, conn:
            conn.execute(
                "INSERT INTO spend (created_at_ms, purpose, model, cost_usd, prompt_tokens, completion_tokens)"
                " VALUES (100, 'agent', 'fake/model', 0.25, 12, 4)"
            )
    with closing(db.connect(path, reconcile_spend=True)) as conn:
        row = conn.execute("SELECT cost_usd, prompt_tokens, completion_tokens, request_id, estimated FROM spend").fetchone()
        assert tuple(row) == (0.25, 12, 4, None, 0)


def test_upgrade_still_charges_a_request_left_pending_by_the_previous_schema(monkeypatch, tmp_path):
    path = tmp_path / "pending-v113.db"
    estimate = ["agent", "fake/model", 0.02, 0, 0, "agent", "api", 0, 0, 0, 0, None, None, 1]
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 113)
        with closing(db.connect(path)) as conn, conn:
            conn.execute("INSERT INTO pending_spend (request_id, created_at_ms, estimate, sent) VALUES ('sample', 100, ?, 1)",
                         (json.dumps(estimate),))
    with closing(db.connect(path, reconcile_spend=True)) as conn:
        row = conn.execute("SELECT request_id, cost_usd, estimated, stop_reason, duration_ms, retry_of FROM spend").fetchone()
        assert tuple(row) == ("sample", 0.02, 1, None, None, None)
        assert conn.execute("SELECT COUNT(*) FROM pending_spend").fetchone()[0] == 0


def test_upgrade_preserves_computer_choice_and_removes_desktop_control(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 95)
        conn = db.connect(tmp_path / "mode.db")
    with conn:
        conn.execute("INSERT INTO members (name, role, position, created_at_ms, computer_mode, desktop_control) "
                     "VALUES ('Member', 'Helper', 0, 1, 'docker', 1)")
        conn.execute("INSERT INTO settings (key,value) VALUES ('raphael_computer_mode', ?), ('raphael_desktop_control', 'true')", ('"docker"',))
    db.migrate(conn)
    assert "desktop_control" not in {row[1] for row in conn.execute("PRAGMA table_info(members)")}
    assert tuple(conn.execute("SELECT name,computer_mode FROM members").fetchone()) == ("Member", "docker")
    assert conn.execute("SELECT value FROM settings WHERE key='raphael_desktop_control'").fetchone() is None
    assert conn.execute("SELECT value FROM settings WHERE key='raphael_computer_mode'").fetchone()[0] == '"docker"'


def test_upgrade_keeps_an_open_suggestion_as_the_offer_of_the_virtual_machine(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 99)
        conn = db.connect(tmp_path / "suggestion-v99.db")
    with conn:
        conn.execute("INSERT INTO members (name, role, position, created_at_ms) VALUES ('Member','Helper',0,1)")
        conn.execute("INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status, member_id, scope) "
                     "VALUES (1, 's', 'q', 'operate', '', '', 'done', 1, 'private')")
        conn.execute("INSERT INTO computer_suggestions (turn_id, member_id, reason, language, installed) VALUES (1, 1, 'Needs a shell.', 'en', 1)")
    db.migrate(conn)
    assert conn.execute("SELECT target FROM computer_suggestions").fetchone()[0] == "docker"
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("UPDATE computer_suggestions SET target='elsewhere'")


def test_upgrade_defaults_to_chrome_if_a_previous_build_removed_the_choice(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 97)
        conn = db.connect(tmp_path / "mode-v97.db")
    with conn:
        conn.execute("ALTER TABLE members DROP COLUMN computer_mode")
        conn.execute("INSERT INTO members (name, role, position, created_at_ms) VALUES ('Member','Helper',0,1)")
    db.migrate(conn)
    assert conn.execute("SELECT computer_mode FROM members").fetchone()[0] == "host"


@pytest.mark.parametrize("start_version, expected_steps", [
    (version, [step for step in PENDING_UPGRADES if step > version])
    for version in (62, *PENDING_UPGRADES[:-1])
])
def test_latest_upgrade_runs_only_pending_migrations_and_preserves_vault_entries(monkeypatch, tmp_path, start_version, expected_steps):
    path = tmp_path / f"v{start_version}-to-latest.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 62)
        conn = db.connect(path)
    with conn:
        conn.execute("INSERT INTO computer_logins(member_id,origin,reference) VALUES (7,'https://login.example.invalid','legacy-login')")
    if start_version >= 63:
        with monkeypatch.context() as old:
            old.setattr(db, "LATEST_VERSION", start_version)
            db.migrate(conn)
        with conn:
            conn.execute("UPDATE vault_entries SET label='Owner label',hint='Owner hint' WHERE id='legacy-login'")
            conn.execute("INSERT INTO computer_payment_holds(target) VALUES ('pending-payment')")
    assert conn.execute("PRAGMA user_version").fetchone()[0] == start_version
    steps = []
    conn.set_trace_callback(lambda sql: steps.append(int(sql.strip().rstrip(';').split('=')[1]))
                            if sql.strip().startswith('PRAGMA user_version =') else None)
    db.migrate(conn)
    assert steps == expected_steps
    assert conn.execute(
        "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name=?",
        ("clear_conversation_summary_progress",),
    ).fetchone()[0] == 1
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    for table, columns in SCHEMA_V135.items():
        if table != "agent_turns_fts":
            assert describe_columns(conn, table) == columns
    entry = conn.execute("SELECT kind,label,hint,origin,credential FROM vault_entries WHERE id='legacy-login'").fetchone()
    assert tuple(entry) == ("login", "Owner label" if start_version >= 63 else "https://login.example.invalid",
                            "Owner hint" if start_version >= 63 else "", "https://login.example.invalid", "computer-login:legacy-login")
    assert conn.execute("SELECT COUNT(*) FROM computer_payment_holds").fetchone()[0] == (start_version >= 63)
    db.migrate(conn)
    assert steps == expected_steps
    conn.close()
    reopened = db.connect(path)
    assert reopened.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert reopened.execute("SELECT COUNT(*) FROM vault_entries").fetchone()[0] == 1
    reopened.close()


def test_v126_drops_the_apps_calendar_keeps_every_member_and_leaves_the_events_in_the_recovery_point(monkeypatch, tmp_path):
    path = tmp_path / "v125.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 125)
        conn = db.connect(path)
    conn.execute("INSERT INTO members (id,name,model,position,created_at_ms) VALUES (5,'Kept','kept-model',5,1)")
    conn.execute("INSERT INTO calendar_events (title,start_ms,end_ms,added_by,created_at_ms,updated_at_ms) VALUES ('Old event',100,200,5,1,1)")
    conn.commit()
    conn.close()
    upgraded = db.connect(path)
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert tuple(upgraded.execute("SELECT name,model FROM members WHERE id=5").fetchone()) == ("Kept", "kept-model")
    assert "calendar_events" not in schema_names(upgraded, "table")
    assert not {"calendar_events_timed", "calendar_events_all_day"} & schema_names(upgraded, "index")
    upgraded.close()
    [point] = tmp_path.glob("v125.db.recovery-*.sqlite3")
    with closing(sqlite3.connect(point)) as kept:
        assert kept.execute("SELECT title FROM calendar_events").fetchall() == [("Old event",)]


def test_a_member_47_cleared_gets_a_model_of_its_own_again_at_51(tmp_path):
    path = tmp_path / "v46.db"
    raw = sqlite3.connect(path)
    for version in range(1, 47):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO members (id,name,model,position,created_at_ms) VALUES (5,'Kept','cli:codex:luna?effort=high',5,1)")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert tuple(migrated.execute("SELECT name,model FROM members WHERE id=5").fetchone()) == ("Kept", "")


def test_v44_preserves_rooms_and_persists_sidebar_state(tmp_path):
    path = tmp_path / "v43.db"
    raw = sqlite3.connect(path)
    for version in range(1, 44):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO rooms (name,created) VALUES ('Planning',1)")
    raw.execute("INSERT INTO room_messages (room_id,text,created) VALUES (1,'Keep this message',1)")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    assert tuple(migrated.execute("SELECT name,read_message_id,pinned,hidden FROM rooms").fetchone()) == ("Planning", 0, 0, 0)
    assert migrated.execute("SELECT text FROM room_messages").fetchone()[0] == "Keep this message"
    with migrated:
        migrated.execute("UPDATE rooms SET read_message_id=1,pinned=1,hidden=1")
    migrated.close()
    reopened = db.connect(path)
    assert tuple(reopened.execute("SELECT read_message_id,pinned,hidden FROM rooms").fetchone()) == (1, 1, 1)
    reopened.close()


def test_v43_preserves_catalog_card_metadata_and_defaults_older_logos(tmp_path):
    path = tmp_path / "v42.db"
    raw = sqlite3.connect(path)
    for version in range(1, 43):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO agent_turns (id,session_id,question,route,prefix,text,status,created_at_ms) VALUES (1,'s','Connect Slack','answer','','','done',1)")
    raw.execute("INSERT INTO connect_cards (id,turn_id,member_id,app,language,state,created_at_ms,updated_at_ms,expires_at_ms,app_name,provider) VALUES ('kept',1,0,'slack','en','pending',1,1,9999999999999,'Slack','composio')")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    card = migrated.execute("SELECT app_name,provider,app_logo,state FROM connect_cards WHERE id='kept'").fetchone()
    assert tuple(card) == ('Slack', 'composio', '', 'pending')
    migrated.close()


def test_v42_preserves_existing_google_cards_and_adds_compatible_metadata_defaults(tmp_path):
    path = tmp_path / "v41.db"
    raw = sqlite3.connect(path)
    for version in range(1, 42):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO agent_turns (id,session_id,question,route,prefix,text,status,created_at_ms) VALUES (1,'s','Connect Gmail','answer','','','done',1)")
    raw.execute("INSERT INTO connect_cards (id,turn_id,member_id,app,language,state,created_at_ms,updated_at_ms,expires_at_ms) VALUES ('kept',1,0,'gmail','en','pending',1,1,9999999999999)")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    card = migrated.execute("SELECT * FROM connect_cards WHERE id='kept'").fetchone()
    assert (card['app'], card['state'], card['app_name'], card['provider'], card['resumed_at_ms']) == ('gmail', 'pending', '', 'google', None)
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    migrated.close()


def test_v39_allows_one_primary_contact_at_most_and_v101_gives_an_older_team_its_first_slime_as_the_chief(tmp_path):
    path = tmp_path / "v38.db"
    raw = sqlite3.connect(path)
    for version in range(1, 39):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.executemany("INSERT INTO members(id,name,position,created_at_ms) VALUES(?,?,?,1)", [(1, "Alice", 0), (2, "Bob", 1)])
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert [tuple(row) for row in migrated.execute("SELECT id, primary_contact FROM members ORDER BY id")] == [(1, 1), (2, 0)]
    with pytest.raises(sqlite3.IntegrityError):
        migrated.execute("UPDATE members SET primary_contact = 1 WHERE id = 2")
    with pytest.raises(sqlite3.IntegrityError):
        migrated.execute("UPDATE members SET primary_contact = 2 WHERE id = 2")
    migrated.close()


def test_v30_preserves_accepted_recipients_from_a_v29_pending_exchange(tmp_path):
    path = tmp_path / 'v29.db'
    raw = sqlite3.connect(path)
    raw.row_factory = sqlite3.Row
    for version in range(1, 30):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO members(id,name,position,created_at_ms) VALUES(1,'Alice',0,1)")
    raw.execute("INSERT INTO rooms(id,name,created) VALUES(1,'Plans',1)")
    raw.executemany('INSERT INTO room_members VALUES(1,?)', [(0,), (1,)])
    raw.execute("INSERT INTO room_messages(id,room_id,text,created) VALUES(1,1,'@Alice check',1)")
    raw.execute("INSERT INTO room_exchanges(origin_message_id,room_id,state,language,pending) VALUES(1,1,'queued','en',?)",
                (json.dumps([{'member':1,'reply_to':1}]),))
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    intent = dict(migrated.execute('SELECT * FROM room_reply_intents').fetchone())
    assert (intent['origin_message_id'], intent['source_message_id'], intent['recipient_id'], intent['recipient_name'], intent['state']) == (1,1,1,'Alice','queued')
    assert migrated.execute('PRAGMA foreign_key_check').fetchall() == []
    migrated.close()


def schema_names(conn, kind):
    rows = conn.execute("SELECT name FROM sqlite_master WHERE type = ?", (kind,))
    return {r[0] for r in rows}


def describe_columns(conn, table):
    columns = []
    for col in conn.execute(f"PRAGMA table_info({table})"):
        text = f"{col['name']} {col['type']}"
        if col["pk"]:
            text += " PK"
        if col["notnull"]:
            text += " NOT NULL"
        if col["dflt_value"] is not None:
            text += f" DEFAULT {col['dflt_value']}"
        columns.append(text)
    return columns


def test_connect_creates_the_latest_schema(conn):
    assert schema_names(conn, "table") == set(SCHEMA_V135) | FTS_SHADOWS | SEQUENCE
    assert {
        "history_created",
        "agent_turns_created",
        "tool_audit_at",
        "worker_tasks_created",
        "worker_steps_task",
        "open_targets_used",
        "agent_steps_turn",
        "agent_turns_member",
        "routines_member",
        "worker_questions_task",
        "owner_question_wait",
        "owner_question_turn",
        "agent_inbox_scope",
        "agent_inbox_started",
        "one_standard_conversation",
        "room_message_arrivals",
        "tool_effects_turn",
        "tool_effects_task",
        "tool_effects_unfinished",
        "spend_request_id",
        "spend_conversation",
        "attachment_owners_scope",
    } <= schema_names(conn, "index")
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    for table, columns in SCHEMA_V135.items():
        if table != "agent_turns_fts":
            assert describe_columns(conn, table) == columns
    assert [c["name"] for c in conn.execute("PRAGMA table_info(agent_turns_fts)")] == [
        "pairs",
        "chars",
    ]


def test_unread_migration_keeps_turn_and_manual_marks(tmp_path, monkeypatch):
    from second_conversation import main_conversation

    path = tmp_path / "unread.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 93)
        with closing(db.connect(path)) as conn:
            main_id = main_conversation(conn)
            with conn:
                turn = conn.execute(
                    "INSERT INTO agent_turns(created_at_ms,session_id,question,route,prefix,text,status,conversation_id,member_id)"
                    " VALUES(1,'raphael','Question','answer','','Reply','done',?,0)", (main_id,),
                ).lastrowid
                missing_turn = turn + 1
                conn.executemany("INSERT INTO member_unread(member_id, unread_from) VALUES (?, ?)",
                                 [(0, turn), (2, None), (3, missing_turn)])

    with closing(db.connect(path)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
        assert [tuple(row) for row in conn.execute(
            "SELECT member_id, conversation_id, unread_from FROM member_unread ORDER BY member_id"
        )] == [(0, main_id, turn), (2, 0, None), (3, 0, missing_turn)]
        with conn:
            conn.execute("DELETE FROM conversations WHERE id=?", (main_id,))
        assert [row[0] for row in conn.execute("SELECT member_id FROM member_unread ORDER BY member_id")] == [2, 3]


def test_a_v1_database_is_migrated_to_v2_and_keeps_its_rows(tmp_path):
    path = tmp_path / "old.db"
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V1)
    raw.execute(
        "INSERT INTO history (created_at_ms, kind, raw_text, text, cleaned, audio_seconds,"
        " stt_ms, llm_ms, model) VALUES (5, 'dictation', 'a', 'A', 1, 1.0, 10, 20, 'm')"
    )
    raw.commit()
    raw.close()

    conn = db.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert describe_columns(conn, "history") == SCHEMA_V2["history"]
    old = HistoryStore(conn).latest()
    assert (old.text, old.model, old.stt) == ("A", "m", None)
    conn.close()


def test_a_failed_v2_migration_leaves_the_database_at_v1():
    raw = sqlite3.connect(":memory:")
    raw.executescript(db._MIGRATION_V1)
    raw.execute("ALTER TABLE history ADD COLUMN stt TEXT")
    raw.commit()
    with pytest.raises(sqlite3.OperationalError):
        db.migrate(raw)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 1
    raw.close()


def v2_database(path, entries):
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V1)
    raw.executescript(db._MIGRATION_V2)
    for number, (word, misheard, source) in enumerate(entries, 1):
        raw.execute(
            "INSERT INTO dictionary (word, misheard, source, created_at_ms) VALUES (?, ?, ?, ?)",
            (word, misheard if isinstance(misheard, str) else json.dumps(misheard), source, number),
        )
    raw.commit()
    raw.close()


def test_the_v3_migration_turns_learned_rules_that_fail_the_test_into_hints(tmp_path):
    path = tmp_path / "old.db"
    v2_database(
        path,
        [
            ("手機", ["首機"], "learned"),
            ("Claude", ["cloud", "to"], "learned"),
            ("Typepad", ["type pad"], "learned"),
            ("meeting", ["workshop"], "learned"),
            ("拉斐爾", ["拉菲爾", "拉非爾"], "manual"),
            ("Tailscale", ["tail"], "suggested"),
        ],
    )
    conn = db.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    store = DictionaryStore(conn)
    forms = {entry.word: entry.misheard for entry in store.list()}
    assert forms == {
        "手機": [],
        "Claude": ["cloud"],
        "Typepad": ["type pad"],
        "meeting": [],
        "拉斐爾": ["拉菲爾", "拉非爾"],
        "Tailscale": ["tail"],
    }
    assert {pair for pair in store.replacements()} == {
        ("cloud", "Claude"),
        ("type pad", "Typepad"),
        ("拉菲爾", "拉斐爾"),
        ("拉非爾", "拉斐爾"),
        ("tail", "Tailscale"),
    }
    assert set(store.hint_forms()) - set(store.replacements()) == {
        ("首機", "手機"),
        ("to", "Claude"),
        ("workshop", "meeting"),
    }
    rows = conn.execute("SELECT word_key, form_key, count, status FROM dictionary_evidence")
    assert {tuple(row) for row in rows} == {
        ("手機", "首機", 1, "pending"),
        ("claude", "cloud", 1, "rule"),
        ("claude", "to", 1, "pending"),
        ("typepad", "type pad", 1, "rule"),
        ("meeting", "workshop", 1, "pending"),
    }
    conn.close()


def test_the_v3_migration_leaves_a_current_database_alone(tmp_path):
    path = tmp_path / "old.db"
    v2_database(path, [("手機", ["首機"], "learned")])
    first = db.connect(path)
    first.close()
    second = db.connect(path)
    assert [e.misheard for e in DictionaryStore(second).list()] == [[]]
    assert second.execute("SELECT count(*) FROM dictionary_evidence").fetchone()[0] == 1
    second.close()


@pytest.mark.parametrize("misheard", ["not json", '"首機"', "[1, 2]", "null"])
def test_the_v3_migration_skips_a_row_whose_forms_it_cannot_read(tmp_path, misheard):
    path = tmp_path / "old.db"
    v2_database(path, [("手機", misheard, "learned"), ("Claude", ["cloud"], "learned")])
    conn = db.connect(path)
    assert conn.execute("SELECT misheard FROM dictionary WHERE word = '手機'").fetchone()[0] == (
        misheard
    )
    claude = conn.execute("SELECT misheard FROM dictionary WHERE word = 'Claude'").fetchone()[0]
    assert json.loads(claude) == ["cloud"]
    conn.close()


def test_a_failed_v3_migration_leaves_the_database_at_v2():
    raw = sqlite3.connect(":memory:")
    raw.executescript(db._MIGRATION_V1)
    raw.executescript(db._MIGRATION_V2)
    raw.execute("INSERT INTO dictionary (word, misheard, source, created_at_ms)"
                " VALUES ('手機', '[\"首機\"]', 'learned', 1)")
    raw.execute("CREATE TABLE dictionary_evidence (x)")
    raw.commit()
    with pytest.raises(sqlite3.OperationalError):
        db.migrate(raw)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 2
    assert raw.execute("SELECT misheard FROM dictionary").fetchone()[0] == '["首機"]'
    raw.close()


def test_a_v3_database_from_the_task_runner_build_gets_the_evidence_at_v4(tmp_path):
    path = tmp_path / "other-v3.db"
    v2_database(path, [("手機", ["首機"], "learned"), ("Claude", ["cloud"], "learned")])
    raw = sqlite3.connect(path)
    raw.executescript(
        "BEGIN; CREATE TABLE assistant_runs (id TEXT PRIMARY KEY);"
        " CREATE TABLE budget_requests (id TEXT PRIMARY KEY); PRAGMA user_version = 3; COMMIT;"
    )
    raw.close()

    conn = db.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    store = DictionaryStore(conn)
    assert {entry.word: entry.misheard for entry in store.list()} == {"手機": [], "Claude": ["cloud"]}
    rows = conn.execute("SELECT word_key, form_key, status FROM dictionary_evidence")
    assert {tuple(row) for row in rows} == {("手機", "首機", "pending"), ("claude", "cloud", "rule")}
    assert {"assistant_runs", "budget_requests"} <= schema_names(conn, "table")
    conn.close()


def test_the_v4_migration_leaves_a_v3_evidence_table_alone(tmp_path):
    path = tmp_path / "ours-v3.db"
    v2_database(path, [("手機", ["首機"], "learned")])
    raw = sqlite3.connect(path)
    db._migrate_v3(raw)
    raw.execute("UPDATE dictionary_evidence SET count = 2")
    raw.commit()
    raw.close()

    conn = db.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert [tuple(row) for row in conn.execute("SELECT count FROM dictionary_evidence")] == [(2,)]
    conn.close()


def v4_database(path):
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V1)
    raw.executescript(db._MIGRATION_V2)
    db._migrate_v3(raw)
    db._migrate_v4(raw)
    raw.execute(
        "INSERT INTO history (created_at_ms, kind, raw_text, text, cleaned, audio_seconds,"
        " stt_ms, llm_ms) VALUES (5, 'dictation', 'a', 'A', 1, 1.0, 10, 20)"
    )
    raw.execute("INSERT INTO dictionary (word, created_at_ms) VALUES ('拉斐爾', 1)")
    raw.commit()
    raw.close()


def test_a_v4_database_gets_the_turns_table_at_v5_and_keeps_its_rows(tmp_path):
    path = tmp_path / "v4.db"
    v4_database(path)

    conn = db.connect(path)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert describe_columns(conn, "agent_turns") == SCHEMA_V108["agent_turns"]
    assert conn.execute("SELECT count(*) FROM agent_turns").fetchone()[0] == 0
    assert HistoryStore(conn).latest().text == "A"
    assert [e.word for e in DictionaryStore(conn).list()] == ["拉斐爾"]
    conn.close()


def v5_database(path):
    v4_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V5)
    raw.execute(
        "INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status)"
        " VALUES (1, 's', 'q', 'chat', '答', 'a', 'done')"
    )
    raw.commit()
    raw.close()


def assert_has_the_latest_schema(migrated, fresh):
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert schema_names(migrated, "table") == schema_names(fresh, "table")
    assert schema_names(migrated, "index") == schema_names(fresh, "index")
    for table in SCHEMA_V16:
        assert describe_columns(migrated, table) == describe_columns(fresh, table)
    assert migrated.execute("SELECT question FROM agent_turns").fetchone()[0] == "q"
    assert HistoryStore(migrated).latest().text == "A"


def test_a_v5_database_ends_with_the_same_schema_as_a_new_one_and_keeps_its_rows(tmp_path, conn):
    path = tmp_path / "v5.db"
    v5_database(path)

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    migrated.close()


def test_a_v6_database_with_the_removed_calendars_table_loses_it_and_keeps_its_rows(tmp_path, conn):
    path = tmp_path / "v6.db"
    v5_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(
        "BEGIN; CREATE TABLE calendars (id INTEGER PRIMARY KEY, label TEXT NOT NULL,"
        " created_at_ms INTEGER NOT NULL); PRAGMA user_version = 6; COMMIT;"
    )
    raw.execute("INSERT INTO calendars (label, created_at_ms) VALUES ('Personal', 1)")
    raw.commit()
    raw.close()

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    migrated.close()


def v7_database(path):
    v5_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V6)
    raw.executescript(db._MIGRATION_V7)
    raw.close()


def test_a_v7_database_gets_the_audit_table_at_v8_and_keeps_its_rows(tmp_path, conn):
    path = tmp_path / "v7.db"
    v7_database(path)

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    assert describe_columns(migrated, "tool_audit") == SCHEMA_V10["tool_audit"]
    assert migrated.execute("SELECT count(*) FROM tool_audit").fetchone()[0] == 0
    migrated.close()


def v8_database(path):
    v7_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V8)
    raw.execute(
        "INSERT INTO tool_audit (at_ms, server, tool, tier, approver, outcome)"
        " VALUES (7, 'Notes', 'look', 'T0', 'auto', 'ok')"
    )
    raw.commit()
    raw.close()


def test_a_v8_database_gets_the_worker_tables_at_v9_and_keeps_its_audit(tmp_path, conn):
    path = tmp_path / "v8.db"
    v8_database(path)

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    kept = migrated.execute("SELECT server, tool, outcome, task_id FROM tool_audit").fetchall()
    assert [tuple(row) for row in kept] == [("Notes", "look", "ok", None)]
    assert migrated.execute("SELECT count(*) FROM worker_tasks").fetchone()[0] == 0
    assert migrated.execute("SELECT count(*) FROM worker_steps").fetchone()[0] == 0
    migrated.close()


def test_a_failed_v9_migration_leaves_the_database_at_v8(tmp_path):
    path = tmp_path / "v8.db"
    v8_database(path)
    raw = sqlite3.connect(path)
    raw.execute("CREATE TABLE worker_tasks (x)")
    raw.commit()
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.migrate(raw)
    assert isinstance(failure.value.__cause__, sqlite3.OperationalError)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 8
    assert "task_id" not in [row[1] for row in raw.execute("PRAGMA table_info(tool_audit)")]
    raw.close()


def v9_database(path):
    v8_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V9)
    raw.execute(
        "INSERT INTO worker_tasks (created_at_ms, state, session_id, language, text)"
        " VALUES (7, 'done', 's', 'en', 'look it up')"
    )
    raw.commit()
    raw.close()


def test_a_v9_database_gets_the_learned_names_at_v10_and_keeps_its_tasks(tmp_path, conn):
    path = tmp_path / "v9.db"
    v9_database(path)

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    assert migrated.execute("SELECT count(*) FROM open_targets").fetchone()[0] == 0
    assert migrated.execute("SELECT text FROM worker_tasks").fetchone()[0] == "look it up"
    migrated.close()


def test_a_failed_v10_migration_leaves_the_database_at_v9(tmp_path):
    path = tmp_path / "v9.db"
    v9_database(path)
    raw = sqlite3.connect(path)
    raw.execute("CREATE TABLE open_targets (x)")
    raw.commit()
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.migrate(raw)
    assert isinstance(failure.value.__cause__, sqlite3.OperationalError)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 9
    raw.close()


def v10_database(path):
    v9_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(db._MIGRATION_V10)
    raw.execute(
        "INSERT INTO worker_steps (task_id, n, at_ms, kind, outcome) VALUES (1, 1, 8, 'tool', 'ok')"
    )
    raw.commit()
    raw.close()


def test_a_v10_database_gets_the_steps_at_v11_and_its_turns_are_voice(tmp_path, conn):
    path = tmp_path / "v10.db"
    v10_database(path)

    migrated = db.connect(path)
    assert_has_the_latest_schema(migrated, conn)
    turn = migrated.execute("SELECT source, model FROM agent_turns").fetchone()
    assert (turn["source"], turn["model"]) == ("voice", None)
    assert migrated.execute("SELECT reason FROM worker_steps").fetchone()[0] is None
    assert migrated.execute("SELECT count(*) FROM agent_steps").fetchone()[0] == 0
    migrated.close()


def test_a_failed_v11_migration_leaves_the_database_at_v10(tmp_path):
    path = tmp_path / "v10.db"
    v10_database(path)
    raw = sqlite3.connect(path)
    raw.execute("CREATE TABLE agent_steps (x)")
    raw.commit()
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.migrate(raw)
    assert isinstance(failure.value.__cause__, sqlite3.OperationalError)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 10
    assert "source" not in [c[1] for c in raw.execute("PRAGMA table_info(agent_turns)")]
    raw.close()


def test_a_failed_v8_migration_leaves_the_database_at_v7(tmp_path):
    path = tmp_path / "v7.db"
    v7_database(path)
    raw = sqlite3.connect(path)
    raw.execute("CREATE TABLE tool_audit (x)")
    raw.commit()
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.migrate(raw)
    assert isinstance(failure.value.__cause__, sqlite3.OperationalError)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 7
    assert "tool_audit_at" not in schema_names(raw, "index")
    raw.close()


def test_a_database_that_is_at_the_latest_version_is_left_alone(tmp_path):
    path = tmp_path / "latest.db"
    first = db.connect(path)
    first.execute(
        "INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status)"
        " VALUES (1, 's', 'q', 'chat', '答', 'a', 'done')"
    )
    first.commit()
    first.close()

    second = db.connect(path)
    assert second.execute("SELECT question, cost_usd FROM agent_turns").fetchone()[:] == ("q", 0)
    second.close()


def test_a_failed_v5_migration_leaves_the_database_at_v4(tmp_path):
    path = tmp_path / "v4.db"
    v4_database(path)
    raw = sqlite3.connect(path)
    raw.execute("CREATE TABLE agent_turns (x)")
    raw.commit()
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.migrate(raw)
    assert isinstance(failure.value.__cause__, sqlite3.OperationalError)
    assert not raw.in_transaction
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 4
    assert "agent_turns_created" not in schema_names(raw, "index")
    raw.close()


def test_dictionary_words_are_unique(conn):
    conn.execute("INSERT INTO dictionary (word, created_at_ms) VALUES ('拉斐爾', 1)")
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO dictionary (word, created_at_ms) VALUES ('拉斐爾', 2)")


def test_rows_can_be_read_by_name(conn):
    assert conn.row_factory is sqlite3.Row


def test_a_file_database_uses_wal_and_keeps_its_data_when_reopened(tmp_path):
    path = tmp_path / "raphael.db"
    first = db.connect(path)
    assert first.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    SettingsStore(first).set("languages", ["ja-JP"])
    first.close()

    second = db.connect(str(path))
    assert SettingsStore(second).get("languages") == ["ja-JP"]
    assert second.execute("PRAGMA user_version").fetchone()[0] == LATEST
    second.close()


def test_every_write_the_stores_make_is_committed(tmp_path):
    path = tmp_path / "raphael.db"
    writer, reader = db.connect(path), db.connect(path)
    history, dictionary, settings = (
        HistoryStore(writer),
        DictionaryStore(writer),
        SettingsStore(writer),
    )

    def history_texts():
        return [i.text for i in HistoryStore(reader).list()]

    def dictionary_words():
        return [(e.word, e.misheard) for e in DictionaryStore(reader).list()]

    history.add(item(created_at_ms=1000, text="old"))
    assert history_texts() == ["old"]
    history.prune(older_than_ms=1500)
    assert history_texts() == []
    gone = history.add(item(created_at_ms=2000, text="gone"))
    assert history_texts() == ["gone"]
    history.delete(gone)
    assert history_texts() == []

    dictionary.add("拉斐爾", ["拉菲爾"])
    assert dictionary_words() == [("拉斐爾", ["拉菲爾"])]
    dictionary.add("拉斐爾", ["拉非爾"])
    assert dictionary_words() == [("拉斐爾", ["拉菲爾", "拉非爾"])]
    extra = dictionary.add("甲")
    assert [word for word, _ in dictionary_words()] == ["甲", "拉斐爾"]
    dictionary.delete(extra.id)
    assert [word for word, _ in dictionary_words()] == ["拉斐爾"]
    dictionary.delete(dictionary.add("Tailscale", source="learned").id)
    assert DictionaryStore(reader).dismissed() == {"Tailscale"}

    seen = DictionaryStore(reader)
    assert dictionary.learn_pair("Claude", "cloud") is Learned.TERM
    assert ("cloud", "Claude") in seen.hint_forms()
    assert ("cloud", "Claude") not in seen.replacements()
    assert dictionary.learn_pair("Claude", "cloud") is Learned.RULE
    assert ("cloud", "Claude") in seen.replacements()
    assert dictionary.learn_pair("cloud", "Claude") is Learned.REVERTED
    assert ("cloud", "Claude") not in seen.hint_forms()
    assert dictionary.learn_pair("Claude", "cloud") is Learned.NOTHING
    assert "Claude" in seen.hint_words()

    settings.set("languages", ["ja-JP"])
    assert SettingsStore(reader).get("languages") == ["ja-JP"]

    writer.close()
    reader.close()


def test_a_failed_migration_leaves_no_partial_schema():
    raw = sqlite3.connect(":memory:")
    raw.execute("CREATE TABLE settings (x)")
    raw.commit()

    with pytest.raises(sqlite3.OperationalError):
        db.migrate(raw)

    assert not raw.in_transaction
    assert schema_names(raw, "table") == {"settings"}
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 0
    raw.close()


def test_connect_closes_the_connection_when_setting_it_up_fails(monkeypatch):
    opened = []

    def failing_migrate(conn):
        opened.append(conn)
        raise RuntimeError("boom")

    monkeypatch.setattr(db, "migrate", failing_migrate)
    with pytest.raises(RuntimeError):
        db.connect(":memory:")
    with pytest.raises(sqlite3.ProgrammingError):
        opened[0].execute("SELECT 1")


def v14_database(path):
    raw = sqlite3.connect(path)
    for version in range(1, 15):
        step = db._MIGRATIONS[version]
        if callable(step):
            step(raw)
        else:
            raw.executescript(step)
    raw.execute(
        "INSERT INTO agent_turns (created_at_ms, session_id, question, route, prefix, text, status)"
        " VALUES (1, 's', 'q', 'chat', '答', 'a', 'done')"
    )
    raw.execute(
        "INSERT INTO agent_summary (id, text, through_turn_id, updated_at_ms)"
        " VALUES (1, 'the summary', 1, 9)"
    )
    raw.execute(
        "INSERT INTO worker_tasks (created_at_ms, state, session_id, language, text)"
        " VALUES (2, 'done', 's', 'en', 't')"
    )
    raw.commit()
    raw.close()


def test_a_v14_database_gets_the_members_and_the_rules_and_everything_old_is_raphaels(tmp_path, conn):
    path = tmp_path / "v14.db"
    v14_database(path)

    migrated = db.connect(path)
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert schema_names(migrated, "table") == schema_names(conn, "table")
    assert schema_names(migrated, "index") == schema_names(conn, "index")
    assert tuple(migrated.execute("SELECT member_id, peer_id FROM agent_turns").fetchone()) == (0, None)
    assert tuple(migrated.execute("SELECT member_id, routine_id FROM worker_tasks").fetchone()) == (
        0,
        None,
    )
    assert tuple(migrated.execute("SELECT * FROM conversation_summaries").fetchone()) == (
        0,
        "the summary",
        1,
        9,
    )
    migrated.close()


def test_a_failed_v15_migration_leaves_the_database_at_v14(tmp_path, monkeypatch):
    path = tmp_path / "v14.db"
    v14_database(path)
    monkeypatch.setattr(db, "_MEMBERS_TABLES", (*db._MEMBERS_TABLES, "NOT SQL"))
    with pytest.raises(db.DatabaseRecoveryError) as failure:
        db.connect(path)
    assert isinstance(failure.value.__cause__, sqlite3.Error)
    raw = sqlite3.connect(path)
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 14
    assert raw.execute("SELECT text FROM agent_summary").fetchone()[0] == "the summary"
    assert "members" not in schema_names(raw, "table")
    raw.close()


SAFETY_BRANCH_V15 = """
BEGIN;
CREATE TABLE safety_rules (id INTEGER PRIMARY KEY, action TEXT NOT NULL, verdict TEXT NOT NULL,
  position INTEGER NOT NULL);
CREATE TABLE safety_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE worker_questions (id TEXT PRIMARY KEY, task_id INTEGER NOT NULL,
  member_id INTEGER NOT NULL DEFAULT 0, prefix TEXT NOT NULL, text TEXT NOT NULL, tier TEXT,
  created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, remaining_s REAL NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting', answered_at_ms INTEGER);
CREATE INDEX worker_questions_task ON worker_questions(task_id);
PRAGMA user_version = 15;
COMMIT;
"""


def assert_same_schema(migrated, fresh):
    assert migrated.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert schema_names(migrated, "table") == schema_names(fresh, "table")
    assert schema_names(migrated, "index") == schema_names(fresh, "index")
    for table in SCHEMA_V16:
        assert describe_columns(migrated, table) == describe_columns(fresh, table)


def test_a_database_at_the_members_v15_gets_only_the_rules(tmp_path, conn):
    path = tmp_path / "v15.db"
    v14_database(path)
    raw = sqlite3.connect(path)
    db._migrate_v15(raw)
    raw.execute("INSERT INTO members (name, position, created_at_ms) VALUES ('Ann', 0, 1)")
    raw.commit()
    raw.close()

    migrated = db.connect(path)
    assert_same_schema(migrated, conn)
    assert migrated.execute("SELECT name FROM members").fetchone()[0] == "Ann"
    assert migrated.execute("SELECT text FROM conversation_summaries").fetchone()[0] == "the summary"
    migrated.close()


def test_a_database_at_the_safety_branchs_v15_gets_the_members_and_keeps_its_rules(tmp_path, conn):
    path = tmp_path / "v15-safety.db"
    v14_database(path)
    raw = sqlite3.connect(path)
    raw.executescript(SAFETY_BRANCH_V15)
    raw.execute("INSERT INTO safety_rules (action, verdict, position) VALUES ('pay', 'ask', 0)")
    raw.execute(
        "INSERT INTO worker_questions (id, task_id, member_id, prefix, text, created_at_ms,"
        " expires_at_ms, remaining_s) VALUES ('q1', 1, 0, '問', 'line', 1, 2, 3.0)"
    )
    raw.commit()
    raw.close()

    migrated = db.connect(path)
    assert_same_schema(migrated, conn)
    assert migrated.execute("SELECT action FROM safety_rules").fetchone()[0] == "pay"
    assert migrated.execute("SELECT state FROM worker_questions").fetchone()[0] == "waiting"
    assert tuple(migrated.execute("SELECT * FROM conversation_summaries").fetchone()) == (
        0,
        "the summary",
        1,
        9,
    )
    assert tuple(migrated.execute("SELECT member_id, peer_id FROM agent_turns").fetchone()) == (0, None)
    migrated.close()


def test_the_v15_and_v16_migrations_can_run_again_on_a_current_database(conn):
    db._migrate_v15(conn)
    db._migrate_v16(conn)
    db._migrate_v16(conn)
    conn.execute(f"PRAGMA user_version = {LATEST}")
    fresh = db.connect(":memory:")
    assert_same_schema(conn, fresh)
    fresh.close()


def test_v18_preserves_live_messages_and_their_order_and_cascade(tmp_path):
    path = tmp_path / "v17.db"
    raw = sqlite3.connect(path)
    for version in range(1, 18):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO agent_turns (session_id, question, route, prefix, text, status, created_at_ms) VALUES ('s', 'q', 'answer', '', '', 'done', 1)")
    raw.execute("INSERT INTO agent_messages VALUES (1, 0, 'progress', 'Checking', 1)")
    raw.execute("INSERT INTO agent_messages VALUES (1, 1, 'reply', 'Done', 2)")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    assert [tuple(row) for row in migrated.execute("SELECT seq, kind, text FROM agent_messages ORDER BY seq")] == [(0, "progress", "Checking"), (1, "reply", "Done")]
    migrated.execute("INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) VALUES (1, 2, 'thinking', 'A public decision', 3)")
    migrated.execute("INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) VALUES (1, 3, 'media', '{}', 4)")
    assert [row[0] for row in migrated.execute("SELECT after_turn_id FROM agent_messages ORDER BY seq")] == [None, None, 1, 1]
    migrated.execute("PRAGMA foreign_keys = ON")
    migrated.commit()
    migrated.execute("PRAGMA foreign_keys = ON")
    migrated.execute("DELETE FROM agent_turns WHERE id = 1")
    assert migrated.execute("SELECT COUNT(*) FROM agent_messages").fetchone()[0] == 0
    migrated.close()


def test_v21_quotes_preserve_old_turns_and_survive_reopening(tmp_path):
    from raphael_core.agent.history import AgentHistory

    path = tmp_path / "v20.db"
    raw = sqlite3.connect(path)
    for version in range(1, 21):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO agent_turns (session_id, question, route, prefix, text, status, created_at_ms) VALUES ('old', 'q', 'chat', '', 'a', 'done', 1)")
    raw.commit(); raw.close()
    migrated = db.connect(path)
    history = AgentHistory(migrated)
    assert history.get(1).quote is None
    quote = {"text": "Selected passage", "author": "Teacher"}
    new_id = history.add(session_id="new", question="Explain", route="chat", prefix="", text="Answer", status="done", quote=quote)
    migrated.close()
    reopened = db.connect(path)
    assert AgentHistory(reopened).get(new_id).quote == quote
    assert AgentHistory(reopened).get(1).question == "q"
    reopened.close()


def test_v23_automation_and_rooms_survive_reopen_and_keep_existing_routines(tmp_path):
    path = tmp_path / "automations.db"
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    for version in range(1, 23):
        step = db._MIGRATIONS[version]
        step(conn) if callable(step) else conn.executescript(step)
    conn.execute("INSERT INTO routines (member_id,title,prompt,schedule,enabled,created_at_ms) VALUES (0,'Report','Check','{\"kind\":\"daily\",\"time\":\"09:00\"}',1,1)")
    conn.commit()
    db.migrate(conn)
    conn.execute("INSERT INTO routine_runs (routine_id, started, status) VALUES (1, 1, 'running')")
    conn.execute("INSERT INTO rooms (name,created) VALUES ('Team',1)")
    conn.execute("INSERT INTO room_members VALUES (1,0)")
    conn.execute("INSERT INTO room_messages (room_id,text,created,request_id) VALUES (1,'Hello',1,'request')")
    conn.commit(); conn.close()
    reopened = db.connect(path)
    assert reopened.execute("SELECT title FROM routines").fetchone()[0] == "Report"
    assert reopened.execute("SELECT status FROM routine_runs").fetchone()[0] == "running"
    assert reopened.execute("SELECT text FROM room_messages").fetchone()[0] == "Hello"
    with pytest.raises(sqlite3.IntegrityError):
        reopened.execute("INSERT INTO room_messages (room_id,text,created,request_id) VALUES (1,'Again',1,'request')")
    reopened.close()


def test_v22_preserves_old_members_and_adds_private_preferences(tmp_path):
    path = tmp_path / "v21.db"
    raw = sqlite3.connect(path)
    for version in range(1, 22):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO members (name, position, created_at_ms, instructions) VALUES ('Ada', 0, 1, 'Existing instructions')")
    raw.commit()
    raw.close()
    migrated = db.connect(path)
    row = migrated.execute("SELECT * FROM members").fetchone()
    assert row["instructions"] == "Existing instructions"
    assert row["reply_style"] == "full" and row["blurb"] == ""
    assert all(row[field] == 0 for field in ("read_aloud", "notify", "ask_before_members", "pinned", "hidden"))
    migrated.close()
    reopened = db.connect(path)
    assert reopened.execute("SELECT COUNT(*) FROM member_commands").fetchone()[0] == 0
    assert reopened.execute("SELECT COUNT(*) FROM member_skills").fetchone()[0] == 0
    reopened.close()


def test_v24_assigns_each_legacy_member_a_stable_default_conversation(tmp_path, conn):
    from raphael_core.agent.conversations import Conversations
    from raphael_core.agent.history import AgentHistory

    assert Conversations(conn).get(Conversations(conn).main(0))["created_at_ms"] > 0

    path = tmp_path / "v23.db"
    raw = sqlite3.connect(path)
    for version in range(1, 24):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    raw.execute("INSERT INTO members(id,name,position,created_at_ms) VALUES (7,'Legacy member',0,1)")
    for member, question, stamp in [(0, "First\nquestion", 100), (7, "Member question", 200), (0, "Later", 300)]:
        raw.execute("INSERT INTO agent_turns (session_id, member_id, question, route, prefix, text, status, created_at_ms) VALUES (?, ?, ?, 'chat', '', 'answer', 'done', ?)", (str(stamp), member, question, stamp))
    raw.commit(); raw.close()
    migrated = db.connect(path)
    conversations = Conversations(migrated)
    main, member = conversations.main(0), conversations.main(7)
    assert main != member
    assert conversations.get(main)["title"] == "First question"
    assert [AgentHistory(migrated).get(id).conversation_id for id in (1, 2, 3)] == [main, member, main]
    assert (conversations.get(main)["created_at_ms"], conversations.get(main)["updated_at_ms"]) == (100, 300)
    migrated.close()
    reopened = db.connect(path)
    assert Conversations(reopened).main(0) == main
    assert len(Conversations(reopened).list(7)) == 1
    reopened.close()


def test_composio_cards_upgrade_without_losing_existing_cards_or_the_turn_delete_trigger(tmp_path, monkeypatch):
    from raphael_core.connectors.secret_cards import SecretCardStore
    path = tmp_path / "v90.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 90)
        conn = db.connect(path)
    with conn:
        turn = conn.execute(
            "INSERT INTO agent_turns (created_at_ms,session_id,question,route,prefix,text,status,source)"
            " VALUES (1,'test','Test','answer','','','running','app')"
        ).lastrowid
    original = SecretCardStore(conn).open(turn_id=turn, member_id=0, conversation_id=None, server_id="EXAMPLE_KEY",
        kind="key", secret="key", name="Example", language="en", done=[("tool", "digest")])
    conn.close()
    conn = db.connect(path)
    cards = SecretCardStore(conn)
    assert cards.get(original.id) == original
    card = cards.open(turn_id=turn, member_id=0, conversation_id=None, server_id="composio",
        kind="composio", secret="API key", name="Composio", language="en")
    assert card.view()["composio"] is True
    with conn:
        conn.execute("DELETE FROM agent_turns WHERE id=?", (turn,))
    assert cards.for_turns([turn]) == {}
    conn.close()


def test_v52_login_cards_preserve_pending_cards_and_the_turn_delete_trigger(tmp_path):
    from raphael_core.connectors.secret_cards import SecretCardStore
    path = tmp_path / "v51.db"
    raw = sqlite3.connect(path)
    raw.row_factory = sqlite3.Row
    for version in range(1, 52):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    with raw:
        turn = raw.execute(
            "INSERT INTO agent_turns (created_at_ms,session_id,question,route,prefix,text,status,source)"
            " VALUES (1,'test','Test','answer','','','running','app')"
        ).lastrowid
    original = SecretCardStore(raw).open(turn_id=turn, member_id=0, conversation_id=None, server_id="connection",
        kind="header", secret="Authorization", name="Example", language="en")
    raw.close()
    upgraded = db.connect(path)
    cards = SecretCardStore(upgraded)
    assert cards.get(original.id) == original
    login = cards.open(turn_id=turn, member_id=0, conversation_id=None, server_id="reference", kind="login",
        secret="login", name="https://example.com", language="en")
    assert login.view()["login"]
    with upgraded:
        upgraded.execute("DELETE FROM agent_turns WHERE id=?", (turn,))
    assert upgraded.execute("SELECT COUNT(*) FROM secret_cards").fetchone()[0] == 0
    upgraded.close()
    reopened = db.connect(path)
    assert reopened.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION
    reopened.close()


def test_v53_follows_v52_and_keeps_login_references_and_both_card_tables(tmp_path):
    from raphael_core.connectors.secret_cards import SecretCardStore

    path = tmp_path / "login-before-proposals.db"
    raw = sqlite3.connect(path)
    raw.row_factory = sqlite3.Row
    for version in range(1, 53):
        step = db._MIGRATIONS[version]
        step(raw) if callable(step) else raw.executescript(step)
    assert raw.execute("PRAGMA user_version").fetchone()[0] == 52
    with raw:
        turn = raw.execute(
            "INSERT INTO agent_turns (created_at_ms,session_id,question,route,prefix,text,status,source)"
            " VALUES (1,'sample','Connect','answer','','','running','app')"
        ).lastrowid
    login = SecretCardStore(raw).open(turn_id=turn, member_id=0, conversation_id=None, server_id="sample-reference",
        kind="login", secret="login", name="https://example.invalid", language="en")
    with raw:
        raw.execute("INSERT INTO computer_logins VALUES (0,'https://example.invalid','sample-reference')")
    raw.close()

    upgraded = db.connect(path)
    assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert SecretCardStore(upgraded).get(login.id) == login
    assert upgraded.execute("SELECT reference FROM computer_logins").fetchone()[0] == "sample-reference"
    with upgraded:
        upgraded.execute("INSERT INTO connection_proposals (id,turn_id,member_id,language,server_id,fields,state) VALUES ('sample',?,0,'en','sample','{}','draft')", (turn,))
        upgraded.execute("DELETE FROM agent_turns WHERE id=?", (turn,))
    assert upgraded.execute("SELECT COUNT(*) FROM secret_cards").fetchone()[0] == 0
    assert upgraded.execute("SELECT COUNT(*) FROM connection_proposals").fetchone()[0] == 0
    upgraded.close()
    reopened = db.connect(path)
    assert reopened.execute("SELECT reference FROM computer_logins").fetchone()[0] == "sample-reference"
    assert {"computer_logins", "connection_proposals"} <= schema_names(reopened, "table")
    reopened.close()


def test_v71_preserves_pairing_states_and_separates_them_from_secret_cards(tmp_path, monkeypatch):
    from raphael_core.agent.history import AgentHistory
    from raphael_core.connectors.secret_cards import SecretCardStore

    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 70)
        conn = db.connect(tmp_path / "v70-pairings.db")
    history = AgentHistory(conn)
    with conn:
        turn_id = conn.execute(
            "INSERT INTO agent_turns (created_at_ms,session_id,question,route,prefix,text,status)"
            " VALUES (1,'setup','Connect','answer','','','done')"
        ).lastrowid
    secret = SecretCardStore(conn).open(turn_id=turn_id, member_id=0, conversation_id=None, server_id="telegram",
                                       kind="messaging", secret="bot_token", name="Telegram", language="en")
    with conn:
        conn.execute("INSERT INTO messaging_card_accounts VALUES (?,?)", ("telegram", secret.id))
        for state in ("pending", "approved", "rejected", "expired"):
            conn.execute("INSERT INTO messaging_pairing_cards VALUES (?,?,?,?,?,?,?,?,?)",
                         (state, secret.id, "telegram", "telegram", 0, "CODE-" + state, "Owner", 123456, state))
    db.migrate(conn)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == LATEST
    assert tuple(conn.execute("SELECT * FROM messaging_card_accounts").fetchone()) == ("telegram", turn_id)
    rows = conn.execute("SELECT id,turn_id,code,state FROM messaging_pairing_cards ORDER BY id").fetchall()
    assert [tuple(row) for row in rows] == [(state, turn_id, "CODE-" + state, state) for state in sorted(("pending", "approved", "rejected", "expired"))]
    with conn:
        conn.execute("DELETE FROM secret_cards WHERE id=?", (secret.id,))
    assert conn.execute("SELECT COUNT(*) FROM messaging_pairing_cards").fetchone()[0] == 4
    history.delete(turn_id)
    assert not conn.execute("SELECT * FROM messaging_pairing_cards").fetchall()
    assert not conn.execute("SELECT * FROM messaging_card_accounts").fetchall()
    conn.close()


def test_shared_packages_migrate_with_access_to_every_skill_the_member_kept(tmp_path, monkeypatch):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 91)
        conn = db.connect(tmp_path / "library.db")
    with conn:
        for member in (3, 8, 12):
            conn.execute("INSERT INTO members(id,name,position,created_at_ms) VALUES (?,?,0,1)", (member, str(member)))
        plugin = conn.execute("INSERT INTO skill_sets(identity,name,version,source,description,folder,metadata) "
                              "VALUES ('plugin','Desk','1','owner/desk','','desk','{}')").lastrowid
        for identifier, name, parent in [(1, "notes", plugin), (2, "weekly", plugin), (3, "report", None), (4, "read", None)]:
            conn.execute("INSERT INTO member_skills(id,member_id,name,description,source,set_id) VALUES (?,-1,?,'','owner',?)",
                         (identifier, name, parent))
        conn.executemany("INSERT INTO member_skill_grants VALUES (?,?,0)", [(3, 1), (8, 2), (0, 3)])
    db.migrate(conn)
    access = {r[0]: json.loads(r[1]) for r in conn.execute("SELECT key,access FROM skill_packages")}
    assert access == {f"set:{plugin}": [12], "skill:3": [3, 8, 12], "skill:4": "all"}
    assert list(map(tuple, conn.execute("SELECT id,package_key FROM member_skills ORDER BY id"))) == [
        (1, f"set:{plugin}"), (2, f"set:{plugin}"), (3, "skill:3"), (4, "skill:4")]
    conn.close()


def test_migration_preserves_existing_handbacks_and_allows_them_to_be_cancelled(monkeypatch):
    from raphael_core.agent.history import AgentHistory
    from raphael_core.computer.handback import HandbackStore

    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 92)
        conn = db.connect(":memory:")
    try:
        history = AgentHistory(conn)
        with conn:
            identifier = conn.execute(
                "INSERT INTO agent_turns(created_at_ms,session_id,question,route,prefix,text,status,member_id)"
                " VALUES(1,'handback','Sign in','answer','','','done',0)",
            ).lastrowid
        store = HandbackStore(conn)
        card = store.open(turn_id=identifier, member_id=0, conversation_id=None, run_id="browser", reason="sign_in",
                          app="Browser", language="en")
        db.migrate(conn)
        assert store.get(card.id) == card
        assert store.move(card.id, "cancelled", error="skipped").error == "skipped"
        history.delete(identifier)
        assert store.get(card.id) is None
    finally:
        conn.close()


def test_v129_adds_raphaels_task_conversations_and_changes_no_conversation_that_was_there(monkeypatch, tmp_path):
    path = tmp_path / "v128.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 128)
        with closing(db.connect(path)) as conn:
            with conn:
                conn.execute("INSERT INTO members(id,name,position,created_at_ms) VALUES (7,'Researcher',0,1)")
                conn.execute("INSERT OR IGNORE INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default) VALUES (0,'Main',1,2,1)")
                conn.execute("INSERT OR IGNORE INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default) VALUES (7,'Notes',3,4,1)")
            before = [tuple(row) for row in conn.execute("SELECT id,member_id,title,is_default,kind FROM conversations ORDER BY id")]
    assert {row[1] for row in before} >= {0, 7}
    with closing(db.connect(path)) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
        assert [tuple(row) for row in upgraded.execute("SELECT id,member_id,title,is_default,kind FROM conversations ORDER BY id")] == before
        assert {row[0] for row in upgraded.execute("SELECT task FROM conversations")} == {0}
        with upgraded:
            task = upgraded.execute(
                "INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task) VALUES (0,'Plan',5,5,0,1)").lastrowid
            upgraded.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task) VALUES (0,'Another plan',6,6,0,1)")
            upgraded.execute("INSERT INTO proactive_tasks(title,conversation_id,created_at_ms) VALUES ('Plan',?,5)", (task,))
        with pytest.raises(sqlite3.IntegrityError, match="task conversations belong to Raphael"):
            upgraded.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task) VALUES (7,'Plan',5,5,0,1)")
        with pytest.raises(sqlite3.IntegrityError, match="task conversations belong to Raphael"):
            upgraded.execute("UPDATE conversations SET is_default = 1 WHERE id = ?", (task,))
        with pytest.raises(sqlite3.IntegrityError):
            upgraded.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms) VALUES (0,'A second main',7,7)")
        with upgraded:
            upgraded.execute("DELETE FROM proactive_tasks WHERE conversation_id = ?", (task,))
        assert upgraded.execute("SELECT COUNT(*) FROM conversations WHERE id = ?", (task,)).fetchone()[0] == 0
        assert upgraded.execute("SELECT COUNT(*) FROM conversations WHERE task = 1").fetchone()[0] == 1
        assert upgraded.execute("SELECT COUNT(*) FROM connect_cards WHERE suggested != 0").fetchone()[0] == 0


def test_v130_turns_a_plan_nobody_started_back_into_a_proposal_with_its_steps(monkeypatch, tmp_path):
    path = tmp_path / "v129.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 129)
        with closing(db.connect(path)) as conn:
            with conn:
                conn.execute("INSERT OR IGNORE INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default) VALUES (0,'Main',1,2,1)")
                opened = conn.execute("INSERT INTO proactive_proposals(kind,title,reason,source,plan,state,task_id,created_at_ms,settled_at_ms)"
                                      " VALUES ('task','Review the sample request','A review waits','patrol','{\"steps\": []}','accepted',1,3,4)").lastrowid
                for title, proposal in (("Review the sample request", opened), ("Plan the sample launch", None), ("Running sample", None)):
                    conversation = conn.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task)"
                                                " VALUES (0,?,5,5,0,1)", (title,)).lastrowid
                    turn = conn.execute("INSERT INTO agent_turns(created_at_ms,session_id,question,route,prefix,text,status,conversation_id)"
                                        " VALUES (5,'proactive','','proactive','','Here is how',  'done',?)", (conversation,)).lastrowid
                    job = conn.execute("INSERT INTO proactive_tasks(title,goal,conversation_id,proposal_id,state,plan_turn_id,created_at_ms)"
                                       " VALUES (?,'Get it out',?,?,?,?,6)",
                                       (title, conversation, proposal, "running" if title == "Running sample" else "planned", turn)).lastrowid
                    conn.execute("INSERT INTO proactive_steps(task_id,position,goal,note,kind,member_id,draft) VALUES (?,1,'Write the copy','',"
                                 "'work',NULL,'{\"awaits\": \"Sample Writer\"}')", (job,))
                    conn.execute("INSERT INTO proactive_steps(task_id,position,goal,note,kind,member_id,draft) VALUES (?,2,'Check it','x','work',0,'')", (job,))
    with closing(db.connect(path)) as upgraded:
        upgraded.row_factory = sqlite3.Row
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
        assert [tuple(row) for row in upgraded.execute("SELECT title, state FROM proactive_tasks")] == [("Running sample", "running")]
        proposals = {row["title"]: row for row in upgraded.execute("SELECT * FROM proactive_proposals")}
        assert (proposals["Review the sample request"]["state"], proposals["Review the sample request"]["task_id"]) == ("open", None)
        made = proposals["Plan the sample launch"]
        assert (made["state"], made["source"], made["reason"], made["liked_at_ms"]) == ("open", "chat", "Get it out", None)
        assert json.loads(made["plan"]) == {"steps": [
            {"goal": "Write the copy", "note": "", "kind": "work", "member_id": None, "draft": {"awaits": "Sample Writer"}},
            {"goal": "Check it", "note": "x", "kind": "work", "member_id": 0, "draft": None}]}
        assert [row[0] for row in upgraded.execute("SELECT title FROM conversations WHERE task = 1")] == ["Running sample"]
        assert upgraded.execute("SELECT COUNT(*) FROM agent_turns WHERE text = 'Here is how'").fetchone()[0] == 1
        assert upgraded.execute("SELECT COUNT(*) FROM proactive_steps").fetchone()[0] == 2


def test_v131_keeps_every_task_with_its_steps_and_conversation_and_a_stopped_one_becomes_cancelled(monkeypatch, tmp_path):
    path = tmp_path / "v130.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 130)
        with closing(db.connect(path)) as conn:
            with conn:
                conn.execute("INSERT INTO proactive_proposals(kind,title,source,plan,state,task_id,created_at_ms,settled_at_ms,liked_at_ms)"
                             " VALUES ('task','Compare sample prices','patrol','{\"steps\": []}','accepted',1,3,4,5)")
                for state in ("running", "needs", "done", "stopped"):
                    conversation = conn.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task)"
                                                " VALUES (0,?,5,5,0,1)", (state,)).lastrowid
                    job = conn.execute("INSERT INTO proactive_tasks(title,conversation_id,state,run_turn_id,page_id,created_at_ms,finished_at_ms)"
                                       " VALUES (?,?,?,7,'page-1',6,8)", (state, conversation, state)).lastrowid
                    conn.execute("INSERT INTO proactive_steps(task_id,position,goal) VALUES (?,1,'Write the copy')", (job,))
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 131)
        upgraded = db.connect(path)
    with closing(upgraded):
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == 131
        tasks = upgraded.execute("SELECT title,state,run_turn_id,report_turn_id,finished_at_ms FROM proactive_tasks ORDER BY id")
        assert [tuple(row) for row in tasks] == [("running", "running", 7, None, 8), ("needs", "needs", 7, None, 8),
                                                 ("done", "done", 7, None, 8), ("stopped", "cancelled", 7, None, 8)]
        proposals = upgraded.execute("SELECT title,state,task_id,settled_at_ms,liked_at_ms FROM proactive_proposals")
        assert [tuple(row) for row in proposals] == [("Compare sample prices", "accepted", 1, 4, 5)]
        assert upgraded.execute("SELECT COUNT(*) FROM proactive_steps").fetchone()[0] == 4
        assert upgraded.execute("SELECT COUNT(*) FROM conversations WHERE task = 1").fetchone()[0] == 4
        assert upgraded.execute("PRAGMA foreign_key_check(proactive_steps)").fetchall() == []
        with upgraded:
            upgraded.execute("UPDATE proactive_tasks SET state = 'review' WHERE id = 1")
            upgraded.execute("UPDATE proactive_proposals SET state = 'skipped'")
            upgraded.execute("DELETE FROM proactive_tasks WHERE id = 1")
        assert upgraded.execute("SELECT COUNT(*) FROM conversations WHERE task = 1").fetchone()[0] == 3
        with pytest.raises(sqlite3.IntegrityError):
            upgraded.execute("UPDATE proactive_tasks SET state = 'stopped'")


def test_v132_cards_of_tasks_and_ideas_that_are_gone_leave_the_conversation_and_every_other_line_stays(monkeypatch, tmp_path):
    path = tmp_path / "v131.db"
    kept = ['{"type": "proposal_card", "proposal_id": 1}', '{"type": "task_card", "task_id": 1}', '{"type": "proposal_card", "propo',
            '{"type": "action", "task_id": 9}', "not json at all"]
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 131)
        with closing(db.connect(path)) as conn, conn:
            conn.execute("INSERT INTO proactive_proposals(kind,title,created_at_ms) VALUES ('task','Compare sample prices',5)")
            conn.execute("INSERT INTO proactive_tasks(title,conversation_id,created_at_ms) VALUES ('Compare sample prices',7,6)")
            lines = [*kept, '{"type": "proposal_card", "proposal_id": 2}', '{"type": "task_card", "task_id": 2}']
            conn.executemany("INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) VALUES (1,?,'event',?,5)", enumerate(lines))
            conn.execute("INSERT INTO agent_messages(turn_id,seq,kind,text,at_ms) VALUES (1,99,'reply',?,5)", (lines[-1],))
    with closing(db.connect(path)) as upgraded:
        found = upgraded.execute("SELECT text FROM agent_messages ORDER BY seq")
        assert [row[0] for row in found] == [*kept, '{"type": "task_card", "task_id": 2}']


def test_v132_a_cancelled_task_waits_for_the_owner_again_with_its_steps_and_conversation(monkeypatch, tmp_path):
    path = tmp_path / "v131.db"
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 131)
        with closing(db.connect(path)) as conn:
            with conn:
                for state in ("running", "review", "done", "cancelled"):
                    conversation = conn.execute("INSERT INTO conversations(member_id,title,created_at_ms,updated_at_ms,is_default,task)"
                                                " VALUES (0,?,5,5,0,1)", (state,)).lastrowid
                    job = conn.execute("INSERT INTO proactive_tasks(title,conversation_id,state,created_at_ms,finished_at_ms)"
                                       " VALUES (?,?,?,6,8)", (state, conversation, state)).lastrowid
                    conn.execute("INSERT INTO proactive_steps(task_id,position,goal) VALUES (?,1,'Write the copy')", (job,))
    with closing(db.connect(path)) as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == LATEST
        tasks = upgraded.execute("SELECT title,state,finished_at_ms FROM proactive_tasks ORDER BY id")
        assert [tuple(row) for row in tasks] == [("running", "running", 8), ("review", "review", 8), ("done", "done", 8),
                                                 ("cancelled", "review", None)]
        assert upgraded.execute("SELECT COUNT(*) FROM proactive_steps").fetchone()[0] == 4
        assert upgraded.execute("SELECT COUNT(*) FROM conversations WHERE task = 1").fetchone()[0] == 4
