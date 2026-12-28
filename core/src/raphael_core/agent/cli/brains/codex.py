import asyncio
import sys
from pathlib import Path

from .. import codex_server, drivers
from ..records import CODEX_AUTH
from ..signin import Login, scoped
from ..drivers import CODEX_ISOLATION, CODEX_NO_SUBAGENTS, CODEX_SEARCH, MCP_TOOL_S, Event, toml_value
from ..models import codex_models
from .base import Brain, latest_executable
from ....brain.meter import Usage, codex as codex_usage
from ....services.video import Frame

BUNDLED_BIN = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin")
SESSION_PREFIX = "raphael-codex-v1:"
IMAGE_SUFFIXES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}


class Codex(Brain):
    id = "codex"
    searches = True
    executable = "codex"
    login = ("login",)
    sandbox = "read-only"
    purge = CODEX_AUTH

    one_session_at_any_effort = True

    def rewind_marker(self, previous, event):
        return event.text if event.kind == "turn" else None

    def roots(self, brains):
        if sys.platform == "darwin":
            return [BUNDLED_BIN]
        return []

    def find(self, brains):
        command = super().find(brains)
        local = brains.environ.get("LOCALAPPDATA")
        if command or sys.platform != "win32" or not local:
            return command
        root = Path(local) / "OpenAI" / "Codex" / "bin"
        path = root / "codex.exe"
        if not path.is_file():
            path = latest_executable(root, "codex.exe")
        return [str(path)] if path else None

    def credential_files(self, brains):
        return (codex_server.folder(brains.home, brains.environ) / "auth.json",)

    async def probe(self, brains, command, environ, tokens):
        result = await codex_server.auth_status(command, environ, brains.home)
        if result.signed is False:
            for key, value in tokens.items():
                result = await codex_server.auth_status(command, environ, brains.home, login=Login(True, key, value))
                if result.signed is not False:
                    break
        return result

    async def list_models(self, brains, command):
        return await codex_models(command, scoped(brains.environ, self.id),
                                  codex_server.folder(brains.home, brains.environ) / "config.toml", login=brains.signins.current(self.id))

    def spent(self, usage):
        return Usage.from_dict(usage.get("meter")) or codex_usage(usage)

    async def prepare(self, driver, launch):
        fork = bool(driver.ephemeral and launch.session)
        if fork and not launch.session.startswith(SESSION_PREFIX):
            raise ValueError("unknown_session")
        home, launch.environ = await drivers.codex_home(launch.root, launch.environ, existing=fork)
        launch.cwd = str(home / "workspace")
        driver.work_cwd = launch.work
        events = []
        if launch.session and not launch.session.startswith(SESSION_PREFIX) and launch.fresh_context is not None:
            launch.user = launch.fresh_context()
            events.append(Event("context_reset"))
        launch.session = launch.session.removeprefix(SESSION_PREFIX) if launch.session and launch.session.startswith(SESSION_PREFIX) else None
        limits = driver.limits
        if limits is None and driver.home is not None:
            limits = await codex_server.limits(driver.home, driver.environ, driver.model)
        overrides = {**CODEX_ISOLATION, **({} if driver.effort == "ultra" else CODEX_NO_SUBAGENTS),
                     "mcp_servers.raphael.url": launch.endpoint,
                     "mcp_servers.raphael.bearer_token_env_var": "RAPHAEL_MCP_TOKEN",
                     **({"model_auto_compact_token_limit": launch.compact_at} if launch.compact_at else {}),
                     **(limits or {}), **(CODEX_SEARCH if launch.native_search else {})}
        if launch.computer_endpoint:
            overrides.update({"mcp_servers.computer.url": launch.computer_endpoint,
                "mcp_servers.computer.bearer_token_env_var": "RAPHAEL_MCP_TOKEN",
                "mcp_servers.computer.required": True, "mcp_servers.computer.startup_readiness": "catalog",
                "mcp_servers.computer.tool_timeout_sec": MCP_TOOL_S,
                "mcp_servers.computer.omit_tools_from": ["deferred", "code_mode"]})
        launch.command += ["app-server", "--strict-config"]
        for key, value in overrides.items():
            if not launch.endpoint and key.startswith("mcp_servers."):
                continue
            launch.command += ["-c", f"{key}={toml_value(value)}"]
        launch.environ["RAPHAEL_MCP_TOKEN"] = launch.token
        return events

    async def stream(self, driver, launch):
        image_paths, image_labels = [], []
        for number, image in enumerate(launch.images):
            path = launch.files.path / f"image-{number}{IMAGE_SUFFIXES[image.mime]}"
            path.write_bytes(image.data)
            image_paths.append(str(path.resolve()))
            image_labels.append(image.label + ":" if isinstance(image, Frame) else None)
        async for event in driver._rpc(launch.user, launch.system, launch.endpoint, launch.token, launch.session, launch.permission,
                                       image_paths, fresh_context=launch.fresh_context, image_labels=image_labels,
                                       compact=launch.compact, rewind_at=launch.rewind_at,
                                       new_instructions=launch.new_instructions):
            yield Event("session", SESSION_PREFIX + event.text) if event.kind == "session" else event

    async def stop(self, driver):
        turns = dict(driver._subagent_turns)
        if driver.session and driver.turn:
            turns[driver.session] = driver.turn
        interrupts = [driver.child.send({"jsonrpc": "2.0", "method": "turn/interrupt",
                      "id": "interrupt" if thread == driver.session else f"interrupt:{thread}",
                      "params": {"threadId": thread, "turnId": turn}}) for thread, turn in turns.items()]
        if interrupts:
            await asyncio.wait_for(asyncio.gather(*interrupts), .25)


BRAIN = Codex()
