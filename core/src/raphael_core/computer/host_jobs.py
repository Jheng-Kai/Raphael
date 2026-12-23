from dataclasses import dataclass
from itertools import count


@dataclass(frozen=True)
class Seen:
    tab: str
    document: int
    at: int


class JobTabs:
    def __init__(self):
        self.seen, self.picked, self.steps = {}, {}, count(1)

    def use(self, job, tab, *, read=False):
        seen = self.seen.get(job)
        document = tab.document if read or seen is None or seen.tab != tab.id else seen.document
        self.seen[job] = Seen(tab.id, document, next(self.steps))

    def pick(self, tab):
        self.picked[tab.member] = tab.id, next(self.steps)

    def follow(self, opener, popup):
        job = opener.work[0] if opener.work else None
        if (seen := self.seen.get(job)) is not None and seen.tab == opener.id:
            self.use(job, popup)

    def picked_since(self, seen, tab):
        picked, at = self.picked.get(tab.member, ("", 0)) if tab is not None else ("", 0)
        return at > seen.at and picked == tab.id

    def changed(self, job, tab):
        seen = self.seen.get(job)
        return seen is not None and seen.tab == tab.id and seen.document != tab.document

    def clear(self):
        self.seen.clear()
        self.picked.clear()
