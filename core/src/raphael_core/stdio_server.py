import asyncio
import contextlib
import json
import logging
import os
import sys
import threading
import time
import traceback
from time import monotonic as _monotonic
from dataclasses import dataclass
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import BinaryIO

from .protocol import (
    INTERNAL_ERROR,
    RpcError,
    error_response,
    notification,
    parse_message,
    peek_id,
    response,
)
from .router import Router

logger = logging.getLogger(__name__)

_STD_OUTPUT_HANDLE = 0xFFFFFFF5
SLOW_REQUEST_S = 0.250
CLOSED_INPUT_WAIT_S = 2.0
LAG_INTERVAL_S = 0.250
LAG_WARNING_S = 0.250
LAG_LOG_INTERVAL_S = 5.0


@dataclass(frozen=True)
class _ReadLine:
    text: str
    received_at: float


STALL_SAMPLE_S = 1.5


class _StallSampler:
    def __init__(self) -> None:
        self.beat = _monotonic()
        self.thread_id = threading.get_ident()
        self.reported = False
        self.stopped = threading.Event()

    def tick(self) -> None:
        self.beat = _monotonic()
        self.reported = False

    def watch(self) -> None:
        while not self.stopped.wait(0.5):
            stalled = _monotonic() - self.beat
            if stalled < STALL_SAMPLE_S or self.reported:
                continue
            self.reported = True
            frame = sys._current_frames().get(self.thread_id)
            if frame is None:
                continue
            stack = "".join(traceback.format_stack(frame, limit=14))
            logger.warning("Event loop stalled stalled_ms=%.0f; loop thread stack:\n%s", stalled * 1000, stack)


async def _watch_loop_lag(expected: float, sampler: _StallSampler | None = None) -> None:
    loop = asyncio.get_running_loop()
    last_warning, skipped = None, 0
    while True:
        await asyncio.sleep(max(0.0, expected - loop.time()))
        if sampler is not None:
            sampler.tick()
        now = loop.time()
        lag = now - expected
        if lag > LAG_WARNING_S:
            if last_warning is None or now - last_warning >= LAG_LOG_INTERVAL_S:
                logger.warning("Event loop lag lag_ms=%.1f skipped=%d", lag * 1000, skipped)
                last_warning, skipped = now, 0
            else:
                skipped += 1
        expected = now + LAG_INTERVAL_S


def _encode(message: dict) -> str:
    return json.dumps(message, separators=(",", ":"), allow_nan=False)


def _encode_message(message: dict) -> str:
    try:
        return _encode(message)
    except Exception:
        if "id" not in message:
            raise
        logger.exception("The reply to request %r cannot be encoded", message["id"])
        return _encode(
            error_response(message["id"], RpcError(INTERNAL_ERROR, "Response could not be encoded"))
        )


async def serve(router: Router, lines: AsyncIterator[str | _ReadLine], write: Callable[[str], None]) -> None:
    def send(message: dict) -> int:
        try:
            encoded = _encode_message(message)
            write(encoded)
            return len(encoded)
        except Exception:
            logger.exception("Could not write a message")
            return 0

    def forward(method: str, params: dict) -> None:
        send(notification(method, params))

    async def handle(msg: dict, received_at: float) -> None:
        method = msg["method"]
        began = time.perf_counter()
        size = 0
        try:
            try:
                result = await router.call(method, msg.get("params"))
            except RpcError as err:
                if "id" in msg:
                    size = send(error_response(msg["id"], err))
                else:
                    logger.warning("Notification %s failed: %s", method, err)
                return
            if "id" in msg:
                size = send(response(msg["id"], result))
        finally:
            ended = time.perf_counter()
            if "id" in msg and ended - received_at > SLOW_REQUEST_S:
                logger.info("Slow JSON-RPC method=%s wait_ms=%.1f run_ms=%.1f response_kb=%.2f",
                            method.encode("unicode_escape").decode("ascii")[:160],
                            (began - received_at) * 1000, (ended - began) * 1000, size / 1024)

    router.set_notifier(forward)
    tasks: set[asyncio.Task[None]] = set()
    sampler = _StallSampler()
    threading.Thread(target=sampler.watch, name="loop-stall-sampler", daemon=True).start()
    watcher = asyncio.create_task(_watch_loop_lag(asyncio.get_running_loop().time() + LAG_INTERVAL_S, sampler))
    try:
        async for incoming in lines:
            received_at = incoming.received_at if isinstance(incoming, _ReadLine) else time.perf_counter()
            line = incoming.text if isinstance(incoming, _ReadLine) else incoming
            if not line.strip():
                continue
            try:
                msg = parse_message(line)
            except RpcError as err:
                send(error_response(peek_id(line), err))
                continue
            if "method" not in msg:
                continue
            task = asyncio.create_task(handle(msg, received_at))
            tasks.add(task)
            task.add_done_callback(tasks.discard)
        if tasks:
            await asyncio.wait(tasks, timeout=CLOSED_INPUT_WAIT_S)
    finally:
        sampler.stopped.set()
        watcher.cancel()
        for task in tasks:
            task.cancel()
        await asyncio.gather(watcher, *tasks, return_exceptions=True)
        router.set_notifier(None)


