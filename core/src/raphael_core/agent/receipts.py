MAX_ATTEMPTS = 6
RETRY_BACKOFF_SECONDS = 60.0
RETRY_BACKOFF_MAX_SECONDS = 3600.0
RETRYABLE = ("network", "rate_limited")


def channel_key(session, message):
    return f"{session}#{message}"


class ChannelReceipts:
    def __init__(self, conn, now_ms):
        self.conn, self.now_ms = conn, now_ms
        self.listeners = {}

    def published(self, key, turn_id, text):
        if (receive := self.listeners.get(key)) and (row := self.find(key)) and row["turn_id"] == turn_id and row["state"] == "pending":
            receive(turn_id, text)

    def find(self, key):
        return self.conn.execute("SELECT * FROM channel_receipts WHERE channel_key=?", (key,)).fetchone()

    def redelivered(self, key, history, stored_reply):
        seen = self.find(key)
        if seen is None:
            return None
        turn = history.get(seen["turn_id"])
        if turn is not None and turn.status in ("error", "expired") and seen["state"] == "pending":
            self.forget(key)
            return None
        duplicate = {"status": "duplicate", "turn_id": seen["turn_id"], "redelivered": True}
        if seen["state"] != "pending":
            return duplicate
        stored = stored_reply(seen["turn_id"])
        return duplicate if stored is None else {**stored, "redelivered": True}

    def claim(self, key, turn_id):
        self.conn.execute(
            "INSERT OR IGNORE INTO channel_receipts(channel_key,turn_id,received_at_ms) VALUES (?,?,?)",
            (key, turn_id, self.now_ms()),
        )
        if key.startswith(("phone-", "panel:")):
            self.conn.execute("UPDATE channel_receipts SET state='sent',sent_at_ms=? WHERE channel_key=? AND turn_id=?",
                              (self.now_ms(), key, turn_id))

    def reopen(self, turn_id, key):
        with self.conn:
            if not self.conn.execute(
                "UPDATE channel_receipts SET state='pending',attempts=0,retry_at_ms=NULL,received_at_ms=? WHERE turn_id=?",
                (self.now_ms(), turn_id),
            ).rowcount:
                self.claim(key, turn_id)

    def forget(self, key):
        with self.conn:
            self.conn.execute("DELETE FROM channel_receipts WHERE channel_key=?", (key,))

    def of_turn(self, turn_id):
        return self.conn.execute("SELECT * FROM channel_receipts WHERE turn_id=?", (turn_id,)).fetchone()

    def is_sent(self, turn_id):
        row = self.of_turn(turn_id)
        return row is not None and row["state"] == "sent"

    def units(self, turn_id):
        row = self.of_turn(turn_id)
        return row["units"] if row is not None else 0

    def advance(self, turn_id, units):
        with self.conn:
            self.conn.execute(
                "UPDATE channel_receipts SET units=MAX(units,?) WHERE turn_id=? AND state='pending'", (units, turn_id),
            )

    def failed(self, turn_id, kind, retry_after=0.0):
        with self.conn:
            row = self.conn.execute(
                "SELECT attempts FROM channel_receipts WHERE turn_id=? AND state='pending'", (turn_id,),
            ).fetchone()
            if row is None:
                return
            attempts = row["attempts"] + 1
            final = kind not in RETRYABLE or attempts >= MAX_ATTEMPTS
            wait = max(retry_after, min(RETRY_BACKOFF_SECONDS * 2 ** (attempts - 1), RETRY_BACKOFF_MAX_SECONDS))
            self.conn.execute(
                "UPDATE channel_receipts SET attempts=?,state=?,retry_at_ms=? WHERE turn_id=?",
                (attempts, "given_up" if final else "pending", self.now_ms() + int(wait * 1000), turn_id),
            )

    def finish(self, turn_id):
        with self.conn:
            self.conn.execute(
                "UPDATE channel_receipts SET state='sent',sent_at_ms=? WHERE turn_id=? AND state='pending'",
                (self.now_ms(), turn_id),
            )

    def unsent(self, settled_before_ms, received_after_ms):
        return self.conn.execute(
            "SELECT r.turn_id AS turn_id, t.session_id AS session_id FROM channel_receipts r"
            " JOIN agent_turns t ON t.id=r.turn_id LEFT JOIN agent_inbox i ON i.turn_id=r.turn_id"
            " WHERE r.state='pending' AND t.status='done' AND t.route!='owner_input'"
            " AND (i.state IS NULL OR i.state='terminal') AND COALESCE(i.settled_at_ms,0)<=?"
            " AND r.received_at_ms>=? AND (r.retry_at_ms IS NULL OR r.retry_at_ms<=?) ORDER BY r.received_at_ms",
            (settled_before_ms, received_after_ms, self.now_ms()),
        ).fetchall()
