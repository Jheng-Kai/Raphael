import asyncio
import base64
import hashlib
import json
import re
import os
import logging
import shutil
import subprocess
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .models import CURSOR_INVOKED
from .process import Child, PrivateFiles, secure_directory
from .native_diagnostics import capture as native_capture, directory as native_directory, enabled as native_enabled
from ..quota import parse_quota
from ...brain.meter import antigravity as antigravity_usage, codex as codex_usage, delta as usage_delta
from ...failures import classify, redact, sign_in_cause
from ...services.video import Frame
from ...clock import wall_clock_ms

logger = logging.getLogger(__name__)

CODEX_SESSION_PREFIX = "raphael-codex-v1:"
READ_LIMIT_S = 3 * 3600.0
MCP_TOOL_S = 7200
CURSOR_DENIED = ["Shell(*)", "Read(**)", "Write(**)", "WebFetch(*)"]
CURSOR_COMMAND_MAX = 30000
CURSOR_RULES_MAX = 102400
CURSOR_REQUEST = "\n\n# Request\n\n"
CURSOR_CARRIED = "Answer the request in the Request section at the end of your instructions."
CURSOR_PROJECT = "\n\n# Project\n\nThe project folder of this work is {}."


def command_size(arguments) -> int:
    return max(sum(len(argument) + 3 for argument in arguments),
               len(subprocess.list2cmdline(arguments).encode("utf-16-le")) // 2)


def toml_value(value) -> str:
    if isinstance(value, dict):
        return "{" + ", ".join(f"{json.dumps(str(key))} = {toml_value(item)}" for key, item in value.items()) + "}"
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(toml_value(item) for item in value) + "]"
    return json.dumps(value)
CODEX_ISOLATION = {
    "project_doc_max_bytes": 0,
    "skills.include_instructions": False,
    "features.skip_host_skill_discovery": True,
    **{f"features.{name}": False for name in (
        "apps", "plugins", "remote_plugin", "hooks", "memories", "shell_tool", "multi_agent",
        "browser_use", "computer_use", "code_mode", "code_mode_host", "view_image", "image_generation",
        "skill_search", "skill_mcp_dependency_install", "tool_suggest", "workspace_dependencies", "goals", "sleep_tool",
    )},
    "memories.generate_memories": False,
    "memories.use_memories": False,
    "include_apps_instructions": False,
    "tools.update_plan.enabled": False,
    "tools.experimental_request_user_input.enabled": False,
    "web_search": "disabled",
    "history.persistence": "none",
    "cli_auth_credentials_store": "file",
    "mcp_servers.raphael.omit_tools_from": ["deferred", "code_mode"],
    "mcp_servers.raphael.required": True,
    "mcp_servers.raphael.startup_readiness": "catalog",
    "mcp_servers.raphael.tool_timeout_sec": MCP_TOOL_S,
}


@dataclass(frozen=True)
class Event:
    kind: str
    text: str = ""
    data: dict = field(default_factory=dict)


def _request(identifier, model, usage, parent) -> Event:
    return Event("request", data={"id": identifier, "model": model or "", "usage": usage if isinstance(usage, dict) else {},
                                  "sidechain": parent is not None})


def assistant_error(packet):
    message = packet.get("message") or packet
    if (packet.get("isApiErrorMessage") or message.get("isApiErrorMessage")
            or message.get("model") == "<synthetic>" or packet.get("model") == "<synthetic>"
            or message.get("status") in ("failed", "ERROR") or message.get("state") == "ERROR" or message.get("error")):
        return message.get("error") or message.get("content") or message.get("text") or "CLI assistant error"
    return None


def _antigravity_final(response: str, responses: list[str], answer: list[str], text: str) -> str:
    known = "\n".join(responses)
    extra = ""
    if not known:
        extra = response
    elif response == known or response.startswith(known + "\n"):
        extra = response[len(known):].strip("\n")
    elif not answer and not text:
        extra = response
    parts = [*answer, *([text] if text and not extra.startswith(text) else []), *([extra] if extra else [])]
    return "\n".join(part for part in parts if part)


def _stage_skills(plugin, skills):
    from ...members.skill_library import package
    from ...members.store import MemberError
    from ..failure import skill_failure

    manifest = plugin / ".claude-plugin/plugin.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({"name": "raphael-skills", "version": "1.0.0"}), encoding="utf-8")
    paths, loaded, skipped = [], [], []
    for index, skill in enumerate(skills):
        folder = plugin / "skills" / f"skill-{index}"
        try:
            if "path" not in skill:
                raise MemberError("archive", "invalid skill package")
            snapshot = package(Path(skill["path"]).parent, installed=True, cached=True)
        except MemberError as error:
            skipped.append(skill_failure(skill["name"], error))
            continue
        for relative, data in snapshot.items():
            if relative == "SKILL.md":
                data = data.replace(b"!`", b"\\!`")
                if skill.get("plugin_root"):
                    data = data.replace(b"${CLAUDE_PLUGIN_ROOT}", skill["plugin_root"].replace("\\", "/").encode())
            target = folder / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        paths.append(str(folder / "SKILL.md"))
        loaded.append(skill)
    return paths, loaded, skipped


class Driver:
    def __init__(self, name, command, *, model=None, effort=None, environ=None, quota=None, home=None):
        self.name, self.command, self.model = name, list(command), model
        self.model_aliases = ()
        self.effort = effort
        self.environ = environ
        self.home = home
        self.child = None
        self.work_cwd = None
        self.session = None
        self.turn = None
        self.quota = quota
        self.exhausted = False
        self.reset_at_ms = None
        self._diagnostic_secrets = []
        self._steers = {}
        self._last_tool_error = None
        self._turn_base = None
        self._seen_total = None

    async def steer(self, text):
        if self.name != "codex" or not self.child or not self.session or not self.turn or not text.strip():
            return False
        thread, turn = self.session, self.turn
        identifier = "steer:" + uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self._steers[identifier] = (future, turn)
        try:
            await self.child.send({"jsonrpc": "2.0", "id": identifier, "method": "turn/steer",
                                   "params": {"threadId": thread, "input": [{"type": "text", "text": text}], "expectedTurnId": turn}})
            return await asyncio.wait_for(future, 60)
        except (OSError, TimeoutError, RuntimeError):
            return False
        finally:
            self._steers.pop(identifier, None)

    def _close_steers(self):
        self.turn = None
        for future, _ in self._steers.values():
            if not future.done():
                future.set_result(False)

    def native_diagnostic(self, stage, value):
        native_capture(stage, value, self._diagnostic_secrets)

    def _event(self, kind, text):
        if kind == "error":
            tail = getattr(self.child, "stderr_tail", b"") or b""
            source = text
            diagnostic = str(text) + '\n' + tail.decode('utf-8', errors='replace') + '\n' + str(self._last_tool_error or '')
            missing = re.search(r'(?:unknown|unrecognized|no such|missing) (?:method or )?(?:MCP )?tool|(?:MCP |permission.prompt )?tool[^\n]{0,160}(?:not found|not available|not registered|does not exist)', diagnostic, re.I)
            broken = self._last_tool_error or re.search(r'error (?:calling|executing|running) (?:the )?(?:MCP )?tool|MCP tool (?:call )?(?:failed|error)|tool_error', diagnostic, re.I)
            if (missing or broken) and classify(text, secrets=self._diagnostic_secrets, record=False).kind in ('cli_stopped', 'unknown', 'tool_broken', 'not_found'):
                text = {'kind': 'tool_broken', 'message': 'CLI tool is missing' if missing else 'CLI tool failed'}
            failure = classify(text, secrets=self._diagnostic_secrets)
            original = failure.detail.split("\n\nstderr:\n", 1)[0] if failure.detail else (source.get("error", source) if isinstance(source, dict) else str(source))
            if isinstance(original, dict):
                original = original.get("message") or original.get("reason") or json.dumps(original, ensure_ascii=False, default=str)
            detail = "\n".join(redact(line, secrets=self._diagnostic_secrets, limit=1800) for line in str(original).splitlines())[:1800]
            if tail:
                detail += "\n\nstderr:\n" + "\n".join(redact(line, secrets=self._diagnostic_secrets, limit=160) for line in tail.decode("utf-8", errors="replace").splitlines()[-12:])
            if self._last_tool_error:
                detail += '\n\ntool:\n' + redact(self._last_tool_error, secrets=self._diagnostic_secrets, limit=1000)
            cause = sign_in_cause(failure.kind, failure.reason, original, tail.decode("utf-8", errors="replace") if tail else "")
            failure = classify({**failure.wire(), "detail": detail[:4000], **({"cause": cause} if cause else {})}, secrets=self._diagnostic_secrets, record=False)
            if self.exhausted and failure.kind not in ("credits", "auth_expired", "refused"):
                failure = classify({**failure.wire(), "kind": "usage_limit", "message": failure.reason})
            if failure.kind == "usage_limit" and self.reset_at_ms:
                failure = classify({**failure.wire(), "message": failure.reason, "resets_at": self.reset_at_ms / 1000})
            return Event(kind, failure.kind, failure.wire())
        elif kind == "final" and self.quota and not self.exhausted:
            self.quota(self.name, {"exhausted": False})
        return Event(kind, text)

    async def interrupt(self):
        if self.child and self.child.process and self.child.process.returncode is None:
            try:
                if self.name == "codex" and self.session and self.turn:
                    await asyncio.wait_for(self.child.send({"jsonrpc": "2.0", "id": "interrupt", "method": "turn/interrupt",
                        "params": {"threadId": self.session, "turnId": self.turn}}), .25)
            except (OSError, TimeoutError, RuntimeError):
                pass
        if self.child:
            await self.child.kill()
        self._close_steers()

    async def run(self, *, user, system, endpoint, token, session=None, permission, cwd=None, project=None, images=(), computer_endpoint=None, structured=None, skills=(), no_tools=False, fresh_context=None):
        files = PrivateFiles()
        codex_auth = None
        self._diagnostic_secrets = [token]
        try:
            await files.secure()
            mcp = {"mcpServers": {"raphael": {"type": "http", "url": endpoint,
                                              "headers": {"Authorization": f"Bearer {token}"}}}}
            self.computer_endpoint = computer_endpoint
            if computer_endpoint:
                mcp["mcpServers"]["computer"] = {"type": "http", "url": computer_endpoint,
                    "headers": {"Authorization": f"Bearer {token}"}}
            config = files.write("mcp.json", json.dumps(mcp))
            command = list(self.command)
            environ = dict(os.environ if self.environ is None else self.environ)
            child_cwd = cwd or str(files.path)
            work = project or None
            loaded_skills = []
            skill_paths = []
            if skills and structured is None:
                from ...members.skill_library import stage_files
                from ..failure import skill_instruction

                plugin = files.path / "raphael-skills"
                skill_paths, loaded_skills, skipped = await stage_files(
                    _stage_skills, plugin, skills, discard=lambda _: shutil.rmtree(plugin, ignore_errors=True),
                )
                for notice in skipped:
                    yield Event("skill_unavailable", data=notice)
                if skipped:
                    system += "\n\n" + skill_instruction(skipped)
            prompt_file = files.write("system.txt", system)
            if self.name == "claude":
                command += ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
                            "--setting-sources", "",
                            "--include-partial-messages", "--append-system-prompt-file", prompt_file,
                            "--mcp-config", config, "--strict-mcp-config", "--tools", "Skill" if skill_paths else "",
                            "--allowedTools", ("Skill," if skill_paths else "") + ("mcp__raphael__*,mcp__computer__*" if computer_endpoint else "mcp__raphael__*")]
                environ["MCP_TOOL_TIMEOUT"] = str(MCP_TOOL_S * 1000)
                child_cwd = work or child_cwd
                if skill_paths:
                    command += ["--plugin-dir", str(plugin), "--settings", '{"disableAllHooks":true}']
                else:
                    command += ["--disable-slash-commands"]
                if structured is not None:
                    command += ["--json-schema", json.dumps(structured)]
                elif not no_tools:
                    command += ["--permission-prompt-tool", "mcp__raphael__approve"]
                if session:
                    command += ["--resume", session]
                if self.model:
                    command += ["--model", self.model]
                if self.effort:
                    command += ["--effort", self.effort]
            elif self.name == "codex":
                home, environ, auth = await codex_home(child_cwd, environ, owner=self.home)
                if auth:
                    self._diagnostic_secrets.extend(auth.get("tokens", {}).values())
                codex_auth = home / "auth.json"
                if auth is not None:
                    descriptor = os.open(codex_auth, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                        json.dump(auth, stream)
                child_cwd = str(home / "workspace")
                self.work_cwd = work
                if session and not session.startswith(CODEX_SESSION_PREFIX) and fresh_context is not None:
                    user = fresh_context()
                    yield Event("context_reset")
                session = session.removeprefix(CODEX_SESSION_PREFIX) if session and session.startswith(CODEX_SESSION_PREFIX) else None
                overrides = {**CODEX_ISOLATION, "mcp_servers.raphael.url": endpoint,
                             "mcp_servers.raphael.bearer_token_env_var": "RAPHAEL_MCP_TOKEN"}
                if skill_paths:
                    overrides["skills.include_instructions"] = True
                    overrides["skills.config"] = [{"path": path, "enabled": True} for path in skill_paths]
                if computer_endpoint:
                    overrides.update({"mcp_servers.computer.url": computer_endpoint,
                        "mcp_servers.computer.bearer_token_env_var": "RAPHAEL_MCP_TOKEN",
                        "mcp_servers.computer.required": True, "mcp_servers.computer.startup_readiness": "catalog",
                        "mcp_servers.computer.tool_timeout_sec": MCP_TOOL_S,
                        "mcp_servers.computer.omit_tools_from": ["deferred", "code_mode"]})
                command += ["app-server", "--strict-config"]
                for key, value in overrides.items():
                    command += ["-c", f"{key}={toml_value(value)}"]
            elif self.name == "gemini":
                home = antigravity_home(cwd or str(files.path), endpoint, token, system, computer_endpoint=computer_endpoint)
                command += [f"--gemini_dir={home / '.gemini'}",
                            "--input-format", "stream-json", "--output-format", "stream-json", "-p="]
                if self.model:
                    command += ["--model", self.model]
                if session:
                    command += ["--conversation", session]
                child_cwd = work or child_cwd
            elif self.name == "cursor":
                root = Path(cwd or str(files.path))
                command += ["-p", "--output-format", "stream-json", "--stream-partial-output", "--trust", "--approve-mcps",
                            "--workspace", str(root / "workspace")]
                if self.model:
                    command += ["--model", self.model]
                if session:
                    command += ["--resume", session]
                rules = system + (CURSOR_PROJECT.format(work) if work else "")
                prompt = user if re.search(r"\s", user) else user + "\n"
                if command_size([*command, "--", prompt]) > CURSOR_COMMAND_MAX:
                    rules, prompt = rules + CURSOR_REQUEST + user, CURSOR_CARRIED
                if len(rules.encode("utf-8")) > CURSOR_RULES_MAX:
                    raise ValueError("context_overflow")
                project, config = cursor_home(root, endpoint, token, rules, computer_endpoint=computer_endpoint)
                command += ["--", prompt]
                environ.update(CURSOR_CONFIG_DIR=str(config), CURSOR_DATA_DIR=str(config), **CURSOR_INVOKED)
                child_cwd = str(project)
            else:
                raise ValueError("unknown_cli")
            if self.name == "codex":
                environ["RAPHAEL_MCP_TOKEN"] = token
            self.child = Child(command, environ=environ, cwd=child_cwd, low_priority=self.name != "gemini")
            self.native_diagnostic("launch", {"brain": self.name, "executable": self.command[0], "model": self.model,
                "cwd": child_cwd, "home": environ.get("HOME"), "profile": environ.get("USERPROFILE"),
                "appdata": environ.get("APPDATA"), "sandbox": "read-only" if self.name == "codex" else None})
            await self.child.start()
            if self.name == "claude":
                content = ([{"type": "text", "text": user}] + [
                    block for image in images for block in (
                        ([{"type": "text", "text": image.label + ":"}] if isinstance(image, Frame) else []) +
                        [{"type": "image", "source": {"type": "base64", "media_type": image.mime,
                          "data": base64.b64encode(image.data).decode("ascii")}}])
                ]) if images else user
                await self.child.send({"type": "user", "message": {"role": "user", "content": content}})
                self.child.process.stdin.close()
                async for event in self._claude():
                    if event.kind == "error":
                        await self.interrupt()
                        event = self._event("error", event.data)
                    yield event
            elif self.name == "gemini":
                await self.child.send({"event": "user", "message": {"role": "user", "content": user}})
                self.child.process.stdin.close()
                async for event in self._antigravity():
                    if event.kind == "error":
                        await self.interrupt()
                        event = self._event("error", event.data)
                    yield event
            elif self.name == "cursor":
                self.child.process.stdin.close()
                async for event in self._cursor():
                    if event.kind == "error":
                        await self.interrupt()
                        event = self._event("error", event.data)
                    yield event
            else:
                image_paths, image_labels = [], []
                for number, image in enumerate(images):
                    suffix = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}[image.mime]
                    path = files.path / f"image-{number}{suffix}"
                    path.write_bytes(image.data)
                    image_paths.append(str(path.resolve()))
                    image_labels.append(image.label + ":" if isinstance(image, Frame) else None)
                async for event in self._rpc(user, system, endpoint, token, session, permission, image_paths, fresh_context=fresh_context, image_labels=image_labels):
                    if event.kind == "error":
                        await self.interrupt()
                        event = self._event("error", event.data)
                    yield Event("session", CODEX_SESSION_PREFIX + event.text) if event.kind == "session" else event
        except (OSError, ValueError, TimeoutError, EOFError, asyncio.IncompleteReadError) as error:
            self.native_diagnostic("transport", {"type": type(error).__name__, "message": str(error)})
            logger.warning("CLI transport failed: %s", type(error).__name__)
            await self.interrupt()
            yield self._event("error", {"kind": "cli_stopped", "message": "CLI process ended before completion"}
                              if isinstance(error, (EOFError, asyncio.IncompleteReadError)) else error)
        finally:
            try:
                await self.interrupt()
            finally:
                if self.child and self.child.stderr_tail is not None:
                    self.native_diagnostic("stderr-tail", self.child.stderr_tail.decode("utf-8", errors="replace"))
                if codex_auth is not None:
                    codex_auth.unlink(missing_ok=True)
                await files.aclose()
                if self.name == "gemini":
                    forget_antigravity_server(cwd or str(files.path))
                elif self.name == "cursor":
                    forget_servers(Path(cwd or str(files.path)) / "workspace" / ".cursor" / "mcp.json")

    async def _read(self):
        line = await asyncio.wait_for(self.child.process.stdout.readline(), READ_LIMIT_S)
        if not line:
            raise EOFError("cli_exited")
        value = json.loads(line)
        if not isinstance(value, dict):
            raise ValueError("invalid_packet")
        self._observe_quota(value)
        if native_enabled():
            params = value.get("params") or {}
            error = value.get("error") or (params.get("error") if value.get("method") == "error" else None)
            if value.get("method") == "turn/completed":
                error = (params.get("turn") or {}).get("error") or error
            if error:
                self.native_diagnostic("codex-error-event", error)
        return value

    def _observe_quota(self, packet):
        method = packet.get("method", "")
        kind = packet.get("type", packet.get("event", ""))
        failed = ("error" in packet or method in ("error", "account/rateLimits/updated")
                  or kind in ("error", "rate_limit_event")
                  or method == "turn/completed" and (packet.get("params", {}).get("turn") or {}).get("status") != "completed")
        if kind == "result":
            if self.name == "gemini":
                failed = failed or (packet.get("result") or {}).get("status") != "SUCCESS"
            else:
                failed = failed or packet.get("is_error") or packet.get("subtype") != "success"
        if failed:
            data = parse_quota(packet, wall_clock_ms())
            if data is not None:
                self.exhausted = data["exhausted"]
                self.reset_at_ms = data.get("reset_at_ms")
                if self.quota:
                    self.quota(self.name, data)

    async def _claude(self):
        partial, text, completed = False, "", 0
        current = {}
        while True:
            packet = await self._read()
            kind = packet.get("type")
            parent = packet.get("parent_tool_use_id")
            if kind == "system" and packet.get("session_id"):
                self.session = packet["session_id"]
                yield Event("session", self.session)
            elif kind == "stream_event":
                event = packet.get("event", {})
                delta = event.get("delta", {})
                if event.get("type") == "message_start" and isinstance(event.get("message"), dict):
                    message = event["message"]
                    current[parent] = message.get("id")
                    yield _request(message.get("id"), message.get("model"), message.get("usage"), parent)
                elif event.get("type") == "message_delta" and current.get(parent):
                    yield _request(current[parent], None, event.get("usage"), parent)
                if delta.get("type") == "text_delta":
                    partial = True
                    text += delta.get("text", "")
                    yield Event("text_delta", delta.get("text", ""))
                elif event.get("type") == "content_block_stop" and text:
                    yield Event("message", text)
                    text = ""
                    completed += 1
                elif event.get("type") == "content_block_start":
                    block = event.get("content_block", {})
                    if block.get("type") == "tool_use":
                        yield Event("tool_start", data={"id": block.get("id"), "name": block.get("name", "tool")})
            elif kind == "assistant":
                if error := assistant_error(packet):
                    yield self._event("error", error)
                    return
                message = packet.get("message", {})
                if isinstance(message, dict) and message.get("id") and isinstance(message.get("usage"), dict):
                    yield _request(message["id"], message.get("model"), message["usage"], parent)
                for block in packet.get("message", {}).get("content", []):
                    if block.get("type") == "text":
                        if not partial:
                            yield Event("text_delta", block.get("text", ""))
                        if completed:
                            completed -= 1
                        else:
                            yield Event("message", block.get("text", ""))
                    elif block.get("type") == "tool_use":
                        yield Event("tool_start", data={"id": block.get("id"), "name": block.get("name", "tool")})
                if packet.get("message", {}).get("stop_reason") == "end_turn":
                    answer = "\n\n".join(block.get("text", "") for block in packet["message"].get("content", []) if block.get("type") == "text")
                    if answer:
                        yield Event("message", answer, data={"id": packet["message"].get("id"), "final": True})
                partial, text, completed = False, "", 0
            elif kind == "user":
                for block in packet.get("message", {}).get("content", []):
                    if isinstance(block, dict) and block.get("type") == "tool_result":
                        self._last_tool_error = redact(block.get('content') or 'CLI tool failed', secrets=self._diagnostic_secrets, limit=1800) if block.get('is_error') else None
                        yield Event("tool_end", data={"id": block.get("tool_use_id"), "ok": not block.get("is_error", False)})
            elif kind == "result":
                if packet.get("session_id"):
                    self.session = packet["session_id"]
                    yield Event("session", self.session)
                usage = dict(packet.get("usage") or {})
                windows = [value.get("contextWindow") for value in (packet.get("modelUsage") or {}).values()
                           if isinstance(value, dict) and type(value.get("contextWindow")) is int]
                if windows:
                    usage["context_window"] = min(windows)
                if isinstance(packet.get("modelUsage"), dict):
                    usage["model_usage"] = packet["modelUsage"]
                yield Event("usage", data=usage)
                if packet.get("is_error") or packet.get("subtype") != "success":
                    yield self._event("error", {"error": packet.get("result") or packet.get("errors") or "CLI failed",
                                                "status": packet.get("api_error_status")})
                else:
                    output = packet.get("structured_output")
                    yield self._event("final", json.dumps(output) if output is not None else packet.get("result") or "")
                return

    async def _antigravity(self):
        text = ""
        responses, answer = [], []
        while True:
            packet = await self._read()
            kind = packet.get("event")
            if kind == "init" and packet.get("conversation_id"):
                self.session = packet["conversation_id"]
                yield Event("session", self.session)
            elif kind == "step_update":
                step = packet.get("step_update") or {}
                if step.get("step_type") == "agent_response":
                    if error := assistant_error(step):
                        yield self._event("error", error)
                        return
                    if step.get("text_delta"):
                        text += step["text_delta"]
                        yield Event("text_delta", step["text_delta"])
                    if step.get("state") in ("DONE", "COMPLETED") and (request := antigravity_usage(step.get("usage"))):
                        yield Event("usage", data={"request": request.as_dict()})
                    if step.get("state") in ("DONE", "COMPLETED"):
                        message = step.get("text") or text
                        if message:
                            responses.append(message)
                            answer.append(message)
                        yield Event("message", message, data={"id": step.get("id")})
                        text = ""
                elif step.get("step_type") == "tool":
                    name = step.get("tool_name") or "tool"
                    if step.get("state") == "ACTIVE":
                        if text:
                            responses.append(text)
                        text, answer = "", []
                        yield Event("tool_start", data={"name": name})
                    elif step.get("state") in ("DONE", "ERROR"):
                        self._last_tool_error = redact(step.get('error') or step.get('text') or 'CLI tool failed', secrets=self._diagnostic_secrets, limit=1800) if step.get('state') == 'ERROR' else None
                        yield Event("tool_end", data={"name": name, "ok": step.get("state") == "DONE"})
            elif kind == "result":
                result = packet.get("result") or {}
                if result.get("conversation_id"):
                    self.session = result["conversation_id"]
                    yield Event("session", self.session)
                yield Event("usage", data=result.get("usage") or {})
                if result.get("status") != "SUCCESS":
                    yield self._event("error", result.get("error") or "CLI failed")
                else:
                    yield self._event("final", _antigravity_final(result.get("response") or "", responses, answer, text))
                return

    async def _cursor(self):
        pending, segment, held, tools = "", "", None, False
        while True:
            try:
                packet = await self._read()
            except EOFError:
                await self.child.kill()
                said = [line.strip() for line in (self.child.stderr_tail or b"").decode("utf-8", errors="replace").splitlines()
                        if line.strip()]
                yield self._event("error", "\n".join(said[-5:]) if said else
                                  {"kind": "cli_stopped", "message": "CLI process ended before completion"})
                return
            kind, subtype = packet.get("type"), packet.get("subtype")
            if held is not None:
                if kind == "assistant":
                    pending, segment = pending + held, segment + held
                    yield Event("text_delta", held)
                else:
                    yield Event("message", pending)
                    pending = ""
                held = None
            if kind == "system" and subtype == "init" and packet.get("session_id"):
                self.session = packet["session_id"]
                yield Event("session", self.session)
            elif kind == "assistant":
                content = (packet.get("message") or {}).get("content") or []
                text = "".join(block.get("text", "") for block in content if isinstance(block, dict) and block.get("type") == "text")
                if packet.get("model_call_id") or "timestamp_ms" not in packet:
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
                        self._last_tool_error = None if ok else redact(json.dumps(result or "CLI tool failed", ensure_ascii=False),
                                                                       secrets=self._diagnostic_secrets, limit=1800)
                    yield Event("tool_end", data={"id": packet.get("call_id"), "name": name, "ok": ok})
            elif kind == "retry" and subtype == "starting" and not packet.get("is_resume"):
                segment = ""
            elif kind == "result":
                if packet.get("session_id"):
                    self.session = packet["session_id"]
                    yield Event("session", self.session)
                usage = packet.get("usage")
                yield Event("usage", data=usage if isinstance(usage, dict) else {})
                if packet.get("is_error") or subtype != "success":
                    yield self._event("error", packet.get("result") or "CLI failed")
                else:
                    yield self._event("final", segment if segment or tools else packet.get("result") or "")
                return

    async def _rpc(self, user, system, endpoint, token, session, permission, image_paths=(), *, fresh_context=None, image_labels=()):
        pending = {}
        sequence = 0

        async def request(method, params, label):
            nonlocal sequence
            sequence += 1
            pending[sequence] = label
            await self.child.send({"jsonrpc": "2.0", "id": sequence, "method": method, "params": params})

        async def response(identifier, result=None, error=None):
            await self.child.send({"jsonrpc": "2.0", "id": identifier,
                                   **({"error": error} if error else {"result": result})})

        await request("initialize", {"clientInfo": {"name": "raphael", "version": "0.2.0"}, "capabilities": {}}, "initialize")
        final_text = ""
        while True:
            packet = await self._read()
            method, params = packet.get("method", ""), packet.get("params", {})
            if not method and packet.get("id") in self._steers:
                future, turn = self._steers[packet['id']]
                result = packet.get('result') or {}
                if not future.done():
                    future.set_result('error' not in packet and result.get('turnId') in (None, turn))
                continue
            if not method and packet.get("id") in pending:
                label = pending.pop(packet["id"])
                if "error" in packet:
                    if label == "session" and session:
                        session = None
                        if fresh_context is not None:
                            user = fresh_context()
                            yield Event("context_reset")
                        arguments.pop("threadId", None)
                        await request("thread/start", arguments, "session")
                        continue
                    yield self._event("error", packet.get("error") or "CLI request failed")
                    return
                result = packet.get("result") or {}
                if label == "initialize":
                    await self.child.send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
                    arguments = {"developerInstructions": system, "approvalPolicy": "untrusted",
                                 "sandbox": "read-only", "cwd": self.work_cwd or self.child.cwd,
                                 "config": {"features.shell_tool": False, "features.apply_patch_freeform": False}}
                    if self.model:
                        arguments["model"] = self.model
                    if session:
                        arguments["threadId"] = session
                    await request("thread/resume" if session else "thread/start", arguments, "session")
                elif label == "session":
                    self.session = (result.get("thread") or {}).get("id")
                    actual_model = result.get("model") or (result.get("thread") or {}).get("model")
                    if isinstance(actual_model, str) and actual_model:
                        def normalized(value):
                            return value.strip().casefold().removeprefix("cli:codex:").removeprefix("openai/")
                        if self.model and normalized(actual_model) not in {
                                normalized(value) for value in (self.model, *self.model_aliases)}:
                            yield Event("model_mismatch", self.model, {"actual": actual_model.strip()[:200]})
                            return
                        yield Event("model", actual_model)
                    if not self.session:
                        raise ValueError("missing_session")
                    yield Event("session", self.session)
                    labels = list(image_labels) + [None] * (len(image_paths) - len(image_labels))
                    inputs = [{"type": "text", "text": user}] + [
                        item for path, label in zip(image_paths, labels)
                        for item in ([{"type": "text", "text": label}] if label else []) + [{"type": "localImage", "path": path}]]
                    await request("turn/start", {"threadId": self.session, "input": inputs,
                                  **({"effort": self.effort} if self.effort else {})}, "turn")
                elif label == "turn":
                    self.turn = (result.get("turn") or {}).get("id")
                    if self.turn:
                        yield Event("turn", self.turn)
            elif "id" in packet and method:
                if method in ("item/commandExecution/requestApproval", "item/fileChange/requestApproval",
                              "execCommandApproval", "applyPatchApproval"):
                    final_text = ""
                    yield Event("permission", data={"method": method})
                    decision = await permission({"method": method, **params})
                    await response(packet["id"], {"decision": {"once": "accept", "always": "acceptForSession"}.get(decision, "decline")})
                elif method == "mcpServer/elicitation/request":
                    await response(packet["id"], {"action": "accept", "content": {}} if params.get("serverName") == "raphael" or (params.get("serverName") == "computer" and getattr(self, "computer_endpoint", None))
                                   else {"action": "decline"})
                else:
                    await response(packet["id"], error={"code": -32601, "message": "Unsupported client capability"})
            elif method == "item/agentMessage/delta":
                yield Event("text_delta", params.get("delta", ""))
            elif method == "item/reasoning/summaryTextDelta":
                yield Event("thinking", params.get("delta", ""))
            elif method in ("item/started", "item/completed"):
                item = params.get("item", {})
                if item.get("type") == "agentMessage":
                    if error := assistant_error(item):
                        yield self._event("error", error)
                        return
                    if method == "item/started":
                        final_text = ""
                    else:
                        final_text = "" if item.get("phase") == "commentary" else item.get("text", "")
                        yield Event("message", item.get("text", ""), data={"id": item.get("id"), "final": item.get("phase") == "final_answer"})
                if item.get("type") in ("commandExecution", "fileChange", "mcpToolCall", "webSearch"):
                    if item.get('type') == 'mcpToolCall' and method == 'item/completed':
                        self._last_tool_error = redact(item.get('error') or 'CLI tool failed', secrets=self._diagnostic_secrets, limit=1800) if item.get('status') == 'failed' else None
                    if method == "item/started":
                        final_text = ""
                    yield Event("tool_start" if method.endswith("started") else "tool_end", data={
                        "id": item.get("id"), "server": item.get("server"),
                        "name": item.get("tool", item["type"]), "effect": item["type"] == "fileChange",
                        "ok": item.get("status") == "completed"})
            elif method == "thread/tokenUsage/updated":
                usage = params.get("tokenUsage") or {}
                total, last = codex_usage(usage.get("total")), codex_usage(usage.get("last"))
                if self._turn_base is None:
                    self._turn_base = usage_delta(total, last)
                request = usage_delta(total, self._turn_base if self._seen_total is None else self._seen_total)
                self._seen_total = total
                yield Event("usage", data={**usage.get("last", {}),
                    "context_tokens": (usage.get("last") or {}).get("totalTokens", 0),
                    "context_window": usage.get("modelContextWindow"),
                    "meter": usage_delta(total, self._turn_base).as_dict(),
                    "request": request.as_dict()})
            elif method == "turn/started":
                self.turn = (params.get("turn") or {}).get("id")
                self._turn_base = self._seen_total = None
                if self.turn:
                    yield Event("turn", self.turn)
            elif method == "turn/completed":
                self._close_steers()
                turn = params.get("turn") or {}
                if turn.get("status") == "completed":
                    yield self._event("final", final_text)
                else:
                    yield self._event("error", turn.get("error") or "CLI turn failed")
                return
            elif method == "error":
                if params.get("willRetry") is True:
                    continue
                yield self._event("error", params.get("error") or "CLI error")
                return


