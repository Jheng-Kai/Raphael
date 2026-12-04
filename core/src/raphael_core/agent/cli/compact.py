import asyncio
import logging
from contextlib import aclosing

from ...brain.meter import Usage
from ...brain.model_ref import compacts_itself
from ..mcp_server import RaphaelMcp
from . import records
from .brains import BRAINS
from .discovery import brain_effort, brain_ref
from .drivers import Driver

logger = logging.getLogger(__name__)

COMMAND = "/compact"


async def _refused(_args):
    return "deny"


async def _no_tool(_identifier, _name, _args):
    raise ValueError("no_tools")


async def compact_session(brains, sessions, ledger, member_id, model, conversation_id):
    if sessions.get(member_id, model, conversation_id) is None:
        return False
    async with sessions.locks.setdefault((member_id, conversation_id), asyncio.Lock()):
        session = sessions.get(member_id, model, conversation_id)
        if session is None:
            return False
        native = await _native(brains, ledger, member_id, model, conversation_id, session) if compacts_itself(model) else None
        if native is not None:
            summary, context = native
            after = summary.get("post_tokens")
            after = after if type(after) is int and after >= 0 else None
            state = sessions.get_context(member_id, model, session, conversation_id)
            if state is not None:
                sessions.put_context(member_id, model, session, {**state, "tokens": after or 0, "estimated_tokens": 0},
                                     conversation_id)
            if after is not None:
                return {"messages": after}
            return {"tokens": context} if type(context) is int and context > 0 else {}
        sessions.forget(member_id, model, conversation_id)
        return True


async def _native(brains, ledger, member_id, model, conversation_id, session):
    name, cli_model = brain_ref(model)
    cli_model = BRAINS[name].model(brains, model, cli_model)
    try:
        command = brains.command(name)
    except OSError:
        return None
    if not command or not brains.available(name, command=command):
        return None
    workspace = BRAINS[name].workspace(records.workspace_root(brains.home) / str(member_id), conversation_id)
    project = getattr(brains, "work_folder", lambda member: None)(member_id)
    driver = Driver(name, command, model=cli_model, effort=brain_effort(model), environ=brains.environ, home=brains.home)
    if name == "codex" and cli_model and hasattr(brains, "model_ids"):
        driver.model_aliases = brains.model_ids(model)
    summary = None
    context = None
    try:
        async with RaphaelMcp(lambda: [], _no_tool) as server:
            async with aclosing(driver.run(user=COMMAND, system="", endpoint=server.url, token=server.token, session=session,
                                           permission=_refused, cwd=str(workspace), project=project, no_tools=True,
                                           compact=True)) as events:
                async for event in events:
                    if event.kind == "compacted":
                        summary = dict(event.data or {})
                    elif event.kind == "usage" and isinstance(event.data, dict):
                        if "request" in event.data:
                            context = event.data.get("context_tokens", context)
                        if request := Usage.from_dict(event.data.get("request")):
                            window = event.data.get("context_window")
                            ledger.add(model=model, cost_usd=0, usage=request,
                                       window=window if type(window) is int and window > 0 else None)
                    elif event.kind in ("final", "error"):
                        break
    except (OSError, ValueError, TimeoutError) as error:
        logger.warning("The CLI could not summarize its session: %s", type(error).__name__)
        return None
    return None if summary is None else (summary, context)
