import asyncio
import codecs
import os
import sys
from contextlib import suppress
from copy import copy
from pathlib import Path

from ..agent.cli.process import Child
from .logins import redact_values, redactable_program_key, redaction_boundary

OUTPUT_LIMIT = 20_000
OUTPUT_DRAIN_SECONDS = 1
RUNNER = (
    "$raphael_text = $env:RAPHAEL_LOCAL_COMMAND; Remove-Item Env:RAPHAEL_LOCAL_COMMAND; $raphael_errors = $null; "
    "$raphael_ast = [System.Management.Automation.Language.Parser]::ParseInput($raphael_text, [ref]$null, [ref]$raphael_errors); "
    "if ($raphael_errors.Count -or $raphael_ast.ParamBlock -or $raphael_ast.BeginBlock -or $raphael_ast.ProcessBlock) { Invoke-Expression $raphael_text } "
    "else { foreach ($raphael_statement in $raphael_ast.EndBlock.Statements) { "
    ". ([scriptblock]::Create($raphael_statement.Extent.Text)) | Out-String -Stream -Width 240 } }"
)


PLATFORM = sys.platform
ZSH_RUNNER = 'read -r raphael_text || exit; raphael_text=$RAPHAEL_LOCAL_COMMAND; unset RAPHAEL_LOCAL_COMMAND; eval "$raphael_text"'
GUARD = 'read -r ended || kill -KILL -- "-$1"'


class Output:
    def __init__(self, limit=OUTPUT_LIMIT // 2, *, values=()):
        self.limit, self.total = limit, 0
        self.head, self.tail = b"", b""
        self.values, self.pending = values, b""

    def add(self, chunk):
        if not self.values:
            self._keep(chunk)
            return
        self.pending += chunk
        if len(self.pending) > 8192:
            text, used = codecs.utf_8_decode(self.pending, "replace", False)
            end = redaction_boundary(self.values, text)
            if end:
                self._keep(redact_values(self.values, text[:end], edges=False).encode())
                self.pending = text[end:].encode() + self.pending[used:]

    def _keep(self, chunk):
        self.total += len(chunk)
        missing = self.limit // 2 - len(self.head)
        self.head += chunk[:max(0, missing)]
        tail_limit = self.limit - self.limit // 2
        self.tail = (self.tail + chunk[max(0, missing):])[-tail_limit:] if tail_limit else b""

    @property
    def truncated(self):
        return self._snapshot().total > self.limit

    def _snapshot(self):
        if not self.pending:
            return self
        result = copy(self)
        result._flush()
        return result

    def _flush(self):
        if self.pending:
            self._keep(redact_values(self.values, self.pending.decode("utf-8", errors="replace")).encode())
            self.pending = b""

    def text(self):
        current = self._snapshot()
        omitted = current.total - len(current.head) - len(current.tail)
        marker = f"\n[... {omitted:,} output bytes omitted ...]\n".encode() if omitted else b""
        return (current.head + marker + current.tail).decode("utf-8", errors="replace")

    async def read(self, stream):
        try:
            while chunk := await stream.read(8192):
                self.add(chunk)
        finally:
            self._flush()


class CommandChild(Child):
    def __init__(self, *args, errors=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.errors = errors if errors is not None else Output()
        self.guard = None

    async def start(self):
        await super().start()
        if PLATFORM == "darwin":
            self.guard = await asyncio.create_subprocess_exec(
                "/bin/sh", "-c", GUARD, "guard", str(self.process.pid), env={}, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
            self.process.stdin.write(b"\n")
        return self

    async def _drain(self):
        await self.errors.read(self.process.stderr)

    def release_job(self):
        if self._job:
            self._job.release()

    async def close_pipes(self):
        if self.process is not None:
            self.process._transport.close()
        if self.guard is not None:
            self.guard.stdin.write(b"ended\n")
            self.guard.stdin.close()
            await self.guard.wait()


class LocalHost:
    async def execute(self, command, *, cwd=None, timeout_seconds=600, output=None, errors=None, keys=None):
        from ..background.host import worker_environment
        if PLATFORM == "darwin":
            argv = ["/bin/zsh", "-f", "-c", ZSH_RUNNER]
            environ = {**worker_environment(), "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8",
                       "RAPHAEL_LOCAL_COMMAND": command}
        elif PLATFORM != "win32":
            raise OSError("windows_required")
        else:
            shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
            script = ("[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
                      "$OutputEncoding = [Console]::OutputEncoding; $PSDefaultParameterValues['*:Encoding'] = 'utf8'; " + RUNNER)
            argv = [str(shell), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script]
            environ = {**worker_environment(), "RAPHAEL_LOCAL_COMMAND": command}
        values = tuple(value for value in (keys or {}).values() if redactable_program_key(value))
        child = CommandChild(argv, environ=environ, cwd=cwd or str(Path.home()), errors=errors or Output(values=values))
        if keys:
            child.environ.update(keys)
        stdout = output if output is not None else Output(values=values)
        reader = None
        released = False
        try:
            await child.start()
            child.process.stdin.close()
            reader = asyncio.create_task(stdout.read(child.process.stdout))
            with suppress(TimeoutError):
                async with asyncio.timeout(timeout_seconds):
                    while child.process.returncode is None:
                        await asyncio.sleep(.02)
            timed_out = child.process.returncode is None
            if not timed_out:
                with suppress(TimeoutError):
                    await asyncio.wait_for(asyncio.gather(reader, child._stderr), OUTPUT_DRAIN_SECONDS)
                child.release_job()
                released = True
        finally:
            try:
                if not released:
                    await child.kill()
            finally:
                await child.close_pipes()
                if not released and reader is not None:
                    reader.cancel()
                    await asyncio.gather(reader, return_exceptions=True)
        return {"exit_code": None if timed_out else child.process.returncode, "stdout": stdout.text(), "stderr": child.errors.text(),
                "truncated": stdout.truncated or child.errors.truncated, "timed_out": timed_out}
