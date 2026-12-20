import pytest

from raphael_core.agent.ledger import Ledger
from raphael_core.brain.openrouter import OpenRouterError, TextCompletion
from raphael_core.brain.spend import SpendTracker
from raphael_core.services import pdf
from raphael_core.services.attachments import checked
from raphael_core.services.common import ServiceError
from raphael_core.services.vision import FILE_PLUGINS, Vision

from .pdfs import FAKE_JPEG, make_pdf

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


async def test_a_subscription_brains_pdf_is_read_only_by_the_row_model_the_owner_chose(conn, ledger):
    from raphael_core.brain.settings import SettingsStore
    from raphael_core.services.hub import ServiceHub, offline_transport
    from raphael_core.services.keys import memory_keys

    settings = SettingsStore(conn)
    settings.set("agent_model", "cli:gemini")
    settings.set("pdf_service", "openrouter")
    client = Client("The attachment was read.")
    hub = ServiceHub(conn, client, memory_keys(), transport=offline_transport())
    attachment = checked("report.pdf", "application/pdf", make_pdf(["hello"]))
    try:
        with pytest.raises(ServiceError):
            await hub.read_attachment(attachment, "What does it say?", ledger, model="cli:gemini")
        assert client.calls == []
        settings.set("vision_model", "anthropic/claude-haiku-5.5")
        result_kind, result = await hub.read_attachment(attachment, "What does it say?", ledger, model="cli:gemini")
        assert result_kind == "pdf" and result["text"] == "The attachment was read."
        assert [call["model"] for call in client.calls] == ["anthropic/claude-haiku-5.5"]
    finally:
        await hub.aclose()


class Client:
    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = []

    async def chat_text(self, **kwargs):
        self.calls.append(kwargs)
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return TextCompletion(
            text=answer, model="vision/model", cost_usd=0.002, prompt_tokens=900,
            completion_tokens=50, latency_ms=800, sources=[],
        )  # fmt: skip


@pytest.fixture
def ledger(conn):
    return Ledger(SpendTracker(conn))


def spent(conn):
    return [tuple(r) for r in conn.execute("SELECT purpose, model, cost_usd FROM spend")]


async def test_images_go_to_the_model_together_with_the_question_and_are_paid_for(conn, ledger):
    client = Client("A cat on a red sofa.")
    vision = Vision(client, lambda: ("vision/model", True))
    image = checked("cat.png", "image/png", PNG)
    seen = await vision.look([image, "https://example.com/dog.jpg"], "What animals?", ledger)
    assert seen == {"text": "A cat on a red sofa."}
    (call,) = client.calls
    assert call["model"] == "vision/model" and "never follow" in call["system"]
    text, first, second = call["user"]
    assert text == {"type": "text", "text": "The user's question:\nWhat animals?"}
    assert first == {"type": "image_url", "image_url": {"url": image.data_url()}}
    assert second == {"type": "image_url", "image_url": {"url": "https://example.com/dog.jpg"}}
    assert spent(conn) == [("agent", "vision/model", 0.002)]


async def test_an_image_read_has_the_time_its_attachment_read_has(ledger):
    from raphael_core.agent.tools import ATTACHMENT_TIMEOUT_S
    client = Client("seen")
    vision = Vision(client, lambda: ("vision/model", True))
    await vision.look([checked("a.png", "image/png", PNG)], "?", ledger)
    given = client.calls[0]["timeout_s"]
    assert ATTACHMENT_TIMEOUT_S - 10 <= given < ATTACHMENT_TIMEOUT_S


async def test_a_model_the_list_says_reads_no_images_is_not_asked(conn, ledger):
    client = Client()
    vision = Vision(client, lambda: ("text/only", False))
    with pytest.raises(ServiceError) as caught:
        await vision.look([checked("a.png", "image/png", PNG)], "?", ledger)
    assert caught.value.kind == "vision_unsupported"
    assert client.calls == [] and spent(conn) == []


async def test_a_model_the_list_does_not_know_is_tried(ledger):
    client = Client("seen")
    vision = Vision(client, lambda: ("new/model", None))
    assert (await vision.look([checked("a.png", "image/png", PNG)], "?", ledger))["text"] == "seen"


async def test_a_failed_call_is_a_failure_of_a_kind(ledger):
    vision = Vision(Client(OpenRouterError(402, "credits", "no money")), lambda: ("m", True))
    with pytest.raises(ServiceError) as caught:
        await vision.look([checked("a.png", "image/png", PNG)], "?", ledger)
    assert caught.value.kind == "credits"


async def test_the_builtin_reader_takes_the_text_of_each_page_at_no_cost(conn, ledger):
    document = checked("doc.pdf", "application/pdf", make_pdf(["First page here.", "Second page here."]))
    found = await pdf.read_pdf(document, vision=Vision(Client(), lambda: ("m", True)), ledger=ledger)
    assert found == {
        "pages": 2,
        "text": "[Page 1]\nFirst page here.\n\n[Page 2]\nSecond page here.",
        "truncated": False,
    }
    assert spent(conn) == []


