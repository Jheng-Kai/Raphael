import contextlib
import os
import select
import sys
import time

EDGE = 8192
SHOWN_EVERY = 1.0
LEAST = 8
WITHHELD = b"[withheld]"


def start_of_line(data):
    return next((at + 1 for mark in (b"\n", b" ") if (at := data.find(mark, 0, EDGE)) >= 0), 0)


def end_of_line(data):
    return next((at + 1 for mark in (b"\n", b" ") if (at := data.rfind(mark, max(0, len(data) - EDGE))) >= 0), len(data))


def released(held, values, over):
    for value in values:
        held = held.replace(value, WITHHELD)
    begun = 0 if over else max((size for value in values for size in range(1, min(len(value), len(held) + 1))
                                if held.endswith(value[:size])), default=0)
    return held[:len(held) - begun], held[len(held) - begun:]


def keep(source, log, head, tail, gap, values=()):
    first, last, end, shown, fresh, held, over = bytearray(), bytearray(), None, 0.0, False, b"", False
    values = sorted((value for value in values if len(value) >= LEAST), key=len, reverse=True)
    while not over:
        ready = select.select([source], [], [], SHOWN_EVERY)[0]
        read = os.read(source, 65536) if ready else b""
        over = bool(ready) and not read
        chunk, held = released(held + read, values, over)
        fresh = fresh or bool(chunk)
        room = head - len(first)
        first.extend(chunk[:room])
        last.extend(chunk[room:])
        with contextlib.suppress(OSError):
            if len(last) <= tail and end is None:
                log.write(chunk)
            else:
                end = end_of_line(first) if end is None else end
                del last[:-tail]
                if fresh and (over or not read or time.monotonic() - shown >= SHOWN_EVERY):
                    log.seek(end)
                    log.write((b"" if first[:end].endswith(b"\n") else b"\n") + gap + b"\n" + last[start_of_line(last):])
                    log.truncate()
                    shown, fresh = time.monotonic(), False


if __name__ == "__main__":
    with open(sys.argv[1], "wb", 0) as output:
        keep(sys.stdin.fileno(), output, int(sys.argv[2]), int(sys.argv[3]), sys.argv[4].encode(),
             [os.environb[name.encode()] for name in sys.argv[5].split(",") if name.encode() in os.environb])
