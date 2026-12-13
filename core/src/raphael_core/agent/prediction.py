import asyncio
import json
import time

from ..background.run import estimate_cost

JOB = "next_message_prediction"
TIMEOUT_S = 15
INSTRUCTION = (
    "Predict the owner's likely next message in their language and voice. Reply with your usual JSON object, "
    "its \"text\" only that message, one line of at most 80 characters, or empty if unclear, and every other "
    "field empty. No greeting, thanks, question to the owner, or evaluation of the reply."
)


def _words(text):
    if not isinstance(text, str) or not text.lstrip().startswith("{"):
        return text
    try:
        answer = json.loads(text)
    except ValueError:
        return ""
    said = answer.get("messages") if isinstance(answer, dict) else None
    words = answer.get("text") if isinstance(answer, dict) else None
    return words or (said[0] if isinstance(said, list) and len(said) == 1 else "")


def suggestion(text):
    text = _words(text)
    if not isinstance(text, str) or len(text) > 80 or len(text.splitlines()) != 1:
        return ""
    return text.strip()


async def from_cache(host, model, messages, tools, options):
    messages = [*messages, {"role": "user", "content": INSTRUCTION}]
    estimate = estimate_cost(model, len(str(messages)))
    request = host.ledger.request(model, estimate, job=JOB, window=host.context_window)
    request.sent()
    began = time.perf_counter()
    try:
        async with asyncio.timeout(TIMEOUT_S):
            answer = await host.client.chat_tools(model=model, messages=messages, tools=tools, fallbacks=[],
                                                  max_tokens=80, timeout_s=TIMEOUT_S, **options)
    except TimeoutError:
        request.cut()
        return ""
    except asyncio.CancelledError:
        request.cut()
        raise
    except Exception as error:
        if getattr(error, "partial", ""):
            request.cut()
        else:
            request.refused()
        return ""
    host.record_answer(request, answer, began, estimate, messages, tools)
    return "" if answer.calls else suggestion(answer.content)
