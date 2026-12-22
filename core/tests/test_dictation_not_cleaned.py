import re
from pathlib import Path

import pytest

from raphael_core.brain.openrouter import OpenRouterError

from test_app import cloud_says, dictate, loud, make_app, make_kit, openrouter_mock  # noqa: F401

SHELL = Path(__file__).parents[2] / "app" / "src-tauri" / "src"


def what_the_overlay_says(reply):
    dictation = (SHELL / "dictation.rs").read_text(encoding="utf-8").split("#[cfg(test)]\nmod tests {")[0]
    notices = (SHELL / "notices.rs").read_text(encoding="utf-8")
    assert "cleanup_failure" not in dictation, "the shell learned a second way to read the reason: read it here too"
    table = re.search(r"pub fn notice_for_fallback.*?match reason\? \{(.*?)\n    \}", notices, re.S)[1]
    named = {reason: notice for left, notice in re.findall(r"((?:\"[a-z_:]+\"(?: \| )?)+) => Some\((\w+)\)", table)
             for reason in re.findall(r"\"([a-z_:]+)\"", left)}
    reason = reply.get("fallback_reason")
    return None if reason is None else named.get(reason, "NOT_CLEANED")


async def no_model(app, monkeypatch):
    app.brain._settings.set("cleanup_model", "")


async def signed_out(app, monkeypatch):
    async def refused(**kwargs):
        raise OpenRouterError(401, "auth_expired", "sign in again")

    monkeypatch.setattr(app.brain._cleanup._client, "complete_json", refused, raising=False)


async def out_of_reach(app, monkeypatch):
    async def refused(**kwargs):
        raise OpenRouterError(0, "network", "no network")

    monkeypatch.setattr(app.brain._cleanup._client, "complete_json", refused, raising=False)


@pytest.mark.parametrize("why", [no_model, signed_out])
async def test_a_dictation_pasted_uncleaned_is_said_on_the_overlay(make_app, openrouter_mock, monkeypatch, why):
    app = make_app(fake_llm=False)
    openrouter_mock(app, cloud_says("嗯那個明天三點開會"))
    await why(app, monkeypatch)
    reply = await dictate(app)
    assert reply["text"] and not reply["cleaned"]
    assert (await app.call("history.latest"))["item"]["fallback_reason"] in ("no_model", "error:auth_expired")
    assert what_the_overlay_says(reply) is not None, f"pasted as spoken and nothing said: {reply}"


async def test_a_cleanup_out_of_reach_is_said_on_the_overlay(make_app, openrouter_mock, monkeypatch):
    app = make_app(fake_llm=False)
    openrouter_mock(app, cloud_says("嗯那個明天三點開會"))
    await out_of_reach(app, monkeypatch)
    reply = await dictate(app)
    assert reply["text"] and not reply["cleaned"]
    assert what_the_overlay_says(reply) == "OFFLINE"


async def pasted_uncleaned(make_app, openrouter_mock, heard):  # noqa: F811
    app = make_app(make_kit(script=[loud(1.0)]), fake_llm=False)
    openrouter_mock(app, cloud_says(heard))
    app.brain._settings.set("cleanup_model", "")
    reply = await dictate(app)
    assert not reply["cleaned"]
    return reply["text"]


@pytest.mark.parametrize("heard", ["報價大概三百，三百五十", "座位要二十、二十五、三十", "你明天有沒有空，有空的話來找我"])
async def test_an_uncleaned_paste_keeps_every_number_and_clause_that_was_said(make_app, openrouter_mock, heard):
    assert await pasted_uncleaned(make_app, openrouter_mock, heard) == heard


async def test_a_restarted_phrase_is_still_written_once(make_app, openrouter_mock):
    pasted = await pasted_uncleaned(make_app, openrouter_mock, "我覺得這個，這個方案需要再改一下")
    assert pasted == "我覺得這個方案需要再改一下"
