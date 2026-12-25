import json
from urllib.parse import urlsplit


def origin(url):
    parsed = urlsplit(url)
    if parsed.scheme not in ("https", "http") or not parsed.hostname:
        raise ValueError()
    return parsed.scheme, parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)


def has_private_refs(value, refs):
    if isinstance(value, dict):
        return value.get("ref") in refs or any(has_private_refs(item, refs) for item in value.values())
    return isinstance(value, list) and any(has_private_refs(item, refs) for item in value)


class PrivatePages:
    def __init__(self, vm, conn):
        self.conn = conn
        self.marks = {}
        if conn is not None:
            rows = conn.execute("SELECT host, unit, seat, page, tab, origins, refs, window_id FROM computer_private_pages")
            for host, unit, seat, page, tab, origins, refs, window in rows:
                computer = (vm.shared_target(host, 0, 1, mounts=False).physical if unit == "shared"
                            else vm.target_for(host, unit, mounts=False))
                self.on(computer)[seat, page, tab or None] = {
                    "computer": computer, "window": window, "origins": set(map(tuple, json.loads(origins))),
                    "refs": set(json.loads(refs)), "fields": set()}

    def on(self, target):
        return self.marks.setdefault((target.remote, target.unit == "shared"), {})

    def protect(self, target, key, url, refs, fields, binding):
        marks = self.on(target)
        before = marks.get(key, {})
        origins = {*before.get("origins", ()), origin(url)}
        references = {*before.get("refs", ()), *refs}
        window = before.get("window") or (binding[1] if binding else None)
        if self.conn is not None:
            with self.conn:
                self.conn.execute(
                    "INSERT OR REPLACE INTO computer_private_pages (host, unit, seat, page, tab, origins, refs, window_id) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (target.remote, target.unit, key[0], key[1], key[2] or "", json.dumps(sorted(origins)),
                     json.dumps(sorted(references)), window))
        marks[key] = {"origins": origins, "refs": references, "fields": {*before.get("fields", ()), *fields},
                      "computer": target.physical, "window": window}

    def observe(self, target, key, url, page):
        protected = self.on(target).get(key)
        if not protected or not url:
            return
        try:
            current = origin(url)
        except (ValueError, TypeError):
            return
        nodes = page.get("refs", page.get("nodes"))
        snapshot = page.get("snapshot")
        if isinstance(snapshot, dict):
            complete = snapshot.get("complete") is True and snapshot.get("continuation") is None
        else:
            complete = page.get("truncated") is False and not page.get("has_more")
        if (isinstance(nodes, list) and complete and current not in protected["origins"]
                and not has_private_refs(nodes, protected["refs"])):
            self.discard(target, key)

    def discard(self, target, key):
        if self.conn is not None:
            with self.conn:
                self.conn.execute("DELETE FROM computer_private_pages WHERE host=? AND unit=? AND seat=? AND page=? AND tab=?",
                                  (target.remote, target.unit, key[0], key[1], key[2] or ""))
        self.on(target).pop(key, None)

    def stopped(self, target):
        marks = self.on(target)
        gone = [key for key in marks if target.unit == "shared" or key[0] == target.key]
        if not gone:
            return
        if self.conn is not None:
            with self.conn:
                self.conn.execute("DELETE FROM computer_private_pages WHERE host=? AND unit=?", (target.remote, target.unit))
        for key in gone:
            del marks[key]
