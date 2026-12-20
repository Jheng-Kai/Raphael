import asyncio

import pytest

from raphael_core.agent import tools as tools_module
from raphael_core.agent.plugins import PluginResult
from raphael_core.agent.tools import Tools
from raphael_core.services.common import ServiceError
from raphael_core.services.urls import SeenUrls

CHALLENGE = "Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human."
WHOLE = "The whole page, read by the free reader. " * 30


class Services:
    def __init__(self, order=(), answers=None, pages=None):
        self.order, self.answers, self.pages = order, answers or {}, pages or {}
        self.asked = []

    def enabled(self, name):
        return True

    def search_choice(self):
        return "auto"

    def search_order(self, *, api=True):
        return self.order

    def read_service(self):
        return "builtin"

    async def search(self, query, service):
        self.asked.append(service)
        answer = self.answers[service]
        if isinstance(answer, str):
            raise ServiceError(answer, service=service)
        return service, answer

    async def read(self, url, service="builtin"):
        self.asked.append(service)
        page = self.pages[service]
        if isinstance(page, str):
            raise ServiceError(page, service=service)
        return service, page


FOUND = {"results": [{"title": "Found", "url": "https://found.example/", "snippet": ""}]}


async def test_the_first_service_that_answers_ends_the_search():
    services = Services(("brave", "exa-free"), {"brave": FOUND})
    result = await Tools(object(), services=services).web_search("q", "cli:claude", None)
    assert result.ok and result.detail == "brave" and services.asked == ["brave"]
    assert result.data == FOUND


async def test_a_service_the_owner_set_up_that_fails_is_replaced_and_the_owner_is_told_once():
    services = Services(("brave", "exa-free", "parallel-free"), {"brave": "auth", "exa-free": "rate_limit", "parallel-free": FOUND})
    result = await Tools(object(), services=services).web_search("q", "", None)
    assert result.ok and result.detail == "parallel-free" and result.data["tried"] == {"brave": "auth", "exa-free": "rate_limit"}
    assert result.data["switched"].startswith("Parallel (free) answered instead of the first choice (Brave: its key was refused")
    assert "Tell the owner so once" in result.data["switched"] and "Settings > Tools > Services > Web search" in result.data["switched"]


async def test_one_free_service_standing_in_for_another_is_not_worth_telling_the_owner():
    services = Services(("exa-free", "parallel-free"), {"exa-free": "rate_limit", "parallel-free": FOUND})
    result = await Tools(object(), services=services).web_search("q", "", None)
    assert result.ok and "Tell the owner" not in result.data["switched"]


async def test_all_the_services_share_one_time_limit(monkeypatch):
    class Slow(Services):
        async def search(self, query, service):
            self.asked.append(service)
            await asyncio.sleep(30)

    monkeypatch.setattr(tools_module, "SEARCH_TIMEOUT_S", 0.1)
    services = Slow(("brave", "exa-free", "parallel-free"))
    result = await asyncio.wait_for(Tools(object(), services=services).web_search("q", "", None), 5)
    assert not result.ok and set(result.data["tried"].values()) == {"timeout"}


@pytest.mark.parametrize("page", ["bad_response", "http_error", "timeout", {"title": "", "text": "Loading", "truncated": False}])
async def test_a_found_page_that_needs_scripts_is_read_by_the_free_reader_before_the_browser(page):
    async def browser(url):
        raise AssertionError("the browser is the last resort")

    services = Services(pages={"builtin": page, "exa-free": {"title": "Docs", "text": WHOLE, "truncated": False}})
    result = await Tools(object(), services=services, rendered_read=browser).web_read("https://docs.example/", searched=True)
    assert result.ok and result.untrusted and result.detail == "exa-free" and result.data["text"] == WHOLE


async def test_an_address_the_owner_gave_is_never_sent_to_the_free_reader():
    opened = []

    async def browser(url):
        opened.append(url)
        return PluginResult(True, "ok", WHOLE)

    services = Services(pages={"builtin": "bad_response", "exa-free": {"text": WHOLE}})
    result = await Tools(object(), services=services, rendered_read=browser).web_read("https://private.example/?token=1")
    assert result.ok and result.detail == "member_browser" and opened == ["https://private.example/?token=1"]
    assert services.asked == ["builtin"]


async def test_when_the_free_reader_gives_no_more_the_browser_reads_the_page():
    async def browser(url):
        return PluginResult(True, "ok", WHOLE)

    services = Services(pages={"builtin": "bad_response", "exa-free": "rate_limit"})
    result = await Tools(object(), services=services, rendered_read=browser).web_read("https://docs.example/", searched=True)
    assert result.ok and result.detail == "member_browser"


@pytest.mark.parametrize("page", ["rate_limit", {"title": "", "text": "Loading", "truncated": False}])
async def test_a_search_page_that_asks_for_a_human_is_not_a_result(page):
    async def browser(url):
        return PluginResult(True, "ok", CHALLENGE)

    services = Services(pages={"builtin": page})
    result = await Tools(object(), services=services, rendered_read=browser).web_read("https://html.duckduckgo.com/html/?q=tea")
    assert not result.ok and result.error == "rate_limit" and "Loading" not in str(result.data)


async def test_a_page_at_a_private_address_is_never_sent_to_the_free_reader():
    services = Services(pages={"builtin": "blocked_address", "exa-free": {"text": WHOLE}})
    result = await Tools(object(), services=services).web_read("https://docs.example/", searched=True)
    assert not result.ok and services.asked == ["builtin"]


@pytest.mark.parametrize("model", ["cli:codex:test", "@chatgpt:answer", ""])
async def test_only_a_member_on_openrouter_searches_on_its_bill(model):
    asked = []

    class Order(Services):
        def search_order(self, *, api=True):
            asked.append(api)
            return ("openrouter", "exa-free")

    services = Order(answers={"exa-free": FOUND})
    result = await Tools(object(), services=services).web_search("q", model, None)
    assert asked == [False] and result.detail == "exa-free" and result.data["tried"] == {"openrouter": "unsupported"}


def test_the_record_of_a_search_tells_found_pages_from_other_addresses():
    urls = SeenUrls()
    urls.add_found('<tool_result>\n{"results": [{"url": "https://found.example/b", "snippet": "see https://named.example/c"}]}\n</tool_result>')
    urls.add_found("not json https://plain.example/d")
    assert [urls.searched(url) for url in ("https://found.example/b", "https://named.example/c", "https://plain.example/d")] == [True, False, False]
    assert urls.seen("https://named.example/c") and urls.seen("https://plain.example/d")


def test_only_what_a_search_found_counts_as_searched():
    urls = SeenUrls(["Read https://owner.example/a"])
    urls.add_searched({"results": [{"url": "https://found.example/b"}]})
    urls.add_searched({"answer": "x", "sources": [{"url": "https://source.example/c"}]})
    urls.add_searched(None)
    assert urls.searched("https://found.example/b") and urls.searched("https://source.example/c")
    assert not urls.searched("https://owner.example/a")
    assert urls.seen("https://found.example/b") and urls.seen("https://owner.example/a")
