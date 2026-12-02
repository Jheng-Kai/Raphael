from raphael_core.agent.conversations import Conversations
from raphael_core.agent.history import AgentHistory
from raphael_core.brain import db
from raphael_core.services.attachment_store import AttachmentStore


def test_existing_turn_assigns_ownership_to_its_conversation(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 115)
        conn = db.connect(":memory:")
    conversation = Conversations(conn).main()
    key = "a" * 32 + ".png"
    room = conn.execute("INSERT INTO rooms(name,created) VALUES ('Files',1)").lastrowid
    thread = conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room,)).fetchone()[0]
    room_key = "b" * 32 + ".pdf"
    conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created,attachments) VALUES(?,?,'File',1,?)",
                 (room, thread, f'[{{"id":"{room_key}","name":"paper.pdf","mime":"application/pdf"}}]'))
    AgentHistory(conn).add(session_id="owner", question="Image", route="answer", prefix="", text="", status="done",
                           conversation_id=conversation, attachments=[{"id": key, "name": "image.png", "mime": "image/png"}])
    db.migrate(conn)
    assert conn.execute("PRAGMA user_version").fetchone()[0] == 116
    assert dict(conn.execute("SELECT id, scope FROM attachment_owners")) == {
        key: f"conversation:{conversation}", room_key: f"room:{room}:{thread}",
    }
    store = AttachmentStore(tmp_path, conn)
    store.root.mkdir()
    (store.root / key).write_bytes(b"image")
    (store.root / (key + ".json")).write_text('{"mime":"image/png"}', encoding="utf-8")
    path = store.owned_path(key, f"conversation:{conversation}")
    assert store.transfer_name(path) == "image.png"
