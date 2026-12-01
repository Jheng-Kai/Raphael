"""The speech libraries load beside the application and are joined before stdin is read."""

import ast
import asyncio
import io
import json
import sqlite3
import threading
from contextlib import closing
from pathlib import Path

import pytest

from raphael_core import __main__ as entry
from raphael_core.brain.db import NewerDatabaseError
from raphael_core.protocol import NEWER_DATABASE, RpcError


class _FakeApp:
    def wait_for_libraries(self, timeout):
        events.append("wait_for_libraries")

    startup_running = False

    async def aclose(self):
        pass

    async def wait_for_shutdown(self):
        pass


events: list[str] = []


def test_speech_libraries_overlap_the_application_import_and_finish_before_stdin(monkeypatch):
    events.clear()
    in_import = threading.Event()
    app_started = threading.Event()

    def libraries():
        events.append("libraries_start")
        in_import.set()
        # The application import only returns once it has seen the library import under way.
        assert app_started.wait(5), "the application import never started beside the libraries"
        events.append("libraries_done")

    def application():
        events.append("application_start")
        app_started.set()
        assert in_import.wait(5), "the libraries were not importing while the application imported"
        events.append("application_done")
        return type("Module", (), {"build_app": staticmethod(lambda **kw: events.append("build_app") or _FakeApp())})

    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: events.append("trust"))
    monkeypatch.setattr(entry, "import_speech_libraries", libraries)
    monkeypatch.setattr(entry, "load_application", application)
    monkeypatch.setattr(entry, "claim_stdout", lambda: events.append("claim_stdout") or object())
    monkeypatch.setattr(entry, "run_stdio", lambda *a, **kw: events.append("run_stdio"))
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    monkeypatch.delenv("RAPHAEL_DATA_DIR", raising=False)

    entry.main()

    assert events[0] == "trust"  # before anything can connect
    assert events.index("claim_stdout") < events.index("libraries_start")  # nothing native before the claim
    assert events.index("libraries_start") < events.index("application_done")
    assert events.index("application_start") < events.index("libraries_done")  # they ran at the same time
    assert events.index("libraries_done") < events.index("run_stdio")  # numpy is in before stdin is read
    assert events.index("libraries_done") < events.index("wait_for_libraries") < events.index("run_stdio")


def test_the_application_module_is_imported_by_a_statement_the_frozen_build_can_see():
    """The packaged core holds only the modules its analysis of import statements finds. A module named in a
    string for importlib is not one of them: the frozen core then starts without the application module and dies."""
    tree = ast.parse(Path(entry.__file__).read_text(encoding="utf-8"))
    imported = {(node.module, alias.name) for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) for alias in node.names}
    assert ("raphael_core", "app") in imported
    assert not any(isinstance(node, ast.Call) and getattr(node.func, "attr", "") == "import_module" for node in ast.walk(tree))


def test_newer_database_returns_a_startup_error_on_the_normal_rpc_channel(monkeypatch):
    protocol = object()
    served = []

    def build_app(**kwargs):
        raise NewerDatabaseError("synthetic newer schema")

    def serve(router, *, output):
        assert output is protocol
        for method in ("core.hello", "settings.get", "settings.set"):
            with pytest.raises(RpcError) as refusal:
                asyncio.run(router.call(method))
            assert (refusal.value.code, refusal.value.message) == (NEWER_DATABASE, "newer_database")
            served.append(method)

    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
    monkeypatch.setattr(entry, "import_speech_libraries", lambda: None)
    monkeypatch.setattr(entry, "load_application", lambda: type("Module", (), {"build_app": staticmethod(build_app)}))
    monkeypatch.setattr(entry, "claim_stdout", lambda: protocol)
    monkeypatch.setattr(entry, "run_stdio", serve)
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    entry.main()
    assert served == ["core.hello", "settings.get", "settings.set"]


