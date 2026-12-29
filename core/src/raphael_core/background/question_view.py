from ..agent.permissions import permission_identity
from ..agent.safety import card_words
from ..computer.local_tools import is_local


def show_approval(view, question, paused, settings, member_name):
    waiting = paused.waiting
    ref = waiting.ref
    local = is_local(ref.key)
    if not (local or waiting.scopes or waiting.screening.descriptor):
        view["facts"] = waiting.facts
        return
    own, lead = card_words(paused.run.language, waiting.screening,
                           waiting.arguments.get("description") if local else None)
    card = dict(id=question.id, source="background", tool=ref.name, summary=question.text,
                digest=paused.pending.digest, always=bool(waiting.scopes), state="pending",
                expires_at_ms=question.expires_at_ms, facts=waiting.facts)
    if local:
        card.update(kind="local_command" if settings.get("local_commands_seen") else "local_access",
                    service=(member_name(question.member_id) if member_name else None) or "Raphael",
                    tool="local_exec", summary=waiting.arguments.get("command", ""), reason=waiting.directory,
                    explain="\n".join((own, lead)).rstrip("\n"))
    elif waiting.scopes:
        card.update(kind="tool", service=permission_identity(ref, waiting.arguments)[0], explain=own)
    else:
        card.update(kind="tool_descriptor", service=ref.server)
    view["permission"] = card
