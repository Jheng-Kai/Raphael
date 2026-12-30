# Adapted from NousResearch/hermes-agent (MIT).

import asyncio
import json
import re
import os
import logging
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from . import codex_server
from .signin import hidden, scoped
from .models import FAST_TIER
from .process import Child, PrivateFiles, secure_directory
from .native_diagnostics import capture as native_capture, enabled as native_enabled
from .native_search import antigravity_hooks, antigravity_pages, claude_pages, codex_search
from ..quota import parse_quota
from ...brain.meter import antigravity as antigravity_usage, codex as codex_usage, delta as usage_delta
from ...failures import classify, redact, sign_in_cause
from ...clock import wall_clock_ms

logger = logging.getLogger(__name__)

READ_LIMIT_S = 3 * 3600.0
CONTEXT_WAIT_S = 10.0
CONTEXT_REQUEST = "raphael_context"
MCP_TOOL_S = 7200
CURSOR_DENIED = ["Shell(*)", "Read(**)", "Write(**)", "WebFetch(*)"]
ASSISTANT_ERROR = "CLI assistant error"
_ANTIGRAVITY_SAFETY = re.compile(
    r"\b(?:safety|content)[_ ]filter\b|\b(?:safety_violation|content_policy_violation)\b"
    r"|\bfinish[_ ]?reason\b[\s:=\"']+(?:safety|recitation|blocklist|prohibited_content|spii)\b"
    r"|\bblocked\b[^\n]{0,120}\b(?:recitation|copyright)\b", re.I)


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
    "cli_auth_credentials_store": "ephemeral",
    "mcp_servers.raphael.omit_tools_from": ["deferred", "code_mode"],
    "mcp_servers.raphael.required": True,
    "mcp_servers.raphael.startup_readiness": "catalog",
    "mcp_servers.raphael.tool_timeout_sec": MCP_TOOL_S,
}

CODEX_NO_SUBAGENTS = {"agents.enabled": False}
CODEX_SEARCH = {"web_search": "cached", "features.code_mode_host": True}


@dataclass(frozen=True)
class Event:
    kind: str
    text: str = ""
    data: dict = field(default_factory=dict)


STOP_WAIT_S = 1
RESUME_WAITS_S = (1, 3)
RESUME_AGAIN = frozenset(("server", "network", "timeout"))
KEEPS_SESSION = frozenset(("auth_expired", "usage_limit", "credits", "rate_limit", "overloaded"))
INTERNAL_ERROR = -32603


def resume_failure(error, **options):
    kind = classify(error, record=False, **options).kind
    internal = isinstance(error, dict) and error.get("code") == INTERNAL_ERROR
    return "server" if kind == "unknown" and internal else kind
NEW_INSTRUCTIONS = "Raphael's current instructions for you. They replace every earlier version:\n"


@dataclass
class Launch:
    files: PrivateFiles
    root: str
    work: str | None
    user: str
    system: str
    endpoint: str
    token: str
    session: str | None
    permission: object
    images: tuple
    computer_endpoint: str | None
    structured: object
    no_tools: bool
    fresh_context: object
    compact: bool = False
    prompt_suggestions: bool = False
    compact_at: int | None = None
    rewind_at: str | None = None
    native_search: bool = False
    new_instructions: bool = False
    command: list = field(default_factory=list)
    environ: dict = field(default_factory=dict)
    cwd: str = ""
    config: str = ""
    prompt_file: str = ""


def _request(identifier, model, usage, parent) -> Event:
    return Event("request", data={"id": identifier, "model": model or "", "usage": usage if isinstance(usage, dict) else {},
                                  "sidechain": parent is not None})


def claude_speed(packet) -> Event:
    return Event("speed", data={"off": None if packet.get("fast_mode_state") == "on"
                                else packet.get("fast_mode_disabled_reason") or "unavailable"})


def assistant_error(packet, *, fallback=ASSISTANT_ERROR):
    message = packet.get("message") or packet
    if (packet.get("isApiErrorMessage") or message.get("isApiErrorMessage")
            or message.get("model") == "<synthetic>" or packet.get("model") == "<synthetic>"
            or message.get("status") in ("failed", "ERROR") or message.get("state") == "ERROR" or message.get("error")):
        return message.get("error") or message.get("content") or message.get("text") or fallback
    return None


