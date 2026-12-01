"""`python -m raphael_core`: the core, speaking JSON-RPC on stdin and stdout.

The Tauri app runs this as a child process. Environment:

- RAPHAEL_DATA_DIR: where the database lives (and the speech models, unless RAPHAEL_MODELS_DIR
  says otherwise); the default is Raphael's folder in the user's application data, with the
  models in Raphael's machine-local folder.
- RAPHAEL_FAKE_AUDIO: a WAV file that the recorder plays in real time in place of the microphone.
- RAPHAEL_FAKE_LLM=1: no OpenRouter; the cleaned text is the transcript as it was, at no cost.
  (The end-to-end tests use the last two.)

`--worker` makes this process the background worker instead (`raphael_core.worker.runner`): the core
starts it that way for the tasks it hands over. The branch is the first thing `main` does, before the
app module (OpenCC, ONNX Runtime) is imported, so a worker starts in a fraction of a second and has
none of the core's libraries in it.

`--check-voice-decoder` decodes a small Opus clip that is built in and exits 0 if it works: the
packaging smoke test uses it to see that the bundle carries the audio decoder of voice messages.

stdout is taken for the protocol (`claim_stdout`) before anything native is imported: the app
module brings in OpenCC, and its start-up thread ONNX Runtime and PortAudio. Whatever they write to
fd 1 goes to stderr, with the log.
"""

from raphael_core.startup import elapsed_ms

import faulthandler
import json
import logging
import os
import sys
import threading
from pathlib import Path

from raphael_core.stdio_server import claim_stdout, run_stdio
from raphael_core.protocol import DATABASE_RECOVERY, NEWER_DATABASE, RpcError, notification
from raphael_core.router import Router

# Long enough for numpy to load from a cold disk; past this the core serves without it.
LIBRARIES_TIMEOUT_S = 60.0
DATABASE_PROGRESS_INTERVAL_S = 5.0


class _StartupRefusal(Router):
    def __init__(self, code, message, data=None):
        super().__init__()
        self.code, self.message, self.data = code, message, data

    async def call(self, method: str, params: dict | None = None) -> None:
        raise RpcError(self.code, self.message, self.data)


def import_speech_libraries() -> None:
    """Import what `app._import_kit` imports (numpy, sherpa-onnx, PortAudio). Start-up runs it while
    the application module is imported: on a cold disk each of the two takes seconds, and one after
    the other they were most of the wait for the first `core.hello`."""
    from raphael_core.device import audio, dictation, stt, vad  # noqa: F401


def load_application() -> object:
    """The application module: the slow part of start-up besides the speech libraries. A plain import
    statement, not a name looked up at run time: the frozen build bundles only the modules its analysis can see."""
    from raphael_core import app

    return app


def trust_the_system_certificates() -> None:
    """TLS is verified against the operating system's certificate store, as a browser verifies it. `httpx` alone trusts
    only certifi's bundle, and security software that inspects HTTPS (Kaspersky Endpoint Security, for one) re-signs
    every site with a root it adds to the system store: the browser opened the sites while every connection of the core
    (Composio, the models) was refused. From here on every SSLContext of the process is truststore's (`httpx2`, the
    plugins' client, used it already)."""
    import truststore

    truststore.inject_into_ssl()


