import asyncio
import json
import weakref
from dataclasses import dataclass

from .guards import wrap_untrusted

_active = weakref.WeakValueDictionary()


def active(conn, task_id=None, turn_id=None):
    return _active.get((conn, task_id, None if task_id else turn_id))


@dataclass
class Batch:
    ids: list
    work: asyncio.Task
    store: object


class TurnWaits:
    def __init__(self, conn, task_id=None, turn_id=None, unread=None):
        self.unread = unread
        self.key = (conn, task_id, None if task_id else turn_id)
        _active[self.key] = self
        self.waiters = set()
        self.commands = {}
        self.batches = {}

    def interrupt(self):
        for wake in self.waiters:
            if not wake.done():
                wake.set_result(True)

    def cancel(self):
        for work in self.pending():
            work.cancel()
        self.interrupt()

    def pending(self):
        return [*self.commands.values(), *(batch.work for batch in self.batches.values())]

    async def wait(self, work, timeout=None):
        if self.unread and self.unread() and not work.done():
            return True
        wake = asyncio.get_running_loop().create_future()
        self.waiters.add(wake)
        try:
            await asyncio.wait([work, wake], timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            return not work.done() and wake.done()
        finally:
            self.waiters.remove(wake)
            wake.cancel()

    async def start(self, ids, store, work):
        self.batches[ids[0]] = Batch(ids, asyncio.create_task(work), store)
        return await self.collect(ids[0])

    async def collect(self, identifier):
        batch = self.batches[identifier]
        try:
            if await self.wait(batch.work):
                return {"collect": identifier, "workers": [
                    {"id": i, "state": batch.store.get(i).state} for i in batch.ids]}
            return batch.work.result()
        except asyncio.CancelledError:
            batch.work.cancel()
            await asyncio.gather(batch.work, return_exceptions=True)
            raise
        finally:
            if batch.work.done():
                self.batches.pop(identifier, None)

    async def finish(self, delivery=None):
        if not self.pending():
            return ""
        if delivery:
            delivery.worked()
        for work in self.pending():
            if await self.wait(work):
                return "Work is still running. Read the new message and continue."
        results = {}
        for key, work in self.commands.items():
            results[key] = {"state": "stopped"} if work.cancelled() else work.result()
        for key, batch in self.batches.items():
            results[key] = batch.work.result().data
        self.commands.clear()
        self.batches.clear()
        return ("Use these completed results to finish the outstanding work. Do not start it again.\n"
                + wrap_untrusted("completed_work", json.dumps(results, ensure_ascii=False), ok=True, limit=32000))