def _antigravity_step(gemini_dir, home, session, step_index, field):
    if not isinstance(session, str) or not re.fullmatch(r"[\w-]+", session, re.ASCII) or type(step_index) is not int:
        return None
    roots = [gemini_dir]
    try:
        roots.append((Path(home) if home is not None else Path.home()) / ".gemini")
    except RuntimeError:
        pass
    for root in roots:
        if root is None:
            continue
        transcript = root / "antigravity-cli" / "brain" / session / ".system_generated" / "logs" / "transcript_full.jsonl"
        try:
            with transcript.open("rb") as rows:
                for line in rows:
                    try:
                        row = json.loads(line)
                    except (ValueError, RecursionError):
                        continue
                    if isinstance(row, dict) and row.get("step_index") == step_index:
                        value = row.get(field)
                        if isinstance(value, str) and value.strip():
                            return value
        except OSError:
            continue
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


class Driver:
    def __init__(self, name, command, *, model=None, effort=None, fast=False, environ=None, quota=None, home=None):
        from .brains import BRAINS
        self.name, self.command, self.model = name, list(command), model
        self.ephemeral = False
        self.brain = BRAINS[name]
        self.model_aliases = ()
        self.effort = effort
        self.fast = fast
        source = os.environ if environ is None else environ
        self.environ = scoped(source, name)
        self._private = hidden(source)
        self.home = home
        self.login = self.signins = None
        self.limits = None
        self.child = None
        self.work_cwd = None
        self.session = None
        self.turn = None
        self.quota = quota
        self.exhausted = False
        self.reset_at_ms = None
        self._diagnostic_secrets = []
        self.hidden = ()
        self._steers = {}
        self._queued = {}
        self._accepted = set()
        self._cancels = {}
        self._subagent_turns = {}
        self._last_tool_error = None
        self._held_suggestion = None
        self._turn_base = None
        self._turn_live = False

    async def steer(self, text, *, queued=None, identifier=None):
        if self.name == "claude":
            return await self._steer_claude(text, queued, identifier or str(uuid.uuid4()))
        if self.name != "codex" or not self.child or not self.session or not self.turn or not text.strip():
            return False
        thread, turn = self.session, self.turn
        identifier = "steer:" + uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self._steers[identifier] = (future, turn)
        try:
            await self.child.send({"jsonrpc": "2.0", "id": identifier, "method": "turn/steer",
                                   "params": {"threadId": thread, "input": [{"type": "text", "text": text}], "expectedTurnId": turn}})
            return await future
        except (OSError, RuntimeError):
            return False
        finally:
            self._steers.pop(identifier, None)

    async def unsteer(self, identifier):
        if identifier not in self._steers:
            return
        asked = "unsteer:" + uuid.uuid4().hex
        self._cancels[asked] = identifier
        await self._cancel_message(asked, identifier)

    async def _cancel_message(self, asked, identifier):
        await self.child.send({"type": "control_request", "request_id": asked,
                               "request": {"subtype": "cancel_async_message", "message_uuid": identifier}})

    async def _steer_claude(self, text, queued, identifier):
        if not self.child or not text.strip():
            return False
        asked = "queued:" + uuid.uuid4().hex
        read = asyncio.get_running_loop().create_future()
        self._steers[identifier] = (read, None)
        self._queued[asked] = (queued, identifier)
        try:
            await self.child.send({"type": "user", "message": {"role": "user", "content": text}, "uuid": identifier})
            await self._cancel_message(asked, str(uuid.uuid4()))
            return await read
        except (OSError, RuntimeError):
            return read.done() and read.result()
        finally:
            self._steers.pop(identifier, None)
            self._accepted.discard(identifier)
            self._was_queued(asked)

    def _was_queued(self, asked):
        queued, _ = self._queued.pop(asked, (None, None))
        if queued is not None and not queued.done():
            queued.set_result(None)

    def _settle_steer(self, identifier, read):
        future, _ = self._steers.get(identifier, (None, None))
        if future is not None and not future.done():
            future.set_result(read)

    def _control_answer(self, packet):
        answer = packet.get("response")
        asked = answer.get("request_id") if isinstance(answer, dict) else None
        if asked in self._queued:
            if answer.get("subtype") != "error":
                self._accepted.add(self._queued[asked][1])
            self._was_queued(asked)
            return True
        if asked not in self._cancels:
            return False
        identifier, told = self._cancels.pop(asked), answer.get("response")
        if isinstance(told, dict) and told.get("cancelled") is True:
            self._settle_steer(identifier, False)
        return True

    def _close_steers(self, waiting=None):
        self.turn = None
        for identifier in tuple(self._steers):
            self._settle_steer(identifier, waiting == 0 and identifier in self._accepted)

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
            if self.exhausted and failure.kind not in ("credits", "auth_expired", "refused", "safety_filter"):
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
                await asyncio.wait_for(self.brain.stop(self), STOP_WAIT_S)
            except (OSError, TimeoutError, RuntimeError):
                pass
        try:
            if self.child:
                await self.child.kill()
        finally:
            self._close_steers()

    async def run(self, *, user, system, endpoint, token, session=None, permission, cwd=None, project=None, images=(), computer_endpoint=None, structured=None, no_tools=False, fresh_context=None, compact=False, prompt_suggestions=False, compact_at=None, rewind_at=None, native_search=False, new_instructions=False):
        files = PrivateFiles()
        launch = Launch(files=files, root=cwd or str(files.path), work=project or None, user=user, system=system,
                        endpoint=endpoint, token=token, session=session, permission=permission, images=images,
                        computer_endpoint=computer_endpoint, structured=structured, no_tools=no_tools, fresh_context=fresh_context,
                        compact=compact, prompt_suggestions=prompt_suggestions and not compact and not no_tools and structured is None,
                        compact_at=compact_at, rewind_at=rewind_at, new_instructions=new_instructions,
                        native_search=native_search and not compact and not no_tools and structured is None)
        self._diagnostic_secrets = [token, *self.hidden, *self._private]
        if self.login and self.login.token:
            self._diagnostic_secrets.append(self.login.token)
        try:
            await files.secure()
            mcp = {"mcpServers": {"raphael": {"type": "http", "url": endpoint,
                                              "headers": {"Authorization": f"Bearer {token}"}}}}
            self.computer_endpoint = computer_endpoint
            if computer_endpoint:
                mcp["mcpServers"]["computer"] = {"type": "http", "url": computer_endpoint,
                    "headers": {"Authorization": f"Bearer {token}"}}
            if not endpoint:
                mcp["mcpServers"].clear()
            launch.config = files.write("mcp.json", json.dumps(mcp))
            launch.command = list(self.command)
            launch.environ = dict(self.environ)
            launch.cwd = launch.root
            launch.prompt_file = files.write("system.txt", launch.system)
            for event in await self.brain.prepare(self, launch):
                yield event
            self.child = Child(launch.command, environ=launch.environ, cwd=launch.cwd, low_priority=self.brain.low_priority,
                               login=None if self.name == "codex" else self.login)
            self.native_diagnostic("launch", {"brain": self.name, "executable": self.command[0], "model": self.model,
                "cwd": launch.cwd, "home": launch.environ.get("HOME"), "profile": launch.environ.get("USERPROFILE"),
                "appdata": launch.environ.get("APPDATA"), "sandbox": self.brain.sandbox})
            try:
                await self.child.start()
            except FileNotFoundError:
                yield Event("error", "unknown", {"cause": "not_installed", "reason": "CLI is not installed"})
                return
            async for event in self.brain.stream(self, launch):
                if event.kind == "error":
                    await self.interrupt()
                    event = self._event("error", event.data)
                yield event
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
                self.brain.forget(self, launch)
                await files.aclose()

    async def _read(self):
        line = await asyncio.wait_for(self.child.process.stdout.readline(), READ_LIMIT_S)
        if not line:
            raise EOFError("cli_exited")
        value = json.loads(line)
        if not isinstance(value, dict):
            raise ValueError("invalid_packet")
        if self.name == "codex" and value.get("params", {}).get("threadId", self.session) != self.session:
            return value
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
            failed = failed or self.brain.result_failed(packet)
        if failed:
            data = parse_quota(packet, wall_clock_ms())
            if data is not None:
                self.exhausted = data["exhausted"]
                self.reset_at_ms = data.get("reset_at_ms")
                if self.quota:
                    self.quota(self.name, data)

    async def _claude(self, *, prompt_suggestions=False, context=False):
        partial, text, completed = False, "", 0
        current, searches, told = {}, {}, set()
        asked, answered = False, not context
        while True:
            packet = await self._read()
            kind = packet.get("type")
            parent = packet.get("parent_tool_use_id")
            if kind == "system":
                if packet.get("session_id"):
                    self.session = packet["session_id"]
                    yield Event("session", self.session)
                for identifier in packet.get("user_message_uuids") or ():
                    self._settle_steer(identifier, True)
                if packet.get("subtype") == "compact_boundary" and not parent:
                    yield Event("compacted", data=packet.get("compact_metadata") or {})
                if packet.get("subtype") == "init" and self.fast:
                    yield claude_speed(packet)
            elif kind == "stream_event":
                event = packet.get("event", {})
                delta = event.get("delta", {})
                if event.get("type") == "message_start" and isinstance(event.get("message"), dict):
                    message = event["message"]
                    current[parent] = message.get("id")
                    yield _request(message.get("id"), message.get("model"), message.get("usage"), parent)
                elif event.get("type") == "message_delta" and current.get(parent):
                    yield _request(current[parent], None, event.get("usage"), parent)
                if delta.get("stop_reason") == "end_turn" and not parent and not answered and not asked:
                    asked = await self._ask_context()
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
                if not parent and packet.get("uuid"):
                    yield Event("assistant", packet["uuid"])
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
                        if block.get("name") == "WebSearch" and block.get("id") not in told:
                            searches[block.get("id")] = str((block.get("input") or {}).get("query") or "")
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
                        key, ok = block.get("tool_use_id"), not block.get("is_error", False)
                        if key in searches:
                            query = searches.pop(key)
                            told.add(key)
                            yield Event("searched", data={"id": key, "ok": ok, "query": query,
                                                          "results": claude_pages(block.get("content"), query) if ok else []})
                        yield Event("tool_end", data={"id": key, "ok": ok})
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
                if self.fast and "fast_mode_state" in packet:
                    yield claude_speed(packet)
                if packet.get("is_error") or packet.get("subtype") != "success":
                    yield self._event("error", {"error": packet.get("result") or packet.get("errors") or "CLI failed",
                                                "status": packet.get("api_error_status")})
                else:
                    self._close_steers(waiting=packet.get("queued_turn_count"))
                    if not answered and (asked or await self._ask_context()) and (measured := await self._claude_context()):
                        yield Event("context", data=measured)
                    output = packet.get("structured_output")
                    yield self._event("final", json.dumps(output) if output is not None else packet.get("result") or "")
                    if prompt_suggestions:
                        yield Event("prompt_suggestion", await self._claude_suggestion())
                if context:
                    self._close_input()
                return
            elif kind == "control_response" and self._control_answer(packet):
                continue
            elif kind == "control_response" and (measured := self._context_answer(packet)) is not None:
                answered = True
                if measured:
                    yield Event("context", data=measured)

    async def _ask_context(self):
        try:
            await asyncio.wait_for(self.child.send({"type": "control_request", "request_id": CONTEXT_REQUEST,
                                                    "request": {"subtype": "get_context_usage"}}), CONTEXT_WAIT_S)
            return True
        except (OSError, TimeoutError, RuntimeError):
            return False

    def _context_answer(self, packet):
        reply = packet.get("response")
        if not isinstance(reply, dict) or reply.get("request_id") != CONTEXT_REQUEST:
            return None
        self._close_input()
        measured = reply.get("response") if reply.get("subtype") == "success" else None
        return measured if isinstance(measured, dict) else {}

    def _close_input(self):
        stdin = self.child.process.stdin
        if stdin is not None and not stdin.is_closing():
            stdin.close()

    async def _claude_context(self):
        async def answer():
            while True:
                packet = await self._read()
                if packet.get("type") == "prompt_suggestion":
                    self._held_suggestion = packet
                elif packet.get("type") == "control_response" and (measured := self._context_answer(packet)) is not None:
                    return measured

        try:
            return await asyncio.wait_for(answer(), CONTEXT_WAIT_S)
        except (OSError, TimeoutError, EOFError, ValueError):
            return None
        finally:
            self._close_input()

    async def _claude_suggestion(self):
        held, self._held_suggestion = self._held_suggestion, None
        if held is not None and held.get("session_id") == self.session:
            return held.get("suggestion")
        try:
            while True:
                packet = await self._read()
                if packet.get("type") == "prompt_suggestion" and packet.get("session_id") == self.session:
                    return packet.get("suggestion")
        except (EOFError, OSError, ValueError):
            return ""

    async def _antigravity(self, gemini_dir=None, session=None):
        text = ""
        responses, answer, last, told = [], [], None, set()
        while True:
            packet = await self._read()
            kind = packet.get("event")
            if kind == "init" and packet.get("conversation_id"):
                session = self.session = packet["conversation_id"]
                yield Event("session", self.session)
            elif kind == "step_update":
                step = packet.get("step_update") or {}
                if step.get("step_type") == "agent_response":
                    error = assistant_error(step, fallback="")
                    if error is not None:
                        if not error and step.get("state") == "ERROR":
                            error = await asyncio.to_thread(_antigravity_step, gemini_dir, self.home, session, step.get("step_index"), "error")
                        if isinstance(error, str) and _ANTIGRAVITY_SAFETY.search(error):
                            error = {"kind": "safety_filter", "message": error}
                        yield self._event("error", error or ASSISTANT_ERROR)
                        return
                    if step.get("text_delta"):
                        text += step["text_delta"]
                        yield Event("text_delta", step["text_delta"])
                    if step.get("state") in ("DONE", "COMPLETED") and (request := antigravity_usage(step.get("usage"))):
                        last = request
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
                    asked = (step.get("tool_info") or {}).get("parameters") or {}
                    key = {"id": f"{name}:{step.get('step_index')}"} if name == "search_web" else {}
                    if name == "call_mcp_tool" and asked.get("ToolName"):
                        name, key = str(asked["ToolName"]), {"server": str(asked.get("ServerName") or "")}
                    if step.get("state") == "ACTIVE":
                        if text:
                            responses.append(text)
                        text, answer = "", []
                        yield Event("tool_start", data={"name": name, **key})
                    elif step.get("state") in ("DONE", "ERROR"):
                        self._last_tool_error = redact(step.get('error') or step.get('text') or 'CLI tool failed', secrets=self._diagnostic_secrets, limit=1800) if step.get('state') == 'ERROR' else None
                        if name == "search_web" and key["id"] not in told:
                            told.add(key["id"])
                            ok = step.get("state") == "DONE"
                            said = await asyncio.to_thread(_antigravity_step, gemini_dir, self.home, session,
                                                           step.get("step_index"), "content") if ok else ""
                            yield Event("searched", data={**key, "ok": ok, "query": str(asked.get("query") or ""),
                                                          "results": antigravity_pages(said)})
                        yield Event("tool_end", data={"name": name, **key, "ok": step.get("state") == "DONE"})
            elif kind == "result":
                result = packet.get("result") or {}
                if result.get("conversation_id"):
                    self.session = result["conversation_id"]
                    yield Event("session", self.session)
                yield Event("usage", data={**(result.get("usage") or {}),
                                           **({"context_tokens": last.prompt + last.output} if last else {})})
                if result.get("status") != "SUCCESS":
                    yield self._event("error", result.get("error") or "CLI failed")
                else:
                    yield self._event("final", _antigravity_final(result.get("response") or "", responses, answer, text))
                return

    async def _rpc(self, user, system, endpoint, token, session, permission, image_paths=(), *, fresh_context=None, image_labels=(), compact=False, rewind_at=None, new_instructions=False):
        pending = {}
        self._subagent_turns.clear()
        self.message_turns = {}
        subagent_models, searches = {}, set()
        sequence = 0

        async def request(method, params, label):
            nonlocal sequence
            sequence += 1
            pending[sequence] = label
            await self.child.send({"jsonrpc": "2.0", "id": sequence, "method": method, "params": params})

        async def response(identifier, result=None, error=None):
            await self.child.send({"jsonrpc": "2.0", "id": identifier,
                                   **({"error": error} if error else {"result": result})})

        await request("initialize", {"clientInfo": codex_server.CLIENT, "capabilities": {"experimentalApi": True}}, "initialize")
        final_text, told, again = "", True, iter(RESUME_WAITS_S)
        while True:
            packet = await self._read()
            method, params = packet.get("method", ""), packet.get("params", {})
            thread = params.get("threadId", self.session)
            if not method and packet.get("id") in self._steers:
                future, turn = self._steers[packet['id']]
                result = packet.get('result') or {}
                if not future.done():
                    future.set_result('error' not in packet and result.get('turnId') in (None, turn))
                continue
            if not method and packet.get("id") in pending:
                label = pending.pop(packet["id"])
                if "error" in packet:
                    if label in ("session", "revert") and session and not compact and not self.ephemeral:
                        kind = resume_failure(packet.get("error"), secrets=self._diagnostic_secrets)
                        if kind in KEEPS_SESSION:
                            yield self._event("error", packet.get("error"))
                            return
                        if kind in RESUME_AGAIN and (wait := next(again, None)) is not None:
                            await asyncio.sleep(wait)
                            await request(*(("thread/resume", {**arguments, "excludeTurns": True}, label) if label == "session" else
                                            ("thread/revert", {"threadId": self.session, "beforeTurnId": rewind_at}, label)))
                            continue
                        rewind_at = None
                        session = None
                        if fresh_context is not None:
                            user = fresh_context()
                            yield Event("context_reset")
                        arguments.pop("threadId", None)
                        await request("thread/start", arguments, "session")
                        continue
                    if label != "instructions":
                        yield self._event("error", packet.get("error") or "CLI request failed")
                        return
                    user, told = NEW_INSTRUCTIONS + system + "\n\n" + user, False
                result = packet.get("result") or {}
                if label == "initialize":
                    await self.child.send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
                    if self.login and self.login.token:
                        await request("account/login/start", codex_server.credentials(self.login), "login")
                        continue
                if label in ("initialize", "login"):
                    arguments = {**({} if compact else {"developerInstructions": system}), "approvalPolicy": "untrusted",
                                 "sandbox": "read-only", "cwd": self.work_cwd or self.child.cwd,
                                 "config": {"features.shell_tool": False, "features.apply_patch_freeform": False}}
                    if self.model:
                        arguments["model"] = self.model
                    if self.ephemeral:
                        arguments["ephemeral"] = True
                    arguments["serviceTier"] = FAST_TIER if self.fast else "default"
                    if session:
                        arguments.update(threadId=session, excludeTurns=True)
                    method = ("thread/fork" if self.ephemeral else "thread/resume") if session else "thread/start"
                    await request(method, arguments, "session")
                elif label == "session":
                    self.session = (result.get("thread") or {}).get("id")
                    if self.ephemeral and session and (not self.session or self.session == session):
                        self.session = None
                        yield self._event("error", "No private branch was created")
                        return
                    if self.fast and not compact:
                        yield Event("speed", data={"off": None if result.get("serviceTier") == FAST_TIER else "unavailable"})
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
                    if rewind_at and session:
                        await request("thread/revert", {"threadId": self.session, "beforeTurnId": rewind_at}, "revert")
                        continue
                if label in ("session", "revert"):
                    if label == "revert" and (result.get("thread") or {}).get("id") != self.session:
                        raise ValueError("invalid_revert")
                    if compact:
                        await request("thread/compact/start", {"threadId": self.session}, "compact")
                        continue
                    if session and new_instructions:
                        await request("thread/inject_items", {"threadId": self.session, "items": [
                            {"type": "message", "role": "developer",
                             "content": [{"type": "input_text", "text": NEW_INSTRUCTIONS + system}]}]}, "instructions")
                        continue
                if label in ("session", "revert", "instructions"):
                    if told:
                        yield Event("instructions")
                    labels = list(image_labels) + [None] * (len(image_paths) - len(image_labels))
                    inputs = [{"type": "text", "text": user}] + [
                        item for path, label in zip(image_paths, labels)
                        for item in ([{"type": "text", "text": label}] if label else []) + [{"type": "localImage", "path": path}]]
                    await request("turn/start", {"threadId": self.session, "input": inputs,
                                  **({"effort": self.effort} if self.effort else {})}, "turn")
                elif label == "turn":
                    self.turn = (result.get("turn") or {}).get("id")
                    if not told:
                        yield Event("instructions")
                    if self.turn:
                        yield Event("turn", self.turn)
            elif "id" in packet and method:
                if method == "account/chatgptAuthTokens/refresh":
                    if updated := await codex_server.refresh(self, params):
                        await response(packet["id"], updated)
                    else:
                        await response(packet["id"], error={"code": -32000, "message": "Sign in again"})
                        yield self._event("error", {"kind": "auth_expired", "message": "Token expired", "cause": "expired"})
                        return
                elif method == "item/fileChange/requestApproval":
                    await response(packet["id"], {"decision": "decline"})
                elif method == "applyPatchApproval":
                    await response(packet["id"], {"decision": {"denied": {"rejection": "Use Raphael's file tools."}}})
                elif method in ("item/commandExecution/requestApproval", "execCommandApproval"):
                    if thread == self.session:
                        final_text = ""
                        yield Event("permission", data={"method": method})
                    decision = await permission({"method": method, **params})
                    await response(packet["id"], {"decision": {"once": "accept", "always": "acceptForSession"}.get(decision, "decline")})
                elif method == "mcpServer/elicitation/request":
                    server = params.get("serverName")
                    trusted = server == "raphael" or (server == "computer" and getattr(self, "computer_endpoint", None))
                    await response(packet["id"], {"action": "accept", "content": {}} if trusted
                                   else {"action": "decline"})
                else:
                    await response(packet["id"], error={"code": -32601, "message": "Unsupported client capability"})
            elif (method in ("item/started", "item/completed") and (params.get("item") or {}).get("type") == "mcpToolCall"
                  and params["item"].get("tool") == "send_message"):
                item = params["item"]
                turn = self.turn if thread == self.session else self._subagent_turns.get(thread)
                if method == "item/started" and turn and turn == params.get("turnId") and isinstance(item.get("arguments"), dict):
                    message = item["arguments"].get("message")
                    if isinstance(message, str):
                        self.message_turns.setdefault(message, asyncio.Queue()).put_nowait(thread if thread != self.session else "")
            elif thread != self.session:
                if method == "turn/started" and self.turn and (params.get("turn") or {}).get("rootTurnId") == self.turn:
                    self._subagent_turns[thread] = params["turn"].get("id")
                elif method == "turn/completed":
                    ended = params.get("turn") or {}
                    if (thread in subagent_models and ended.get("id") and self._subagent_turns.get(thread) == ended["id"]
                            and ended.get("status") in ("completed", "failed", "interrupted")):
                        yield Event("subagent_end", data={"id": thread, "kind": ended["status"]})
                    if self._subagent_turns.get(thread) == ended.get("id"):
                        self._subagent_turns.pop(thread, None)
                elif (method in ("item/started", "item/completed") and thread in subagent_models and params.get("turnId")
                      and self._subagent_turns.get(thread) == params["turnId"]):
                    item = params.get("item") or {}
                    kind, finished = item.get("type"), method == "item/completed"
                    if kind == "agentMessage" and finished and item.get("phase") in ("commentary", "final_answer") and item.get("text"):
                        yield Event("subagent_item", data={"id": thread, "kind": item["phase"], "text": item["text"]})
                    elif kind in ("commandExecution", "fileChange", "mcpToolCall", "webSearch") and item.get("id"):
                        ok = item.get("status", "completed" if kind == "webSearch" else None) == "completed"
                        yield Event("subagent_item", data={"id": thread, "kind": "tool", "item": item["id"],
                                    "tool": item.get("tool") or kind, "outcome": ("ok" if ok else "error") if finished else "in_progress"})
                        if kind == "webSearch" and finished and item["id"] not in searches and (searched := codex_search(item)):
                            searches.add(item["id"])
                            yield Event("searched", data={"id": item["id"], "ok": ok, **searched})
                elif (method == "thread/tokenUsage/updated" and thread in subagent_models
                      and self._subagent_turns.get(thread) == params.get("turnId")):
                    usage = params.get("tokenUsage") or {}
                    key = f"{thread}:{params.get('turnId')}:{(usage.get('total') or {}).get('totalTokens')}"
                    yield Event("request", data={"id": key, "sidechain": True, "model": subagent_models[thread],
                                                 "usage": usage.get("last") or {}, "context_window": usage.get("modelContextWindow")})
            elif method == "item/agentMessage/delta":
                yield Event("text_delta", params.get("delta", ""))
            elif method == "item/reasoning/summaryTextDelta":
                yield Event("thinking", params.get("delta", ""))
            elif method in ("item/started", "item/completed"):
                item = params.get("item", {})
                if item.get("type") == "subAgentActivity" and method == "item/started" and item.get("agentThreadId") and self.turn and params.get("turnId") == self.turn:
                    agent = item["agentThreadId"]
                    if item.get("kind") == "started":
                        subagent_models[agent] = item.get("model") or self.model or ""
                    yield Event("subagent", data={"id": agent, "kind": item.get("kind"), "path": item.get("agentPath"),
                                                  "model": subagent_models.get(agent), "effort": item.get("reasoningEffort")})
                if item.get("type") == "contextCompaction" and method == "item/completed":
                    yield Event("compacted", data={})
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
                    native = item["type"] == "webSearch"
                    ok = item.get("status", "completed" if native else None) == "completed"
                    if native and method == "item/completed" and item.get("id") not in searches and (searched := codex_search(item)):
                        searches.add(item.get("id"))
                        yield Event("searched", data={"id": item.get("id"), "ok": ok, **searched})
                    yield Event("tool_start" if method.endswith("started") else "tool_end", data={
                        "id": item.get("id"), "server": item.get("server"),
                        "name": item.get("tool", item["type"]), "effect": item["type"] == "fileChange", "ok": ok})
            elif method == "thread/tokenUsage/updated":
                usage = params.get("tokenUsage") or {}
                if not self._turn_live:
                    yield Event("usage", data={"context_tokens": (usage.get("last") or {}).get("totalTokens", 0),
                                               "context_window": usage.get("modelContextWindow")})
                    continue
                total, last = codex_usage(usage.get("total")), codex_usage(usage.get("last"))
                if self._turn_base is None:
                    self._turn_base = usage_delta(total, last)
                yield Event("usage", data={**usage.get("last", {}),
                    "context_tokens": (usage.get("last") or {}).get("totalTokens", 0),
                    "context_window": usage.get("modelContextWindow"),
                    "meter": usage_delta(total, self._turn_base).as_dict(),
                    "request": last.as_dict()})
            elif method == "turn/started":
                self.turn = (params.get("turn") or {}).get("id")
                self._turn_base = None
                self._turn_live = True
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