def main() -> None:
    # stderr is drained into the shell's log for the entire sidecar lifetime.
    # Enable before importing native audio, ONNX, SQLite or credential modules.
    sys.stderr.reconfigure(encoding="utf-8", errors="backslashreplace")
    faulthandler.enable(file=sys.stderr, all_threads=True)
    trust_the_system_certificates()  # the worker connects too
    if "--worker" in sys.argv[1:]:
        from raphael_core.worker.runner import main as worker_main  # light: no native libraries

        worker_main()
        return
    if "--check-voice-decoder" in sys.argv[1:]:
        from raphael_core.messaging.voice import self_check  # the packaging smoke test runs this

        sys.exit(self_check())
    logging.basicConfig(
        stream=sys.stderr, level=logging.INFO, format="%(levelname)s %(name)s: %(message)s"
    )
    protocol = claim_stdout()
    if all(os.environ.get(key) == "1" for key in ("RAPHAEL_TEST_NATIVE", "RAPHAEL_FAKE_LLM", "RAPHAEL_TEST_NATIVE_STARTUP")):
        import time
        delay_ms = min(10000, max(0, int(os.environ.get("RAPHAEL_TEST_NATIVE_CORE_DELAY_MS", "0"))))
        logging.info("Native startup core delay_ms=%s", delay_ms)
        time.sleep(delay_ms / 1000)
    # The speech libraries load on a thread of their own while the application is imported and built.
    # They are joined before the first read of stdin (below), which is the rule they stand for.
    preload = threading.Thread(target=import_speech_libraries, name="raphael-preload", daemon=True)
    preload.start()
    app_module = load_application()  # native libraries: only after the claim
    from raphael_core.brain.db import DatabaseBackupError, DatabaseRecoveryError, NewerDatabaseError, startup_progress

    logging.info("Startup phase=app_import since_process_start_ms=%.1f", elapsed_ms())

    data_dir = os.environ.get("RAPHAEL_DATA_DIR")
    fake_audio = os.environ.get("RAPHAEL_FAKE_AUDIO")

    database_notice = threading.Lock()
    heartbeat: list[tuple[threading.Event, threading.Thread]] = []

    def send_database_notice(active: bool) -> None:
        message = notification("core.startup.database", {"active": active})
        with database_notice:
            protocol.write((json.dumps(message) + "\n").encode("ascii"))
            protocol.flush()

    def database_startup(active: bool) -> None:
        if not active:
            while heartbeat:
                finished, beat = heartbeat.pop()
                finished.set()
                beat.join()
            send_database_notice(False)
            return
        send_database_notice(True)
        finished = threading.Event()

        def repeat() -> None:
            seen = startup_progress()
            while not finished.wait(DATABASE_PROGRESS_INTERVAL_S):
                moved = startup_progress()
                if moved != seen:
                    seen = moved
                    send_database_notice(True)

        beat = threading.Thread(target=repeat, name="raphael-database-progress", daemon=True)
        heartbeat.append((finished, beat))
        beat.start()

    try:
        app = app_module.build_app(
            data_dir=Path(data_dir) if data_dir else None,
            fake_audio=Path(fake_audio) if fake_audio else None,
            fake_llm=os.environ.get("RAPHAEL_FAKE_LLM") == "1",
            database_startup=database_startup,
        )
    except (NewerDatabaseError, DatabaseRecoveryError) as error:
        logging.error("%s", error)
        if isinstance(error, DatabaseRecoveryError):
            details = {"database": str(error.path), "backup": str(error.backup) if error.backup else None}
            if isinstance(error, DatabaseBackupError):
                details["reason"] = "backup"
            refusal = _StartupRefusal(DATABASE_RECOVERY, "database_recovery", details)
        else:
            refusal = _StartupRefusal(NEWER_DATABASE, "newer_database")
        preload.join(LIBRARIES_TIMEOUT_S)
        run_stdio(refusal, output=protocol)
        return
    # numpy hangs on Windows if it first loads while stdin is being read: see app.py.
    preload.join(LIBRARIES_TIMEOUT_S)
    app.wait_for_libraries(LIBRARIES_TIMEOUT_S)
    # Until stdin closes or core.shutdown is answered; either way the app is closed on the way out.
    run_stdio(app, on_close=app.aclose, output=protocol, stop=app.wait_for_shutdown)
    if app.startup_running:
        # A thread inside ONNX Runtime (loading a model) cannot be stopped, and letting the
        # interpreter tear down around it risks a crash on the way out. The app is closing anyway.
        logging.shutdown()
        os._exit(0)


if __name__ == "__main__":
    main()
