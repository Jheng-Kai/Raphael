import re

import pytest

from raphael_core.brain import learn_review
from raphael_core.brain.learn_review import (
    MAX_CHANGED_CHARS,
    build_review_message,
    build_review_prompt,
    changed_window,
    checked_pairs,
    dictionary_block,
)
from raphael_core.brain.openrouter import OpenRouterError

from .test_service import KEY, completion, fake_client, keys, clock, make_brain, routed  # noqa: F401

PASTED = "Please ask kwor via about the launch plan tomorrow."
SENT = "Please ask Quorvia about the launch plan tomorrow."


def test_an_unchanged_text_has_no_window():
    assert changed_window(PASTED, PASTED) is None


def test_the_window_is_the_changed_stretch_with_some_context():
    before, after = changed_window(PASTED, SENT, context=6)
    assert before == "e ask kwor via ab"
    assert after == "e ask Quorvia ab"


def test_a_long_text_sends_only_the_neighbourhood_of_the_edit():
    filler = "word " * 500
    before, after = changed_window(filler + PASTED + filler, filler + SENT + filler)
    assert "kwor via" in before and "Quorvia" in after
    assert len(before) < 400 and len(after) < 400


def test_a_wholesale_rewrite_is_no_correction():
    rewritten = "x" * (MAX_CHANGED_CHARS + 1)
    assert changed_window("a" * 10, rewritten) is None
    assert changed_window(rewritten, "a" * 10) is None


def test_the_window_works_the_same_in_every_script():
    pasted, sent = "我昨天買了一支新的首機，拍照很漂亮", "我昨天買了一支新的手提電話，拍照很漂亮"
    before, after = changed_window(pasted, sent, context=3)
    assert (before, after) == ("支新的首機，拍照", "支新的手提電話，拍照")


def test_the_prompt_names_the_languages_and_holds_no_words_of_any_one_language():
    template = (learn_review._template())
    assert template.isascii()
    prompt = build_review_prompt([], [], ["zh-TW", "en-US"], "")
    assert "{" + "languages}" not in prompt and "(empty)" in prompt
    assert re.search(r"繁體中文", prompt)


def _rule(number: str) -> str:
    return next(line for line in learn_review._template().splitlines() if line.startswith(number + ". "))


def test_a_misheard_name_is_asked_for_however_well_known_it_is():
    rule = _rule("2")
    assert "A well-known name counts as much as a rare one." in rule
    assert "A term may be made of ordinary words or characters" in rule
    assert "Never an everyday word used in its everyday sense." in rule
    template = learn_review._template()
    assert "famous" not in template and "common acronym" not in template


def test_the_review_adds_a_known_word_when_its_misheard_form_is_new():
    rule = _rule("3")
    assert "The misheard part is new." in rule
    assert "may already hold the word: add it anyway when <pasted> had it misheard" in rule
    assert "each sighting of a misheard form" in rule
    assert "Add nothing when <pasted> already had the word spelled as in <sent>." in rule


def test_a_term_written_inside_a_path_or_a_link_still_counts():
    template = learn_review._template()
    assert (
        "A term written inside a path, a link, a command or code still counts: add the term alone, "
        "never the path around it."
    ) in template
    assert "- A whole number, date, time, link, email address, file path or piece of code" in template
    assert "- Numbers, dates, times, links, email addresses, file paths or code" not in template


def test_an_empty_list_is_not_the_answer_the_review_leans_to():
    template = learn_review._template()
    assert "usual answer" not in template and "When unsure, add nothing" not in template
    assert "When an edit could be rewording as well as a mishearing, add nothing for it." in template


_EXAMPLE = re.compile(r'^- pasted "([^"]*)", sent "([^"]*)"(?:, dictionary holds [^{]+)?: (\{.*\})(?: \(.*\))?$')


