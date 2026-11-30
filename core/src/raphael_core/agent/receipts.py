class ChannelReceipts:
    def __init__(self, conn, now_ms):
        self.conn, self.now_ms = conn, now_ms

    def find(self, key):
        return self.conn.execute("SELECT * FROM channel_receipts WHERE channel_key=?", (key,)).fetchone()

    def claim(self, key, turn_id):
        self.conn.execute(
            "INSERT OR IGNORE INTO channel_receipts(channel_key,turn_id,received_at_ms) VALUES (?,?,?)",
            (key, turn_id, self.now_ms()),
        )
