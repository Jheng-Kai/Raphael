import inspect
import logging
import sqlite3
from collections.abc import Callable
from typing import Literal

logger = logging.getLogger(__name__)

Kind = Literal['turn', 'room']


class ReactionAsks:
    def __init__(self, conn: sqlite3.Connection, start: Callable[[str, tuple, str], bool],
                 cancel: Callable[[str, tuple], str | None]):
        self._conn, self._start, self._cancel = conn, start, cancel

    @staticmethod
    def _mark(kind: str, ref: tuple) -> str:
        return ':'.join(map(str, ref))

    async def changed(self, kind: Kind, ref: tuple, emoji: str | None) -> None:
        marked = False
        try:
            ended = self._cancel(kind, ref)
            if inspect.isawaitable(ended):
                ended = await ended
            if ended:
                self.release(kind, ref, ended)
            if not emoji or self.asked(kind, ref, emoji):
                return
            with self._conn:
                self._conn.execute('INSERT INTO reaction_asks(kind,ref,emoji) VALUES(?,?,?)', (kind, self._mark(kind, ref), emoji))
            marked = True
            if not self._start(kind, ref, emoji):
                self.release(kind, ref, emoji)
        except Exception as error:
            logger.warning('A reaction could not be analysed: %s', type(error).__name__)
            if marked:
                self.release(kind, ref, emoji)

    def release(self, kind: str, ref: tuple, emoji: str) -> None:
        try:
            with self._conn:
                self._conn.execute('DELETE FROM reaction_asks WHERE kind=? AND ref=? AND emoji=?', (kind, self._mark(kind, ref), emoji))
        except sqlite3.Error as error:
            logger.warning('A reaction record could not be released: %s', type(error).__name__)

    def asked(self, kind: str, ref: tuple, emoji: str) -> bool:
        return self._conn.execute('SELECT 1 FROM reaction_asks WHERE kind=? AND ref=? AND emoji=?',
                                  (kind, self._mark(kind, ref), emoji)).fetchone() is not None
