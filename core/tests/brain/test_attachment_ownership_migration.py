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
    assert conn.execute("PRAGMA user_version").fetchone()[0] == db.LATEST_VERSION
    assert dict(conn.execute("SELECT id, scope FROM attachment_owners")) == {
        key: f"conversation:{conversation}", room_key: f"room:{room}:{thread}",
    }
    store = AttachmentStore(tmp_path, conn)
    store.root.mkdir()
    (store.root / key).write_bytes(b"image")
    (store.root / (key + ".json")).write_text('{"mime":"image/png"}', encoding="utf-8")
    path = store.owned_path(key, f"conversation:{conversation}")
    assert store.transfer_name(path) == "image.png"
import json



def test_legacy_file_keeps_first_owner_and_later_room_access_after_upgrade(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 115)
        conn = db.connect(":memory:")
    conversation = Conversations(conn).main()
    key = "a" * 32 + ".txt"
    metadata = {"id": key, "name": "notes.txt", "mime": "text/plain", "size": 5}
    history = AgentHistory(conn, lambda: 100)
    history.add(session_id="first", question="Private", route="answer", prefix="", text="", status="done",
                conversation_id=conversation, attachments=[metadata])
    room = conn.execute("INSERT INTO rooms(name,created) VALUES ('Files',150)").lastrowid
    thread = conn.execute("SELECT id FROM room_threads WHERE room_id=?", (room,)).fetchone()[0]
    conn.execute("INSERT INTO room_messages(room_id,thread_id,text,created,attachments) VALUES(?,?,'File',200,?)",
                 (room, thread, json.dumps([metadata])))
    db.migrate(conn)
    db.migrate(conn)
    store = AttachmentStore(tmp_path, conn)
    store.root.mkdir()
    (store.root / key).write_bytes(b"notes")
    (store.root / (key + ".json")).write_text('{"mime":"text/plain"}', encoding="utf-8")
    assert conn.execute("SELECT scope FROM attachment_owners WHERE id=?", (key,)).fetchone()[0] == f"conversation:{conversation}"
    assert store.owned_path(key, f"conversation:{conversation}").read_bytes() == b"notes"
    assert store.owned_path(key, f"room:{room}:{thread}").read_bytes() == b"notes"


def test_legacy_file_referenced_only_by_a_saved_version_is_readable_after_restore(monkeypatch, tmp_path):
    with monkeypatch.context() as old:
        old.setattr(db, "LATEST_VERSION", 115)
        conn = db.connect(":memory:")
    conversation = Conversations(conn).main()
    history = AgentHistory(conn, lambda: 100)
    key = "b" * 32 + ".txt"
    metadata = {"id": key, "name": "version.txt", "mime": "text/plain", "size": 5}
    source = history.add(session_id="original", question="Original", route="answer", prefix="", text="Done",
                         status="done", conversation_id=conversation, attachments=[metadata])
    kept = history.snapshot(history.get(source), 1)
    history.delete(source)
    edited = history.add(session_id="edit", question="Edited", route="answer", prefix="", text="Done", status="done",
                         conversation_id=conversation, place=(source, 100), versions=[kept])
    db.migrate(conn)
    store = AttachmentStore(tmp_path, conn)
    store.root.mkdir()
    (store.root / key).write_bytes(b"notes")
    (store.root / (key + ".json")).write_text('{"mime":"text/plain"}', encoding="utf-8")
    assert history.restore_previous(edited)
    assert history.get(edited).attachments == [metadata]
    assert store.owned_path(key, f"conversation:{conversation}", turn_id=edited).read_bytes() == b"notes"
