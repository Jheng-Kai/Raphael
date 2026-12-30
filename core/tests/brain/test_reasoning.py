import json

import httpx
import pytest

from harness_kit import ScriptedModel

from raphael_core.agent.failure import AgentFailure
from raphael_core.agent.ledger import Ledger
from raphael_core.agent.narration import NarratedLoop
from raphael_core.brain.openrouter import OpenRouterClient, OpenRouterError
from raphael_core.brain.providers.bedrock import BedrockProvider
from raphael_core.brain.providers.clients import AnthropicProvider, CompatibleProvider
from raphael_core.brain.reasoning import spoken, split_notes, split_reasoning, without_breaks
from raphael_core.brain.spend import SpendTracker

MESSAGES = [{"role": "system", "content": "Work."}, {"role": "user", "content": "AAPL?"}]
THOUGHT = "The user asks about a ticker, so I should check the price first."


@pytest.mark.parametrize("text, answer, reasoning", [
    ("Plain answer.", "Plain answer.", ""),
    ("<think>plan it</think>The answer.", "The answer.", "plan it"),
    ("\n<think>one</think>\n<think>two</think>\nDone.", "Done.", "one\ntwo"),
    ("<thinking>plan</thinking>Done.", "Done.", "plan"),
    ("<THINK>plan</THINK>Done.", "Done.", "plan"),
    ("<think>it never stopped thinking", "", "it never stopped thinking"),
    ("plan it all</think>The answer.", "The answer.", "plan it all"),
    ("Wrap it in <think>…</think> tags.", "Wrap it in <think>…</think> tags.", ""),
    ("Use `</think>` to close it.", "Use `</think>` to close it.", ""),
    ("Answer first.\n<think>later</think>", "Answer first.\n<think>later</think>", ""),
    ("```\n<think>code</think>\n```", "```\n<think>code</think>\n```", ""),
    ("<thinking_mode>disabled</thinking_mode>Report 7 is reviewed.", "Report 7 is reviewed.", ""),
    ("<thinking_mode>interleaved</thinking_mode><max_thinking_length>16000</max_thinking_length>\n\nDone.", "Done.", ""),
    ("<reasoning_effort>85</reasoning_effort>\n<think>plan</think>Done.", "Done.", "plan"),
    ("<thinking_mode>disabled</thinking_mode>", "", ""),
    ("</thinking_mode>\nAnswer", "Answer", ""),
    ("。</thinking_mode>", "", "。"),
    ("<thinking_mode> is the tag it wrote.", "<thinking_mode> is the tag it wrote.", ""),
    ("`<thinking_mode>disabled</thinking_mode>` is a tag.", "`<thinking_mode>disabled</thinking_mode>` is a tag.", ""),
    ("It wrote <thinking_mode>disabled</thinking_mode> first.", "It wrote <thinking_mode>disabled</thinking_mode> first.", ""),
    ("<|channel|>analysis<|message|>weigh it<|end|><|start|>assistant<|channel|>final<|message|>AAPL is 190.",
     "AAPL is 190.", "weigh it"),
    ("<|channel|>analysis<|message|>only weighing", "", "only weighing"),
    ("<|start|>assistant<|channel|>final<|message|>AAPL is 190.<|return|>", "AAPL is 190.", ""),
    ("It ends with:\n```\n<|channel|>final<|message|>OK<|end|>\n```\nThe rest is hidden.",
     "It ends with:\n```\n<|channel|>final<|message|>OK<|end|>\n```\nThe rest is hidden.", ""),
    ("```\n<|channel|>final<|message|>OK<|end|>\n```", "```\n<|channel|>final<|message|>OK<|end|>\n```", ""),
    ("<|channel|>analysis<|message|>weigh it<|end|><|start|>assistant<|channel|>final<|message|>It looks like this:\n"
     "```\n<|channel|>analysis<|message|>weigh<|end|>\n```\nThat part is hidden.<|return|>",
     "It looks like this:\n```\n<|channel|>analysis<|message|>weigh<|end|>\n```\nThat part is hidden.", "weigh it"),
    ("<|channel|>analysis<|message|>open with ``` first<|end|><|start|>assistant<|channel|>final<|message|>```\nx = 1\n```",
     "```\nx = 1\n```", "open with ``` first"),
    ("<|channel|>final<|message|>Done.<|end|><|start|>assistant<|channel|>analysis<|message|>was that right",
     "Done.", "was that right"),
])
def test_what_leads_a_reply_as_reasoning_is_told_apart_from_the_answer(text, answer, reasoning):
    assert split_reasoning(text) == (answer, reasoning)


