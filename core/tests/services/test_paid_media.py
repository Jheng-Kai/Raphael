import httpx
import pytest

from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.fetch import PageFetcher
from raphael_core.services.generation import Generation
from raphael_core.services.keys import memory_keys
from raphael_core.services.speech_output import SpeechOutput

from .test_generation import registry

MOVIE = b"\x00\x00\x00\x18ftypisom" + bytes(20)
FAL = "https://queue.fal.run/fal-ai/wan/requests/job"


class VideoProvider:
    def __init__(self, *checks):
        self.checks = list(checks)
        self.bought = 0

    def _check(self):
        answer = self.checks.pop(0) if self.checks else "done"
        if answer == "blip":
            raise httpx.ConnectError("the network changed")
        return answer

    def openai(self, request):
        if request.method == "POST":
            self.bought += 1
            return httpx.Response(200, json={"id": "job", "status": "queued"})
        if request.url.path.endswith("/content"):
            return httpx.Response(200, content=MOVIE)
        answer = self._check()
        if type(answer) is int:
            return httpx.Response(answer, json={"error": {"message": "try again"}})
        return httpx.Response(200, json={"id": "job", "status": "completed" if answer == "done" else "in_progress"})

    def fal(self, request):
        if request.method == "POST":
            self.bought += 1
            return httpx.Response(200, json={"request_id": "job", "status_url": FAL + "/status", "response_url": FAL})
        if request.url.path.endswith("/status"):
            answer = self._check()
            if type(answer) is int:
                return httpx.Response(answer, json={"error": {"message": "try again"}})
            return httpx.Response(200, json={"status": "COMPLETED" if answer == "done" else "IN_PROGRESS"})
        return httpx.Response(200, json={"video": {"url": "https://media.example/movie.mp4"}})


async def make_video(tmp_path, provider, service):
    async def public(host, port):
        return ["93.184.216.34"]

    download = httpx.MockTransport(lambda request: httpx.Response(200, content=MOVIE, headers={"content-type": "video/mp4"}))
    fetcher = PageFetcher(media=True, media_types=("video/mp4",), transport=download, resolver=public)
    keys = memory_keys()
    keys.set("fal", "fal-key")
    reference = "@service:fal/fal-ai/wan" if service == "fal" else "@chosen:movie"
    providers, http = registry([{"reference": "@chosen:movie", "media": ["video"]}], provider.openai)
    store = AttachmentStore(tmp_path)
    generation = Generation(providers, store, keys=keys, transport=httpx.MockTransport(provider.fal), fetcher=fetcher)
    generation.poll_seconds = 0
    try:
        made = await generation.make("video", {"prompt": "Pan across the office"}, selected_model=reference)
        return store.path(made["attachment"]["id"]).read_bytes()
    finally:
        await generation.aclose()
        await http.aclose()


@pytest.mark.parametrize("service", ["openai", "fal"])
async def test_a_video_whose_checks_all_answer_is_delivered(tmp_path, service):
    provider = VideoProvider("working", "working", "done")
    assert await make_video(tmp_path, provider, service) == MOVIE
    assert provider.bought == 1


@pytest.mark.parametrize("service", ["openai", "fal"])
@pytest.mark.parametrize("failure", ["blip", 502, 429])
async def test_a_paid_video_is_delivered_although_one_status_check_failed(tmp_path, service, failure):
    provider = VideoProvider("working", failure, "done")
    assert await make_video(tmp_path, provider, service) == MOVIE
    assert provider.bought == 1


def speech(tmp_path, answers):
    bought = []

    async def synthesize(http, text, model, voice, key):
        bought.append(text[:1])
        answer = answers.pop(0) if answers else "ok"
        if answer != "ok":
            raise httpx.ConnectError(answer)
        return b"ID3synthetic"

    settings = {"speech_provider": "openai", "speech_openai_voice": "", "speech_openai_model": ""}
    service = SpeechOutput(AttachmentStore(tmp_path), settings, lambda: "en", key=lambda _: "key", http=lambda: None)
    service.backends["openai"] = synthesize
    return service, bought


LONG = "a" * 2000 + "b" * 2000 + "c" * 2000


async def test_a_long_text_read_aloud_buys_each_part_once(tmp_path):
    service, bought = speech(tmp_path, [])
    assert "id" in await service.say({"text": LONG})
    assert "id" in await service.say({"text": LONG})
    assert bought == ["a", "b", "c"]


async def test_reading_a_long_text_again_after_its_last_part_failed_buys_only_that_part(tmp_path):
    service, bought = speech(tmp_path, ["ok", "ok", "the network changed"])
    if "id" not in await service.say({"text": LONG}):
        assert "id" in await service.say({"text": LONG})
    assert bought.count("a") == bought.count("b") == 1, f"the parts were bought as {bought}"


