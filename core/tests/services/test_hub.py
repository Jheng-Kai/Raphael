import logging

import keyring
import pytest

from raphael_core import keychain
from raphael_core.brain.catalog import parse_catalog
from raphael_core.brain.secrets import MemoryKeyStore
from raphael_core.brain.service import Brain
from raphael_core.brain.settings import SettingsStore
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.router import Router
from raphael_core.services.hub import ServiceHub, offline_transport
from raphael_core.services.keys import credential_keys, memory_keys
from raphael_core.services.urls import SeenUrls, page_key, urls_in

from brain.test_catalog import RECORDED, Clock, FakeModelsClient, edited

KEY = "BSA-the-owners-brave-key-0123456789"


@pytest.mark.parametrize("model", ["cli:codex:gpt-5.6-terra?effort=high", "cli:claude", "cli:gemini"])
async def test_a_subscription_answer_reads_images_only_on_a_model_chosen_for_them(rig, model):
    rig.settings.set("agent_model", model)
    assert rig.hub.vision_model()[0] == ""
    rig.settings.set("vision_model", "anthropic/claude-haiku-5.5")
    assert rig.hub.vision_model()[0] == "anthropic/claude-haiku-5.5"


def test_explicit_local_vision_model_keeps_its_provider(rig):
    rig.settings.set("agent_model", "@office:answer")
    assert rig.hub.vision.model()[0] == "@office:answer"
    rig.settings.set("vision_model", "@office:llava")
    assert rig.hub.vision.model() == ("@office:llava", None)


class Rig:
    def __init__(self, conn, models=None):
        self.settings = SettingsStore(conn)
        self.keys = memory_keys()
        self.hub = ServiceHub(
            conn, object(), self.keys, models=models, transport=offline_transport()
        )
        self.rpc = Router()
        self.hub.register(self.rpc)

    async def call(self, method, params=None):
        return await self.rpc.call(method, params)


@pytest.fixture
def rig(conn):
    return Rig(conn, models=lambda: parse_catalog(RECORDED))


def option(view, service):
    return next(o for o in view["options"] if o["id"] == service)


async def test_the_status_says_what_is_chosen_and_what_each_service_needs(rig):
    status = await rig.call("services.status")
    assert status == {
        "search": {
            "enabled": True,
            "service": "exa-free",
            "choice": "auto",
            "options": [
                {"id": "openrouter", "needs_key": False, "has_key": False, "key_optional": False},
                {"id": "brave", "needs_key": True, "has_key": False, "key_optional": False},
                {"id": "tavily", "needs_key": True, "has_key": False, "key_optional": False},
                {"id": "exa", "needs_key": True, "has_key": False, "key_optional": False},
                {"id": "searxng", "needs_key": False, "has_key": False, "key_optional": False,
                 "url_set": False},
            ],
        },
        "read": {
            "enabled": True,
            "service": "builtin",
            "options": [
                {"id": "builtin", "needs_key": False, "has_key": False, "key_optional": False},
                {"id": "jina", "needs_key": False, "has_key": False, "key_optional": True},
                {"id": "firecrawl", "needs_key": True, "has_key": False, "key_optional": False},
                {"id": "tavily", "needs_key": True, "has_key": False, "key_optional": False},
            ],
        },
        "pdf": {
            "enabled": True,
            "service": "builtin",
            "options": [
                {"id": "builtin", "needs_key": False, "has_key": False, "key_optional": False},
                {"id": "openrouter", "needs_key": False, "has_key": False, "key_optional": False},
            ],
        },
        "vision": {
            "enabled": True,
            "model": "",
            "resolved_model": "",
            "supports_images": None,
        },
    }  # fmt: skip


async def test_with_no_choice_the_search_is_the_first_service_that_is_set_up(conn):
    ready = []
    rig = Rig(conn, models=lambda: parse_catalog(RECORDED))
    rig.hub._openrouter_ready = lambda: bool(ready)
    status = await rig.call("services.status")
    assert rig.settings.get("web_search_service") == "auto"
    assert status["search"]["service"] == "exa-free"
    ready.append(True)
    assert (await rig.call("services.status"))["search"]["service"] == "openrouter"
    rig.settings.set("searxng_url", "http://192.168.1.20:8080")
    assert (await rig.call("services.status"))["search"]["service"] == "searxng"
    rig.keys.set("exa", KEY)
    assert (await rig.call("services.status"))["search"]["service"] == "exa"
    rig.keys.set("brave", KEY)
    assert (await rig.call("services.status"))["search"]["service"] == "brave"
    rig.settings.set("web_search_service", "openrouter")
    ready.clear()
    assert (await rig.call("services.status"))["search"]["service"] == "openrouter"


