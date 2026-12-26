import asyncio
import contextlib
import logging
import os
import re
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from typing import Any, Protocol

from ..protocol import WORKER_STOPPED, RpcError
from ..worker.channel import Peer, PeerClosed
from .run import TaskRun, stopped

logger = logging.getLogger(__name__)

IDLE_S = 600.0
GRACE_S = 5.0
HELLO_TIMEOUT_S = 60.0
PIPES_END_S = 5.0
CRASH_LIMIT = 3
CRASH_WINDOW_S = 600.0
LINE_LIMIT = 16 * 1024 * 1024
_WINDOWS_FLAGS = 0x00004000 | 0x08000000
_SECRET_NAME = re.compile(r"KEY|TOKEN|SECRET|PASS|CREDENTIAL|AUTH|COOKIE|SESSION", re.IGNORECASE)
_PROXY_NAMES = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY")
_PROXY_PASSWORD = re.compile(r"//[^/@\s:]*:[^/@\s]+@")
STDERR_LINE_MAX = 8192
_LOG_LINE = re.compile(r"^(DEBUG|INFO|WARNING|ERROR|CRITICAL) raphael_core\.worker\.")


class WorkerCrashed(Exception):
    pass


class WorkerUnavailable(WorkerCrashed):
    pass


class WorkerStopped(Exception):
    pass


class Link(Protocol):
    peer: Peer

    async def stop(self) -> None:
        ...

    def kill(self) -> None:
        ...


Connect = Callable[[], Awaitable[Link]]


def worker_command() -> list[str]:
    if getattr(sys, "frozen", False):
        return [sys.executable, "--worker"]
    return [sys.executable, "-m", "raphael_core", "--worker"]


def _leaves_out(name: str, value: str) -> bool:
    if _SECRET_NAME.search(name):
        return True
    if name.upper() != "PWD" and "PWD" in name.upper():
        return True
    return name.upper() in _PROXY_NAMES and bool(_PROXY_PASSWORD.search(value))


def worker_environment(environ: Mapping[str, str] | None = None) -> dict[str, str]:
    source = os.environ if environ is None else environ
    env = {name: value for name, value in source.items() if not _leaves_out(name, value)}
    env["PYTHONIOENCODING"] = "utf-8"
    env["RAPHAEL_WORKER"] = "1"
    return env