@pytest.mark.parametrize("service", ["openai", "xai", "fal", "krea", "openrouter", "deepinfra"])
async def test_paid_media_retries_each_read_without_resubmitting(tmp_path, service):
    from collections import Counter
    from types import SimpleNamespace

    from raphael_core.services.backends import credential_service
    from .test_generation import PNG

    seen = Counter()
    kind = "image" if service == "krea" else "video"
    url = "https://media.example/movie"

    def reply(request):
        path = request.url.path
        seen[request.method, path] += 1
        if request.method == "POST":
            return httpx.Response(200, json={"id": "job", "job_id": "job", "request_id": "job", "status": "queued",
                                             "status_url": FAL + "/status", "response_url": FAL})
        assert request.method == "GET" and "job" in path
        if seen["GET", path] == 1:
            return httpx.Response(503)
        if path.endswith("/content"):
            return httpx.Response(200, content=MOVIE)
        status = {"fal": "COMPLETED", "xai": "done"}.get(service, "completed")
        return httpx.Response(200, json={"status": status, "result": {"urls": [url]}, "video": {"url": url}})

    class Assets:
        async def fetch(self, address):
            from raphael_core.services.common import ServiceError
            assert address == url
            seen["GET", address] += 1
            if seen["GET", address] == 1:
                raise ServiceError("network")
            return SimpleNamespace(body=PNG if kind == "image" else MOVIE,
                                   content_type="image/png" if kind == "image" else "video/mp4")

    reference = "@chosen:movie" if service in ("openai", "xai") else f"@service:{service}/krea-3"
    providers, http = registry([{"reference": "@chosen:movie", "media": ["video"]}], reply)
    providers.client("chosen").kind = service
    keys = memory_keys()
    keys.set(credential_service(service), "key")
    generation = Generation(providers, AttachmentStore(tmp_path), keys=keys, transport=httpx.MockTransport(reply), fetcher=Assets())
    generation.poll_seconds = 0
    try:
        result = await generation.make(kind, {"prompt": "A river"}, selected_model=reference)
        assert generation.store.path(result["attachment"]["id"]).read_bytes() == (PNG if kind == "image" else MOVIE)
        assert sum(n for (method, _), n in seen.items() if method == "POST") == 1
        assert all(n == 2 for (method, _), n in seen.items() if method == "GET")
    finally:
        await generation.aclose()
        await http.aclose()


@pytest.mark.parametrize("failure", ["submit", "auth", "unavailable"])
async def test_purchase_is_never_repeated_and_read_retries_end(tmp_path, failure):
    from raphael_core.services.common import ServiceError

    calls = []

    def respond(request):
        calls.append(request.method)
        if failure == "submit":
            raise httpx.ReadTimeout("unknown outcome")
        if request.method == "POST":
            return httpx.Response(200, json={"id": "job", "status": "queued"})
        return httpx.Response(401 if failure == "auth" else 503)

    providers, http = registry([{"reference": "@chosen:movie", "media": ["video"]}], respond)
    generation = Generation(providers, AttachmentStore(tmp_path))
    generation.poll_seconds = 0
    try:
        with pytest.raises(ServiceError, match={"submit": "timeout", "auth": "auth", "unavailable": "http_error"}[failure]):
            await generation.make("video", {"prompt": "A river"}, selected_model="@chosen:movie")
        assert calls == ["POST"] + ["GET"] * {"submit": 0, "auth": 1, "unavailable": 5}[failure]
    finally:
        await http.aclose()


async def test_completed_parts_survive_restart_in_their_own_conversation(tmp_path):
    from raphael_core.services.attachment_store import attachment_access

    service, bought = speech(tmp_path, ["ok", "ok", "lost"])
    with attachment_access("conversation:1"):
        assert await service.say({"text": LONG}) == {"error": "network"}
    assert bought == ["a", "b", "c"]
    restarted, bought = speech(tmp_path, [])
    with attachment_access("conversation:2"):
        assert "id" in await restarted.say({"text": LONG})
    assert bought == ["a", "b", "c"]
    with attachment_access("conversation:1"):
        result = await restarted.say({"text": LONG})
        assert restarted.attachments.path(result["id"]).read_bytes() == b"ID3synthetic" * 3
    assert bought == ["a", "b", "c", "c"]
    assert not list(restarted.cache.glob("*.audio"))


async def test_reading_cleans_up_only_old_speech_parts_even_if_one_cannot_be_deleted(tmp_path, monkeypatch):
    import os
    import time
    from pathlib import Path

    service, _ = speech(tmp_path, ["ok", "ok", "lost"])
    assert await service.say({"text": LONG}) == {"error": "network"}
    old, recent = sorted(service.cache.glob("*.audio"))
    locked = service.cache / ("f" * 64 + ".11.audio")
    unrelated = service.cache / "recording.0.audio"
    index = service.cache / ("a" * 64)
    for path in (locked, unrelated, index):
        path.write_bytes(b"saved")
    before = time.time() - 4 * 86400
    for path in (old, locked, unrelated, index):
        os.utime(path, (before, before))

    unlink = Path.unlink
    refused = []

    def remove(path, *args, **kwargs):
        if path == locked:
            refused.append(path)
            raise PermissionError
        return unlink(path, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", remove)
    assert "id" in await service.say({"text": "A different reading."})
    assert not old.exists() and recent.read_bytes() == b"ID3synthetic"
    assert refused == [locked]
    assert all(path.read_bytes() == b"saved" for path in (locked, unrelated, index))
