import random

import pytest

from raphael_core.bots.homes import HomeError
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.memory.service import REFLECT_AFTER_TURNS, MemoryService

from .conftest import FakeModel, add_turn


@pytest.fixture
async def make_memory(conn, tmp_path, clock):
    keys = MemoryKeyStore()
    keys.set("sk-or-v1-test")
    made = []

    def make(model):
        made.append(MemoryService(conn, tmp_path / "memory", model, keys, now_ms=clock.ms, clock=clock.mono, now=clock.now, quiet_s=0.05, start_delay_s=0.0))
        return made[-1]

    yield make
    for service in made:
        await service.aclose()


def adds(*facts):
    return {"actions": [{"target": "memory", "action": "add", "content": fact, "old_text": "", "confidence": 1.0} for fact in facts]}


async def six_turns_and_a_review(memory, history, first):
    add_turn(history, first)
    for number in range(1, REFLECT_AFTER_TURNS):
        add_turn(history, f"What is on my list today, part {number}?")
    memory.after_turn()
    await memory.wait_idle()


@pytest.mark.parametrize("known", [10, 180, 900], ids=["one percent", "13 percent", "two thirds"])
async def test_the_review_after_six_short_turns_reads_all_six_however_much_is_remembered(make_memory, history, known):
    fact = "The owner moved to Tainan."
    model = FakeModel(lambda **kwargs: adds(*[fact] * ("I moved to Tainan last week" in kwargs["user"])))
    memory = make_memory(model)
    notes = [f"Project {number:03d} is led by partner {number * 7:04d} and is reviewed every week with them." for number in range(known)]
    assert memory.own(0).edit_document("\n\n".join(notes), None)["success"]
    await six_turns_and_a_review(memory, history, "I moved to Tainan last week")
    assert len(model.calls) == 1 and memory.reflected_through() == history.last_id()
    assert memory.own(0).entries() == [*notes, fact]


MEETING, SAME_MEETING, MOVED = "使用者每週三下午三點和設計團隊開會", "使用者每週三下午三點跟設計團隊開會", "使用者已經搬到台南"


@pytest.mark.parametrize("second", [adds(MOVED, SAME_MEETING), adds()], ids=["the same again", "nothing more"])
async def test_a_fact_the_review_finds_is_kept_whatever_else_it_proposes(make_memory, history, second):
    model = FakeModel(adds(MOVED, SAME_MEETING), second)
    memory = make_memory(model)
    assert memory.own(0).apply([{"action": "add", "content": MEETING}])["success"]
    await six_turns_and_a_review(memory, history, "我上週搬到台南了，週三的會照舊")
    assert memory.own(0).entries() == [MEETING, MOVED]
    assert "Your last answer was refused" in model.calls[1]["user"] and MEETING in model.calls[1]["user"].split("refused")[1]
    assert memory.reflected_through() == history.last_id() and memory.health()["status"] == "ok"


async def test_what_could_not_be_written_is_read_again_later(make_memory, history, monkeypatch):
    memory = make_memory(FakeModel(adds(MOVED), adds(MOVED)))
    own = memory.own(0)

    def full_disk(*_, **__):
        raise HomeError("no space")

    with monkeypatch.context() as patch:
        patch.setattr(own.homes, "write", full_disk)
        await six_turns_and_a_review(memory, history, "我上週搬到台南了")
    assert memory.reflected_through() == 0 and own.entries() == []
    await memory.reflect()
    assert own.entries() == [MOVED] and memory.reflected_through() == history.last_id()


HAN = [chr(code) for code in range(0x4E00, 0x4E00 + 1600)]
LATIN = [f"{a}{b}{c}" for a in "bdfgklmnprst" for b in "aeiou" for c in "bdfgklmnprst"]


@pytest.mark.parametrize("language", ["en", "zh-TW"])
async def test_a_members_memory_takes_facts_up_to_its_limit_in_every_script(make_memory, language):
    def fact(number):
        pick = random.Random(number)
        return "".join(pick.sample(HAN, 38)) if language == "zh-TW" else " ".join(pick.sample(LATIN, 10))

    own = make_memory(FakeModel()).own(0)
    held = 90_000 // (len(fact(0)) + 2)
    assert own.edit_document("\n\n".join(fact(number) for number in range(held)), None)["success"]
    assert 0.89 < own.fill() < 0.91
    assert own.apply([{"action": "add", "content": fact(held)}])["success"] and own.entries()[-1] == fact(held)
