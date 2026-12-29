import pytest

from raphael_core.agent import answers as answers_module
from raphael_core.agent import persona
from raphael_core.agent.answers import (
    Reply,
    parse_reply,
)
from raphael_core.agent.failure import AgentFailure
from raphael_core.agent.history import Turn

NOW = {
    "iso": "2026-10-20T14:05:09+08:00",
    "date": "2026-10-20",
    "weekday": "Tuesday",
    "time": "14:05",
    "utc_offset": "UTC+08:00",
}


def test_member_replies_keep_up_to_four_separate_messages_with_a_limit_per_message():
    reply = parse_reply({"messages": ["Correction", "Example", "x" * 3000, "Your turn?", "extra"], "detail": ""}, "en", plain=True)
    assert reply.messages[:2] == ["Correction", "Example"]
    assert len(reply.messages) == 5
    assert len(reply.messages[2]) == 3000
    assert reply.text == "\n\n".join(reply.messages)


def test_display_frame_normalization_preserves_notice_and_ordinary_quoted_titles():
    reply = parse_reply({"messages": ["《Notice. Finished.》", "Read 《The Book》 next."]}, "en", long=True)
    assert reply.prefix == "Notice"
    assert reply.messages == ["Finished.", "Read 《The Book》 next."]


def test_member_text_is_not_interpreted_as_raphael_display_frames():
    reply = parse_reply({"messages": ["《Answer. A quoted example.》"]}, "en", plain=True, long=True)
    assert reply.prefix == "" and reply.text == "《Answer. A quoted example.》"


def spoken(prefix="答", text="台北現在 24 度，多雲。", detail=""):
    return {"prefix": prefix, "text": text, "detail": detail}


def turn(question, text, *, prefix="答", route="chat", number=1):
    return Turn(
        id=number, created_at_ms=number, session_id="s", question=question, route=route,
        prefix=prefix, text=text, detail=None, status="done",
    )  # fmt: skip


def test_the_question_goes_in_tags_after_the_time():
    message = answers_module.build_user_message("台北天氣如何", NOW, [])
    assert message.startswith("Current date and time: 2026-10-20 14:05, Tuesday (UTC+08:00)")
    assert "<question>\n台北天氣如何\n</question>\n\nUse the language specified" in message
    assert "Conversation so far" not in message and "Tool results" not in message


def test_last_instruction_follows_speaker_and_owner_not_interface():
    message = answers_module.build_user_message("台北天氣如何", NOW, [])
    assert message.rsplit("\n\n", 1)[1] == persona.REPLY_LANGUAGE


def test_the_background_tasks_are_given_as_their_own_block_before_the_question():
    block = "<background_tasks>\nfacts\n</background_tasks>"
    message = answers_module.build_user_message("寄出去了嗎", NOW, [], background=block)
    assert block in message
    assert message.index(block) < message.index("<question>")
    assert "background_tasks" not in answers_module.build_user_message("寄出去了嗎", NOW, [])


def test_the_conversation_so_far_is_given_oldest_first():
    context = [
        turn("今天幾號", "今天是十月二十日。", number=1),
        turn("打開 YouTube", "", prefix="了", route="command", number=2),
    ]
    message = answers_module.build_user_message("Continue", NOW, context)
    section = message.split("Conversation so far (oldest first):\n")[1].split("\n\n")[0]
    assert section == "owner: 今天幾號\nRaphael: 今天是十月二十日。\nowner: 打開 YouTube\nRaphael: 了"


def test_a_good_reply_is_the_prefix_the_text_and_the_detail():
    result = parse_reply(spoken("告", "明天有雨。", "降雨機率 70%。"), "zh-TW")
    assert result == Reply(prefix="告", text="明天有雨。", detail="降雨機率 70%。")


def test_a_reply_without_a_detail_has_none():
    assert parse_reply(spoken(detail="  "), "zh-TW").detail is None


def test_a_detail_that_only_repeats_the_text_is_none():
    assert parse_reply(spoken(text="好。", detail="好。"), "zh-TW").detail is None


def test_the_prefix_is_made_one_of_the_language_and_defaults_to_an_answer():
    assert parse_reply(spoken("Answer"), "zh-TW").prefix == "答"
    assert parse_reply(spoken("解"), "en").prefix == "Answer"
    assert parse_reply(spoken("whatever"), "ja").prefix == "解"
    assert parse_reply(spoken(None), "en").prefix == "Answer"


def test_raphael_keeps_the_full_text_and_independent_receipt():
    long = "這是一句剛好十個字的話。" * 12
    result = parse_reply(spoken(text=long, detail="簡短"), "zh-TW")
    assert result.text == long
    assert result.detail == "簡短"


def test_an_authored_receipt_longer_than_the_reply_is_kept():
    long = "這是一句剛好十個字的話。" * 12
    detail = long + "還有更多的內容。"
    assert parse_reply(spoken(text=long, detail=detail), "zh-TW").detail == detail


def test_line_breaks_in_the_text_are_preserved():
    assert parse_reply(spoken(text="one\ntwo", prefix="Answer"), "en").text == "one\ntwo"


def test_authored_chinese_script_survives_traditional_interface():
    result = parse_reply(spoken(text="这个软件很好用。", detail="详细说明"), "zh-TW")
    assert result.text == "这个软件很好用。"
    assert result.detail == "详细说明"


def test_japanese_and_english_are_not_converted():
    assert parse_reply(spoken("解", "学校は会議です。"), "ja").text == "学校は会議です。"
    assert parse_reply(spoken("Answer", "It is 24 degrees."), "en").text == (
        "It is 24 degrees."
    )


@pytest.mark.parametrize(
    "data",
    [
        spoken(text=""),
        spoken(text="   "),
        {"prefix": "答"},
        {"prefix": "答", "text": None, "detail": ""},
        {"prefix": "答", "text": 5, "detail": ""},
        {},
        [],
        None,
    ],
)
def test_a_reply_with_nothing_to_say_is_a_failure(data):
    with pytest.raises(AgentFailure) as failure:
        parse_reply(data, "zh-TW")
    assert failure.value.kind == "error"


def test_a_detail_that_is_not_text_is_none():
    assert parse_reply({"prefix": "答", "text": "好。", "detail": 5}, "zh-TW").detail is None
