import asyncio
import itertools
import json
import re
from pathlib import Path

from ..drivers import KEEPS_SESSION, RESUME_AGAIN, RESUME_WAITS_S, Event, resume_failure
from ..models import RUNNABLE, maker_of
from ..process import Child
from .base import PROJECT, Brain
from ....brain.meter import acp as acp_usage
from ....failures import redact

PROTOCOL = 1
NO_FILES = {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}
UNSUPPORTED = {"code": -32601, "message": "Unsupported client capability"}
TOOL_KINDS = (None, "other")
ENDED = ("completed", "failed")


def raphael_tool(call, servers):
    if call.get("kind") not in TOOL_KINDS:
        return None
    named = "|".join(re.escape(server) for server in servers)
    match = re.fullmatch(rf"(?:mcp__)?({named})(?:__|::|[/.:-])([A-Za-z0-9_-]+)", str(call.get("title") or ""))
    return (match[1], match[2]) if match else None


def choice(options, allowed):
    kinds = ("allow_once", "allow_always") if allowed else ("reject_once", "reject_always")
    option = next((option for kind in kinds for option in options or () if isinstance(option, dict) and option.get("kind") == kind), None)
    return {"outcome": "selected", "optionId": option["optionId"]} if option else {"outcome": "cancelled"}


def words(content):
    return content.get("text") or "" if isinstance(content, dict) and content.get("type") == "text" else ""


def model_rows(cli, own, opened):
    option = next((option for option in opened.get("configOptions") or () if isinstance(option, dict)
                   and option.get("category") == "model"), None)
    if option is not None:
        current = option.get("currentValue")
        listed = [(item.get("value"), item.get("name")) for entry in option.get("options") or () if isinstance(entry, dict)
                  for item in (entry.get("options") if isinstance(entry.get("options"), list) else [entry]) if isinstance(item, dict)]
    else:
        state = opened.get("models") if isinstance(opened.get("models"), dict) else {}
        current = state.get("currentModelId")
        listed = [(item.get("modelId"), item.get("name")) for item in state.get("availableModels") or () if isinstance(item, dict)]
    return [{"id": f"cli:{cli}:{identifier}", "name": name or identifier, "provider": maker_of(identifier, own),
             "is_default": identifier == current}
            for identifier, name in listed if isinstance(identifier, str) and RUNNABLE.fullmatch(identifier)]


class AuthenticationRequired(ValueError):
    pass


async def acp_models(cli, own, command, environ, cwd, login):
    child = Child(command, environ=environ, cwd=cwd, low_priority=False, login=login)
    ids = itertools.count(1)

    async def ask(method, params):
        identifier = next(ids)
        await child.send({"jsonrpc": "2.0", "id": identifier, "method": method, "params": params})
        while True:
            line = await child.process.stdout.readline()
            if not line:
                raise ValueError("model_list_unavailable")
            packet = json.loads(line)
            if not isinstance(packet, dict):
                raise ValueError("model_list_unavailable")
            if packet.get("method") and "id" in packet:
                await child.send({"jsonrpc": "2.0", "id": packet["id"], "error": UNSUPPORTED})
            elif packet.get("id") == identifier and not packet.get("method"):
                if "error" in packet:
                    error = packet["error"]
                    if isinstance(error, dict) and error.get("code") == -32000:
                        raise AuthenticationRequired("model_list_unavailable")
                    raise ValueError("model_list_unavailable")
                return packet.get("result") or {}

    try:
        async with asyncio.timeout(30):
            await child.start()
            await ask("initialize", {"protocolVersion": PROTOCOL, "clientCapabilities": NO_FILES})
            opened = await ask("session/new", {"cwd": str(cwd), "mcpServers": []})
    finally:
        await child.kill()
    if not (rows := model_rows(cli, own, opened)):
        raise ValueError("model_list_unavailable")
    return rows