def test_the_order_is_the_owners_choice_then_what_is_set_up_then_the_free_ones(rig):
    assert rig.hub.search_order() == ("exa-free", "parallel-free")
    rig.keys.set("tavily", KEY)
    assert rig.hub.search_order() == ("tavily", "exa-free", "parallel-free")
    rig.settings.set("web_search_service", "brave")
    assert rig.hub.search_order() == ("brave", "tavily", "exa-free", "parallel-free")


def test_a_failed_search_never_moves_to_a_bill_on_openrouter(rig):
    rig.hub._openrouter_ready = lambda: True
    assert rig.hub.search_order() == ("openrouter", "exa-free", "parallel-free")
    assert rig.hub.search_order(api=False) == ("exa-free", "parallel-free")
    rig.keys.set("tavily", KEY)
    assert "openrouter" not in rig.hub.search_order()
    rig.settings.set("web_search_service", "brave")
    assert "openrouter" not in rig.hub.search_order()


def test_the_owners_own_search_server_is_never_left_for_another_service(rig):
    rig.keys.set("brave", KEY)
    rig.settings.set("searxng_url", "http://192.168.1.20:8080")
    rig.settings.set("web_search_service", "searxng")
    assert rig.hub.search_order() == ("searxng",)


async def test_a_search_link_of_google_leads_to_the_page_it_stands_for(rig):
    import httpx

    from raphael_core.services.fetch import PageFetcher
    from raphael_core.services.hub import SEARCH_REDIRECT

    def answer(request):
        if request.url.path.endswith("/lost"):
            return httpx.Response(404)
        if request.url.path.endswith("/inside"):
            return httpx.Response(302, headers={"location": "http://router.example/private"})
        return httpx.Response(302, headers={"location": "https://www.example.com/page"})

    async def resolve(host, port):
        return ["192.168.1.1" if host == "router.example" else "93.184.216.34"]

    rig.hub.fetcher = PageFetcher(resolver=resolve, transport=httpx.MockTransport(answer))
    pages = [{"title": "a", "url": SEARCH_REDIRECT + "one"}, {"title": "b", "url": SEARCH_REDIRECT + "lost"}, {"title": "c", "url": "https://c.example/"},
             {"title": "d", "url": SEARCH_REDIRECT + "inside"}]
    assert [page["url"] for page in await rig.hub.landings(pages)] == [
        "https://www.example.com/page", SEARCH_REDIRECT + "lost", "https://c.example/", SEARCH_REDIRECT + "inside"]


async def test_a_failed_search_on_the_owners_own_server_sends_the_words_nowhere_else(rig):
    from raphael_core.agent.tools import Tools

    rig.settings.set("searxng_url", "http://192.168.1.20:8080")
    rig.settings.set("web_search_service", "searxng")
    result = await Tools(object(), services=rig.hub).web_search("private phrase", "fake", None)
    assert not result.ok and list(result.data["tried"]) == ["searxng"] and "search_url" not in result.data
    assert "duckduckgo" not in result.instruction.lower() and "do not search anywhere else" in result.instruction


async def test_a_search_that_no_service_answers_points_to_a_results_page_and_says_why(conn):
    from raphael_core.agent.tools import Tools

    rig = Rig(conn, models=lambda: parse_catalog(RECORDED))
    result = await Tools(object(), services=rig.hub).web_search("anything", "fake", None)
    assert not result.ok and result.error == "network"
    assert "web_read" in result.instruction and "browser_open" in result.instruction
    assert "Exa (free): it could not be reached" in result.instruction
    assert result.data == {"search_url": "https://html.duckduckgo.com/html/?q=anything",
                           "tried": {"exa-free": "network", "parallel-free": "network"}}


async def test_the_status_follows_the_settings(rig, conn):
    rig.settings.set("web_search_service", "searxng")
    rig.settings.set("searxng_url", "http://192.168.1.20:8080")
    rig.settings.set("web_read_service", "tavily")
    rig.settings.set("pdf_service", "openrouter")
    rig.settings.set("vision_model", "anthropic/claude-haiku-5.5")
    status = await rig.call("services.status")
    assert status["search"]["service"] == "searxng"
    assert option(status["search"], "searxng")["url_set"] is True
    assert (status["read"]["service"], status["pdf"]["service"]) == ("tavily", "openrouter")
    assert status["vision"] == {
        "enabled": True,
        "model": "anthropic/claude-haiku-5.5",
        "resolved_model": "anthropic/claude-haiku-5.5",
        "supports_images": True,
    }


