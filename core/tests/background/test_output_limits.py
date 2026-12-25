import json

import httpx

from raphael_core.brain.providers.clients import CompatibleProvider

from brain.test_providers import reply
from .test_run import rig


async def test_the_task_keeps_the_providers_limit_on_retries_and_following_requests(rig):
    limits = []

    def endpoint(request):
        limits.append(json.loads(request.content)["max_completion_tokens"])
        if limits[-1] > 4096:
            return httpx.Response(400, json={"error": {"message": "max_completion_tokens is limited to 4096"}})
        return reply("Ready.")

    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as http:
        rig.run._client = CompatibleProvider("openai", "https://example.com", lambda: "fixture", http=http)
        rig.run.model = "gpt-5.1"
        assert (await rig.chat())["content"] == "Ready."
        assert (await rig.chat(room=2))["content"] == "Ready."
    assert len(limits) == 3 and limits[0] > 4096 and max(limits[1:]) <= 4096
