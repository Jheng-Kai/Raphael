import pytest

from .conftest import completion, decision
from .test_narration import chat
from .test_service import make_rig


@pytest.mark.parametrize("language,skip,computer", [
    ("zh-TW", "\u8df3\u904e", "\u7528\u4f60\u7684\u96fb\u8166\u67e5\u4e00\u4e0b"),
    ("en", "skip", "Use your computer to look that up"),
    ("ja", "\u30b9\u30ad\u30c3\u30d7", "\u3042\u306a\u305f\u306e\u30d1\u30bd\u30b3\u30f3\u3067\u8abf\u3079\u3066"),
    ("es", "Saltar", "B\xfascalo en tu ordenador"),
    ("ko", "\uac74\ub108\ub6f0\uae30", "\ub124 \ucef4\ud4e8\ud130\ub85c \ucc3e\uc544\ubd10"),
])
async def test_voice_uses_one_route_and_never_falls_back_to_words(make_rig, client, actions, language, skip, computer):
    rig = make_rig()
    client.decisions.append(decision("command", "media_next"))
    await rig.ask(skip, language=language)
    assert actions.calls == [("press_key", "next_track", 1)]
    actions.calls.clear()
    client.decisions.append(decision("own_computer"))
    client.chats.append(chat("Checked."))
    result = await rig.ask(computer, language=language)
    assert result["text"] == "Checked." and not actions.calls
    assert len(client.decide_calls) == 2 and len(client.chat_calls) == 1 and not client.json_calls
    key = rig.keys.get()
    rig.keys.clear()
    await rig.ask(skip, language=language)
    assert (await rig.turns())[0]["status"] == "error" and not actions.calls
    assert len(client.decide_calls) == 2 and len(client.chat_calls) == 1 and not client.json_calls
    client.decisions.append(decision("command", "media_next", route_confidence=0.1))
    client.replies.append(completion({"route": "invalid"}))
    client.chats.append(chat("Which one?"))
    rig.keys.set(key)
    result = await rig.ask(skip, language=language)
    assert result["text"] == "Which one?" and (await rig.turns())[0]["status"] == "done"
    assert len(client.decide_calls) == 3 and len(client.json_calls) == 1 and len(client.chat_calls) == 2
    assert not actions.calls
