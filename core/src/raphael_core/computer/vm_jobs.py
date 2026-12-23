import inspect
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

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


class VmJobs:
    def __init__(self, vm):
        self.vm = vm
        self.running = {}

    def busy(self, target):
        now = self.vm.clock()
        for key, job in list(self.running.items()):
            if job.deadline <= now or job.receipt is not None and job.receipt.is_file():
                del self.running[key]
        return any(job.target.physical == target.physical for job in self.running.values())

    async def start(self, target, command, timeout, keys=None, *, folder, run=None):
        from . import job_log
        from .vm import GUEST, GUEST_PYTHON, JOB_LOG_END, JOB_LOG_GAP, JOB_LOG_MAX, VmError, exec_args
        from .checkpoints import JOB_MARK
        job = secrets.token_hex(6)
        base = f"{folder}/.raphael-jobs/{job}"
        shell = "env -u DISPLAY sh" if target.container else "sh"
        script = ('mkdir -p "$1" || exit; { timeout --signal=TERM --kill-after=2 "$2" ' + shell + ' -lc "$3"; echo $? > "$5"; } 2>&1 '
                  '| "$6" -c "$7" "$4" "$8" "$9" "${10}" "${11}"')
        args = exec_args(target, ["sh", "-c", script, "sh", f"{folder}/.raphael-jobs", str(timeout), command, f"{base}.log", f"{base}.exit",
                                  GUEST_PYTHON, inspect.getsource(job_log), str(JOB_LOG_MAX - JOB_LOG_END), str(JOB_LOG_END),
                                  JOB_LOG_GAP.format(size=JOB_LOG_END), ",".join(keys or ()), *([JOB_MARK + run] if run else [])],
                         detached=True, env=tuple(keys or ()))
        result = await self.vm.run_for(target, args, timeout=30, **({"env": keys} if keys else {}))
        if result.code:
            raise VmError("start_failed")
        root = target.workspace if folder == GUEST else self.vm.member_workspace(target)
        receipt = None if target.remote else root / ".raphael-jobs" / f"{job}.exit"
        self.running[job] = Job(target, self.vm.clock() + timeout + 5, receipt)
        return {"job": job, "log": f"{base}.log", "exit_file": f"{base}.exit"}