@pytest.mark.parametrize("mark", [
    "<<<next message>>>", "<<next message>>", "<< next message >>", "<<<Next Message>>>", "<<<next_message>>>", "<<<next-message>>>",
    "**<<<next message>>>**", "- <<next message>>", "> <<<next message>>>", "\\<\\<next message\\>\\>", "&lt;&lt;next message&gt;&gt;",
    "\uff1c\uff1cnext message\uff1e\uff1e", "<next message>",
])
def test_the_old_line_between_two_messages_is_never_shown_however_it_is_written(mark):
    assert without_breaks(f"First.\n{mark}\nSecond.") == "First.\n\nSecond."
    assert without_breaks(f"First.\n\n{mark}\n\nSecond.\n{mark}") == "First.\n\nSecond."
    assert without_breaks(mark) == ""
    assert spoken(f"\u597d\u4e86\u3002\n{mark}\n\u8981\u7e7c\u7e8c\u55ce\uff1f", "zh-TW") == ("\u597d\u4e86\u3002\n\n\u8981\u7e7c\u7e8c\u55ce\uff1f", "")


def test_the_old_line_inside_a_sentence_ends_the_paragraph():
    assert without_breaks("First. <<next message>> Second.") == "First.\n\nSecond."


@pytest.mark.parametrize("text", [
    "```\n<<<next message>>>\n```", "```text\na\n\n\n<<next message>>\nb\n```\nThat is the line.", "It wrote `<<<next message>>>` there.",
    "Your next message starts a new turn.", "x << next message", "cat <<EOF\nnext message\nEOF", "Press <next message> to go on.",
])
def test_words_and_code_that_only_mention_it_stay_whole(text):
    assert without_breaks(text) == text


def test_a_ticker_or_order_number_is_never_taken_for_reasoning():
    for text in ("AAPL 190.2, order #4471, stage S2-03 </b>", "reasoning: AAPL", "<b>think</b> twice"):
        assert split_reasoning(text) == (text, "")


ZH = "我先看一下。"
JA = "はい、確認します。"
KO = "네, 확인해 볼게요."
DISABLED = "<thinking_mode>disabled</thinking_mode>"