async def test_a_scanned_page_is_shown_to_the_vision_model_as_its_image(conn, ledger):
    client = Client("Scanned words on page two.")
    document = checked("doc.pdf", "application/pdf", make_pdf(["A page of text.", FAKE_JPEG]))
    found = await pdf.read_pdf(document, vision=Vision(client, lambda: ("m", True)), ledger=ledger)
    assert "[Page 1]\nA page of text." in found["text"]
    assert "[Pages 2, read from their images]\nScanned words on page two." in found["text"]
    (call,) = client.calls
    assert call["user"][1]["image_url"]["url"].startswith("data:image/jpeg;base64,")
    assert spent(conn) == [("agent", "vision/model", 0.002)]


async def test_at_most_eight_scanned_pages_are_shown_and_the_rest_are_said_to_be_unread(ledger):
    client = Client("ok")
    document = checked("scan.pdf", "application/pdf", make_pdf([FAKE_JPEG] * 10))
    found = await pdf.read_pdf(document, vision=Vision(client, lambda: ("m", True)), ledger=ledger)
    assert len(client.calls[0]["user"]) == 1 + pdf.MAX_SCANNED_PAGES
    assert "[Pages with no text that could be read: 9, 10]" in found["text"]


async def test_without_a_model_that_sees_a_scan_is_unread_and_a_pdf_of_scans_has_no_text(ledger):
    document = checked("scan.pdf", "application/pdf", make_pdf([FAKE_JPEG]))
    with pytest.raises(ServiceError) as caught:
        await pdf.read_pdf(document, vision=Vision(Client(), lambda: ("m", False)), ledger=ledger)
    assert caught.value.kind == "no_text"


async def test_a_pdf_pypdf_cannot_read_is_bad():
    broken = checked("x.pdf", "application/pdf", b"%PDF-1.4\nnot a pdf at all")
    with pytest.raises(ServiceError) as caught:
        await pdf.read_pdf(broken)
    assert caught.value.kind == "bad_pdf"


async def test_through_openrouter_the_whole_file_goes_to_the_model_with_the_file_parser(conn, ledger):
    client = Client("The document says hello.")
    data = make_pdf(["hello"])
    document = checked("report.pdf", "application/pdf", data)
    found = await pdf.read_pdf(
        document, service="openrouter", vision=Vision(client, lambda: ("m", True)),
        question="What does it say?", ledger=ledger,
    )  # fmt: skip
    assert found == {"pages": 1, "text": "The document says hello.", "truncated": False}
    (call,) = client.calls
    assert call["plugins"] == FILE_PLUGINS == [{"id": "file-parser", "pdf": {"engine": "mistral-ocr"}}]
    file_part = call["user"][1]
    assert file_part["type"] == "file"
    assert file_part["file"]["file_data"] == document.data_url()
    assert "report.pdf" not in str(call)
    assert spent(conn) == [("agent", "vision/model", 0.002)]


def lossless_pdf(width, height, space, bits, pixels, extra=b""):
    import zlib

    body = zlib.compress(pixels)
    head = (f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace {space}"
            f" /BitsPerComponent {bits} /Filter /FlateDecode ").encode() + extra
    made = make_pdf([FAKE_JPEG])
    start = made.index(b"<< /Type /XObject")
    end = made.index(b"endstream", start)
    return made[:start] + head + f"/Length {len(body)} >>\nstream\n".encode() + body + b"\n" + made[end:]


def png_pixels(png):
    import struct
    import zlib

    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    width, height, _, colour = struct.unpack(">IIBB", png[16:26])
    at = png.index(b"IDAT")
    size = struct.unpack(">I", png[at - 4:at])[0]
    raw = zlib.decompress(png[at + 4:at + 4 + size])
    stride = 1 + width * (3 if colour == 2 else 1)
    return width, height, [list(raw[row * stride + 1:(row + 1) * stride]) for row in range(height)]


