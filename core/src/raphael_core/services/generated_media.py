import json
import time
from dataclasses import dataclass

GENERATORS = ("image_generate", "video_generate")

MEDIA_STATE = """CASE
 WHEN m.kind <> 'media' OR NOT json_valid(m.text) THEN 'sent'
 WHEN json_extract(m.text,'$.draft') IS NOT 1 THEN 'sent'
 WHEN EXISTS (
    SELECT 1 FROM agent_messages newer, json_each(CASE WHEN json_valid(newer.text) THEN newer.text END, '$.replaces') replaced
    WHERE newer.turn_id=m.turn_id AND newer.kind='media' AND newer.seq>m.seq
    AND replaced.value=json_extract(m.text,'$.attachment.id')
 ) THEN 'replaced'
 WHEN t.status IN ('queued','running','confirm') AND NOT EXISTS (
    SELECT 1 FROM agent_messages answer WHERE answer.turn_id=m.turn_id AND answer.seq>m.seq
    AND answer.kind='reply' AND trim(answer.text)<>''
 ) THEN 'held'
 ELSE 'sent' END"""

SENT = f"({MEDIA_STATE})='sent'"


@dataclass(frozen=True)
class Draft:
    turn: int | None
    task: int | None
    replaces: tuple

    def accepts(self, conn):
        if not self.replaces:
            return True
        if not conn:
            return False
        if self.turn:
            if self.task:
                from ..agent.history import performer_sql
                if not conn.execute(f"SELECT 1 FROM agent_turns t JOIN worker_tasks w ON w.turn_id=t.id WHERE w.id=? "
                                    f"AND t.id=? AND w.member_id={performer_sql('t')}", (self.task, self.turn)).fetchone():
                    return False
            rows = conn.execute(
                "SELECT json_extract(text,'$.attachment.id') FROM agent_messages WHERE turn_id=? AND kind='media'"
                " AND json_extract(CASE WHEN json_valid(text) THEN text END,'$.draft')=1", (self.turn,))
        elif self.task:
            rows = conn.execute("SELECT g.value FROM worker_tasks w, json_each(w.schedule_provenance,'$.generated') g"
                                " WHERE w.id=?", (self.task,))
        else:
            return False
        return set(self.replaces).issubset(row[0] for row in rows)

    def store(self, conn, file):
        if self.turn:
            from ..agent.history import insert_message
            payload = dict(attachment=file, draft=True, replaces=self.replaces)
            insert_message(conn, self.turn, "media", json.dumps(payload, ensure_ascii=False), int(time.time() * 1000))
        elif self.task:
            conn.execute("UPDATE worker_tasks SET schedule_provenance=json_insert(schedule_provenance,"
                         "'$.generated',json('[]'),'$.generated[#]',?) WHERE id=?", (file["id"], self.task))