async def codex_home(workspace, environ, *, existing=False):
    home = Path(workspace) / "home"
    if not existing:
        home.mkdir(parents=True, exist_ok=True)
        await secure_directory(home)
        (home / "auth.json").unlink(missing_ok=True)
        for name in ("profile", "workspace"):
            (home / name).mkdir(exist_ok=True)
    environ = {key: value for key, value in environ.items() if not key.upper().startswith(("CODEX_", "OPENAI_"))}
    environ["CODEX_HOME"] = str(home)
    environ["HOME"] = environ["USERPROFILE"] = str(home / "profile")
    for key in ("APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"):
        environ[key] = str(home / "profile" / key.lower())
    return home, environ


def antigravity_gemini_dir(workspace):
    return Path(workspace) / "home" / ".gemini"


def antigravity_home(workspace, endpoint, token, system, *, computer_endpoint=None, native_search=False):
    gemini = antigravity_gemini_dir(workspace)
    (gemini / "config").mkdir(parents=True, exist_ok=True)
    (gemini / "antigravity-cli").mkdir(parents=True, exist_ok=True)
    server = {"serverUrl": endpoint, "headers": {"Authorization": f"Bearer {token}"}, "disabled": False}
    servers = {"raphael": server} if endpoint else {}
    if computer_endpoint:
        servers["computer"] = {**server, "serverUrl": computer_endpoint}
    (gemini / "config" / "mcp_config.json").write_text(
        json.dumps({"mcpServers": servers}), encoding="utf-8")
    (gemini / "antigravity-cli" / "settings.json").write_text(
        json.dumps({"permissions": {"allow": [f"mcp({name}/*)" for name in servers],
                                    "deny": ["read_file(*)", "write_file(*)", "command(*)"]}}), encoding="utf-8")
    antigravity_hooks(gemini / "config", native=native_search)
    (gemini / "GEMINI.md").write_text(system, encoding="utf-8")
    return gemini.parent


def forget_servers(path):
    try:
        if path.exists():
            path.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
    except OSError:
        pass


def forget_antigravity_server(workspace):
    forget_servers(antigravity_gemini_dir(workspace) / "config" / "mcp_config.json")


def cursor_home(workspace, endpoint, token, rules, *, computer_endpoint=None):
    root = Path(workspace)
    project, config = root / "workspace", root / "config"
    (project / ".cursor").mkdir(parents=True, exist_ok=True)
    config.mkdir(parents=True, exist_ok=True)
    server = {"url": endpoint, "headers": {"Authorization": f"Bearer {token}"}}
    servers = {"raphael": server} if endpoint else {}
    if computer_endpoint:
        servers["computer"] = {**server, "url": computer_endpoint}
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