@pytest.mark.parametrize("language, text, answer", [
    ("zh-TW", f'蛇The owner said "好" with no prior context.{ZH}', ZH),
    ("zh-TW", f"骨It's 9:05, so \"早安\" is late. Keep it short.{ZH}", ZH),
    ("zh-TW", f'業者 is "好" with no context. I should check history.{ZH}', ZH),
    ("zh-TW", f"理由: \nIt's noon, so just greet warmly.\n\n{ZH}", ZH),
    ("zh-TW", f"Simple request, no tools needed. Answer in Traditional Chinese.{ZH}", ZH),
    ("zh-TW", f"Note: it's 13:41, so 午安 really.\n\n{ZH}", ZH),
    ("zh-TW", f"藏 Some notes to myself here.\n\n<system-reminder>\nToday is a day.\n</system-reminder>{ZH}", ZH),
    ("zh-TW", f"約 You can see the date.\n\n<budget:token_budget>25</budget:token_budget>Reply style: short.{ZH}", ZH),
    ("zh-TW", f"物<thinking_mode>**{ZH}**", f"**{ZH}**"),
    ("zh-TW", f"lt;reasoning_effort&gt;15&lt;/reasoning_effort&gt;{ZH}", ZH),
    ("zh-TW", f"&lt;max_thinking_length&gt;900&lt;/max_thinking_length&gt;{ZH}", ZH),
    ("en", "<token_budget>25</token_budget>\nDone.", "Done."),
    ("en", "</reasoning_effort>Done.", "Done."),
    ("en", "<progress_reminder>\nStay on it.\n</progress_reminder>\nDone.", "Done."),
    ("zh-TW", f"\ufffd{ZH}", ZH),
    ("en", ", Done.", "Done."),
    ("zh-TW", f"：{ZH}", ZH),
    ("zh-TW", f"醒\n\n{ZH}", ZH),
    ("ja", f"The user wants a short greeting, no tools needed.{JA}", JA),
    ("ja", f"I'll just answer in Japanese.\n\n{JA}", JA),
    ("ko", f"User asks for a time. I should reply briefly.{KO}", KO),
    ("ko", f"Just reply warmly, no context here.\n\n{KO}", KO),
])
def test_tags_notes_and_stray_marks_before_an_answer_are_cut(language, text, answer):
    assert split_notes(split_reasoning(text)[0], language)[0] == answer


@pytest.mark.parametrize("language, text", [
    ("zh-TW", "Dear Ms. Chen,\n\nI will confirm the new delivery date tomorrow and explain the delay in detail."
              "\n\nBest regards,\nJack\n\n要再正式一點嗎？"),
    ("zh-TW", "Hi Anna,\n\nI want to ask whether we can move the meeting to Friday.\n\nThanks!\n\n這樣語氣比較輕鬆，要改正式一點跟我說。"),
    ("zh-TW", "I should have told you earlier that the user account was closed.\n\n這句是「我早該告訴你」的意思。"),
    ("zh-TW", "\"I'll answer you later, keep it short.\"\n\n這句是「我晚點回你」。"),
    ("zh-TW", "英文是 I'll see you next Tuesday.更口語可以說 See you Tuesday。"),
    ("zh-TW", "可以說：Let's meet again next Tuesday, if that is fine with you.這樣比較客氣。"),
    ("zh-TW", "推薦 It's Always Sunny in Philadelphia.這部很好笑。"),
    ("zh-TW", "說 I am on my way.就可以了"),
    ("zh-TW", "I'll answer you by Friday.\n\n這句比較口語。"),
    ("zh-TW", "Keep it short and sweet.這句是「簡短就好」的意思。"),
    ("zh-TW", "No context is needed for this one.\n\n意思是這句不需要上下文。"),
    ("zh-TW", "Attack on Titan.這部我很推薦。"),
    ("zh-TW", "推薦 The Lord of the Rings.這部很好看。"),
    ("zh-TW", "OK.我來看看"),
    ("zh-TW", "用 Python 寫比較快。"),
    ("zh-TW", "git push origin main\n\n這樣就會推上去。"),
    ("zh-TW", "| Name | Price |\n|---|---|\n| AAPL | 190 |\n\n以上是價格。"),
    ("zh-TW", "- no tools needed\n- keep it short\n\n這是清單。"),
    ("zh-TW", f"`{DISABLED}` 是一個設定標籤。"),
    ("zh-TW", f"```\n{DISABLED}\n```\n這是範例。"),
    ("zh-TW", f"這個標籤長這樣：{DISABLED}"),
    ("zh-TW", "API: <system-reminder>x</system-reminder> 是提醒。"),
    ("zh-TW", ":D 太好了！"),
    ("zh-TW", ";)好喔"),
    ("zh-TW", "好\n\n我馬上處理。"),
    ("ko", "네\n\n바로 할게요."),
    ("ja", "Attack on Titan.これはおすすめです。"),
    ("en", "I should reply that no tools are needed.\n\nThat is the whole answer."),
    ("zh-TW", "Just reply with yes or no. No context is needed."),
])
def test_an_answer_that_only_looks_like_notes_stays_whole(language, text):
    assert split_notes(split_reasoning(text)[0], language) == (text, "")


