import base64
import json
import sys
from pathlib import Path

from .. import discovery
from ..drivers import MCP_TOOL_S
from ..models import claude_models
from ..process import Child
from ..records import workspace_root
from .base import Brain
from ....services.video import Frame

AUTO_COMPACT_FLOOR = 100_000
FRESH_PROMPT = ("--system-prompt-snapshot", "off")


class Claude(Brain):
    id = "claude"
    searches = True
    executable = "claude"
    login = ("auth", "login")

    one_session_at_any_effort = True

    def rewind_marker(self, previous, event):
        return previous.get("assistant") if event.kind == "session" else None

    def roots(self, brains):
        return ([brains.home / ".claude" / "local"] if sys.platform == "darwin" else []) + \
            ([Path(brains.environ["LOCALAPPDATA"]) / "Programs" / "Claude"] if brains.environ.get("LOCALAPPDATA") else [])

    def credential_files(self, brains):
        folder = brains._claude_folder()
        return folder / ".credentials.json", folder / "credentials.json"

    def store(self, brains):
        return brains._keychain

    def stored(self, brains, item):
        return True if item is not None else None

    def models(self, brains):
        return claude_models(brains._claude_folder())

    async def list_models(self, brains, command):
        generation, before = brains._discovery_generation.get(self.id, 0), brains._fast_off.get(self.id)

        def credits(on):
            now = brains._fast_off.get(self.id)
            if generation == brains._discovery_generation.get(self.id, 0) and now == before and (not on or now == "extra_usage_disabled"):
                brains.fast_reported(self.id, None if on else "extra_usage_disabled")

        return await discovery.claude_cli_models(command, brains.environ, brains._claude_folder(),
                                                 cwd=workspace_root(brains.home) / "models", credits=credits)

    def workspace(self, member_root, conversation_id):
        return member_root / self.id

    def meter(self, loop, usage, main, *, resumed):
        return loop._claude_rows(usage, main, resumed=resumed)

    async def prepare(self, driver, launch):
        tools = "mcp__raphael__*,mcp__computer__*" if launch.computer_endpoint else "mcp__raphael__*"
        native = "WebSearch" if launch.native_search else ""
        launch.command += ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
                           "--setting-sources", "",
                           "--include-partial-messages", "--append-system-prompt-file", launch.prompt_file, *FRESH_PROMPT,
                           "--mcp-config", launch.config, "--strict-mcp-config", "--tools", native,
                           "--allowedTools", ",".join(filter(None, (tools, native))), "--settings", json.dumps(
                               {"disableAllHooks": True, "autoCompactEnabled": True, **({"fastMode": True} if driver.fast else {})},
                               separators=(",", ":"))]
        launch.environ["MCP_TOOL_TIMEOUT"] = launch.environ["CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT"] = str(MCP_TOOL_S * 1000)
        for name in ("DISABLE_AUTO_COMPACT", "DISABLE_COMPACT", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"):
            launch.environ.pop(name, None)
        if launch.compact_at:
            launch.environ["CLAUDE_CODE_AUTO_COMPACT_WINDOW"] = str(max(AUTO_COMPACT_FLOOR, launch.compact_at))
        launch.cwd = launch.work or launch.cwd
        if launch.prompt_suggestions:
            launch.command += ["--prompt-suggestions", "true"]
            launch.environ["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION"] = "true"
        if not launch.compact:
            launch.command += ["--disable-slash-commands"]
        if launch.structured is not None:
            launch.command += ["--json-schema", json.dumps(launch.structured)]
        elif not launch.no_tools:
            launch.command += ["--permission-prompt-tool", "mcp__raphael__approve"]
        if launch.session:
            launch.command += ["--resume", launch.session]
            if launch.rewind_at:
                launch.command += ["--resume-session-at", launch.rewind_at]
        if driver.model:
            launch.command += ["--model", driver.model]
        if driver.effort:
            launch.command += ["--effort", driver.effort]
        return ()

    async def stream(self, driver, launch):
        heard = False
        try:
            async for event in self._turn(driver, launch):
                heard = True
                yield event
        except (EOFError, OSError):
            await driver.child.kill()
            if heard or f"unknown option '{FRESH_PROMPT[0]}'".encode() not in (driver.child.stderr_tail or b""):
                raise
            at = launch.command.index(FRESH_PROMPT[0])
            del launch.command[at:at + len(FRESH_PROMPT)]
            driver.child = Child(launch.command, environ=launch.environ, cwd=launch.cwd, low_priority=self.low_priority)
            await driver.child.start()
            async for event in self._turn(driver, launch):
                yield event

    async def _turn(self, driver, launch):
        content = ([{"type": "text", "text": launch.user}] + [
            block for image in launch.images for block in (
                ([{"type": "text", "text": image.label + ":"}] if isinstance(image, Frame) else []) +
                [{"type": "image", "source": {"type": "base64", "media_type": image.mime,
                  "data": base64.b64encode(image.data).decode("ascii")}}])
        ]) if launch.images else launch.user
        measured = not launch.no_tools and not launch.compact and launch.structured is None
        await driver.child.send({"type": "user", "message": {"role": "user", "content": content}})
        if not measured:
            driver.child.process.stdin.close()
        async for event in driver._claude(prompt_suggestions=launch.prompt_suggestions, context=measured):
            yield event


BRAIN = Claude()