class Acp(Brain):
    def servers(self, launch):
        headers = [{"name": "Authorization", "value": f"Bearer {launch.token}"}]
        return [{"type": "http", "name": name, "url": url, "headers": headers}
                for name, url in (("raphael", launch.endpoint), ("computer", launch.computer_endpoint)) if url]

    def tool(self, call, launch):
        return raphael_tool(call, ("raphael", "computer") if launch.computer_endpoint else ("raphael",))

    def spent(self, usage):
        return acp_usage(usage)

    def meter(self, loop, usage, main, *, resumed):
        window = usage.get("context_window")
        return [(model, row, {**fields, **({"window": window} if type(window) is int and window > 0 else {})})
                for model, row, fields in super().meter(loop, usage, main, resumed=resumed)]

    async def prepare(self, driver, launch):
        project = Path(launch.root) / "workspace"
        project.mkdir(parents=True, exist_ok=True)
        (project / "AGENTS.md").write_text(launch.system + (PROJECT.format(launch.work) if launch.work else ""),
                                           encoding="utf-8", newline="")
        launch.cwd = str(project)
        return ()

    async def stop(self, driver):
        if driver.turn:
            await driver.child.send({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": driver.turn}})

    async def stream(self, driver, launch):
        ids, pending, calls, ended = itertools.count(1), {}, {}, set()
        said, answer, message, context, loading, again = "", [], None, {}, False, iter(RESUME_WAITS_S)
        servers = [] if launch.no_tools and driver.ephemeral else self.servers(launch)

        async def request(method, params):
            identifier = next(ids)
            pending[identifier] = method
            await driver.child.send({"jsonrpc": "2.0", "id": identifier, "method": method, "params": params})

        async def respond(identifier, result=None, error=None):
            await driver.child.send({"jsonrpc": "2.0", "id": identifier, **({"error": error} if error else {"result": result})})

        def close():
            nonlocal said
            if not said:
                return []
            answer.append(said)
            event, said = Event("message", said, data={"id": message}), ""
            return [event]

        def fresh():
            if launch.session and launch.fresh_context is not None:
                launch.user = launch.fresh_context()
                return [Event("context_reset")]
            return []

        await request("initialize", {"protocolVersion": PROTOCOL, "clientCapabilities": NO_FILES})
        while True:
            packet = await driver._read()
            method, params = packet.get("method"), packet.get("params") or {}
            if not method:
                label = pending.pop(packet.get("id"), None)
                result = packet.get("result") or {}
                if label is None:
                    continue
                if "error" in packet and label != "session/load":
                    yield driver._event("error", packet["error"])
                    return
                if label == "session/load" and "error" in packet:
                    kind = resume_failure(packet["error"])
                    if kind in KEEPS_SESSION:
                        yield driver._event("error", packet["error"])
                        return
                    if kind in RESUME_AGAIN and (wait := next(again, None)) is not None:
                        await asyncio.sleep(wait)
                        await request("session/load", {"sessionId": launch.session, "cwd": launch.cwd, "mcpServers": servers})
                        continue
                if label == "initialize" and launch.session and (result.get("agentCapabilities") or {}).get("loadSession"):
                    loading = True
                    await request("session/load", {"sessionId": launch.session, "cwd": launch.cwd, "mcpServers": servers})
                elif label == "initialize" or "error" in packet:
                    loading = False
                    for event in fresh():
                        yield event
                    await request("session/new", {"cwd": launch.cwd, "mcpServers": servers})
                elif label in ("session/new", "session/load"):
                    loading = False
                    driver.session = launch.session if label == "session/load" else result.get("sessionId")
                    if not driver.session:
                        raise ValueError("missing_session")
                    yield Event("session", driver.session)
                    driver.turn = driver.session
                    await request("session/prompt", {"sessionId": driver.session, "prompt": [{"type": "text", "text": launch.user}]})
                elif label == "session/prompt":
                    driver.turn = None
                    for event in close():
                        yield event
                    usage = result.get("usage")
                    yield Event("usage", data={**(usage if isinstance(usage, dict) else {}), **context})
                    stop = result.get("stopReason")
                    if stop == "end_turn":
                        yield driver._event("final", "\n\n".join(answer))
                    else:
                        yield driver._event("error", {"kind": "refused" if stop == "refusal" else "cli_stopped",
                                                      "message": f"CLI turn ended: {stop}"})
                    return
            elif "id" in packet:
                if method == "session/request_permission":
                    call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
                    call = {**calls.get(call.get("toolCallId"), {}), **call}
                    allowed = not (driver.ephemeral and launch.no_tools) and self.tool(call, launch) is not None
                    await respond(packet["id"], {"outcome": choice(params.get("options"), allowed)})
                else:
                    await respond(packet["id"], error=UNSUPPORTED)
            elif method == "session/update" and not loading:
                update = params.get("update") if isinstance(params.get("update"), dict) else {}
                kind = update.get("sessionUpdate")
                if kind == "agent_message_chunk":
                    if update.get("messageId") != message:
                        for event in close():
                            yield event
                        message = update.get("messageId")
                    if text := words(update.get("content")):
                        said += text
                        yield Event("text_delta", text)
                elif kind in ("tool_call", "tool_call_update") and update.get("toolCallId"):
                    identifier = update["toolCallId"]
                    known = identifier in calls
                    calls.setdefault(identifier, {}).update(update)
                    found = self.tool(calls[identifier], launch)
                    server, name = found or ("", calls[identifier].get("kind") or "tool")
                    if not known:
                        for event in close():
                            yield event
                        answer.clear()
                        yield Event("tool_start", data={"id": identifier, "name": name, "server": server})
                    if update.get("status") in ENDED and identifier not in ended:
                        ended.add(identifier)
                        ok = update["status"] == "completed"
                        if found:
                            told = "\n".join(words(item.get("content")) for item in update.get("content") or () if isinstance(item, dict))
                            driver._last_tool_error = None if ok else redact(told or "CLI tool failed", secrets=driver._diagnostic_secrets,
                                                                             limit=1800)
                        yield Event("tool_end", data={"id": identifier, "name": name, "ok": ok})
                elif kind == "usage_update":
                    context = {key: update[field] for key, field in (("context_tokens", "used"), ("context_window", "size"))
                               if type(update.get(field)) is int}
