import asyncio
import inspect
import logging
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

logger = logging.getLogger(__name__)

STOP = """
import os
import signal
import sys
from pathlib import Path

marker = Path(sys.argv[1])
try:
    marker.touch(exist_ok=False)
except FileExistsError:
    pass
for process in Path("/proc").glob("[0-9]*/cmdline"):
    try:
        args = process.read_bytes().split(b"\\0")
    except OSError:
        continue
    try:
        if args[0] != b"timeout" or os.fsencode(marker) not in args:
            continue
        pid = int(process.parent.name)
        if os.getpgid(pid) == pid:
            os.killpg(pid, signal.SIGKILL)
    except (FileNotFoundError, ProcessLookupError):
        pass
"""

if TYPE_CHECKING:
    from .vm import Target


def cleanup_script(shared):
    members = (
        'members=${1%/*}/members; '
        'if test -d "$members" && ! test -L "$members"; then '
        'for member in "$members"/????????????????; do '
        'case "${member##*/}" in *[!0-9a-f]*) continue;; esac; '
        'test ! -L "$member" && test -d "$member/.raphael-jobs" || continue; '
        'clean "$member/.raphael-jobs" || status=$?; done; fi; '
    ) if shared else ""
    return ('status=0; '
            'find /tmp -xdev -mindepth 1 -type f ! -path "/tmp/.*" -mmin +4320 -amin +4320 -delete || status=$?; '
            'clean() { find "$1" -maxdepth 1 -type f \\( -name "*.log" -o -name "*.exit" \\) -mmin +10080 -delete; }; '
            '{ mkdir -p -- "$1" && clean "$1"; } || status=$?; '
            + members + 'exit "$status"')


@dataclass
class Job:
    target: "Target"
    deadline: float
    receipt: Path | None
    session: str
    turn: int
    task: int | None
    stopping: asyncio.Task | None = None


class VmJobs:
    def __init__(self, vm):
        self.vm = vm
        self.running = {}

    def prune(self):
        now = self.vm.clock()
        for key, job in list(self.running.items()):
            if not job.stopping and (job.deadline <= now or job.receipt is not None and job.receipt.is_file()):
                del self.running[key]

    def busy(self, target):
        self.prune()
        return any(job.target.physical == target.physical for job in self.running.values())

    @staticmethod
    def marker(key):
        return f"/tmp/raphael-stop-{key}"

    async def stop(self, key, job):
        from .vm import GUEST_PYTHON, VmError, exec_args
        try:
            args = exec_args(job.target, [GUEST_PYTHON, "-c", STOP, self.marker(key)])
            result = await self.vm.run_for(job.target, args, timeout=10)
            if not result.code:
                self.running.pop(key, None)
                return
        except (OSError, VmError):
            pass
        finally:
            job.stopping = None
        logger.warning("A background command could not be stopped")

    def stop_matching(self, matches):
        self.prune()
        pending = []
        for key, job in self.running.items():
            if matches(job):
                if job.stopping is None:
                    job.stopping = asyncio.create_task(self.stop(key, job))
                pending.append(job.stopping)
        return pending

    async def drain(self):
        await asyncio.gather(*(job.stopping for job in self.running.values() if job.stopping))

    async def start(self, target, command, timeout, keys=None, *, folder, run, owner):
        from . import job_log
        from .vm import GUEST, GUEST_PYTHON, JOB_LOG_END, JOB_LOG_GAP, JOB_LOG_MAX, VmError, exec_args
        from .checkpoints import JOB_MARK
        job = secrets.token_hex(16)
        base = f"{folder}/.raphael-jobs/{job}"
        shell = "env -u DISPLAY sh" if target.container else "sh"
        script = ('mkdir -p "$1" || exit; { timeout --signal=TERM --kill-after=2 "$2" '
                  """sh -c 'test ! -e "$0" || exit 143; exec "$@"' "${12}" """ + shell + ' -lc "$3"; '
                  'echo $? > "$5"; rm -f -- "${12}"; } 2>&1 '
                  '| "$6" -c "$7" "$4" "$8" "$9" "${10}" "${11}"')
        args = exec_args(target, ["sh", "-c", script, "sh", f"{folder}/.raphael-jobs", str(timeout), command, f"{base}.log", f"{base}.exit",
                                  GUEST_PYTHON, inspect.getsource(job_log), str(JOB_LOG_MAX - JOB_LOG_END), str(JOB_LOG_END),
                                  JOB_LOG_GAP.format(size=JOB_LOG_END), ",".join(keys or ()), self.marker(job), *([JOB_MARK + run] if run else [])],
                         detached=True, env=tuple(keys or ()))
        root = target.workspace if folder == GUEST else self.vm.member_workspace(target)
        receipt = None if target.remote else root / ".raphael-jobs" / f"{job}.exit"
        self.prune()
        self.running[job] = entry = Job(target, self.vm.clock() + timeout + 35, receipt, *owner)
        try:
            result = await self.vm.run_for(target, args, timeout=30, **({"env": keys} if keys else {}))
        except (asyncio.CancelledError, OSError, VmError):
            await asyncio.shield(asyncio.gather(*self.stop_matching(lambda item: item is entry)))
            raise
        if result.code:
            self.running.pop(job, None)
            raise VmError("start_failed")
        entry.deadline = self.vm.clock() + timeout + 5
        return {"job": job, "log": f"{base}.log", "exit_file": f"{base}.exit"}