def test_every_example_of_the_prompt_survives_the_checks_on_a_reply():
    import json

    examples = [_EXAMPLE.match(line) for line in learn_review._template().splitlines() if line.startswith("- pasted ")]
    assert examples and all(examples), "every example has the shape the review is taught"
    named = 0
    for match in examples:
        pasted, sent, reply = match.group(1), match.group(2), json.loads(match.group(3))
        expected = [(item["word"], item["misheard"]) for item in reply["words"]]
        assert checked_pairs(reply, pasted, sent, 3) == expected, match.group(0)
        named += len(expected)
    assert named >= 4
    assert any("dictionary holds" in m.group(0) and json.loads(m.group(3))["words"] for m in examples)
    assert any("/" in m.group(2) and json.loads(m.group(3))["words"] for m in examples), "a term inside a path"


def test_the_dictionary_puts_the_words_the_edit_holds_first():
    block = dictionary_block(["Alpha", "Quorvia", "Beta"], [("kwor via", "Quorvia")], SENT)
    assert block.splitlines()[0] == "- Quorvia (often misheard as: kwor via)"
    assert block.splitlines()[1:] == ["- Alpha", "- Beta"]


def test_the_dictionary_block_is_cut_off_like_the_cleanup_prompt():
    block = dictionary_block([f"Word{i}" for i in range(500)], [], "")
    assert len(block.splitlines()) == learn_review.PROMPT_MAX_WORDS


def test_the_message_tags_both_texts():
    assert build_review_message("a", "b") == "<pasted>a</pasted>\n<sent>b</sent>"


@pytest.mark.parametrize("item", [
    {"word": "Quorvia"},
    {"word": "Quorvia", "misheard": 3},
    {"word": "Elsewhere", "misheard": "kwor via"},
    {"word": "Quorvia", "misheard": "kwor viaa"},
    {"word": "Quorvia", "misheard": "quorvia"},
    {"word": "Quorvia", "misheard": ""},
    {"word": "a" * 61, "misheard": "kwor via"},
    "Quorvia",
])
def test_a_reply_item_that_does_not_fit_the_texts_is_dropped(item):
    assert checked_pairs({"words": [item]}, PASTED + " quorvia", SENT + " " + "a" * 61, 3) == []


def test_kept_pairs_are_unique_trimmed_and_limited():
    data = {"words": [
        {"word": " Quorvia ", "misheard": "kwor via"},
        {"word": "Quorvia", "misheard": "kwor via"},
        {"word": "launch", "misheard": "plan"},
        {"word": "tomorrow", "misheard": "tomorrow."},
    ]}
    assert checked_pairs(data, PASTED, SENT, 2) == [("Quorvia", "kwor via"), ("launch", "plan")]


@pytest.mark.parametrize("data", [None, [], {"words": None}, {"words": "x"}, {}])
def test_a_reply_without_a_list_keeps_nothing(data):
    assert checked_pairs(data, PASTED, SENT, 3) == []


@pytest.fixture
def keyed_router(make_brain, keys):  # noqa: F811
    keys.set(KEY)
    return routed(make_brain())


async def test_a_reviewed_word_is_learned_and_its_call_is_paid_for(keyed_router, fake_client, conn):  # noqa: F811
    fake_client.next_completion = completion({"words": [{"word": "Quorvia", "misheard": "kwor via"}]})
    reply = await keyed_router.call(
        "dictionary.learn", {"undoable": True, "revision": {"pasted": PASTED, "sent": SENT}}
    )
    assert reply["learned"] == ["Quorvia"] and reply["undo"]
    [call] = fake_client.calls
    assert call["schema"] == learn_review.REVIEW_SCHEMA
    assert call["user"] == build_review_message(*changed_window(PASTED, SENT))
    assert "Quorvia" not in call["system"], "an unknown word is not in the dictionary block"
    entries = (await keyed_router.call("dictionary.list", {}))["entries"]
    assert [(e["word"], e["source"]) for e in entries] == [("Quorvia", "learned")]
    [(purpose, job)] = conn.execute("SELECT purpose, job FROM spend").fetchall()
    assert (purpose, job) == ("cleanup", "dictionary_learn")


