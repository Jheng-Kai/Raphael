import pytest

from services.pdfs import make_pdf
from services.test_attachments import wire
from raphael_core.services.attachment_store import AttachmentStore, attachment_access, room_scope
from .conftest import report, until
from .test_room_meeting import meeting


async def check_room_prompt(meeting, tmp_path, attached, saved):
    rig, _, rooms, room, _ = meeting
    store = AttachmentStore(tmp_path / "files", rig.conn)
    rooms._attachment_store = store
    rig.service.use_attachment_store(store)
    if saved:
        with attachment_access(room_scope(room["id"], rooms._thread(room)), store=store):
            store.save_tool_result("earlier", "Prior board result")
    files = [wire("agenda.pdf", "application/pdf", make_pdf(["Planning meeting"]))] if attached else []
    rig.client.replies = [report("Recorded.")]
    await rig.rpc.call("rooms.send", {"room_id": room["id"], "text": "@Alice review the agenda",
                                      "request_id": "agenda", "attachments": files})
    await until(lambda: rooms._exchanges.latest(room["id"])["state"] == "done")
    request = rig.client.chat_calls[0]
    tools = {item["function"]["name"]: item["function"] for item in request["tools"]}
    assert ("read_attachment" in tools) == saved
    if saved:
        assert "index" not in tools["read_attachment"]["parameters"]["properties"]
    prompt = str(request["messages"])
    assert ("agenda.pdf" in prompt) == attached
    assert "read_attachment and its number" not in prompt
    assert "Use attachment_to_computer" not in prompt
    assert ("handoff" in tools and "handoff with files" in prompt) == attached


@pytest.mark.parametrize("saved", [False, True])
async def test_room_pdf_guidance_uses_only_tools_that_accept_the_file(meeting, tmp_path, saved):
    await check_room_prompt(meeting, tmp_path, True, saved)


async def test_room_without_files_has_no_file_instructions(meeting, tmp_path):
    await check_room_prompt(meeting, tmp_path, False, False)


async def test_room_lists_long_text_without_suggesting_an_unavailable_reader(meeting, tmp_path):
    rig, _, rooms, room, _ = meeting
    store = AttachmentStore(tmp_path / "files", rig.conn)
    rooms._attachment_store = store
    rig.service.use_attachment_store(store)
    files = [wire("minutes.txt", "text/plain", b"First line of minutes.\n" * 2000),
             wire("notes.txt", "text/plain", b"Keep the meeting short.")]
    rig.client.replies = [report("Recorded.")]
    await rig.rpc.call("rooms.send", {"room_id": room["id"], "text": "@Alice check the notes",
                                      "request_id": "minutes", "attachments": files})
    await until(lambda: rooms._exchanges.latest(room["id"])["state"] == "done")
    prompt = rig.client.chat_calls[0]["messages"][1]["content"]
    assert "minutes.txt" in prompt and '"pasted": false' in prompt and "First line of minutes." not in prompt
    assert "Keep the meeting short." in prompt
    assert "read_attachment" not in prompt and "attachment_to_computer" not in prompt
