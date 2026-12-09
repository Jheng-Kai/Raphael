import base64
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from brain.test_chatgpt import message, sse
from brain.wire_kit import plan_provider
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.tools import Tools
from raphael_core.brain.catalog import CatalogEntry, FILE_INPUT, IMAGE_INPUT, LLM, ModelPrice
from raphael_core.brain.openrouter import OpenRouterError, TextCompletion
from raphael_core.brain.providers.bedrock import BedrockProvider
from raphael_core.brain.providers.clients import AnthropicProvider
from raphael_core.brain.providers.registry import ProviderRouter
from raphael_core.brain.settings import SettingsStore
from raphael_core.brain.spend import SpendTracker
from raphael_core.services.attachments import checked
from raphael_core.services.common import ServiceError
from raphael_core.services.hub import ServiceHub
from raphael_core.services.keys import memory_keys

from .pdfs import FAKE_JPEG, make_pdf

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


@pytest.fixture
def ledger(conn):
    return Ledger(SpendTracker(conn))


@pytest.mark.parametrize("kind,raw", [
    ("anthropic", {"id": "claude-sonnet-4-6"}),
    ("bedrock", {"id": "anthropic.claude-sonnet-4-6", "vision": True}),
    ("chatgpt", {"id": "gpt-6-sol", "vision": True}),
    ("openai_compatible", {"id": "model", "architecture": {"input_modalities": ["text", "file"]}}),
])
def test_pdf_capability_reaches_the_member_catalog(kind, raw):
    from raphael_core.brain.providers.clients import model_info
    from raphael_core.brain.providers.registry import ProviderRegistry

    row = model_info(raw, kind=kind)
    registry = SimpleNamespace(ids=lambda: [kind], config=lambda _: {"enabled": True, "kind": kind, "name": kind},
                               _models={kind: [row]}, _chatgpt_rows=lambda: [row])
    (entry,) = ProviderRegistry.catalog_entries(registry)
    assert FILE_INPUT in entry.capabilities


@pytest.mark.parametrize("sees,reader", [(frozenset({IMAGE_INPUT}), "member/vision"), (frozenset(), "helper/vision")],
                         ids=["member-sees", "member-blind"])
async def test_scanned_pdf_pages_are_read_by_the_member_when_it_sees_and_by_the_row_otherwise(conn, ledger, sees, reader):
    SettingsStore(conn).set("vision_model", "helper/vision")
    model = "member/vision"
    entry = CatalogEntry(model, LLM, "Member", "openrouter", ModelPrice(), False, None, None, sees)
    chat_text = AsyncMock(return_value=TextCompletion("Text from the scan.", reader, 0, 2, 2, 1, []))
    hub = ServiceHub(conn, SimpleNamespace(chat_text=chat_text), memory_keys(), models=lambda: [entry])
    document = checked("scan.pdf", "application/pdf", make_pdf([FAKE_JPEG]))
    kind, result = await hub.read_attachment(document, "Read it", ledger, model=model)
    assert kind == "pdf" and "Text from the scan." in result["text"]
    assert [call.kwargs["model"] for call in chat_text.await_args_list] == [reader]
    assert [part["type"] for part in chat_text.await_args.kwargs["user"]] == ["text", "image_url"]


async def test_a_failed_member_read_of_a_picture_never_moves_to_the_image_row(conn, ledger):
    SettingsStore(conn).set("vision_model", "helper/vision")
    model = "member/vision"
    entry = CatalogEntry(model, LLM, "Member", "openrouter", ModelPrice(), False, None, None, frozenset({IMAGE_INPUT}))
    chat_text = AsyncMock(side_effect=OpenRouterError(500, "server", "Fixture"))
    hub = ServiceHub(conn, SimpleNamespace(chat_text=chat_text), memory_keys(), models=lambda: [entry])
    with pytest.raises(ServiceError):
        await hub.look([checked("image.png", "image/png", PNG)], "Read it", ledger, model=model)
    assert [call.kwargs["model"] for call in chat_text.await_args_list] == [model]