def whole(content, **message):
    return {"model": "vendor/model", "choices": [{"message": {"role": "assistant", "content": content, **message}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 5, "completion_tokens": 5, "cost": 0.001}}


def chunk(delta=None, finish=None):
    return {"id": "g", "model": "vendor/model", "choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}


def stream(*deltas):
    events = [chunk(delta) for delta in deltas] + [chunk({}, "stop")]
    body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())


async def ask(handler, *, method="chat_tools", make=None, **overrides):
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = make(http) if make else OpenRouterClient(lambda: "sk-or-v1-test", http=http)
        args = {"model": "vendor/model", "timeout_s": 5, "max_tokens": 100}
        if method == "chat_tools":
            args.update(fallbacks=[], messages=MESSAGES, tools=[])
        elif method == "chat_text":
            args.update(system="Work.", user="AAPL?")
        else:
            args.update(system="Work.", user="AAPL?", schema={"type": "object"}, schema_name="answer", fallbacks=[])
        return await getattr(client, method)(**{**args, **overrides})


def compatible(http):
    return CompatibleProvider("openai", "https://api.openai.com/v1", lambda: "sk-test", http=http)


@pytest.mark.parametrize("make", [None, compatible], ids=["openrouter", "compatible"])
async def test_a_think_block_in_the_whole_reply_is_thinking_and_not_the_answer(make):
    turn = await ask(lambda request: httpx.Response(200, json=whole(f"<think>{THOUGHT}</think>AAPL is 190.")), make=make)
    assert turn.content == "AAPL is 190." and turn.reasoning == THOUGHT


@pytest.mark.parametrize("make", [None, compatible], ids=["openrouter", "compatible"])
async def test_a_think_block_in_the_streamed_reply_is_thinking_however_the_pieces_fall(make):
    deltas = [{"content": "<thi"}, {"content": "nk>"}, {"content": THOUGHT}, {"content": "</think"}, {"content": ">AAPL is "}, {"content": "190."}]
    turn = await ask(lambda request: stream(*deltas), make=make)
    assert turn.content == "AAPL is 190." and turn.reasoning == THOUGHT


async def test_a_reply_that_is_only_reasoning_has_no_answer():
    turn = await ask(lambda request: stream({"content": f"<think>{THOUGHT}"}))
    assert turn.content == "" and turn.reasoning == THOUGHT
    with pytest.raises(OpenRouterError) as error:
        await ask(lambda request: httpx.Response(200, json=whole(f"<think>{THOUGHT}</think>")), method="chat_text")
    assert error.value.kind == "bad_response"


async def test_structured_replies_and_text_replies_lose_their_reasoning_too():
    text = await ask(lambda request: httpx.Response(200, json=whole(f"<think>{THOUGHT}</think>Hello.")), method="chat_text")
    assert text.text == "Hello."
    data = await ask(lambda request: httpx.Response(200, json=whole(f'<think>{{"draft": 1}}</think>{{"ok": true}}')), method="complete_json")
    assert data.data == {"ok": True}


async def test_the_parts_of_a_content_list_that_are_reasoning_are_not_words():
    content = [{"type": "thinking", "thinking": THOUGHT}, {"type": "reasoning", "text": "second thought"},
               {"type": "text", "text": "AAPL is "}, {"type": "output_text", "text": "190."}]
    turn = await ask(lambda request: httpx.Response(200, json=whole(content)))
    assert turn.content == "AAPL is 190." and turn.reasoning == f"{THOUGHT}\nsecond thought"


@pytest.mark.parametrize("field", [
    {"reasoning": THOUGHT}, {"reasoning_content": THOUGHT},
    {"reasoning_details": [{"type": "reasoning.text", "text": THOUGHT}, {"type": "reasoning.encrypted", "data": "x"}]},
], ids=["reasoning", "reasoning_content", "reasoning_details"])
async def test_reasoning_beside_the_content_never_reaches_it(field):
    turn = await ask(lambda request: httpx.Response(200, json=whole("AAPL is 190.", **field)))
    assert turn.content == "AAPL is 190."
    streamed = await ask(lambda request: stream(field, {"content": "AAPL is 190."}))
    assert streamed.content == "AAPL is 190."


async def test_anthropic_thinking_blocks_are_not_the_reply():
    body = {"model": "claude-test", "stop_reason": "end_turn", "usage": {"input_tokens": 3, "output_tokens": 3},
            "content": [{"type": "thinking", "thinking": THOUGHT, "signature": "s"}, {"type": "redacted_thinking", "data": "x"},
                        {"type": "text", "text": "<think>again</think>AAPL is 190."}]}
    turn = await ask(lambda request: httpx.Response(200, json=body), model="claude-test",
                     make=lambda http: AnthropicProvider("anthropic", "https://api.anthropic.com", lambda: "sk-test", http=http))
    assert turn.content == "AAPL is 190." and turn.reasoning == "again"


async def test_bedrock_reasoning_blocks_are_not_the_reply():
    body = {"stopReason": "end_turn", "usage": {"inputTokens": 3, "outputTokens": 3}, "output": {"message": {"content": [
        {"reasoningContent": {"reasoningText": {"text": THOUGHT}}}, {"text": "<think>again</think>AAPL is 190."}]}}}
    credentials = json.dumps({"key_id": "access", "secret": "secret"})
    turn = await ask(lambda request: httpx.Response(200, json=body), model="anthropic.claude-test-v1:0",
                     make=lambda http: BedrockProvider("bedrock", "https://bedrock-runtime.us-east-1.amazonaws.com", lambda: credentials,
                                                       region="us-east-1", http=http))
    assert turn.content == "AAPL is 190." and turn.reasoning == "again"


def turn_of(content, reasoning=""):
    from raphael_core.brain.openrouter import ChatTurn
    return ChatTurn(content, [], "vendor/model", 0.0, 1, 1, 1, reasoning=reasoning)


def narrated(conn, *answers, thoughts):
    async def execute(call_id, name, arguments):
        raise AssertionError("no tool was called")
    return NarratedLoop(client=ScriptedModel(*answers), model="vendor/model", ledger=Ledger(SpendTracker(conn)), language="zh-TW",
                        plain=True, system="Answer.", user="AAPL?", tools=[], progress=lambda text: None, execute=execute,
                        thinking=thoughts.append)


async def test_the_reasoning_of_a_turn_is_its_thinking_and_the_reply_is_the_answer(conn):
    thoughts = []
    loop = narrated(conn, turn_of("AAPL 190。", THOUGHT), thoughts=thoughts)
    outcome = await loop.run()
    assert loop.reply(outcome).text == "AAPL 190。" and thoughts == [THOUGHT]


async def test_a_turn_whose_model_only_reasoned_says_that_no_answer_came(conn):
    thoughts = []
    loop = narrated(conn, turn_of("", THOUGHT), turn_of("", THOUGHT), thoughts=thoughts)
    outcome = await loop.run()
    with pytest.raises(AgentFailure) as failure:
        loop.reply(outcome)
    assert failure.value.kind == "no_answer"
    assert THOUGHT in thoughts


def test_no_answer_is_said_in_every_language():
    from raphael_core.agent.persona import phrase
    from raphael_core.ui_languages import LANGUAGES
    assert "沒有給出回答" in phrase("zh-TW", "no_answer")
    assert phrase("en", "no_answer").startswith("The model gave no answer")
    assert all(phrase(code, "no_answer").strip() for code in LANGUAGES)
