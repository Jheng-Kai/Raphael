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
from .signin import record_call, run_login

logger = logging.getLogger(__name__)

SUMMARY_SILENCE_S = 1800
COMMAND = "/compact"


async def _refused(_args):
    return "deny"


async def _no_tool(_identifier, _name, _args):
    raise ValueError("no_tools")


async def summarize_session(brains, sessions, ledger, member_id, model, conversation_id, session):
    summary = await _native(brains, ledger, member_id, model, conversation_id, session) if compacts_itself(model) else None
    if summary is None:
        return False
    after = summary.get("post_tokens")
    after = after if type(after) is int and after >= 0 else None
    state = sessions.get_context(member_id, model, session, conversation_id)
    if state is not None:
        state.pop("checkpoint", None)
        state.pop("assistant", None)
        state.pop("instructions", None)
        sessions.put_context(member_id, model, session, {**state, "tokens": after or 0, "estimated_tokens": 0, "restore_skills": True}, conversation_id)
    return True


async def compact_session(brains, sessions, ledger, member_id, model, conversation_id):
    if sessions.get(member_id, model, conversation_id) is None:
        return False
    async with sessions.locks.setdefault((member_id, conversation_id), asyncio.Lock()):
        session = sessions.get(member_id, model, conversation_id)
        if session is None:
            return False
        state = sessions.get_context(member_id, model, session, conversation_id)
        if (state and state.get("rewind_at")) or not await summarize_session(brains, sessions, ledger, member_id, model, conversation_id, session):
            sessions.forget(member_id, model, conversation_id)
        return True


async def _native(brains, ledger, member_id, model, conversation_id, session):
    name, cli_model = brain_ref(model)
    cli_model = BRAINS[name].model(brains, model, cli_model)
    try:
        command = await asyncio.to_thread(brains.command, name)
    except OSError:
        return None
    if not command or (login := await run_login(brains, name, command)) is None:
        return None
    workspace = BRAINS[name].workspace(records.member_root(brains, member_id), conversation_id)
    project = getattr(brains, "work_folder", lambda member: None)(member_id)
    driver = Driver(name, command, model=cli_model, effort=brain_effort(model), environ=brains.environ, home=brains.home,
                    fast=getattr(brains, "fast_for", lambda member, reference: False)(member_id, model))
    driver.login = login
    driver.signins = getattr(brains, "signins", None)
    if name == "codex" and cli_model and hasattr(brains, "model_ids"):
        driver.model_aliases = brains.model_ids(model)
    summary = None
    try:
        async with RaphaelMcp(lambda: [], _no_tool) as server:
            async with aclosing(driver.run(user=COMMAND, system="", endpoint=server.url, token=server.token, session=session,
                                           permission=_refused, cwd=str(workspace), project=project, no_tools=True,
                                           compact=True)) as events:
                while (event := await asyncio.wait_for(anext(events, None), SUMMARY_SILENCE_S)) is not None:
                    if event.kind == "compacted":
                        summary = dict(event.data or {})
                    elif event.kind == "usage" and isinstance(event.data, dict):
                        if request := Usage.from_dict(event.data.get("request")):
                            window = event.data.get("context_window")
                            record_call(ledger, login, model=model, usage=request,
                                       window=window if type(window) is int and window > 0 else None)
                    elif event.kind == "error":
                        return None
                    elif event.kind == "final":
                        break
    except (OSError, ValueError, TimeoutError) as error:
        logger.warning("The CLI could not summarize its session: %s", type(error).__name__)
        return None
    return summary
