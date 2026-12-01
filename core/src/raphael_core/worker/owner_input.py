"""A loop-owned inbox; admission and its final drain share one event-loop boundary.

"""


def harness_message(content):
    return {"role": "user", "content": content, "harness_note": True}


class OwnerInput:
    def __init__(self, *, record_tickets=False):
        self.pending = []
        self.closed = False
        self.record_tickets = record_tickets
        self._tickets = []
        self._consumed = set()
        self.on_read = None

    def add(self, text, ticket=None, *, harness_note=False):
        if self.closed:
            return False
        message = harness_message(text) if harness_note else {"role": "user", "content": text}
        if self.record_tickets and ticket is not None:
            message["owner_ticket"] = ticket
        self.pending.append(message)
        self._tickets.append(ticket)
        return True

    def drain(self, *, finishing=False):
        held = self.pull()
        for _, ticket in held:
            self.mark_consumed(ticket)
        if finishing and not held:
            self.closed = True
        return [message for message, _ in held]

    def pull(self):
        messages, self.pending = self.pending, []
        tickets, self._tickets = self._tickets, []
        return list(zip(messages, tickets))

    def take(self):
        return self.pending.pop(0), self._tickets.pop(0)

    def consumed(self, ticket):
        return ticket in self._consumed

    def mark_consumed(self, ticket, *, settled=False):
        if ticket is None or ticket in self._consumed:
            return
        if not settled and self.on_read is not None:
            self.on_read(ticket)
        self._consumed.add(ticket)

    def leftover(self):
        return [ticket for ticket in self._tickets if ticket is not None]

    def set_aside(self):
        """Close without reading, as a turn that hands its work off ends: the words that came with no ticket are given back
        to be kept with the turn, and those with one stay unread, for their conversation's inbox to take back as a turn of
        their own."""
        self.closed = True
        untracked = [message for message, ticket in zip(self.pending, self._tickets) if ticket is None]
        kept = [(message, ticket) for message, ticket in zip(self.pending, self._tickets) if ticket is not None]
        self.pending = [message for message, _ in kept]
        self._tickets = [ticket for _, ticket in kept]
        return untracked

    def withdraw(self, ticket):
        """Take the words of `ticket` back before the model reads them. Whether they were still here, unread."""
        kept = [(message, key) for message, key in zip(self.pending, self._tickets) if key != ticket]
        withdrawn = len(kept) != len(self.pending)
        self.pending = [message for message, _ in kept]
        self._tickets = [key for _, key in kept]
        return withdrawn


def provider_messages(messages):
    internal = ("owner_ticket", "harness_note")
    return [{key: value for key, value in message.items() if key not in internal}
            if any(key in message for key in internal) else message for message in messages]