async def test_whether_a_model_reads_images_is_unknown_without_the_list(conn):
    rig = Rig(conn, models=lambda: None)
    assert (await rig.call("services.status"))["vision"]["supports_images"] is None


async def test_a_model_the_list_says_reads_no_images_is_said_so(conn):
    text_only = {"input_modalities": ["text"], "output_modalities": ["text"]}
    listed = parse_catalog(edited("openai/gpt-6-luna", architecture=text_only))
    rig = Rig(conn, models=lambda: listed)
    rig.settings.set("agent_model", "openai/gpt-6-luna")
    assert (await rig.call("services.status"))["vision"]["supports_images"] is False


async def test_a_key_is_stored_trimmed_never_answered_and_never_logged(rig, caplog):
    caplog.set_level(logging.DEBUG)
    reply = await rig.call("services.set_key", {"service": "brave", "key": f"  {KEY}\n"})
    assert reply == {"ok": True}
    assert rig.keys.get("brave") == KEY
    status = await rig.call("services.status")
    assert option(status["search"], "brave")["has_key"] is True
    assert KEY not in str(status) and KEY not in caplog.text
    assert await rig.call("services.clear_key", {"service": "brave"}) == {"ok": True}
    assert rig.keys.get("brave") is None
    assert KEY not in caplog.text


async def test_tavily_has_one_key_for_its_search_and_its_reader(rig):
    await rig.call("services.set_key", {"service": "tavily", "key": "tvly-1"})
    status = await rig.call("services.status")
    assert option(status["search"], "tavily")["has_key"] and option(status["read"], "tavily")["has_key"]


@pytest.mark.parametrize(
    ("key", "kind"),
    [("   ", "blank"), ("two words", "characters"),
     ("line\x00break", "characters")],
)  # fmt: skip
async def test_a_key_that_is_none_is_refused_by_its_kind_and_not_echoed(rig, key, kind, caplog):
    with pytest.raises(RpcError) as caught:
        await rig.call("services.set_key", {"service": "exa", "key": key})
    assert caught.value.code == INVALID_PARAMS and caught.value.data == {"kind": kind}
    if key.strip():
        assert key not in caught.value.message and key not in caplog.text
    assert rig.keys.get("exa") is None


async def test_a_service_key_longer_than_five_hundred_characters_is_saved(rig):
    await rig.call("services.set_key", {"service": "exa", "key": "k" * 640})
    assert rig.keys.has("exa")


@pytest.mark.parametrize("service", ["openrouter", "searxng", "builtin", "nonsense", None, 3])
async def test_only_a_keyed_service_has_a_key(rig, service):
    with pytest.raises(RpcError) as caught:
        await rig.call("services.set_key", {"service": service, "key": KEY})
    assert caught.value.code == INVALID_PARAMS and KEY not in caught.value.message
    with pytest.raises(RpcError):
        await rig.call("services.clear_key", {"service": service})


def test_each_key_is_a_credential_of_its_own_in_the_vault():
    keys = credential_keys()
    keys.set("brave", "b-key")
    keys.set("jina", "j-key")
    keys.set("brave", "b-key-2")
    assert keyring.get_password("Raphael service brave", "key") == "b-key-2"
    assert keyring.get_password("Raphael service jina", "key") == "j-key"
    keys.clear("brave")
    assert keyring.get_password("Raphael service brave", "key") is None and keys.get("brave") is None


def test_a_key_store_that_fails_reads_as_no_key(caplog):
    class Broken(MemoryKeyStore):
        def get(self):
            raise RuntimeError(f"vault said {KEY}")

    from raphael_core.services.keys import ServiceKeys

    keys = ServiceKeys(lambda service: Broken())
    assert keys.get("brave") is None and KEY not in caplog.text


async def test_a_keychain_refusal_is_told_as_its_own_kind_when_a_service_key_is_saved_or_removed(rig, monkeypatch):
    def refused(*args):
        raise keychain.Refused(f"refused {KEY}")

    monkeypatch.setattr(rig.keys, "set", refused)
    monkeypatch.setattr(rig.keys, "clear", refused)
    for method, params in (("set_key", {"service": "brave", "key": KEY}), ("clear_key", {"service": "brave"})):
        with pytest.raises(RpcError) as caught:
            await rig.call(f"services.{method}", params)
        assert "keychain_refused" in caught.value.message and KEY not in caught.value.message
        assert caught.value.data == {"kind": "keychain"}


