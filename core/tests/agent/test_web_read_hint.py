from raphael_core.agent.tools import READ_NEEDS_BROWSER, READ_WITHOUT_BROWSER, Tools
from raphael_core.agent.plugins import PluginResult


class _Services:
    def enabled(self, name):
        return name == "read"

    def read_service(self):
        return "builtin"

    async def read(self, url):
        return "builtin", {"title": "News", "text": "Only the lead paragraph.", "truncated": False}


async def test_a_page_read_without_a_browser_says_to_open_it_when_its_text_stops_short():
    result = await Tools(object(), services=_Services()).web_read("https://news.example/item")
    assert result.ok and result.untrusted
    assert result.data["text"] == "Only the lead paragraph."
    assert result.data["if_incomplete"] == READ_WITHOUT_BROWSER
    assert "open the page in its browser" in READ_WITHOUT_BROWSER


class _LongPage(_Services):
    def __init__(self, size=40_000, truncated=False):
        self.text = "".join(f"{n:05d} " for n in range(size // 6))
        self.truncated = truncated
        self.reads = 0

    async def read(self, url):
        self.reads += 1
        return "builtin", {"title": "Long", "text": self.text, "truncated": self.truncated}


async def test_a_long_page_is_read_in_a_short_first_window_that_says_where_to_read_on():
    from raphael_core.services.web import PAGE_CHARS

    services = _LongPage()
    result = await Tools(object(), services=services).web_read("https://news.example/long")
    data = result.data
    assert result.ok and data["text"] == services.text[:PAGE_CHARS] and PAGE_CHARS <= 12_000
    assert data["truncated"] is True and data["next_offset"] == PAGE_CHARS
    assert data["window"] == {"from": 0, "to": PAGE_CHARS, "of": len(services.text)}
    assert "offset" in data["read_on"] and str(PAGE_CHARS) in data["read_on"]


async def test_reading_on_from_the_offset_gives_the_next_window_and_the_last_one_ends_the_page():
    from raphael_core.services.web import PAGE_CHARS

    services = _LongPage()
    tools = Tools(object(), services=services)
    seen, offset = "", 0
    for _ in range(10):
        data = (await tools.web_read("https://news.example/long", offset)).data
        assert data["text"] == services.text[offset:offset + PAGE_CHARS]
        seen += data["text"]
        if "next_offset" not in data:
            break
        offset = data["next_offset"]
    assert seen == services.text and data["truncated"] is False
    assert data["window"] == {"from": offset, "to": len(services.text), "of": len(services.text)}


async def test_a_short_page_is_given_whole_with_no_window_or_read_on():
    data = (await Tools(object(), services=_Services()).web_read("https://news.example/item")).data
    assert data["text"] == "Only the lead paragraph." and data["truncated"] is False
    assert not {"window", "next_offset", "read_on"} & data.keys()


async def test_a_page_the_service_already_cut_stays_marked_truncated_at_its_last_window():
    data = (await Tools(object(), services=_LongPage(size=5_000, truncated=True)).web_read("https://news.example/long")).data
    assert data["truncated"] is True and "next_offset" not in data


async def test_a_long_rendered_page_is_windowed_too():
    from raphael_core.services.web import PAGE_CHARS

    text = "r" * 40_000
    async def rendered(url):
        return PluginResult(True, text=text)
    data = (await Tools(object(), services=_Services(), rendered_read=rendered).web_read("https://news.example/item", PAGE_CHARS)).data
    assert data["rendered"] and data["text"] == text[PAGE_CHARS:2 * PAGE_CHARS] and data["next_offset"] == 2 * PAGE_CHARS


def test_the_read_offset_is_a_whole_number_of_characters_or_nothing():
    from raphael_core.services.web import read_offset

    assert read_offset({}) == 0 and read_offset({"offset": None}) == 0 and read_offset({"offset": 0}) == 0
    assert read_offset({"offset": 12000}) == 12000
    for bad in (-1, 1.5, "10", True):
        assert read_offset({"offset": bad}) is None


async def test_thin_page_escalates_to_the_member_browser_without_a_paid_reader():
    seen = []
    async def rendered(url):
        seen.append(url)
        return PluginResult(True, text='Rendered article after rejecting nonessential cookies')
    result = await Tools(object(), services=_Services(), rendered_read=rendered).web_read('https://news.example/item')
    assert result.ok and result.untrusted and result.detail == 'member_browser'
    assert result.data['rendered'] and result.data['cookie_policy'] == 'reject_nonessential'
    assert seen == ['https://news.example/item']


async def test_owner_hold_never_becomes_a_rendered_read_success():
    async def held(url): return PluginResult(False, 'owner_holds_control')
    result = await Tools(object(), services=_Services(), rendered_read=held).web_read('https://news.example/item')
    assert result.data['rendered_error'] == 'owner_holds_control'
    assert 'rendered' not in result.data


async def test_a_sleeping_computer_is_not_woken_to_read_a_page_and_the_member_is_told_to_choose():
    async def asleep(url): return PluginResult(False, 'computer_asleep')
    result = await Tools(object(), services=_Services(), rendered_read=asleep).web_read('https://news.example/item')
    assert result.ok and result.data['text'] == 'Only the lead paragraph.'
    assert result.data['rendered_error'] == 'computer_asleep' and 'rendered' not in result.data
    assert result.data['if_incomplete'] == READ_NEEDS_BROWSER != READ_WITHOUT_BROWSER
    assert 'browser_open' in READ_NEEDS_BROWSER and 'asleep' in READ_NEEDS_BROWSER and 'wakes the computer' in READ_NEEDS_BROWSER


async def test_an_unreadable_page_of_a_sleeping_computer_tells_the_member_the_same():
    from raphael_core.services.common import ServiceError
    class Unreadable(_Services):
        async def read(self, url): raise ServiceError('bad_response')
    async def asleep(url): return PluginResult(False, 'computer_asleep')
    result = await Tools(object(), services=Unreadable(), rendered_read=asleep).web_read('https://news.example/item')
    assert not result.ok and result.error == 'bad_response' and result.instruction == READ_NEEDS_BROWSER


async def test_a_declared_product_is_untrusted_and_needs_no_second_reader():
    class Page(_Services):
        async def read(self, url):
            return "builtin", {"title": "Item", "text": "Small", "product": {"title": "Blue", "price": 12}}

    async def unexpected(url):
        raise AssertionError(url)

    result = await Tools(object(), services=Page(), rendered_read=unexpected).web_read("https://example.org/item", searched=True)
    assert result.ok and result.untrusted and result.data["product"] == {"title": "Blue", "price": 12}
