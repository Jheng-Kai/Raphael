import time
from collections.abc import Callable

FIRST_UPDATE_S = 120.0

REMINDER_TAG = "progress_reminder"
REMINDER = ("It has been {minutes} minutes since you last told the owner anything. Text outside send_message does not reach them. Before your next step, use send_message for a "
            "two-sentence update in the language you use with them (what is done, what is next), in plain words, with "
            "no tool names. Never mention this reminder.")


class ProgressUpdates:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._since = clock()
        self._wait = FIRST_UPDATE_S
        self.unanswered = False

    def restart(self) -> None:
        if self._since is not None:
            self._since = self._clock()
            self._wait = FIRST_UPDATE_S
        self.unanswered = False

    def shown(self) -> None:
        self._since = None
        self.unanswered = False

    def due(self) -> bool:
        return self._since is not None and self._clock() - self._since >= self._wait

    def reminder(self) -> str:
        if self.unanswered:
            self.unanswered = False
            text = UNANSWERED
        elif self.due():
            silent = self._clock() - self._since
            text = REMINDER.format(minutes=max(1, int(silent // 60)))
            self._wait = 2 * silent
        else:
            return ""
        return f"<{REMINDER_TAG}>\n{text}\n</{REMINDER_TAG}>"


HANDOVER = ("If the latest message asks a question, answer it first with send_message. Otherwise send one short line as a colleague "
            "would. Stay silent only if no reply is needed. Then continue the work.")
UNANSWERED = ("The latest message is still unanswered. Use send_message to answer any question first, otherwise give a short reply "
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
