import asyncio
import json
import re
import subprocess
import sys
from pathlib import Path

from .. import discovery, drivers
from ..drivers import Event
from ..models import ANSI, CURSOR_INVOKED, cursor_models
from ..signin import Login, output, scoped
from ..records import workspace_root
from .base import PROJECT, Brain
from ....brain.meter import cursor as cursor_usage
from ....failures import redact

BUILD = re.compile(r"(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2}-\d{2}-\d{2}))?-[a-f0-9]+")
STATUS_S = 30
COMMAND_MAX = 30000
RULES_MAX = 102400
REQUEST = "\n\n# Request\n\n"
CARRIED = "Answer the request in the Request section at the end of your instructions."


def command_size(arguments) -> int:
    return max(sum(len(argument) + 3 for argument in arguments),
               len(subprocess.list2cmdline(arguments).encode("utf-16-le")) // 2)


def cursor_command(root, environ):
    try:
        builds = [(BUILD.fullmatch(folder.name), folder) for folder in (Path(root) / "versions").iterdir()]
    except OSError:
        return None
    builds = [(match, folder) for match, folder in builds if match and (folder / "index.js").is_file()]
    if not builds:
        return None
    _, latest = max(builds, key=lambda build: (*(int(part) for part in build[0].groups()[:3]), build[0][4] or "", build[1].name))
    node = next((str(latest / name) for name in ("node.exe", "node") if (latest / name).is_file()), None) or discovery._path_node(environ)
    return [node, str(latest / "index.js")] if node else None


def cursor_verdict(text):
    said = ANSI.sub("", text or "")
    start, end = said.find("{"), said.rfind("}")
    try:
        value = json.loads(said[start:end + 1]) if 0 <= start < end else None
    except ValueError:
        return None
    if not isinstance(value, dict) or value.get("status") == "error" or not isinstance(value.get("isAuthenticated"), bool):
        return None
    return value["isAuthenticated"]


async def cursor_status(command, environ, login=None):
    _, text, _ = await output([*command, "status", "--format", "json"], {**environ, **CURSOR_INVOKED}, login, timeout=STATUS_S)
    return cursor_verdict(text)


class Cursor(Brain):
    id = "cursor"
    executable = "cursor-agent"
    login = ("login",)
    purge = "*/cli/*/cursor/workspace/.cursor/mcp.json"

    def find(self, brains):
        if brains.environ.get("LOCALAPPDATA"):
            if found := cursor_command(Path(brains.environ["LOCALAPPDATA"]) / "cursor-agent", brains.environ):
                return found
        return super().find(brains)

    def credential_files(self, brains):
        if sys.platform == "win32":
            return (Path(brains.environ.get("APPDATA") or brains.home / "AppData" / "Roaming") / "Cursor" / "auth.json",)
        if sys.platform == "darwin":
            return (Path(brains.home) / ".cursor" / "auth.json",)
        return (Path(brains.environ.get("XDG_CONFIG_HOME") or Path(brains.home) / ".config") / "cursor" / "auth.json",)

    async def probe(self, brains, command, environ, tokens):
        login = Login(True)
        result = await cursor_status(command, environ)
        if result is False and tokens:
            login = Login(True, "CURSOR_API_KEY", tokens["CURSOR_API_KEY"])
            result = await cursor_status(command, environ, login)
        return login if result is True else Login(result)

    async def list_models(self, brains, command):
        folder = workspace_root(brains.home) / "models" / "cursor"
        await asyncio.to_thread(folder.mkdir, parents=True, exist_ok=True)
        return await cursor_models(command, scoped(brains.environ, self.id), cwd=folder, login=brains.signins.current(self.id))

    def spent(self, usage):
        return cursor_usage(usage)

    async def prepare(self, driver, launch):
        root = Path(launch.root)
        launch.command += ["-p", "--output-format", "stream-json", "--stream-partial-output", "--trust",
                           *(["--approve-mcps"] if launch.endpoint else []), "--workspace", str(root / "workspace")]
        if driver.model:
            launch.command += ["--model", driver.model]
        if launch.session:
            launch.command += ["--resume", launch.session]
        rules = launch.system + (PROJECT.format(launch.work) if launch.work else "")
        prompt = launch.user if re.search(r"\s", launch.user) else launch.user + "\n"
        if command_size([*launch.command, "--", prompt]) > COMMAND_MAX:
            rules, prompt = rules + REQUEST + launch.user, CARRIED
        if len(rules.encode("utf-8")) > RULES_MAX:
            raise ValueError("context_overflow")
        project, config = drivers.cursor_home(root, launch.endpoint, launch.token, rules, computer_endpoint=launch.computer_endpoint)
        launch.command += ["--", prompt]
        profile = root / "profile"
        profile.mkdir(exist_ok=True)
        launch.environ.update(CURSOR_CONFIG_DIR=str(config), CURSOR_DATA_DIR=str(config), **CURSOR_INVOKED)
        if driver.login and not driver.login.variable and driver.home and sys.platform != "win32":
            source, = self.credential_files(driver)
            if source.is_file():
                profile = launch.files.path / "profile"
                local = profile / (".cursor" if sys.platform == "darwin" else ".config/cursor")
                launch.files.login(source, local)
        launch.environ.update(HOME=str(profile), USERPROFILE=str(profile))
        launch.cwd = str(project)
        return ()

    async def stream(self, driver, launch):
        driver.child.process.stdin.close()
        pending, segment, held, tools = "", "", None, False
        discarded = ""
        while True:
            try:
                packet = await driver._read()
            except EOFError:
                await driver.child.kill()
                said = [line.strip() for line in (driver.child.stderr_tail or b"").decode("utf-8", errors="replace").splitlines()
                        if line.strip()]
                yield driver._event("error", "\n".join(said[-5:]) if said else
                                    {"kind": "cli_stopped", "message": "CLI process ended before completion"})
                return
            kind, subtype = packet.get("type"), packet.get("subtype")
            if kind == "retry" and subtype == "starting" and not packet.get("is_resume"):
                discarded += segment
                pending, segment, held = "", "", None
                yield Event("retry")
                continue
            if held is not None:
                if kind == "assistant":
                    pending, segment = pending + held, segment + held
                    yield Event("text_delta", held)
                else:
                    yield Event("message", pending)
                    pending = ""
                held = None
            if kind == "system" and subtype == "init" and packet.get("session_id"):
                driver.session = packet["session_id"]
                yield Event("session", driver.session)
            elif kind == "assistant":
                content = (packet.get("message") or {}).get("content") or []
                text = "".join(block.get("text", "") for block in content if isinstance(block, dict) and block.get("type") == "text")
                if packet.get("model_call_id") or "timestamp_ms" not in packet:
                    if text and not pending:
                        segment += text
                    if text or pending:
                        yield Event("message", text or pending, data={"id": packet.get("model_call_id")})
                    pending = ""
                elif text and text == pending:
                    held = text
                elif text:
                    pending, segment = pending + text, segment + text
                    yield Event("text_delta", text)
            elif kind == "tool_call":
                call = packet.get("tool_call") if isinstance(packet.get("tool_call"), dict) else {}
                key, body = next(iter(call.items()), ("toolCall", {}))
                body = body if isinstance(body, dict) else {}
                arguments = body.get("args") if isinstance(body.get("args"), dict) else {}
                mcp = key == "mcpToolCall"
                name = (arguments.get("toolName") or arguments.get("name") or "tool") if mcp else key.removesuffix("ToolCall")
                if subtype == "started":
                    segment, tools = "", True
                    yield Event("tool_start", data={"id": packet.get("call_id"), "name": name,
                                                    "server": str(arguments.get("providerIdentifier") or "").split("::")[0]})
                elif subtype == "completed":
                    result = body.get("result") if isinstance(body.get("result"), dict) else {}
                    ok = isinstance(result.get("success"), dict) and not result["success"].get("isError")
                    if mcp:
                        driver._last_tool_error = None if ok else redact(json.dumps(result or "CLI tool failed", ensure_ascii=False),
                                                                         secrets=driver._diagnostic_secrets, limit=1800)
                    data = {"id": packet.get("call_id"), "name": name, "ok": ok}
                    if isinstance(result.get("rejected"), dict) and "success" not in result:
                        data["rejected"] = True
                    yield Event("tool_end", data=data)
            elif kind == "result":
                if packet.get("session_id"):
                    driver.session = packet["session_id"]
                    yield Event("session", driver.session)
                usage = packet.get("usage")
                yield Event("usage", data=usage if isinstance(usage, dict) else {})
                if packet.get("is_error") or subtype != "success":
                    yield driver._event("error", packet.get("result") or "CLI failed")
                else:
                    result = packet.get("result") or ""
                    yield driver._event("final", segment if segment or tools else result.removeprefix(discarded))
                return

    def forget(self, driver, launch):
        drivers.forget_servers(Path(launch.root) / "workspace" / ".cursor" / "mcp.json")


BRAIN = Cursor()