def _decoded_lines(read: Callable[[int], bytes]) -> Iterator[str]:
    pieces: list[bytes] = []
    while chunk := read(65536):
        more, *lines = chunk.split(b"\n")
        pieces.append(more)
        for line in lines:
            yield b"".join(pieces).decode("utf-8", errors="replace")
            pieces = [line]
    if last := b"".join(pieces):
        yield last.decode("utf-8", errors="replace")


def claim_stdout() -> BinaryIO:
    with contextlib.suppress(Exception):
        sys.stdout.flush()
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    if sys.platform == "win32":
        import ctypes
        import msvcrt

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.SetStdHandle.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
        kernel32.SetStdHandle.restype = ctypes.c_int
        if not kernel32.SetStdHandle(_STD_OUTPUT_HANDLE, msvcrt.get_osfhandle(2)):
            logger.warning("Could not point the standard output handle at stderr")
    return os.fdopen(protocol_fd, "wb")


def run_stdio(
    router: Router,
    on_close: Callable[[], Awaitable[None]] | None = None,
    *,
    output: BinaryIO | None = None,
    stop: Callable[[], Awaitable[None]] | None = None,
) -> None:
    logging.basicConfig(
        stream=sys.stderr, level=logging.INFO, format="%(levelname)s %(name)s: %(message)s"
    )
    asyncio.run(_serve_stdio(router, on_close, output=output, stop=stop))


async def _serve_stdio(
    router: Router,
    on_close: Callable[[], Awaitable[None]] | None = None,
    *,
    output: BinaryIO | None = None,
    stop: Callable[[], Awaitable[None]] | None = None,
) -> None:
    loop = asyncio.get_running_loop()
    inbox: asyncio.Queue[_ReadLine | None] = asyncio.Queue()

    def post(item: _ReadLine | None) -> None:
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(inbox.put_nowait, item)

    def read_stdin() -> None:
        stdin = sys.stdin.buffer
        try:
            for line in _decoded_lines(getattr(stdin, "raw", stdin).read):
                post(_ReadLine(line, time.perf_counter()))
        finally:
            post(None)

    async def lines() -> AsyncIterator[_ReadLine]:
        while (line := await inbox.get()) is not None:
            yield line

    write_lock = threading.Lock()
    sink = sys.stdout.buffer if output is None else output

    def write(line: str) -> None:
        data = line.encode("utf-8") + b"\n"
        with write_lock:
            sink.write(data)
            sink.flush()

    async def stop_when_asked(stop: Callable[[], Awaitable[None]]) -> None:
        await stop()
        logger.info("Asked to stop")
        post(None)

    threading.Thread(target=read_stdin, name="stdin-reader", daemon=True).start()
    stopper = None if stop is None else asyncio.create_task(stop_when_asked(stop))
    from .startup import elapsed_ms
    logger.info("Serving JSON-RPC on stdio since_process_start_ms=%.1f", elapsed_ms())
    try:
        await serve(router, lines(), write)
    finally:
        if stopper is not None:
            stopper.cancel()
            await asyncio.gather(stopper, return_exceptions=True)
    logger.info("Input closed, stopping")
    if on_close is not None:
        try:
            await on_close()
        except Exception:
            logger.exception("Shutdown did not finish cleanly")
