import asyncio
import json
import time
from email.utils import formatdate, parsedate_to_datetime

import httpx
import pytest

from raphael_core.services import pdf, web
from raphael_core.services.common import TEXT_BUDGET, ServiceError, fit
from raphael_core.services.fetch import PageFetcher

from .pdfs import make_pdf

KEY = "test-service-key-1234"
PUBLIC = "93.184.216.34"


class Api:
    def __init__(self, answers):
        self.answers = answers
        self.requests: list[httpx.Request] = []
        self.http = httpx.AsyncClient(transport=httpx.MockTransport(self.handle))

    def handle(self, request):
        self.requests.append(request)
        answer = self.answers[request.url.host]
        return answer(request) if callable(answer) else answer


async def kind_of(awaitable):
    with pytest.raises(ServiceError) as caught:
        await awaitable
    return caught.value.kind


def test_a_text_within_the_budget_is_kept_whole():
    assert fit("short") == ("short", False)
    text = "x" * TEXT_BUDGET
    assert fit(text) == (text, False)


def test_a_longer_text_keeps_three_quarters_of_its_head_a_quarter_of_its_tail_and_says_so():
    text = "H" * 20_000 + "M" * 10_000 + "T" * 20_000
    kept, cut = fit(text)
    assert cut
    head, rest = kept.split("\n\n[…]\n\n")
    tail, footer = rest.rsplit("\n\n", 1)
    assert head == "H" * 11_250 and tail == "T" * 3_750
    assert footer == "[Cut short: the text had 50000 characters; 35000 in the middle were left out.]"


@pytest.fixture
def fast_search(monkeypatch):
    monkeypatch.setattr(web, "SEARCH_INTERVAL_S", .03, raising=False)


