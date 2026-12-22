import base64
import json
from types import SimpleNamespace

import httpx
import pytest

from raphael_core.brain.providers.clients import CompatibleProvider
from raphael_core.services.attachment_store import AttachmentStore
from raphael_core.services.generation import Generation

from .test_generation import PNG


@pytest.mark.parametrize(("kind", "model", "asked"), [
    ("openai", "gpt-image-2", None), ("openai", "gpt-image-1-mini", None), ("openai", "dall-e-3", None), ("custom", "openai/gpt-image-2", None),
    ("custom", "flux-pro", "b64_json"), ("xai", "grok-imagine-image", "b64_json")])
async def test_a_picture_is_asked_for_without_the_format_gpt_image_models_refuse(tmp_path, kind, model, asked):
    sent = []

    def service(request):
        sent.append(json.loads(request.content))
        if "gpt-image" in model and "response_format" in sent[-1]:
            return httpx.Response(400, json={"error": {"message": "Unknown parameter: 'response_format'.", "param": "response_format"}})
        return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(PNG).decode()}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(service)) as http:
        provider = CompatibleProvider(kind, "https://chosen.example/v1", lambda: "fake", http=http)
        row = {"reference": f"@chosen:{model}", "media": ["image"]}
        providers = SimpleNamespace(media_choices=lambda wanted: [row], resolve=lambda reference: ("chosen", reference.split(":", 1)[1]),
                                    client=lambda pid: provider, config=lambda pid: {"kind": kind})
        store = AttachmentStore(tmp_path)
        made = await Generation(providers, store).make("image", {"prompt": "Office poster"}, selected_model=row["reference"])
    assert store.path(made["attachment"]["id"]).read_bytes() == PNG
    assert [body.get("response_format") for body in sent] == [asked]
