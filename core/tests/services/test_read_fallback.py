import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.services import hub as hub_module
from raphael_core.services.common import ServiceError
from raphael_core.services.hub import ServiceHub, offline_transport
from raphael_core.services.keys import memory_keys


class Readers:
    def __init__(self, **outcomes):
        self.outcomes, self.calls = outcomes, []

    async def read(self, service, url, **kwargs):
        self.calls.append(service)
        outcome = self.outcomes.get(service, "ok")
        if outcome != "ok":
            raise ServiceError(outcome)
        return {"title": "News", "text": f"read by {service}", "truncated": False}


@pytest.fixture
def setup(conn, monkeypatch):
    def make(**outcomes):
        readers = Readers(**outcomes)
        monkeypatch.setattr(hub_module.web, "read", readers.read)
        keys = memory_keys()
        hub = ServiceHub(conn, object(), keys, transport=offline_transport())
        return hub, keys, readers
    return make


async def test_a_failed_built_in_reader_does_not_call_another_provider(setup):
    hub, keys, readers = setup(builtin="timeout")
    keys.set("jina", "jina-the-owners-key-0123456789")
    with pytest.raises(ServiceError) as failed:
        await hub.read("https://news.example/a")
    assert failed.value.kind == "timeout" and readers.calls == ["builtin"]
    readers.outcomes["builtin"] = "ok"
    assert (await hub.read("https://news.example/b"))[0] == "builtin"


async def test_with_no_other_reader_set_up_the_url_goes_to_no_service_and_the_first_failure_stands(setup):
    hub, _, readers = setup(builtin="http_error")
    with pytest.raises(ServiceError) as failed:
        await hub.read("https://news.example/a")
    assert failed.value.kind == "http_error" and readers.calls == ["builtin"]


async def test_a_failed_reading_service_uses_the_members_browser(setup, conn):
    from raphael_core.agent.tools import Tools
    from raphael_core.agent.plugins import PluginResult

    hub, keys, readers = setup(firecrawl="credits")
    keys.set("firecrawl", "fc-the-owners-key-0123456789")
    SettingsStore(conn).set("web_read_service", "firecrawl")
    async def rendered(url):
        assert url == "https://news.example/a"
        return PluginResult(True, text="Read in the member's browser.")

    result = await Tools(object(), services=hub, rendered_read=rendered).web_read("https://news.example/a")
    assert result.ok and result.detail == "member_browser"
    assert readers.calls == ["firecrawl"]


async def test_a_failed_browser_read_asks_for_one_sentence_without_a_missing_card(setup):
    from raphael_core.agent.tools import Tools
    from raphael_core.agent.plugins import PluginResult

    hub, _, readers = setup(builtin="timeout")

    async def rendered(url):
        return PluginResult(False, "bad_response")

    result = await Tools(object(), services=hub, rendered_read=rendered).web_read("https://news.example/a")
    assert not result.ok and not result.data
    assert "one plain sentence" in result.instruction
    assert "Settings" not in result.instruction
    assert readers.calls == ["builtin"]


@pytest.mark.parametrize("kind", ["bad_url", "blocked_address", "too_large", "unsupported_type"])
async def test_an_address_that_is_wrong_forbidden_or_too_big_is_not_sent_to_another_reader(setup, kind):
    hub, keys, readers = setup(builtin=kind)
    keys.set("jina", "jina-the-owners-key-0123456789")
    with pytest.raises(ServiceError):
        await hub.read("https://news.example/a")
    assert readers.calls == ["builtin"]