KEY_WITH_SPACE = "brave-the-owners-key-0123456789abcdef"


async def test_a_key_with_a_space_in_it_is_refused_by_a_kind_and_never_echoed(rig):
    with pytest.raises(RpcError) as caught:
        await rig.call("services.set_key", {"service": "brave", "key": f"has a space {KEY_WITH_SPACE}"})
    assert caught.value.code == INVALID_PARAMS and KEY_WITH_SPACE not in caught.value.message


@pytest.mark.parametrize(
    ("key", "good", "bad"),
    [
        ("web_search_service", ["auto", "openrouter", "brave", "tavily", "exa", "searxng"], ["google", ""]),
        ("web_read_service", ["builtin", "jina", "firecrawl", "tavily"], ["brave", "Builtin"]),
        ("pdf_service", ["builtin", "openrouter"], ["pypdf"]),
    ],
)
def test_a_service_is_one_of_its_choices(conn, key, good, bad):
    settings = SettingsStore(conn)
    for value in good:
        settings.set(key, value)
        assert settings.get(key) == value
    for value in bad:
        with pytest.raises(ValueError):
            settings.set(key, value)
    with pytest.raises(TypeError):
        settings.set(key, 1)


def test_the_address_of_searxng_is_http_or_https_or_none(conn):
    settings = SettingsStore(conn)
    settings.set("searxng_url", "  https://search.example.org/  ")
    assert settings.get("searxng_url") == "https://search.example.org/"
    settings.set("searxng_url", "")
    assert settings.get("searxng_url") == ""
    for bad in ("ftp://x.org", "javascript:alert(1)", "search.example.org", "http://", "http://a b/",
                "https://" + "a" * 400 + ".org"):  # fmt: skip
        with pytest.raises(ValueError):
            settings.set("searxng_url", bad)


def test_the_vision_model_is_a_model_id_or_none(conn):
    settings = SettingsStore(conn)
    settings.set("vision_model", " openai/gpt-6-luna ")
    assert settings.get("vision_model") == "openai/gpt-6-luna"
    settings.set("vision_model", "")
    assert settings.get("vision_model") == ""
    with pytest.raises(ValueError):
        settings.set("vision_model", "has space")


async def test_choosing_the_vision_model_takes_one_of_the_list_that_reads_images(conn):
    text_only = {"input_modalities": ["text"], "output_modalities": ["text"]}
    client = FakeModelsClient()
    client.reply = edited("anthropic/claude-haiku-5.5", architecture=text_only)
    rpc = Router()
    Brain(conn, client, MemoryKeyStore(), now_ms=Clock()).register(rpc)
    await rpc.call("models.catalog", {})

    async def choose(model):
        return (await rpc.call("settings.set", {"key": "vision_model", "value": model}))["settings"]

    assert (await choose("google/gemini-3.1-flash-lite"))["vision_model"] == "google/gemini-3.1-flash-lite"
    assert (await choose(""))["vision_model"] == ""
    for model, reason in (("anthropic/claude-haiku-5.5", "no_image_input"), ("x/unknown", "OpenRouter")):
        with pytest.raises(RpcError) as caught:
            await choose(model)
        assert caught.value.code == INVALID_PARAMS and reason in caught.value.message


def test_the_addresses_of_a_text_without_the_punctuation_around_them():
    text = (
        "看看 https://example.com/a?b=1。還有(https://en.wikipedia.org/wiki/Foo_(bar)) 和 "
        "「http://x.org/p」, https://example.com/a?b=1 again, and ftp://no.org"
    )
    assert urls_in(text) == [
        "https://example.com/a?b=1",
        "https://en.wikipedia.org/wiki/Foo_(bar)",
        "http://x.org/p",
    ]
    assert urls_in(text, 2) == ["https://example.com/a?b=1", "https://en.wikipedia.org/wiki/Foo_(bar)"]


def test_an_address_is_seen_exactly_or_as_the_same_page():
    seen = SeenUrls(["Read https://Example.com/docs/page?x=1#top please"])
    assert seen.seen("https://Example.com/docs/page?x=1#top")
    assert seen.seen("https://example.com/docs/page")
    assert seen.seen("https://example.com:443/docs/page?other=2")
    assert not seen.seen("https://example.com/docs/other")
    assert not seen.seen("http://example.com/docs/page")
    assert not seen.seen("https://evil.example/docs/page")
    assert page_key("not a url") is None