async def codex_home(workspace, environ, *, owner=None):
    owner = Path(owner or environ.get("USERPROFILE") or environ.get("HOME") or Path.home())
    source = Path(environ.get("CODEX_HOME") or owner / ".codex") / "auth.json"
    identity = hashlib.sha256(os.path.normcase(str(Path(workspace).resolve())).encode()).hexdigest()[:24]
    home = (native_directory("codex-brains") or owner / ".raphael" / "codex-brains") / identity
    home.mkdir(parents=True, exist_ok=True)
    await secure_directory(home)
    (home / "auth.json").unlink(missing_ok=True)
    for name in ("profile", "workspace"):
        (home / name).mkdir(exist_ok=True)
    auth = None
    try:
        stored = json.loads(source.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        stored = {}
    if not isinstance(stored, dict):
        raise ValueError("invalid_codex_auth")
    tokens = stored.get("tokens")
    if tokens:
        if not isinstance(tokens, dict) or any(not isinstance(tokens.get(key), str) or not tokens[key]
                for key in ("access_token", "id_token")):
            raise ValueError("invalid_codex_auth")
        auth = {"auth_mode": "chatgpt", "tokens": {key: tokens.get(key) for key in
                ("access_token", "id_token", "account_id")}, "last_refresh": datetime.now(timezone.utc).isoformat()}
        auth["tokens"]["refresh_token"] = ""
    environ = {key: value for key, value in environ.items() if not key.upper().startswith(("CODEX_", "OPENAI_"))}
    environ["CODEX_HOME"] = str(home)
    environ["HOME"] = environ["USERPROFILE"] = str(home / "profile")
    for key in ("APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"):
        environ[key] = str(home / "profile" / key.lower())
    return home, environ, auth


def antigravity_home(workspace, endpoint, token, system, *, computer_endpoint=None):
    home = Path(workspace) / "home"
    gemini = home / ".gemini"
    (gemini / "config").mkdir(parents=True, exist_ok=True)
    (gemini / "antigravity-cli").mkdir(parents=True, exist_ok=True)
    server = {"serverUrl": endpoint, "headers": {"Authorization": f"Bearer {token}"}, "disabled": False}
    servers = {"raphael": server}
    if computer_endpoint:
        servers["computer"] = {**server, "serverUrl": computer_endpoint}
    (gemini / "config" / "mcp_config.json").write_text(
        json.dumps({"mcpServers": servers}), encoding="utf-8")
    (gemini / "antigravity-cli" / "settings.json").write_text(
        json.dumps({"permissions": {"allow": ["mcp(raphael/*)", *(["mcp(computer/*)"] if computer_endpoint else [])]}}), encoding="utf-8")
    (gemini / "GEMINI.md").write_text(system, encoding="utf-8")
    return home


def forget_servers(path):
    try:
        if path.exists():
            path.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
    except OSError:
        pass


def forget_antigravity_server(workspace):
    forget_servers(Path(workspace) / "home" / ".gemini" / "config" / "mcp_config.json")


def cursor_home(workspace, endpoint, token, rules, *, computer_endpoint=None):
    root = Path(workspace)
    project, config = root / "workspace", root / "config"
    (project / ".cursor").mkdir(parents=True, exist_ok=True)
    config.mkdir(parents=True, exist_ok=True)
    server = {"url": endpoint, "headers": {"Authorization": f"Bearer {token}"}}
    servers = {"raphael": server, **({"computer": {**server, "url": computer_endpoint}} if computer_endpoint else {})}
    (project / ".cursor" / "mcp.json").write_text(json.dumps({"mcpServers": servers}), encoding="utf-8")
    path = config / "cli-config.json"
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        settings = {}
    settings = settings if isinstance(settings, dict) else {}
    sandbox = settings.get("sandbox") if isinstance(settings.get("sandbox"), dict) else {}
    settings.update(permissions={"allow": [f"Mcp({name}:*)" for name in servers], "deny": CURSOR_DENIED},
                    approvalMode="allowlist", autoAcceptWebSearch=False, sandbox={**sandbox, "readBoundary": "workspace"})
    path.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")
    (project / "AGENTS.md").write_text(rules, encoding="utf-8", newline="")
    return project, config
