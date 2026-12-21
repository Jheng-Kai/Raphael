import asyncio
import json
import os
from pathlib import Path

from .. import drivers
from ..drivers import CODEX_ISOLATION, CODEX_SEARCH, MCP_TOOL_S, Event, toml_value
from ..models import codex_models
from .base import Brain
from ....brain.meter import Usage, codex as codex_usage
from ....services.video import Frame

SESSION_PREFIX = "raphael-codex-v1:"
IMAGE_SUFFIXES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}


class Codex(Brain):
    id = "codex"
    searches = True
    executable = "codex"
    login = ("login",)
    sandbox = "read-only"
    purge = "*/cli/*/codex/home/auth.json"

    one_session_at_any_effort = True

    def rewind_marker(self, previous, event):
        return event.text if event.kind == "turn" else None

    def credential_files(self, brains):
        return (Path(brains.environ.get("CODEX_HOME", brains.home / ".codex")) / "auth.json",)

    async def list_models(self, brains, command):
        return await codex_models(command, brains.environ,
                                  Path(brains.environ.get("CODEX_HOME", brains.home / ".codex")) / "config.toml")

    def spent(self, usage):
        return Usage.from_dict(usage.get("meter")) or codex_usage(usage)

    async def prepare(self, driver, launch):
        home, launch.environ, auth = await drivers.codex_home(launch.root, launch.environ, owner=driver.home)
        if auth:
            driver._diagnostic_secrets.extend(auth.get("tokens", {}).values())
        launch.auth = home / "auth.json"
        if auth is not None:
            descriptor = os.open(launch.auth, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(auth, stream)
        launch.cwd = str(home / "workspace")
        driver.work_cwd = launch.work
        events = []
        if launch.session and not launch.session.startswith(SESSION_PREFIX) and launch.fresh_context is not None:
            launch.user = launch.fresh_context()
            events.append(Event("context_reset"))
        launch.session = launch.session.removeprefix(SESSION_PREFIX) if launch.session and launch.session.startswith(SESSION_PREFIX) else None
        overrides = {**CODEX_ISOLATION, "mcp_servers.raphael.url": launch.endpoint,
                     "mcp_servers.raphael.bearer_token_env_var": "RAPHAEL_MCP_TOKEN",
                     **({"model_auto_compact_token_limit": launch.compact_at} if launch.compact_at else {}),
                     **(CODEX_SEARCH if launch.native_search else {})}
        if launch.computer_endpoint:
            overrides.update({"mcp_servers.computer.url": launch.computer_endpoint,
                "mcp_servers.computer.bearer_token_env_var": "RAPHAEL_MCP_TOKEN",
                "mcp_servers.computer.required": True, "mcp_servers.computer.startup_readiness": "catalog",
                "mcp_servers.computer.tool_timeout_sec": MCP_TOOL_S,
                "mcp_servers.computer.omit_tools_from": ["deferred", "code_mode"]})
        launch.command += ["app-server", "--strict-config"]
        for key, value in overrides.items():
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

    def forget(self, driver, launch):
        if launch.auth is not None:
            launch.auth.unlink(missing_ok=True)


BRAIN = Codex()