async def test_a_cli_brain_gets_the_picture_and_scanned_pages_themselves_with_no_model_call(conn, ledger):
    chat_text = AsyncMock()
    hub = ServiceHub(conn, SimpleNamespace(chat_text=chat_text), memory_keys(), models=lambda: [])
    tools = Tools(object(), services=hub)
    image = checked("image.png", "image/png", PNG)
    seen = await tools.read_attachment(image, "Read it", ledger, model="cli:gemini")
    assert seen.ok and seen.blocks == [{"type": "image", "data": base64.b64encode(PNG).decode("ascii"), "mimeType": "image/png"}]
    scan = checked("scan.pdf", "application/pdf", make_pdf(["Text from page one.", FAKE_JPEG]))
    read = await tools.read_attachment(scan, "Read it", ledger, model="cli:cursor")
    assert read.ok and "Text from page one." in read.data["text"] and "pictures" not in read.data
    assert [block["type"] for block in read.blocks] == ["text", "image"] and read.blocks[0]["text"] == "Page 2:"
    assert not chat_text.await_count


async def test_pdf_retry_failure_keeps_locally_readable_pages(conn, ledger):
    model = "member/reader"
    entry = CatalogEntry(model, LLM, "Member", "openrouter", ModelPrice(), False, None, None, frozenset({FILE_INPUT}))
    chat_text = AsyncMock(side_effect=OpenRouterError(500, "server", "Fixture"))
    hub = ServiceHub(conn, SimpleNamespace(chat_text=chat_text), memory_keys(), models=lambda: [entry])
    document = checked("mixed.pdf", "application/pdf", make_pdf(["Text from page one.", FAKE_JPEG]))
    kind, result = await hub.read_attachment(document, "Read it", ledger, model=model)
    assert kind == "pdf"
    assert "Text from page one." in result["text"] and "Pages with no text that could be read: 2" in result["text"]
    assert [call.kwargs["model"] for call in chat_text.await_args_list] == [model]


@pytest.mark.parametrize("provider", ["anthropic", "chatgpt", "bedrock"])
@pytest.mark.parametrize("page", ["Extractable text from a page.", FAKE_JPEG], ids=["text", "scan"])
async def test_pdf_fallback_sends_a_document_to_the_members_provider(conn, ledger, provider, page):
    settings = SettingsStore(conn)
    settings.set("pdf_service", "openrouter" if isinstance(page, str) else "builtin")
    settings.set("vision_model", "@helper:vision")
    attachment = checked("Report.pdf", "application/pdf", make_pdf([page]))
    model = f"@{provider}:chosen"
    entry = CatalogEntry(model, LLM, "Chosen", provider, ModelPrice(), False, None, None, frozenset({FILE_INPUT}))
    calls = []
    helper = AsyncMock(side_effect=OpenRouterError(500, "server", "Fixture"))

    def request(req):
        calls.append((req.url.path, json.loads(req.content)))
        if provider == "anthropic":
            return httpx.Response(200, json={"stop_reason": "end_turn", "content": [{"type": "text", "text": "Read PDF."}]})
        if provider == "bedrock":
            return httpx.Response(200, json={"stopReason": "end_turn", "output": {"message": {"content": [{"text": "Read PDF."}]}}})
        return sse([message("Read PDF.")])

    async with httpx.AsyncClient(transport=httpx.MockTransport(request)) as http:
        if provider == "anthropic":
            chosen = AnthropicProvider(provider, "https://api.anthropic.com", lambda: "test", http=http)
        elif provider == "bedrock":
            chosen = BedrockProvider(provider, "https://bedrock-runtime.us-east-1.amazonaws.com",
                                     lambda: '{"key_id":"test","secret":"test"}', http=http, region="us-east-1")
        else:
            chosen = plan_provider(http)

        def resolve(reference):
            pid, _, name = reference.removeprefix("@").partition(":")
            return pid, name

        registry = SimpleNamespace(settings=settings, resolve=resolve, available=lambda _: True,
                                   record_result=lambda *args: None,
                                   client=lambda pid: {"helper": SimpleNamespace(chat_text=helper), provider: chosen}[pid])
        hub = ServiceHub(conn, ProviderRouter(registry, object()), memory_keys(), models=lambda: [entry])
        result = await Tools(object(), services=hub).read_attachment(attachment, "Read it", ledger, model=model)

    assert result.ok and result.data["text"] == "Read PDF."
    assert helper.await_count == 1
    (path, body), = calls
    data = base64.b64encode(attachment.data).decode("ascii")
    if provider == "anthropic":
        assert body["model"] == "chosen"
        assert body["messages"][0]["content"][1] == {
            "type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": data},
        }
    elif provider == "bedrock":
        assert path == "/model/chosen/converse"
        assert body["messages"][0]["content"][1] == {
            "document": {"format": "pdf", "name": "document", "source": {"bytes": data}},
        }
    else:
        assert body["model"] == "chosen"
        assert body["input"][0]["content"][1] == {
            "type": "input_file", "filename": "document.pdf", "file_data": attachment.data_url(),
        }