@pytest.mark.parametrize(("pasted", "sent", "word", "misheard"), [
    ("那個檔案應該在 kel ver projects 裡面才對", "那個檔案應該在  kelvr/projects 裡面才對", "kelvr", "kel ver"),
    ("這個要跟奇芙蘿一起改", "這個要跟 Kivro一起改", "Kivro", "奇芙蘿"),
])
async def test_a_misheard_term_the_review_names_is_learned_inside_a_path_or_from_another_script(
    keyed_router, fake_client, pasted, sent, word, misheard  # noqa: F811
):
    fake_client.next_completion = completion({"words": [{"word": word, "misheard": misheard}]})
    reply = await keyed_router.call("dictionary.learn", {"undoable": True, "revision": {"pasted": pasted, "sent": sent}})
    assert reply["learned"] == [word] and reply["undo"]
    [call] = fake_client.calls
    assert misheard in call["user"] and word in call["user"]
    entries = (await keyed_router.call("dictionary.list", {}))["entries"]
    assert [(e["word"], e["heard"]) for e in entries] == [(word, [misheard])]


async def test_an_unchanged_revision_asks_no_model(keyed_router, fake_client):  # noqa: F811
    reply = await keyed_router.call("dictionary.learn", {"revision": {"pasted": PASTED, "sent": PASTED}})
    assert reply == {"learned": []}
    assert fake_client.calls == []


async def test_without_a_model_nothing_is_asked(make_brain, fake_client):  # noqa: F811
    router = routed(make_brain())
    reply = await router.call("dictionary.learn", {"revision": {"pasted": PASTED, "sent": SENT}})
    assert reply == {"learned": []}
    assert fake_client.calls == []


async def test_a_failed_review_learns_nothing(keyed_router, fake_client):  # noqa: F811
    fake_client.next_error = OpenRouterError(503, "unavailable", "down")
    reply = await keyed_router.call("dictionary.learn", {"revision": {"pasted": PASTED, "sent": SENT}})
    assert reply == {"learned": []}


async def test_a_reviewed_form_of_a_known_word_becomes_a_rule_on_its_second_sighting(keyed_router, fake_client):
    await keyed_router.call("dictionary.add", {"word": "Quorvia"})
    for rules in ([], ["Quorvia"]):
        fake_client.next_completion = completion({"words": [{"word": "Quorvia", "misheard": "kwor via"}]})
        reply = await keyed_router.call("dictionary.learn", {"revision": {"pasted": PASTED, "sent": SENT}})
        assert reply["learned"] == ["Quorvia"]
        assert reply.get("rules", []) == rules
        [entry] = (await keyed_router.call("dictionary.list", {}))["entries"]
        assert (entry["word"], entry["source"]) == ("Quorvia", "manual")
        assert entry["misheard"] == (["kwor via"] if rules else [])
    first, second = fake_client.calls
    assert "- Quorvia\n" in first["system"]
    assert "- Quorvia (often misheard as: kwor via)" in second["system"]
    assert "each sighting of a misheard form" in second["system"]


async def test_a_rule_the_owner_changed_back_is_withdrawn_without_the_model(keyed_router, fake_client):  # noqa: F811
    for _ in range(2):
        await keyed_router.call(
            "dictionary.learn", {"corrections": [{"word": "Quorvia", "misheard": "kwor via"}]}
        )
    [entry] = (await keyed_router.call("dictionary.list", {}))["entries"]
    assert entry["misheard"] == ["kwor via"]
    fake_client.next_completion = completion({"words": []})
    reply = await keyed_router.call("dictionary.learn", {"revision": {"pasted": SENT, "sent": PASTED}})
    assert reply.get("reverted") == ["Quorvia"]
    [entry] = (await keyed_router.call("dictionary.list", {}))["entries"]
    assert entry["misheard"] == []


@pytest.mark.parametrize("params", [
    {"revision": "x"},
    {"revision": {"pasted": "a"}},
    {"revision": {"pasted": 1, "sent": "b"}},
    {"revision": {"pasted": "a" * 20_001, "sent": "b"}},
])
async def test_a_malformed_revision_is_refused(keyed_router, params):  # noqa: F811
    from raphael_core.protocol import RpcError

    with pytest.raises(RpcError):
        await keyed_router.call("dictionary.learn", params)
