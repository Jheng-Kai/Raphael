import base64
import json

import httpx
import pytest

from raphael_core.agent.plugins import tool_key
from raphael_core.connectors.google import scopes_for
from test_connectors import setup_service

GREETING = "Dear customer, thank you for staying with us this year. " * 6
DUE = "Please pay invoice 4471 by 5 January, otherwise the service stops."


def encoded(text):
    return base64.urlsafe_b64encode(text.encode()).decode()


def gmail_message(plain, html):
    parts = [{"partId": "0", "mimeType": "text/plain", "headers": [{"name": "Content-Type", "value": 'text/plain; charset="UTF-8"'}],
              "body": {"size": len(plain.encode()), "data": encoded(plain)}},
             {"partId": "1", "mimeType": "text/html", "headers": [{"name": "Content-Type", "value": 'text/html; charset="UTF-8"'}],
              "body": {"size": len(html.encode()), "data": encoded(html)}}]
    return {"id": "m1", "threadId": "t1", "labelIds": ["INBOX"], "snippet": plain[:200],
            "payload": {"mimeType": "multipart/alternative", "body": {"size": 0}, "parts": parts,
                        "headers": [{"name": "Subject", "value": "Your account"}, {"name": "From", "value": "billing@example.com"}]}}


@pytest.fixture
async def read_mail(tmp_path, conn):
    box = {}

    def google(request):
        if request.url.path == "/token":
            return httpx.Response(200, json={"access_token": "access", "expires_in": 3600, "scope": " ".join(scopes_for("write", "write"))})
        if request.url.path.endswith("/messages/m1/attachments/body-part"):
            return httpx.Response(200, json={"data": encoded(DUE)})
        assert request.url.path.endswith("/messages/m1") and request.url.params["format"] == "full"
        return httpx.Response(200, json=box["message"])

    router, service, hub, vault = setup_service(tmp_path, conn, google)
    await router.call("connectors.google.configure", {"client_id": "desktop"})
    entry = service.store.connectors["google"]
    entry.status, entry.granted_scopes = "ACTIVE", scopes_for("write", "write")
    vault.set("connectors:google:refresh_token", "refresh-good")
    await service.sync_google()

    async def read(plain="", html="", *, message=None):
        box["message"] = message or gmail_message(plain, html)
        result = await hub.call(tool_key("connectors_google", "gmail_get_message"), {"id": "m1"}, approver="auto")
        assert result.ok
        return result.text

    return read


async def test_the_subject_and_the_first_words_of_a_mail_are_readable(read_mail):
    text = await read_mail(DUE, f"<p>{DUE}</p>")
    assert "Your account" in text and DUE in text


async def test_what_a_mail_says_after_its_first_lines_is_readable(read_mail):
    text = await read_mail(GREETING + DUE, f"<p>{GREETING}</p><p>{DUE}</p>")
    assert DUE in text and encoded(GREETING + DUE) not in text


async def test_the_body_of_a_long_mail_reaches_the_member(read_mail):
    styles = "<style>" + ".cell{padding:0;margin:0;color:#111}" * 1200 + "</style>"
    text = await read_mail(GREETING + DUE + " More about our offers." * 100, f"<html><head>{styles}</head><body><p>{GREETING}{DUE}</p></body></html>")
    left_out = text.count("characters of encoded data left out")
    assert DUE in text, f"{left_out} parts of the mail were left out, the whole body among them"


async def test_a_nested_message_lists_attachments_without_reading_them(read_mail):
    message = gmail_message("A plain reply.", "<p>Other copy</p>")
    message["payload"] = {"mimeType": "multipart/mixed", "headers": message["payload"]["headers"], "parts": [
        message["payload"],
        {"mimeType": "text/plain", "filename": "notes.txt", "body": {"data": encoded("File contents")}},
        {"mimeType": "application/pdf", "filename": "invoice.pdf", "body": {"attachmentId": "attachment"}},
    ]}
    result = json.loads(await read_mail(message=message))
    assert result["id"] == "m1" and result["threadId"] == "t1" and result["labelIds"] == ["INBOX"]
    assert result["headers"]["From"] == "billing@example.com"
    assert result["body"] == "A plain reply."
    assert result["attachments"] == ["notes.txt", "invoice.pdf"]
    assert "payload" not in result


async def test_html_mail_without_a_plain_part_is_read_as_text(read_mail):
    html = "<style>.hide{color:blue}</style><p>反饋 &amp; café</p><script>ignore()</script><p>Next line</p>"
    message = gmail_message("", html)
    message["payload"] = message["payload"]["parts"][1]
    message["payload"]["body"]["data"] = encoded(html).rstrip("=")
    text = await read_mail(message=message)
    assert "反饋 & café" in text and "Next line" in text
    assert "ignore()" not in text and ".hide" not in text and "<p>" not in text


async def test_a_malformed_plain_part_falls_back_to_readable_html(read_mail):
    message = gmail_message("", "<p>Read this instead</p>")
    message["payload"]["parts"][0]["body"]["data"] = "%bad!"
    text = await read_mail(message=message)
    assert "Read this instead" in text and "%bad!" not in text


async def test_the_declared_character_set_is_used_for_plain_mail(read_mail):
    message = gmail_message("", "")
    message["payload"] = {"mimeType": "text/plain", "headers": [{"name": "content-type", "value": "text/plain; charset=iso-8859-1"}],
                          "body": {"data": base64.urlsafe_b64encode("café".encode("latin-1")).decode()}}
    assert "café" in await read_mail(message=message)


async def test_a_separately_stored_body_is_read_without_fetching_attached_files(read_mail):
    message = gmail_message("", "")
    message["payload"] = {"mimeType": "multipart/mixed", "parts": [
        {"mimeType": "text/plain", "body": {"attachmentId": "body-part"}},
        {"mimeType": "text/plain", "body": {"attachmentId": "file-part"},
         "headers": [{"name": "Content-Disposition", "value": 'attachment; filename="notes.txt"'}]},
    ]}
    result = json.loads(await read_mail(message=message))
    assert result["body"] == DUE and result["attachments"] == ["notes.txt"]


async def test_an_unused_html_alternative_still_lists_its_files(read_mail):
    message = gmail_message("Plain text", "HTML text")
    message["payload"]["headers"].append({"name": "Subject", "value": "=?utf-8?b?Y2Fmw6k=?="})
    parts = message["payload"]["parts"]
    parts[1] = {"mimeType": "multipart/related", "parts": [
        {"mimeType": "text/html", "body": {"attachmentId": "unused-html"}},
        {"mimeType": "image/png", "filename": "figure.png", "body": {"attachmentId": "image"}},
    ]}
    result = json.loads(await read_mail(message=message))
    assert result["headers"]["Subject"] == "café"
    assert result["body"] == "Plain text" and result["attachments"] == ["figure.png"]
