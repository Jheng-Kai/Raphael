import contextlib
import json
import logging
import os
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import asdict
from pathlib import Path

from .channels.base import Attachment, Incoming

logger = logging.getLogger(__name__)

FILE_NAME = "messaging-waiting.json"
KEPT_SECONDS = 24 * 3600
MAX_STARTS = 3


def _message(data: dict) -> Incoming:
    return Incoming(**{**data, "attachments": [Attachment(**item) for item in data["attachments"]]})


class WaitingMessages:
    def __init__(self, data_dir: Path, now: Callable[[], float] = time.time) -> None:
        self._path, self._now = data_dir / FILE_NAME, now
        self._rows = self._load()

    def _load(self) -> list[dict]:
        try:
            rows = json.loads(self._path.read_text(encoding="utf-8"))
            return [{"account": str(row["account"]), "at": float(row["at"]), "starts": int(row["starts"]),
                     "message": asdict(_message(row["message"]))} for row in rows]
        except FileNotFoundError:
            return []
        except (OSError, ValueError, TypeError, KeyError):
            logger.warning("The messages that wait for an answer could not be read")
            return []

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        handle, temporary = tempfile.mkstemp(dir=self._path.parent, suffix=".tmp")
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as out:
                json.dump(self._rows, out, ensure_ascii=False)
            os.replace(temporary, self._path)
        except OSError as error:
            logger.warning("A message that waits for an answer could not be kept: %s", type(error).__name__)
        finally:
            with contextlib.suppress(OSError):
                os.unlink(temporary)

    def _remove(self, gone: Callable[[dict], bool]) -> None:
        left = [row for row in self._rows if not gone(row)]
        if len(left) != len(self._rows):
            self._rows = left
            self._save()

    def keep(self, account: str, message: Incoming) -> bool:
        kept = {(row["message"]["chat"], row["message"]["message_id"]) for row in self._rows if row["account"] == account}
        if (message.chat, message.message_id) in kept:
            return False
        self._rows.append({"account": account, "at": self._now(), "starts": 0, "message": asdict(message)})
        self._save()
        return True

    def drop(self, account: str, chat: str, messages: Iterable[str]) -> None:
        ids = set(messages)
        self._remove(lambda row: row["account"] == account and row["message"]["chat"] == chat and row["message"]["message_id"] in ids)

    def forget(self, account: str) -> None:
        self._remove(lambda row: row["account"] == account)

    def after_a_start(self, account: str) -> list[Incoming]:
        self._remove(lambda row: row["account"] == account and (row["starts"] >= MAX_STARTS or self._now() - row["at"] > KEPT_SECONDS))
        rows = [row for row in self._rows if row["account"] == account]
        for row in rows:
            row["starts"] += 1
        if rows:
            self._save()
        return [_message(row["message"]) for row in rows]
