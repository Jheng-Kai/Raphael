# Adapted from NousResearch/hermes-agent (MIT).

def harness_message(content):
    return {"role": "user", "content": content, "harness_note": True}


class OwnerInput:
    def __init__(self, *, record_tickets=False):
        self.pending = []
        self.closed = False
        self.record_tickets = record_tickets
        self._tickets = []
        self._places = []
        self._added = 0
        self._handed = []
        self._consumed = set()
        self._withdrawn = set()
        self.on_read = None

    def add(self, text, ticket=None, *, harness_note=False):
        if self.closed:
            return False
        message = harness_message(text) if harness_note else {"role": "user", "content": text}
        if self.record_tickets and ticket is not None:
            message["owner_ticket"] = ticket
        self._added += 1
        self._withdrawn.discard(ticket)
        self._keep([*self._held(), (message, ticket, self._added)])
        return True

    def unread(self):
        return any(ticket is not None and not message.get("harness_note") and
                   not self.consumed(ticket) and not self.withdrawn(ticket)
                   for message, ticket, _ in (*self._held(), *self._handed))

    def _held(self):
        return list(zip(self.pending, self._tickets, self._places))

    def _keep(self, held):
        held = sorted(held, key=lambda item: item[2])
        self.pending, self._tickets, self._places = ([item[part] for item in held] for part in range(3))

    def drain(self, *, finishing=False):
        held = self._held()
        self._keep([])
        for _, ticket, _ in held:
            self.mark_consumed(ticket)
        if finishing and not held:
            self.closed = True
        return [message for message, _, _ in held]

    def hand_over(self, *, skip=()):
        held = [item for item in self._held() if item[2] not in skip]
        self._keep([item for item in self._held() if item[2] in skip])
        self._handed.extend(held)
        return held

    def handed(self):
        return [ticket for _, ticket, _ in self._handed if ticket is not None]

    def settle(self, item, read):
        self._handed.remove(item)
        ticket = item[1]
        if read:
            self.mark_consumed(ticket)
        elif not self.withdrawn(ticket):
            self._keep([*self._held(), item])

    def take(self):
        (message, ticket, _), *rest = self._held()
        self._keep(rest)
        return message, ticket

    def consumed(self, ticket):
        return ticket in self._consumed

    def withdrawn(self, ticket):
        return ticket is not None and ticket in self._withdrawn

    def keep(self, ticket):
        self._withdrawn.discard(ticket)

    def mark_consumed(self, ticket, *, settled=False):
        if ticket is None or ticket in self._consumed:
            return
        if not settled and self.on_read is not None:
            self.on_read(ticket)
        self._consumed.add(ticket)

    def leftover(self):
        return [ticket for ticket in (*(item[1] for item in self._handed), *self._tickets) if ticket is not None]

    def set_aside(self):
        self.closed = True
        held = self._held()
        self._keep([item for item in held if item[1] is not None])
        return [message for message, ticket, _ in held if ticket is None]

    def withdraw(self, ticket):
        held = self._held()
        self._keep([item for item in held if item[1] != ticket])
        if any(item[1] == ticket for item in self._handed):
            self._withdrawn.add(ticket)
        return len(self.pending) != len(held)


def provider_messages(messages, *, without=()):
    internal = ("owner_ticket", "harness_note", *without)
    return [{key: value for key, value in message.items() if key not in internal}
            if any(key in message for key in internal) else message for message in messages]