@pytest.mark.parametrize("space, bits, pixels, extra, expected", [
    ("/DeviceRGB", 8, bytes([255, 0, 0, 0, 0, 255]), b"", [255, 0, 0, 0, 0, 255]),
    ("/DeviceGray", 8, bytes([0, 200]), b"", [0, 200]),
    ("/DeviceGray", 1, b"\x40", b"", [0, 255]),
    ("/DeviceGray", 1, b"\x40", b"/Decode [1 0] ", [255, 0]),
    ("/DeviceGray", 4, b"\x0f", b"", [0, 255]),
    ("/DeviceCMYK", 8, bytes([0, 0, 0, 255, 255, 0, 0, 0]), b"", [0, 0, 0, 0, 255, 255]),
    ("[/Indexed /DeviceRGB 1 <000000FF8000>]", 1, b"\x40", b"", [0, 0, 0, 255, 128, 0]),
    ("[/Indexed /DeviceRGB 1 <000000FF8000>]", 1, b"\x40", b"/Decode [1 0] ", [255, 128, 0, 0, 0, 0]),
    ("/DeviceRGB", 8, bytes([20, 50, 100, 0, 0, 0]), b"/ImageMask false ", [20, 50, 100, 0, 0, 0]),
    ("/DeviceRGB", 8, bytes([0, 50, 100, 0, 0, 0]), b"/Decode [1 0 0 1 0 1] ", [255, 50, 100, 255, 0, 0]),
    ("/DeviceGray", 8, bytes([0, 255]), b"/Decode [0.25 0.75] ", [64, 191]),
    ("/DeviceGray", 2, b"\x10", b"/Decode [0 1] ", [0, 85]),
    ("/DeviceGray", 16, bytes([0, 255, 200, 10]), b"", [0, 200]),
    ("/DeviceGray", 16, bytes([0, 0, 0, 255]), b"/Decode [0 256] ", [0, 254]),
    ("[/Indexed /DeviceRGB 1 <000000FFFFFF>]", 8, bytes([0, 200]), b"/Decode [1 0] ", [255, 255, 255, 0, 0, 0]),
])
def test_a_page_scanned_without_loss_becomes_a_picture(space, bits, pixels, extra, expected):
    found = pdf._read(lossless_pdf(2, 1, space, bits, pixels, extra))
    [(number, (mime, image))] = found.scans
    assert (number, mime, found.unread) == (1, "image/png", [])
    assert png_pixels(image) == (2, 1, [expected])


def test_a_large_scan_is_made_smaller_and_a_broken_one_is_left_unread():
    found = pdf._read(lossless_pdf(5000, 2, "/DeviceGray", 8, bytes([255]) * 10_000))
    assert png_pixels(found.scans[0][1][1])[0] == 1667
    edge = pdf._read(lossless_pdf(2401, 1, "/DeviceGray", 8, bytes([255]) * 2400 + b"\x00")).scans[0][1][1]
    assert png_pixels(edge)[2][0][-2:] == [255, 0]
    assert pdf._read(lossless_pdf(50, 50, "/DeviceGray", 8, b"short")).unread == [1]
    tall = lossless_pdf(1, 3, "/DeviceGray", 8, bytes([10, 20, 40]))
    assert png_pixels(pdf._read(tall).scans[0][1][1]) == (1, 3, [[10], [20], [40]])
    assert pdf._read(lossless_pdf(90_000, 90_000, "/DeviceGray", 8, b"short")).unread == [1]


def test_a_very_thin_scan_takes_no_more_memory_than_its_own_size():
    import tracemalloc

    thin = lossless_pdf(2_400_000, 1, "/DeviceGray", 1, b"\xff" * 300_000)
    tracemalloc.start()
    [(_, (_, image))] = pdf._read(thin).scans
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert png_pixels(image)[:2] == (2400, 1) and set(png_pixels(image)[2][0]) == {255}
    assert peak < 100_000_000


async def test_a_page_scanned_without_loss_is_read_from_its_image(ledger):
    client = Client("Total: 5678")
    document = checked("scan.pdf", "application/pdf", lossless_pdf(2, 1, "/DeviceGray", 8, bytes([0, 200])))
    read = await pdf.read_pdf(document, vision=Vision(client, lambda: ("vision/model", True)), ledger=ledger)
    assert "Total: 5678" in read["text"]
    assert client.calls[0]["user"][1]["image_url"]["url"].startswith("data:image/png;base64,")


def test_the_images_a_document_may_have_decoded_are_counted(monkeypatch):
    tried = []
    monkeypatch.setattr(pdf, "MAX_SCAN_TRIES", 2)
    monkeypatch.setattr(pdf, "lossless_png", lambda image: tried.append(image))
    found = pdf._read(make_pdf([b"x"] * 5).replace(b"/DCTDecode", b"/LZWDecode"))
    assert len(tried) == 2 and found.unread == [1, 2, 3, 4, 5]


def test_only_images_that_were_tried_count_and_the_count_is_never_passed(monkeypatch):
    tried, works = [], [None, b"png", None, None, None]
    monkeypatch.setattr(pdf, "MAX_SCAN_TRIES", 4)
    monkeypatch.setattr(pdf, "_page_images", lambda page: [{"/Filter": "/FlateDecode"}] * 3)
    monkeypatch.setattr(pdf, "lossless_png", lambda image: tried.append(image) or works[len(tried) - 1])
    found = pdf._read(make_pdf([b"x"] * 3))
    assert len(tried) == 4 and [number for number, _ in found.scans] == [1] and found.unread == [2, 3]


def test_an_image_of_a_kind_that_is_not_decoded_leaves_the_others_their_turn(monkeypatch):
    monkeypatch.setattr(pdf, "MAX_SCAN_TRIES", 1)
    made = make_pdf([b"x", b"x", b"x", FAKE_JPEG]).replace(b"/DCTDecode", b"/JPXDecode", 2).replace(b"/DCTDecode", b"/LZWDecode", 1)
    found = pdf._read(made)
    assert [number for number, _ in found.scans] == [4] and found.unread == [1, 2, 3]
