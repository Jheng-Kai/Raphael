import asyncio
import threading
from contextvars import ContextVar

_token = ContextVar("skill_import_token", default=None)
_reporter = ContextVar("skill_import_reporter", default=None)


class ImportCancelled(asyncio.CancelledError):
    pass


class Token:
    def __init__(self):
        self.event = threading.Event()
        self.committed = False

    @property
    def cancelled(self):
        return self.event.is_set()

    def cancel(self):
        if self.committed:
            return False
        self.event.set()
        return True

    def check(self):
        if self.event.is_set():
            raise ImportCancelled()


def start(token, reporter):
    _token.set(token)
    _reporter.set(reporter)


def token():
    return _token.get()


def check():
    held = _token.get()
    if held is not None:
        held.check()


def commit():
    report("install")
    held = _token.get()
    if held is not None:
        held.committed = True


def report(step, done=None, total=None):
    check()
    reporter = _reporter.get()
    if reporter is not None:
        reporter(step, done, total)


async def threaded(function, *args):
    worker = asyncio.ensure_future(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        held = _token.get()
        if held is not None:
            held.event.set()
        try:
            await worker
        except BaseException:
            pass
        raise