@pytest.mark.parametrize("kind", ["not_configured", "auth", "credits", "timeout", "network", "rate_limit",
                                  "http_error", "vision_unsupported"])
async def test_a_failed_image_read_ends_with_one_plain_sentence_instruction(conn, ledger, kind):
    model = "member/vision"
    entry = CatalogEntry(model, LLM, "Member", "openrouter", ModelPrice(), False, None, None, frozenset({IMAGE_INPUT}))
    hub = ServiceHub(conn, object(), memory_keys(), models=lambda: [entry])
    helper = AsyncMock(side_effect=[ServiceError(kind)])
    hub.vision.look = helper
    image = checked("image.png", "image/png", PNG)
    result = await Tools(object(), services=hub).look([image], "Read it", ledger, model=model)
    assert not result.ok and result.error == kind
    assert helper.await_count == 1 and helper.await_args.kwargs == {"model": model}
    assert "one plain sentence" in result.instruction
    assert not result.data


@pytest.mark.parametrize("service_output,expected", [
    (ServiceError("credits"), "The dictation transcript."),
    ("", "The dictation transcript."),
    ("The helper transcript.", "The helper transcript."),
])
async def test_speech_service_falls_back_to_dictation_once(conn, monkeypatch, service_output, expected):
    from raphael_core.services import speech_backends

    SettingsStore(conn).set("stt_service", "groq")
    chosen = AsyncMock(side_effect=service_output if isinstance(service_output, Exception) else None,
                       return_value=service_output)
    dictation = AsyncMock(return_value="The dictation transcript.")
    monkeypatch.setattr(speech_backends, "transcribe", chosen)
    hub = ServiceHub(conn, object(), memory_keys(), transcribe=dictation,
                     transport=httpx.MockTransport(lambda request: httpx.Response(500)))
    try:
        assert await hub.transcribe(b"audio", "en") == expected
        assert chosen.await_count == 1
        if expected == "The dictation transcript.":
            dictation.assert_awaited_once_with(b"audio", "en")
        else:
            dictation.assert_not_called()
    finally:
        await hub.aclose()


async def test_audio_that_cannot_be_transcribed_has_a_plain_limitation(monkeypatch):
    from raphael_core.services import file_reader
    from raphael_core.ui_languages import LANGUAGES

    def no_ffmpeg(*args):
        raise FileNotFoundError

    audio = checked("recording.m4a", "audio/mp4", b"\x00\x00\x00\x14ftypM4A " + b"\x00" * 12)
    unavailable = AsyncMock(side_effect=ServiceError("auth"))
    for language in LANGUAGES:
        _, no_engine = await file_reader.read_file(audio, language=language)
        with monkeypatch.context() as patch:
            patch.setattr(file_reader, "convert_media", lambda *args: (b"audio", 2, False))
            _, failed = await file_reader.read_file(audio, unavailable, language=language)
        with monkeypatch.context() as patch:
            patch.setattr(file_reader, "convert_media", no_ffmpeg)
            _, no_decoder = await file_reader.read_file(audio, unavailable, language=language)
        assert no_engine["limitation"] == failed["limitation"] == no_decoder["limitation"]
        assert ("I couldn't transcribe this attachment." == failed["limitation"]) == (language == "en")
        assert "administrator" not in failed["limitation"] and "Settings" not in failed["limitation"]


async def test_failed_attachment_transcription_asks_for_one_sentence(conn, ledger, monkeypatch):
    from raphael_core.services import file_reader, speech_backends

    SettingsStore(conn).set("stt_service", "groq")
    chosen = AsyncMock(side_effect=ServiceError("timeout"))
    dictation = AsyncMock(side_effect=ServiceError("not_configured"))
    monkeypatch.setattr(file_reader, "convert_media", lambda *args: (b"audio", 2, False))
    monkeypatch.setattr(speech_backends, "transcribe", chosen)
    hub = ServiceHub(conn, object(), memory_keys(), transcribe=dictation,
                     transport=httpx.MockTransport(lambda request: httpx.Response(500)))
    audio = checked("recording.m4a", "audio/mp4", b"\x00\x00\x00\x14ftypM4A " + b"\x00" * 12)
    try:
        result = await Tools(object(), services=hub).read_attachment(audio, "Transcribe it", ledger)
    finally:
        await hub.aclose()
    assert not result.ok and "missing" not in result.data
    assert "one plain sentence" in result.instruction and "I couldn't transcribe this attachment." in result.instruction
    assert chosen.await_count == 1
    dictation.assert_awaited_once_with(b"audio", "auto")
