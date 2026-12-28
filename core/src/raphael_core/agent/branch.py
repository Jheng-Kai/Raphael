from dataclasses import dataclass

from ..brain.clis import CLI
from ..worker.loop import pending_calls
from ..worker.owner_input import provider_messages
from .cli.discovery import brain_ref


@dataclass(frozen=True)
class ApiPrefix:
    model: str
    turn: int
    messages: list
    tools: list
    options: dict
    live: list
    start: int

    def snapshot(self):
        tail = provider_messages(self.live[self.start:])
        prefix = [*self.messages, *tail]
        for call in pending_calls(tail):
            prefix.append({"role": "tool", "tool_call_id": call["id"],
                           "content": "In progress in the main conversation."})
        return {"messages": prefix, "tools": self.tools, **self.options}


def main_record(agent, speaker, conversation, model, turn):
    scope = speaker.id, conversation
    native = brain_ref(model)
    if not native:
        prefix = agent.side_chats.requests.get(scope)
        if prefix and prefix.model == model and prefix.turn == turn:
            return prefix.snapshot()
        return None
    if not CLI[native[0]].branches:
        return None
    sessions = agent._cli_sessions
    session = sessions.get(speaker.id, model, conversation)
    if not session:
        return None
    active = agent._owner_loops.get(scope)
    if active:
        if (active.model != model or active.owner_turn_id != turn or getattr(active, "_session", None) != session
                or active._rewind_at or not active._session_current()):
            return None
        launch = active.launch
    else:
        state = sessions.get_context(speaker.id, model, session, conversation) or {}
        if state.get("rewind_at") or state.get("turn") != turn:
            return None
        launch = state.get("launch")
    if launch and launch["model"] == model:
        return {**launch, "session": session}
    return None
