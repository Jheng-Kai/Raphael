import asyncio
import json

import httpx

from raphael_core.brain.providers.chatgpt import ChatGPTProvider


def event_stream(parts, status=200):
    async def body():
        for part in parts:
            if isinstance(part, (int, float)):
                await asyncio.sleep(part)
            else:
                yield part

    return httpx.Response(status, headers={"content-type": "text/event-stream"}, content=body())


class PlanAuth:
    model_rows = []

    def __init__(self, http):
        self._http = http

    async def access_token(self):
        return "plan-token"

    def session(self):
        return 1

    def check_session(self, login):
        return None

    def http(self):
        return self._http

    async def aclose(self):
        return None


def plan_provider(http):
    return ChatGPTProvider(PlanAuth(http))


def chunk(delta=None, finish=None, **rest):
    return {"id": "gen-1", "model": "openai/gpt-6-luna", "choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}], **rest}


def data_line(packet):
    return ("data: " + json.dumps(packet) + "\n\n").encode()
