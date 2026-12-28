from .cli.discovery import brain_ref
from .cli.loop import CLI_SILENCE_S, CLI_TOOL_S, CliLoop
from .narration import NarratedLoop


def bare_loop(agent, ask, settings, max_tokens, only, **common):
    if brain_ref(settings.model):
        loop = CliLoop(brains=agent._cli_brains, sessions=agent._cli_sessions,
                       member_id=ask.speaker.id, owner_text=ask.text, conversation_id=ask.conversation_id,
                       quota=agent.quotas.record, resume_session=False, no_tools=True, only=only, rate_limit_waits=(),
                       event=lambda text: None, stall_s=CLI_SILENCE_S, tool_s=CLI_TOOL_S, **common)
        agent._cli_loops.add(loop)
        loop.on_done = agent._cli_loops.discard
        return loop
    loop = NarratedLoop(client=agent._client, reasoning_effort=agent._effort(settings), fallbacks=(), **common)
    loop.max_tokens = max_tokens
    return loop