def test_corrupt_database_returns_recovery_details_on_startup_channel(monkeypatch, tmp_path):
    from raphael_core.paths import db_path

    path = db_path(tmp_path)
    path.write_bytes(b"invalid SQLite file")
    served = []

    def serve(router, *, output):
        for method in ("core.hello", "settings.get"):
            with pytest.raises(RpcError) as refusal:
                asyncio.run(router.call(method))
            assert (refusal.value.code, refusal.value.message) == (1008, "database_recovery")
            assert refusal.value.data == {"database": str(path), "backup": None}
            served.append(method)

    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
    monkeypatch.setattr(entry, "import_speech_libraries", lambda: None)
    monkeypatch.setattr(entry, "claim_stdout", io.BytesIO)
    monkeypatch.setattr(entry, "run_stdio", serve)
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RAPHAEL_FAKE_LLM", "1")
    entry.main()
    assert served == ["core.hello", "settings.get"]


def test_a_failed_backup_is_refused_with_the_reason_on_the_startup_channel(monkeypatch, tmp_path):
    from raphael_core.brain import db
    from raphael_core.paths import db_path

    path = db_path(tmp_path)
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    def full_disk(conn, file):
        raise OSError("No space left on device")

    served = []

    def serve(router, *, output):
        for method in ("core.hello", "settings.get"):
            with pytest.raises(RpcError) as refusal:
                asyncio.run(router.call(method))
            assert (refusal.value.code, refusal.value.message) == (1008, "database_recovery")
            assert refusal.value.data == {"database": str(path), "backup": None, "reason": "backup"}
            served.append(method)

    monkeypatch.setattr(db, "_backup_database", full_disk)
    monkeypatch.setitem(db._MIGRATIONS, version + 1, lambda conn: None)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
    monkeypatch.setattr(entry, "import_speech_libraries", lambda: None)
    monkeypatch.setattr(entry, "claim_stdout", io.BytesIO)
    monkeypatch.setattr(entry, "run_stdio", serve)
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RAPHAEL_FAKE_LLM", "1")
    entry.main()
    assert served == ["core.hello", "settings.get"]


def test_database_startup_reports_integrity_work_before_hello(monkeypatch, tmp_path):
    from raphael_core.brain import db
    from raphael_core.paths import db_path

    path = db_path(tmp_path)
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("CREATE TABLE sample(value INTEGER CHECK(value > 0))")
        conn.execute("PRAGMA ignore_check_constraints=ON")
        with conn:
            conn.execute("INSERT INTO sample VALUES (-1)")
        conn.execute(f"PRAGMA user_version={db.LATEST_VERSION - 1}")

    protocol = io.BytesIO()
    start_messages = []
    original_connect = sqlite3.connect

    def open_connection(source, **kwargs):
        conn = original_connect(source, **kwargs)
        if source == path:
            def trace(sql):
                if sql == "PRAGMA quick_check":
                    start_messages.extend(map(json.loads, protocol.getvalue().splitlines()))

            conn.set_trace_callback(trace)
        return conn

    def serve(router, *, output):
        with pytest.raises(RpcError) as error:
            asyncio.run(router.call("core.hello"))
        assert error.value.code == 1008

    monkeypatch.setattr(sqlite3, "connect", open_connection)
    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
    monkeypatch.setattr(entry, "import_speech_libraries", lambda: None)
    monkeypatch.setattr(entry, "claim_stdout", lambda: protocol)
    monkeypatch.setattr(entry, "run_stdio", serve)
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RAPHAEL_FAKE_LLM", "1")

    entry.main()

    messages = list(map(json.loads, protocol.getvalue().splitlines()))
    assert [message["params"] for message in start_messages] == [{"active": True}]
    assert [(message["method"], message["params"]) for message in messages] == [
        ("core.startup.database", {"active": True}),
        ("core.startup.database", {"active": False}),
    ]


