from raphael_core.startup import elapsed_ms

import faulthandler
import logging
import os
import sys
import threading
from pathlib import Path

from raphael_core.stdio_server import claim_stdout, run_stdio
from raphael_core.protocol import DATABASE_RECOVERY, NEWER_DATABASE, RpcError
from raphael_core.router import Router

LIBRARIES_TIMEOUT_S = 60.0


class _StartupRefusal(Router):
    def __init__(self, code, message, data=None):
        super().__init__()
        self.code, self.message, self.data = code, message, data

    async def call(self, method: str, params: dict | None = None) -> None:
        raise RpcError(self.code, self.message, self.data)


def import_speech_libraries() -> None:
    from raphael_core.device import audio, dictation, stt, vad  # noqa: F401


def load_application() -> object:
    from raphael_core import app

    return app


def trust_the_system_certificates() -> None:
    import truststore

    truststore.inject_into_ssl()


def main() -> None:
    sys.stderr.reconfigure(encoding="utf-8", errors="backslashreplace")
    faulthandler.enable(file=sys.stderr, all_threads=True)
    trust_the_system_certificates()
    if "--worker" in sys.argv[1:]:
        from raphael_core.worker.runner import main as worker_main

        worker_main()
        return
    if "--check-voice-decoder" in sys.argv[1:]:
        from raphael_core.messaging.voice import self_check

        sys.exit(self_check())
    if "--check-guest-programs" in sys.argv[1:]:
        from raphael_core.computer.vm import guest_programs_check

        sys.exit(guest_programs_check())
    logging.basicConfig(
        stream=sys.stderr, level=logging.INFO, format="%(levelname)s %(name)s: %(message)s"
    )
    protocol = claim_stdout()
    if all(os.environ.get(key) == "1" for key in ("RAPHAEL_TEST_NATIVE", "RAPHAEL_FAKE_LLM", "RAPHAEL_TEST_NATIVE_STARTUP")):
        import time
        delay_ms = min(10000, max(0, int(os.environ.get("RAPHAEL_TEST_NATIVE_CORE_DELAY_MS", "0"))))
        logging.info("Native startup core delay_ms=%s", delay_ms)
        time.sleep(delay_ms / 1000)
    preload = threading.Thread(target=import_speech_libraries, name="raphael-preload", daemon=True)
    preload.start()
    app_module = load_application()
    from raphael_core.brain.db import DatabaseBackupError, DatabaseRecoveryError, NewerDatabaseError

    logging.info("Startup phase=app_import since_process_start_ms=%.1f", elapsed_ms())

    data_dir = os.environ.get("RAPHAEL_DATA_DIR")
    fake_audio = os.environ.get("RAPHAEL_FAKE_AUDIO")

    try:
        app = app_module.build_app(
            data_dir=Path(data_dir) if data_dir else None,
            fake_audio=Path(fake_audio) if fake_audio else None,
            fake_llm=os.environ.get("RAPHAEL_FAKE_LLM") == "1",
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
    preload.join(LIBRARIES_TIMEOUT_S)
    app.wait_for_libraries(LIBRARIES_TIMEOUT_S)
    run_stdio(app, on_close=app.aclose, output=protocol, stop=app.wait_for_shutdown)
    if app.startup_running:
        logging.shutdown()
        os._exit(0)


if __name__ == "__main__":
    main()