async def test_searches_share_a_provider_queue_across_clients_and_successive_calls(fast_search, monkeypatch):
    starts, active, peak = [], 0, 0
    loop = asyncio.get_running_loop()
    now = loop.time()
    sleep = asyncio.sleep

    async def advance(delay):
        nonlocal now
        now += delay
        await sleep(0)

    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(asyncio, "sleep", advance)

    async def answer(request):
        nonlocal active, peak
        starts.append(loop.time())
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(.01)
        active -= 1
        return httpx.Response(200, json={"web": {"results": []}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as first, httpx.AsyncClient(transport=httpx.MockTransport(answer)) as second:
        await asyncio.gather(web.search("brave", "one", http=first, key=KEY), web.search("brave", "two", http=second, key=KEY))
        await web.search("brave", "next turn", http=first, key=KEY)
    assert peak == 1
    assert len(starts) == 3
    assert [b - a for a, b in zip(starts, starts[1:])] == pytest.approx([web.SEARCH_INTERVAL_S] * 2)


async def test_a_search_rechecks_the_cooldown_after_an_early_timer_wakeup(fast_search, monkeypatch):
    starts, waits = [], []
    loop = asyncio.get_running_loop()
    now = loop.time()
    sleep = asyncio.sleep

    async def wake_early(delay):
        nonlocal now
        waits.append(delay)
        now += delay / 2 if len(waits) == 1 else delay
        await sleep(0)

    def answer(request):
        starts.append(loop.time())
        return httpx.Response(200, json={"web": {"results": []}})

    monkeypatch.setattr(loop, "time", lambda: now)
    monkeypatch.setattr(asyncio, "sleep", wake_early)
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        await web.search("brave", "first", http=http, key=KEY)
        await web.search("brave", "second", http=http, key=KEY)
    assert len(waits) > 1 and len(starts) == 2
    assert starts[1] - starts[0] == pytest.approx(web.SEARCH_INTERVAL_S)


@pytest.mark.parametrize("retry_after", ["0.06", "date", "invalid", None])
async def test_a_throttled_search_retries_after_the_provider_wait(fast_search, retry_after):
    starts = []
    if retry_after == "date":
        retry_after = formatdate(time.time() + 1.5, usegmt=True)
    minimum = parsedate_to_datetime(retry_after).timestamp() - time.time() if retry_after and retry_after.endswith("GMT") else .06 if retry_after == "0.06" else .03

    def answer(request):
        starts.append(time.monotonic())
        if len(starts) == 1:
            return httpx.Response(429, headers={"Retry-After": retry_after} if retry_after else {})
        return httpx.Response(200, json={"web": {"results": []}})

    api = Api({"api.search.brave.com": answer})
    assert (await web.search("brave", "q", http=api.http, key=KEY))["results"] == []
    assert len(starts) == 2 and starts[1] - starts[0] >= minimum - .005


async def test_a_persistent_throttle_is_reported_after_one_retry(fast_search):
    api = Api({"api.search.brave.com": httpx.Response(429)})
    assert await kind_of(web.search("brave", "q", http=api.http, key=KEY)) == "rate_limit"
    assert len(api.requests) == 2


@pytest.mark.parametrize("request_delay,retry_after", [(0, "3600"), (.08, ".25")])
async def test_a_retry_after_beyond_the_remaining_budget_waits_bounded_without_early_request(fast_search, monkeypatch, request_delay, retry_after):
    monkeypatch.setattr(web, "SEARCH_TIMEOUT_S", .3)
    monkeypatch.setattr(web, "SEARCH_RETRY_WAIT_S", .06)
    requests = []

    async def answer(request):
        requests.append(request)
        await asyncio.sleep(request_delay)
        return httpx.Response(429, headers={"Retry-After": retry_after})

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        began = time.monotonic()
        assert await kind_of(web.search("brave", "q", http=http, key=KEY)) == "rate_limit"
        assert time.monotonic() - began < .2
        assert time.monotonic() - began >= .055
        assert len(requests) == 1


async def test_a_retained_cooldown_waits_without_more_requests(fast_search, monkeypatch):
    monkeypatch.setattr(web, "SEARCH_TIMEOUT_S", .3)
    monkeypatch.setattr(web, "SEARCH_RETRY_WAIT_S", .03)
    requests = []

    def answer(request):
        requests.append(request)
        return httpx.Response(429, headers={"Retry-After": "3600" if len(requests) == 2 else "0"})

    api = Api({"api.search.brave.com": answer})
    assert await kind_of(web.search("brave", "first", http=api.http, key=KEY)) == "rate_limit"
    assert len(api.requests) == 2
    began = time.monotonic()
    results = await asyncio.gather(*(kind_of(web.search("brave", str(n), http=api.http, key=KEY)) for n in range(3)))
    assert results == ["rate_limit"] * 3
    assert time.monotonic() - began < .2
    assert time.monotonic() - began >= .08
    assert len(api.requests) == 2


async def test_queued_searches_cancel_or_time_out_without_blocking_other_providers(fast_search, monkeypatch):
    entered, release = asyncio.Event(), asyncio.Event()
    requests = []

    async def answer(request):
        requests.append(request.url.params.get("q"))
        entered.set()
        await release.wait()
        return httpx.Response(200, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as http:
        first = asyncio.create_task(web.search("brave", "first", http=http, key=KEY))
        try:
            await entered.wait()
            queued = asyncio.create_task(web.search("brave", "cancelled", http=http, key=KEY))
            await asyncio.sleep(.01)
            queued.cancel()
            with pytest.raises(asyncio.CancelledError):
                await queued
            monkeypatch.setattr(web, "SEARCH_TIMEOUT_S", .04, raising=False)
            assert await kind_of(asyncio.wait_for(web.search("brave", "timed out", http=http, key=KEY), .5)) == "timeout"
            other = Api({"api.exa.ai": httpx.Response(200, json={"results": []})})
            assert (await web.search("exa", "independent", http=other.http, key=KEY))["results"] == []
        finally:
            release.set()
            await first
        assert requests == ["first"]
        await web.search("brave", "after cancellation", http=http, key=KEY)
        assert requests == ["first", "after cancellation"]


async def test_a_slow_search_has_a_total_deadline_and_releases_its_provider(fast_search, monkeypatch):
    monkeypatch.setattr(web, "SEARCH_TIMEOUT_S", .06)
    cancelled = asyncio.Event()

    async def slow(request):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    async with httpx.AsyncClient(transport=httpx.MockTransport(slow)) as http:
        assert await kind_of(web.search("brave", "slow", http=http, key=KEY)) == "timeout"
    assert cancelled.is_set()
    api = Api({"api.search.brave.com": httpx.Response(200, json={})})
    assert (await web.search("brave", "after timeout", http=api.http, key=KEY))["results"] == []


async def test_brave_is_asked_with_its_key_in_its_header_and_its_results_are_read():
    api = Api(
        {
            "api.search.brave.com": httpx.Response(
                200,
                json={
                    "web": {
                        "results": [
                            {"title": "<strong>Raphael</strong> app", "url": "https://a.example/1",
                             "description": "The <strong>best</strong> app."},
                            {"title": "No address", "url": "javascript:alert(1)"},
                            {"title": "Two", "url": "https://b.example/2", "description": "B."},
                        ]
                    }
                },
            )
        }
    )  # fmt: skip
    found = await web.search("brave", "raphael app", http=api.http, key=KEY)
    assert found == {
        "results": [
            {"title": "Raphael app", "url": "https://a.example/1", "snippet": "The best app."},
            {"title": "Two", "url": "https://b.example/2", "snippet": "B."},
        ],
    }
    (request,) = api.requests
    assert request.headers["x-subscription-token"] == KEY
    assert request.url.params["q"] == "raphael app" and request.url.params["count"] == "10"


async def test_a_long_search_asks_one_page_and_keeps_only_the_first_ten_results(fast_search):
    query = "long query " * 40
    asked = []

    def answer(request):
        asked.append(request)
        assert request.url.params["q"] == query
        return httpx.Response(200, json={
            "query": {"more_results_available": True},
            "web": {"results": [{"url": f"https://example.com/{number}"} for number in range(20)]},
        })

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
        result = await web.search("brave", query, http=client, key=KEY)
    assert len(asked) == 1 and "offset" not in asked[0].url.params
    assert [row["url"] for row in result["results"]] == [f"https://example.com/{number}" for number in range(10)]
    assert "sources" not in result


async def test_a_search_gives_the_model_a_short_list_without_a_second_copy_of_it(fast_search):
    rows = [{"title": f"Title {n} " + "t" * 60, "url": f"https://example.com/{n}/" + "p" * 60,
             "description": "snippet " * 80} for n in range(50)]
    api = Api({"api.search.brave.com": httpx.Response(200, json={"web": {"results": rows}})})
    found = await web.search("brave", "q", http=api.http, key=KEY)
    assert len(found["results"]) == web.SEARCH_RESULTS == 10
    assert all(len(row["snippet"]) <= web.SNIPPET_CHARS + 40 for row in found["results"])
    assert len(json.dumps(found, ensure_ascii=False)) < 7_000


async def test_every_search_service_is_asked_for_ten_and_gives_ten(fast_search):
    rows = [{"title": f"T{n}", "url": f"https://example.com/{n}", "content": "c", "text": "c"} for n in range(40)]
    seen = {}

    def keyed(host):
        def answer(request):
            seen[host] = request
            return httpx.Response(200, json={"results": rows})
        return answer

    api = Api({host: keyed(host) for host in ("api.tavily.com", "api.exa.ai", "searx.local")})
    for service, kwargs in (("tavily", {"key": KEY}), ("exa", {"key": KEY}), ("searxng", {"searxng_url": "http://searx.local"})):
        found = await web.search(service, "q", http=api.http, **kwargs)
        assert len(found["results"]) == 10 and "sources" not in found
    assert json.loads(seen["api.tavily.com"].content)["max_results"] == 10
    assert json.loads(seen["api.exa.ai"].content)["numResults"] == 10


async def test_a_keyless_backend_search_gives_ten_results_and_no_second_list():
    from raphael_core.services import web_backends

    async def call(method, url, **kwargs):
        return {"results": [{"title": f"T{n}", "url": f"https://example.com/{n}", "snippet": "s"} for n in range(30)]}

    found = await web_backends.search("keenable-free", "q", key=None, call=call)
    assert len(found["results"]) == 10 and "sources" not in found


async def test_tavily_gives_its_own_answer_besides_the_results():
    def answer(request):
        assert request.headers["authorization"] == f"Bearer {KEY}"
        assert json.loads(request.content)["query"] == "q"
        return httpx.Response(
            200,
            json={"answer": "Forty-two.", "results": [{"title": "T", "url": "https://t.example/", "content": "c"}]},
        )

    found = await web.search("tavily", "q", http=Api({"api.tavily.com": answer}).http, key=KEY)
    assert found["answer"] == "Forty-two."
    assert found["results"] == [{"title": "T", "url": "https://t.example/", "snippet": "c"}]


async def test_exa_takes_its_key_as_x_api_key_and_its_text_or_highlights_as_the_snippet():
    def answer(request):
        assert request.headers["x-api-key"] == KEY
        return httpx.Response(
            200,
            json={"results": [
                {"title": "E", "url": "https://e.example/", "highlights": ["one.", "two."]},
                {"title": "F", "url": "https://f.example/", "text": "the text"},
            ]},
        )  # fmt: skip

    found = await web.search("exa", "q", http=Api({"api.exa.ai": answer}).http, key=KEY)
    assert [r["snippet"] for r in found["results"]] == ["one. two.", "the text"]


async def test_searxng_is_the_owners_own_address_and_takes_no_key():
    def answer(request):
        assert request.url.path == "/search" and request.url.params["format"] == "json"
        assert "authorization" not in request.headers
        return httpx.Response(
            200, json={"results": [{"title": "S", "url": "https://s.example/", "content": "s"}]}
        )

    api = Api({"searx.local": answer})
    found = await web.search("searxng", "q", http=api.http, searxng_url="http://searx.local/")
    assert found["results"][0]["url"] == "https://s.example/"
    assert await kind_of(web.search("searxng", "q", http=api.http, searxng_url="")) == "not_configured"


@pytest.mark.parametrize("service", ["brave", "tavily", "exa"])
async def test_a_keyed_search_without_a_key_asks_nothing(service):
    api = Api({})
    assert await kind_of(web.search(service, "q", http=api.http, key=None)) == "missing_secret"
    assert api.requests == []


@pytest.mark.parametrize(
    ("status", "kind"), [(401, "auth"), (403, "auth"), (402, "credits"), (429, "rate_limit"), (500, "http_error")]
)
async def test_a_service_that_refuses_is_a_failure_of_a_kind(status, kind):
    api = Api({"api.search.brave.com": httpx.Response(status, text="refused: test-service-key-1234")})
    assert await kind_of(web.search("brave", "q", http=api.http, key=KEY)) == kind


async def test_a_wrong_key_is_named_whatever_status_the_service_sends_it_with():
    wrong = {"error": {"code": "SUBSCRIPTION_TOKEN_INVALID", "status": 422}, "type": "ErrorResponse"}
    api = Api({"api.search.brave.com": httpx.Response(422, json=wrong)})
    assert await kind_of(web.search("brave", "q", http=api.http, key=KEY)) == "auth"
    other = Api({"api.search.brave.com": httpx.Response(422, json={"error": {"code": "VALIDATION", "status": 422}})})
    assert await kind_of(web.search("brave", "q", http=other.http, key=KEY)) == "http_error"


async def test_a_service_that_cannot_be_reached_or_answers_nonsense_is_a_failure():
    def down(request):
        raise httpx.ConnectError("down", request=request)

    assert await kind_of(web.search("brave", "q", http=Api({"api.search.brave.com": down}).http, key=KEY)) == "network"
    nonsense = Api({"api.search.brave.com": httpx.Response(200, text="<html>")})
    assert await kind_of(web.search("brave", "q", http=nonsense.http, key=KEY)) == "bad_response"


def page_fetcher(pages):
    async def resolve(host, port):
        return [PUBLIC]

    def handle(request):
        return pages[request.url.path]

    return PageFetcher(resolver=resolve, transport=httpx.MockTransport(handle))


async def test_the_builtin_reader_turns_a_page_into_its_title_and_text():
    fetcher = page_fetcher(
        {"/": httpx.Response(200, html="<title>T</title><script>x</script><p>Body text.</p>")}
    )
    found = await web.read(
        "builtin", "https://example.com/", http=Api({}).http, fetcher=fetcher, read_pdf=pdf.read_pdf
    )
    assert found == {"title": "T", "text": "Body text.", "truncated": False}


async def test_the_builtin_reader_holds_a_long_page_to_the_budget():
    body = "<p>" + "word " * 50_000 + "</p>"
    fetcher = page_fetcher({"/": httpx.Response(200, html=body)})
    found = await web.read(
        "builtin", "https://example.com/", http=Api({}).http, fetcher=fetcher, read_pdf=pdf.read_pdf
    )
    assert found["truncated"] and len(found["text"]) < web.PAGE_BUDGET + 200
    assert found["text"].endswith("were left out.]")


async def test_the_builtin_reader_reads_a_pdf_it_is_led_to_as_a_pdf():
    document = make_pdf(["The text layer of the document."])
    fetcher = page_fetcher(
        {"/d.pdf": httpx.Response(200, content=document, headers={"content-type": "application/pdf"})}
    )
    found = await web.read(
        "builtin", "https://example.com/d.pdf", http=Api({}).http, fetcher=fetcher,
        read_pdf=pdf.read_pdf,
    )  # fmt: skip
    assert "The text layer of the document." in found["text"]


async def test_jina_reads_a_page_with_or_without_a_key():
    def answer(request):
        assert request.url.path == "/https://example.com/a"
        return httpx.Response(200, json={"data": {"title": "J", "content": "Jina's text"}})

    api = Api({"r.jina.ai": answer})
    found = await web.read(
        "jina", "https://example.com/a", http=api.http, fetcher=page_fetcher({}), read_pdf=pdf.read_pdf
    )
    assert found == {"title": "J", "text": "Jina's text", "truncated": False}
    assert "authorization" not in api.requests[0].headers
    await web.read(
        "jina", "https://example.com/a", http=api.http, fetcher=page_fetcher({}),
        read_pdf=pdf.read_pdf, key=KEY,
    )  # fmt: skip
    assert api.requests[1].headers["authorization"] == f"Bearer {KEY}"


async def test_firecrawl_and_tavily_read_a_page_with_their_keys():
    def firecrawl(request):
        assert request.headers["authorization"] == f"Bearer {KEY}"
        assert json.loads(request.content)["url"] == "https://example.com/a"
        return httpx.Response(200, json={"success": True, "data": {"markdown": "# F", "metadata": {"title": "F"}}})

    def tavily(request):
        assert json.loads(request.content) == {"urls": ["https://example.com/a"]}
        return httpx.Response(200, json={"results": [{"url": "https://example.com/a", "raw_content": "raw"}]})

    api = Api({"api.firecrawl.dev": firecrawl, "api.tavily.com": tavily})
    kwargs = {"http": api.http, "fetcher": page_fetcher({}), "read_pdf": pdf.read_pdf, "key": KEY}
    assert (await web.read("firecrawl", "https://example.com/a", **kwargs))["text"] == "# F"
    assert (await web.read("tavily", "https://example.com/a", **kwargs))["text"] == "raw"
    kwargs["key"] = None
    assert await kind_of(web.read("firecrawl", "https://example.com/a", **kwargs)) == "missing_secret"


@pytest.mark.parametrize("service", ["builtin", "jina", "firecrawl", "tavily"])
async def test_no_reader_takes_an_address_that_is_not_http(service):
    api = Api({})
    found = web.read(
        service, "file:///C:/secret.txt", http=api.http, fetcher=page_fetcher({}),
        read_pdf=pdf.read_pdf, key=KEY,
    )  # fmt: skip
    assert await kind_of(found) == "bad_url"
    assert api.requests == []


@pytest.mark.parametrize("service, host, body", [
    ("brave", "api.search.brave.com", {"error": "unavailable"}), ("brave", "api.search.brave.com", {"web": {"results": "invalid"}}),
    ("tavily", "api.tavily.com", {"error": "unavailable"}), ("exa", "api.exa.ai", {"error": "unavailable"}),
    ("searxng", "search.example", {"error": "unavailable"})])
async def test_an_answer_that_is_no_list_of_results_is_a_failure(service, host, body):
    api = Api({host: httpx.Response(200, json=body)})
    with pytest.raises(ServiceError) as failed:
        await web.search(service, "q", http=api.http, key=KEY, searxng_url="https://search.example")
    assert failed.value.kind == "bad_response"


async def test_the_built_in_reader_takes_a_check_for_a_human_as_a_refusal_not_a_page():
    from raphael_core.services.web import is_search_challenge

    words = "Unfortunately, bots use DuckDuckGo too. Please complete the following challenge."
    assert is_search_challenge("https://html.duckduckgo.com/html/?q=tea", words)
    assert not is_search_challenge("https://news.example/duckduckgo", words)
    assert not is_search_challenge("https://html.duckduckgo.com/html/?q=tea", "Tea results")


@pytest.mark.parametrize("html,expected", [
    ("""<script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Blue",
    "offers":[{"price":"12.50","priceCurrency":"usd","availability":"https://schema.org/OutOfStock"}],
    "image":[{"url":"/photo.jpg"}],"url":"/item","aggregateRating":{"ratingValue":"4.3"}}]}</script>""",
     {"title": "Blue", "price": 12.5, "currency": "USD", "sold_out": True, "rating": 4.3,
      "url": "https://example.com/item", "photo": "https://example.com/photo.jpg"}),
    ("""<meta property="og:title" content="Small"><meta property="product:price:amount" content="0">
    <meta property="product:price:currency" content="EUR"><meta property="product:availability" content="in stock">
    <meta property="og:image" content="http://127.0.0.1/a">""",
     {"title": "Small", "price": 0, "currency": "EUR", "sold_out": False}),
    ("""<script type="application/ld+json">[{"@type":"Product","name":"Green","image":"https://[",
    "offers":{"price":"NaN","priceCurrency":23},"aggregateRating":{"ratingValue":6}}]</script>""", {"title": "Green"}),
    ('<script type="application/ld+json">{</script><meta property="og:title" content="Story">', None),
])
async def test_product_facts_come_only_from_the_page_read(html, expected):
    fetcher = page_fetcher({"/": httpx.Response(200, html=html + "<p>Details</p>")})
    result = await web.read("builtin", "https://example.com/", http=Api({}).http, fetcher=fetcher, read_pdf=pdf.read_pdf)
    assert result.get("product") == expected
    if expected:
        assert not web.needs_rendered_read(result)
        assert web.window(result)["product"] == expected
