import json

import httpx
import pytest

from raphael_core.messaging.channels.slack import SlackChannel

from .test_switchboard import make


async def asked_for(wire):
    def slack(request):
        if request.url.path.endswith("conversations.list"):
            return httpx.Response(200, json={"ok": True, "channels": [{"id": "D1"}]})
        assert json.loads(request.content)["channel"] == "D1"
        return httpx.Response(200, json={"ok": True, "messages": [{"type": "message", "user": "U1", "text": wire, "ts": "100.001"}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(slack)) as http:
        channel = SlackChannel("fake-slack-token", http)
        channel.started = "100.000"
        channel.send_piece = lambda chat, piece: done()
        board = make(channel)

        async def ask(session, text, language, source, **options):
            board.asked.append(text)
            return "answer"

        board._ask = ask
        await channel.poll(board._deliver)
        while board._tasks:
            await next(iter(board._tasks))
    [text] = board.asked
    return text


async def done():
    return None


async def test_plain_words_reach_the_member_as_typed():
    assert await asked_for("Read my notes, please.") == "Read my notes, please."


@pytest.mark.parametrize("typed, wire", [
    ("Save this: if (a < b && c > d)", "Save this: if (a &lt; b &amp;&amp; c &gt; d)"),
    ("Read https://shop.example/list?page=2&sort=price", "Read <https://shop.example/list?page=2&amp;sort=price>"),
])
async def test_what_the_owner_types_in_slack_reaches_the_member_as_typed(typed, wire):
    assert await asked_for(wire) == typed


async def test_slack_links_keep_the_label_and_destination_and_decode_once():
    assert await asked_for("<https://shop.example/?a=1&amp;b=2|Tea &amp; coffee>") == "[Tea & coffee](https://shop.example/?a=1&b=2)"
    assert await asked_for("&lt;https://shop.example&gt; &amp;lt; &quot; <@U2>") == "<https://shop.example> &lt; &quot; <@U2>"


def test_file_captions_use_the_same_slack_text_as_messages():
    from raphael_core.messaging.channels.slack import incoming
    event = incoming({"type": "message", "channel_type": "im", "user": "U1", "channel": "D1",
                      "text": "<https://shop.example> &amp; notes", "files": [{"name": "notes.txt"}]})
    assert event.caption == "https://shop.example & notes" and event.text is None


async def test_slack_escapes_replies_without_splitting_an_entity_or_activating_a_mention():
    sent = []

    def respond(request):
        sent.append(json.loads(request.content)["text"])
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        channel = SlackChannel("fake-token", http)
        await channel.send("D1", "x" * 39998 + '& <@U1> "text" &lt;')
    assert sent == ["x" * 39998, '&amp; &lt;@U1&gt; "text" &amp;lt;']
