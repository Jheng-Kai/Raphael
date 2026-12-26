import contextlib
import re

OPENING_CHARS = 200
_CHATS = frozenset({"app", "voice", "overlay", "telegram", "slack", "discord"})
_BLOCK = re.compile(r"\s*(?:[-*+•]\s|\d{1,3}(?:[.)]\s|、)|#|>|\||\[)")


def opening_line(text: str) -> bool:
    return (0 < len(text) <= OPENING_CHARS and "\n" not in text and "```" not in text and "{" not in text
            and not _BLOCK.match(text))


def unframed(text: str, plain: bool) -> str:
    from ..messaging.words import plain_replies

    return plain_replies([text])[0] if plain else text


class Opening:
    def __init__(self, history, turn: int) -> None:
        self.history, self.turn = history, turn

    def marking(self) -> contextlib.AbstractContextManager:
        return self.history.marking_opening(self.turn)


def opens(ask) -> bool:
    return (ask.scope == "private" and ask.source in _CHATS and not ask.quick and not ask.nested
            and not ask.background_owner and not ask.page_call and not ask.setup and ask.routine_id is None
            and ask.resumption is None and ask.resume_turn_id is None and ask.exchange_speakers is None)


def opening(ask, history) -> Opening | None:
    return Opening(history, ask.turn_id) if opens(ask) else None


HANDOVER = ("If the latest message asks a question, answer it first. Otherwise reply in one short line as a colleague "
            "would. Stay silent only if no reply is needed. Then continue the work.")
UNANSWERED = ("The latest message is still unanswered. Answer any question first, otherwise give a short reply "
              "as a colleague would unless none is needed, then continue the work.")


class OwnerHandover:
    def __init__(self):
        self.started = False
        self.pending = False
        self.tickets = set()
        self.sent = set()

    def prepare(self, messages):
        index = len(messages)
        while index and ("owner_ticket" in messages[index - 1] or messages[index - 1].get("harness_note")):
            index -= 1
        tickets = {message["owner_ticket"] for message in messages[index:]
                   if type(message.get("owner_ticket")) is int and not message.get("harness_note")}
        self.sent = tickets
        self.pending = self.started and bool(tickets - self.tickets)
        self.started = True
        if not self.pending:
            self.tickets.update(tickets)
            return messages
        return [*messages[:index], {"role": "user", "content": "App note: " + HANDOVER}, *messages[index:]]

    def received(self):
        self.tickets.update(self.sent)
        pending, self.pending = self.pending, False
        return pending