class ProcessLink:
    def __init__(self, process: asyncio.subprocess.Process) -> None:
        self.process = process
        self.peer = Peer(self._write)
        self._tasks: list[asyncio.Task[None]] = []
        self._stop_task: asyncio.Task[None] | None = None

    def _write(self, line: str) -> None:
        stdin = self.process.stdin
        if stdin is None or stdin.is_closing():
            raise BrokenPipeError
        stdin.write(line.encode("utf-8") + b"\n")

    async def _lines(self) -> AsyncIterator[str]:
        stdout = self.process.stdout
        assert stdout is not None
        while True:
            try:
                raw = await stdout.readline()
            except (asyncio.LimitOverrunError, ValueError):
                logger.error("The worker wrote a line that is too long")
                return
            if not raw:
                return
            yield raw.decode("utf-8", errors="replace")

    async def _read_stderr(self) -> None:
        stderr = self.process.stderr
        assert stderr is not None
        line = b""
        dropping = False
        while chunk := await stderr.read(65536):
            *complete, line = (line + chunk).split(b"\n")
            for raw in complete:
                self._log_line(raw, dropping)
                dropping = False
            if len(line) > STDERR_LINE_MAX:
                line, dropping = b"", True
        if line:
            self._log_line(line, dropping)

    def _log_line(self, raw: bytes, dropping: bool) -> None:
        text = raw.decode("utf-8", errors="replace").rstrip()
        if not dropping and len(raw) <= STDERR_LINE_MAX and _LOG_LINE.match(text):
            logger.info("worker: %s", text)

    async def _watch(self) -> None:
        await self.peer.serve(self._lines())
        await self._reap()

    async def _reap(self) -> None:
        stdin = self.process.stdin
        if stdin is not None and not stdin.is_closing():
            with contextlib.suppress(OSError):
                stdin.close()
        try:
            await asyncio.wait_for(self.process.wait(), 3.0)
        except TimeoutError:
            self.kill()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.process.wait(), 5.0)

    def start_reading(self) -> None:
        self._tasks = [
            asyncio.ensure_future(self._watch()),
            asyncio.ensure_future(self._read_stderr()),
        ]

    async def stop(self) -> None:
        if self._stop_task is None:
            self._stop_task = asyncio.create_task(self._stop())
        task = self._stop_task
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            self.kill()
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    continue
            task.result()
            raise

    async def _stop(self) -> None:
        stdin = self.process.stdin
        if stdin is not None and not stdin.is_closing():
            with contextlib.suppress(OSError):
                stdin.close()
        try:
            await self._reap()
        finally:
            if getattr(self.process, "returncode", 0) is None:
                self.kill()
            await self.process.wait()
            await self._finish()

    def kill(self) -> None:
        if self.process.returncode is None:
            with contextlib.suppress(ProcessLookupError, OSError):
                self.process.kill()

    async def _finish(self) -> None:
        self.peer.close()
        pending = [task for task in self._tasks if not task.done()]
        if pending:
            await asyncio.wait(pending, timeout=PIPES_END_S)
        for task in self._tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        if self.process.stdin is not None:
            with contextlib.suppress(OSError):
                await asyncio.wait_for(self.process.stdin.wait_closed(), PIPES_END_S)
        transport = getattr(self.process, "_transport", None)
        if transport is not None:
            transport.close()
            for _ in range(200):
                if getattr(transport, "_loop", None) is None:
                    break
                await asyncio.sleep(0)


async def connect_process(command: Sequence[str] | None = None) -> Link:
    kwargs: dict[str, Any] = {}
    if sys.platform == "win32":
        kwargs["creationflags"] = _WINDOWS_FLAGS
    process = await asyncio.create_subprocess_exec(
        *(command if command is not None else worker_command()),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=worker_environment(),
        limit=LINE_LIMIT,
        **kwargs,
    )
    link = ProcessLink(process)
    link.start_reading()
    return link