def _run_startup_with_backup(monkeypatch, tmp_path, backup, migration=None):
    from raphael_core.brain import db
    from raphael_core.paths import db_path

    path = db_path(tmp_path)
    with closing(db.connect(path)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

    def cannot_apply(conn):
        raise sqlite3.IntegrityError("the migration cannot apply")

    protocol = io.BytesIO()

    def serve(router, *, output):
        with pytest.raises(RpcError):
            asyncio.run(router.call("core.hello"))

    monkeypatch.setattr(db, "_backup_database", backup)
    monkeypatch.setitem(db._MIGRATIONS, version + 1, migration or cannot_apply)
    monkeypatch.setattr(db, "LATEST_VERSION", version + 1)
    monkeypatch.setattr(entry, "DATABASE_PROGRESS_INTERVAL_S", 0.05, raising=False)
    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
    monkeypatch.setattr(entry, "import_speech_libraries", lambda: None)
    monkeypatch.setattr(entry, "claim_stdout", lambda: protocol)
    monkeypatch.setattr(entry, "run_stdio", serve)
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core"])
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("RAPHAEL_FAKE_LLM", "1")

    entry.main()

    return [json.loads(line)["params"]["active"] for line in protocol.getvalue().splitlines()]


def test_database_progress_repeats_while_a_slow_backup_advances(monkeypatch, tmp_path):
    import time

    from raphael_core.brain import db

    original_backup = db._backup_database

    def slow_backup(conn, file):
        for _ in range(8):
            time.sleep(0.05)
            db._note_progress()
        return original_backup(conn, file)

    states = _run_startup_with_backup(monkeypatch, tmp_path, slow_backup)
    assert len(states) >= 4
    assert states[0] is True and states[-1] is False
    assert set(states[:-1]) == {True}


def test_database_progress_stops_while_a_backup_is_stuck(monkeypatch, tmp_path):
    never_set = threading.Event()

    def stuck_backup(conn, file):
        never_set.wait(0.6)
        raise OSError("the disk stopped answering")

    states = _run_startup_with_backup(monkeypatch, tmp_path, stuck_backup)
    assert states[0] is True and states[-1] is False
    assert states.count(True) <= 3


def test_database_progress_stops_while_a_migration_is_stuck(monkeypatch, tmp_path):
    never_set = threading.Event()

    def stuck_migration(conn):
        never_set.wait(0.6)
        raise sqlite3.IntegrityError("the migration cannot apply")

    states = _run_startup_with_backup(monkeypatch, tmp_path, lambda conn, file: None, migration=stuck_migration)
    assert states[0] is True and states[-1] is False
    assert states.count(True) <= 3


def test_a_background_worker_trusts_the_system_certificates_too(monkeypatch):
    from raphael_core.worker import runner

    events.clear()
    monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: events.append("trust"))
    monkeypatch.setattr(runner, "main", lambda: events.append("worker"))
    monkeypatch.setattr(entry.sys, "argv", ["raphael_core", "--worker"])
    entry.main()
    assert events == ["trust", "worker"]


def test_the_core_writes_its_log_in_utf8_whatever_the_system_code_page(tmp_path, monkeypatch):
    from raphael_core.worker import runner

    log = tmp_path / "stderr.txt"
    with open(log, "w", encoding="cp950", newline="") as stderr:
        monkeypatch.setattr(entry.sys, "stderr", stderr)
        monkeypatch.setattr(entry.faulthandler, "enable", lambda **kwargs: None)
        monkeypatch.setattr(entry, "trust_the_system_certificates", lambda: None)
        monkeypatch.setattr(runner, "main", lambda: print("OSError: 目錄不是空的。", file=entry.sys.stderr))
        monkeypatch.setattr(entry.sys, "argv", ["raphael_core", "--worker"])
        entry.main()
    assert log.read_bytes().decode("utf-8") == "OSError: 目錄不是空的。\n"


def test_tls_is_verified_against_the_systems_store_for_every_client():
    """A root that security software adds to the system store (Kaspersky's HTTPS scanning) is trusted as in the
    browser: the contexts `httpx` and a plain `ssl` socket make are truststore's, which asks the operating system."""
    import ssl

    import httpx
    import truststore

    try:
        entry.trust_the_system_certificates()
        assert isinstance(httpx.create_ssl_context(), truststore.SSLContext)
        assert isinstance(ssl.create_default_context(), truststore.SSLContext)
        assert httpx.create_ssl_context().verify_mode == ssl.CERT_REQUIRED
    finally:
        truststore.extract_from_ssl()
    assert not isinstance(ssl.create_default_context(), truststore.SSLContext)
