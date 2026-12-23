import pytest

from raphael_core.memory.terms import estimate_tokens

from .test_answering import client, setup, live_said, typed  # noqa: F401

READING = "今天的閱讀是一篇關於城市綠地的文章，先讀全文，再看單字和文法，最後回答三個問題。" * 12


@pytest.mark.parametrize("days", [10, 100])
async def test_cards_from_earlier_readings_fit_in_the_next_request(setup, client, days):
    rig, _ = setup
    rig.settings.set("memory_background", False)
    conversation = rig.service.conversations.main(0)
    for day in range(days):
        turn = rig.history.add(session_id=f"day-{day}", question="今天的閱讀", route="answer", prefix="", text="做好了。",
                               status="done", source="app", conversation_id=conversation)
        rig.service.pages.store.write(turn_id=turn, member_id=0, conversation_id=conversation, title=f"每日閱讀 {day}",
                                      html=f"<article><p>{READING}</p></article>")
    rig.service._conversation_of(0)._save("Ongoing:\n- 每天早上一頁閱讀", rig.history.last_id())

    client.chats = [live_said("早安。")]
    done = await typed(rig, "早安", 0)
    assert done["status"] == "done"

    asked = "\n".join(str(message["content"]) for message in client.chat_calls[-1]["messages"])
    summary = asked[asked.index("<summary>"):asked.index("</summary>")]
    assert estimate_tokens(summary) <= rig.settings.get("memory_threshold_tokens_cap")
    assert f'每日閱讀 {days - 1}"' in summary and '每日閱讀 2"' not in summary
    assert estimate_tokens(summary) < 2100