class WorkerHost:
    def __init__(
        self,
        connect: Connect = connect_process,
        *,
        idle_s: float = IDLE_S,
        grace_s: float = GRACE_S,
        hello_timeout_s: float = HELLO_TIMEOUT_S,
        crash_limit: int = CRASH_LIMIT,
        crash_window_s: float = CRASH_WINDOW_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._connect = connect
        self._idle_s = idle_s
        self._grace_s = grace_s
        self._hello_timeout_s = hello_timeout_s
        self._crash_limit = crash_limit
        self._crash_window_s = crash_window_s
        self._clock = clock
        self._link: Link | None = None
        self._starting_for: TaskRun | None = None
        self._pending: Link | None = None
        self._start_cancelled = False
        self._reaping: set[asyncio.Task[None]] = set()
        self._current: dict[int, TaskRun] = {}
        self._kill_timers: dict[int, asyncio.TimerHandle] = {}
        self._crashes: list[float] = []
        self._counted: Link | None = None
        self._disabled = False
        self._closing = False
        self._starting = asyncio.Lock()
        self._ending = asyncio.Lock()
        self._idle_timer: asyncio.TimerHandle | None = None
        self.pid: int | None = None

    @property
    def disabled(self) -> bool:
        return self._disabled

    @property
    def running(self) -> bool:
        return self._link is not None and not self._link.peer.closed

    @property
    def start_s(self) -> float:
        return self._hello_timeout_s

    async def _ensure(self, run: TaskRun | None = None) -> Link:
        async with self._starting:
            link = self._link
            if link is not None and not link.peer.closed:
                return link
            if link is not None:
                self._link = None
                with contextlib.suppress(Exception):
                    await link.stop()
            self._starting_for, self._start_cancelled = run, False
            try:
                return await self._start()
            finally:
                self._starting_for = self._pending = None

    async def _start(self) -> Link:
        try:
            link = await self._connect()
        except Exception as exc:
            logger.warning("The worker could not be started: %s", type(exc).__name__)
            self._note_crash()
            raise WorkerUnavailable from None
        if self._start_broken_off():
            await self._let_go(link)
            raise WorkerStopped
        link.peer.register("host.chat", self._chat)
        link.peer.register("host.tool", self._tool)
        link.peer.register("host.summarize", self._summarize)
        link.peer.register("host.answered", self._answered)
        link.peer.register("host.read", self._read)
        self._pending = link
        try:
            hello = await asyncio.wait_for(
                link.peer.request("worker.hello", {}), self._hello_timeout_s
            )
        except (TimeoutError, PeerClosed, RpcError) as exc:
            await self._let_go(link)
            if self._start_broken_off():
                raise WorkerStopped from None
            logger.warning("The worker did not answer hello: %s", type(exc).__name__)
            self._note_crash()
            raise WorkerUnavailable from None
        except BaseException:
            link.kill()
            reaping = asyncio.ensure_future(self._stop_quietly(link))
            self._reaping.add(reaping)
            reaping.add_done_callback(self._reaping.discard)
            raise
        if self._start_broken_off():
            await self._let_go(link)
            raise WorkerStopped
        pid = hello.get("pid") if isinstance(hello, dict) else None
        self.pid = pid if isinstance(pid, int) else None
        logger.info("The worker is running (pid %s)", self.pid)
        self._link = link
        return link

    def _start_broken_off(self) -> bool:
        return self._closing or self._start_cancelled

    async def _let_go(self, link: Link) -> None:
        link.kill()
        await self._stop_quietly(link)

    @staticmethod
    async def _stop_quietly(link: Link) -> None:
        with contextlib.suppress(Exception):
            await link.stop()

    def _run_for(self, params: dict) -> TaskRun:
        run = self._current.get(params.get("task_id"))
        if run is None:
            raise stopped("cancelled")
        return run

    async def _chat(self, params: dict) -> dict:
        from ..worker.owner_input import provider_messages

        run = self._run_for(params)
        if acknowledge := getattr(run, "acknowledge_owner_resume", None):
            acknowledge()
        messages = params.get("messages")
        if isinstance(messages, list) and all(isinstance(message, dict) for message in messages):
            messages = [message for message in messages
                        if type(ticket := message.get("owner_ticket")) is not int or not run.owner_withdrawn(ticket)]
            for message in messages:
                if type(ticket := message.get("owner_ticket")) is int:
                    run.owner_read(ticket)
            if getattr(run, "updates", None) is not None:
                messages = run.handover.prepare(messages)
            params = {**params, "messages": provider_messages(messages)}
        return await run.chat(params)

    async def _tool(self, params: dict) -> dict:
        run = self._run_for(params)
        return run.reminded(await run.tool(params))

    async def _summarize(self, params: dict) -> dict:
        return await self._run_for(params).summarize(params)

    async def _answered(self, params: dict) -> dict:
        self._run_for(params).answered(params.get("text"), incomplete=params.get("incomplete") is True)
        return {}

    async def _read(self, params: dict) -> None:
        run = self._current.get(params.get("task_id"))
        ticket = params.get("ticket")
        if run is not None and type(ticket) is int:
            run.owner_read(ticket)

    async def run(self, run: TaskRun, spec: dict) -> dict:
        if self._disabled:
            raise WorkerUnavailable
        self._cancel_idle()
        link = await self._ensure(run)
        self._current[run.task_id] = run
        try:
            reply = await link.peer.request("task.run", spec)
        except PeerClosed:
            if run.cancelled or run.timed_out or self._closing:
                raise WorkerStopped from None
            if self._counted is not link:
                self._counted = link
                self._note_crash()
            raise WorkerCrashed from None
        except RpcError as error:
            if error.code == WORKER_STOPPED:
                raise WorkerStopped from None
            logger.warning("The worker refused a task: code=%s", error.code)
            raise WorkerUnavailable from None
        finally:
            if self._current.get(run.task_id) is run:
                del self._current[run.task_id]
            self._cancel_kill(run)
            self._arm_idle()
        if not isinstance(reply, dict):
            raise WorkerUnavailable
        return reply

    async def steer(self, run: TaskRun, text: str, ticket: int | None = None, *, harness_note: bool = False) -> bool:
        link = self._link
        if link is None or self._current.get(run.task_id) is not run:
            return False
        try:
            reply = await link.peer.request("task.steer", {
                "task_id": run.task_id, "text": text,
                **({"ticket": ticket} if ticket is not None else {}),
                **({"harness_note": True} if harness_note else {}),
            })
            return isinstance(reply, dict) and reply.get("accepted") is True
        except (PeerClosed, RpcError):
            return False

    async def withdraw(self, run: TaskRun, ticket: int) -> bool:
        link = self._link
        if link is None or self._current.get(run.task_id) is not run:
            return False
        try:
            reply = await link.peer.request("task.withdraw", {"task_id": run.task_id, "ticket": ticket})
            return isinstance(reply, dict) and reply.get("withdrawn") is True
        except (PeerClosed, RpcError):
            return False

    def forget(self, run: TaskRun, ticket: int) -> None:
        link = self._link
        if link is not None and self._current.get(run.task_id) is run:
            link.peer.notify("task.withdraw", {"task_id": run.task_id, "ticket": ticket})

    def cancel(self, run: TaskRun) -> None:
        run.cancel()
        if self._starting_for is run:
            self._start_cancelled = True
            if self._pending is not None:
                self._pending.kill()
            return
        link = self._link
        if link is None or self._current.get(run.task_id) is not run:
            return
        link.peer.notify("task.cancel", {"task_id": run.task_id})
        self._cancel_kill(run)
        self._kill_timers[run.task_id] = asyncio.get_running_loop().call_later(
            self._grace_s, self._kill_if_still_there, run)

    def _kill_if_still_there(self, run: TaskRun) -> None:
        self._kill_timers.pop(run.task_id, None)
        if self._current.get(run.task_id) is run:
            self.kill()

    def kill(self) -> None:
        link = self._link
        if link is not None:
            link.kill()

    def _note_crash(self) -> None:
        now = self._clock()
        self._crashes = [t for t in self._crashes if now - t < self._crash_window_s] + [now]
        if len(self._crashes) >= self._crash_limit:
            self._disabled = True
            logger.error("The worker crashed %d times: switched off until restart", len(self._crashes))

    def _arm_idle(self) -> None:
        self._cancel_idle()
        if self._closing or self._link is None or self._current:
            return
        self._idle_timer = asyncio.get_running_loop().call_later(
            self._idle_s, lambda: asyncio.ensure_future(self._idle_out())
        )

    def _cancel_idle(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _cancel_kill(self, run: TaskRun | None = None) -> None:
        for task_id in [run.task_id] if run is not None else list(self._kill_timers):
            timer = self._kill_timers.pop(task_id, None)
            if timer is not None:
                timer.cancel()

    async def _idle_out(self) -> None:
        self._idle_timer = None
        if not self._current:
            await self._end()

    async def _end(self) -> None:
        async with self._ending:
            link, self._link = self._link, None
            if link is not None:
                with contextlib.suppress(Exception):
                    await link.stop()

    async def aclose(self) -> None:
        self._closing = True
        self._cancel_idle()
        self._cancel_kill()
        if self._pending is not None:
            self._pending.kill()
        async with self._starting:
            pass
        await self._end()
        if self._reaping:
            await asyncio.gather(*self._reaping, return_exceptions=True)
