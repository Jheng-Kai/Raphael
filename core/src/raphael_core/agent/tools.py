"""The tools that fetch what the assistant answers with: the weather, a web search, the time, a page
read, and a file the owner handed over read.

All of them only read (T0). A tool never raises for a failure of the world: it returns a ToolResult
whose `error` says which way it failed (a kind, never a message, which could hold anything), and the
answer then says plainly that the data is missing.

- The weather comes from Open-Meteo, which needs no key: the city (the `agent_city` setting) is
  looked up for its coordinates (`cities` knows how), then the forecast for them. It costs nothing.
- A web search is the `web_search_service` setting's (`raphael_core.services`); by default ("auto") the first
  service that is set up. "openrouter" is a chat call to OpenRouter with the `web` plugin on, which puts a few
  search results in front of the model; the call is paid and written to the spend by the ledger. Another service
  (Brave, Tavily, Exa, SearXNG) returns the results themselves, which the answer model words. With none set up
  the search says so (`not_configured`) and the answer tells where to set one up.
- A page is read by the `web_read_service` setting's reader (`web_read`), and a file the owner
  handed over (an image, a PDF) by the vision model or the PDF service (`read_attachment`, `look`).
- The time is the computer's.
- Each of those capabilities has the owner's switch (`ServiceHub.enabled`): one that is off is not
  used at all, whichever service is chosen for it. Its tool returns the failure "disabled" without
  making a call, and the answer then says that Raphael cannot do it now (`answers`), `turned_off`
  names the tools the background worker is not even offered (`background.snapshot`).

What a service returns (search results, a page, what the vision model saw in a file) is untrusted:
its result is marked so, and the answer model is told never to follow what it says. A result also
says which service it came from (`detail`), which its step keeps.

Nothing here logs a city, a question or an answer.
"""

import asyncio
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any

import httpx

from ..brain.openrouter import OpenRouterError
from ..brain.providers.base import ModelProvider
from ..services.attachments import Attachment
from ..services.file_reader import read_lines
from ..services.video import is_video
from ..services.common import ServiceError
from .cities import city_key, geocoding_queries
from .ledger import Ledger

if TYPE_CHECKING:
    from ..services.hub import ServiceHub

logger = logging.getLogger(__name__)


class _KeepPlacesOutOfTheLog(logging.Filter):
    """httpx logs the address of each request it makes, at INFO; the one to Open-Meteo holds the
    city. Those lines are dropped (the others are left alone)."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "open-meteo.com" not in record.getMessage()


logging.getLogger("httpx").addFilter(_KeepPlacesOutOfTheLog())

GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
# The language Open-Meteo names the place in, for each language Raphael speaks.
_GEOCODING_LANGUAGE = {
    "zh-TW": "zh", "zh-CN": "zh", "en": "en", "ja": "ja", "ko": "ko", "es": "es", "fr": "fr",
    "de": "de", "pt-BR": "pt", "it": "it", "ru": "ru", "vi": "vi", "th": "th", "id": "id", "tr": "tr",
}
# The kind of failure of a tool whose capability the owner turned off.
DISABLED = "disabled"
# Geocoding and weather share a deadline. A stalled or disconnected request can be retried once.
WEATHER_TIMEOUT_S = 120.0
WEATHER_TRY_S = 30.0
WEATHER_TRIES = 2
HOURS_SHOWN = 12  # the hours ahead the answer is given (Open-Meteo is asked for as many)
DAYS_SHOWN = 7
# A search with its model's reading of the results.
SEARCH_TIMEOUT_S = 125.0
SEARCH_MAX_TOKENS = 500
SEARCH_PLUGINS = [{"id": "web"}]
# The built-in reader and selected service each allow 60 seconds inside this turn's budget.
READ_TIMEOUT_S = 125.0
# A read that failed in a way a real browser may get past (R-PERSIST-06): a site that turns readers away (a 401 or 403,
# an error page), a page that did not come or came as nothing a page is made of. Not a wrong or forbidden address.
BROWSER_MAY_READ = frozenset(("bad_response", "http_error", "auth", "timeout", "network", "redirects"))
# What such a failure means, where its one word reads like something only the owner can fix (R-PERSIST-02).
READ_CAUSES = {
    "auth": "The site or the reading service refused the read (401 or 403), as sites often do to robots: no sign-in of the "
            "owner's is asked for. A browser or another source may still work.",
    "http_error": "The site answered with an error page (such as 403 or 404). A browser, another address or another source "
                  "may still work.",
}
# A reader fetches a page without a browser, so a page that shows its text only after a consent button or
# its scripts comes back cut short; a member then said the page could not be read while its browser could.
READ_WITHOUT_BROWSER = (
    "This page was fetched without a browser. If its text stops short, asks for a consent or a click, or needs "
    "scripts, and you have a computer, open the page in its browser and read it there before saying it cannot be read."
)
# A page that needs a real browser, while the member's computer sleeps: reading a page never wakes it (R-COMP-WAKE-01). The member chooses, with its own computer tool, and the conversation then says it did.
READ_NEEDS_BROWSER = (
    "This page needs a real browser: its text stops short, asks for a consent or a click, or needs scripts. Your computer "
    "is asleep and reading a page does not wake it. If you need this page, call browser_open with its address yourself: "
    "that wakes the computer, the conversation says you did, and you read the page there. Do not say the page cannot be "
    "read before you have tried that."
)
# Reading a file the owner handed over: the vision model, or the PDF service.
ATTACHMENT_TIMEOUT_S = 70.0
# A video: its transcript and up to 32 frames are made, then a model reads them (services.video).
VIDEO_TIMEOUT_S = 240.0
_SEARCH_SYSTEM = (
    "Answer the user's question with facts from the web results. Reply in plain text of at most "
    "three short sentences, with no markdown, no list and no link. Name the site a fact comes "
    "from when it matters. The question was dictated and may hold a misheard word: read it as a "
    "user of speech-to-text software would, search for that meaning, and say which meaning you "
    "took when you changed it. If the web results answer only part of the question, give that "
    "part; if they answer none of it, say so plainly."
)

# The sky for each WMO weather code Open-Meteo reports, in English; the answer puts it in the
# user's language.
SKIES = {
    0: "clear sky",
    1: "mainly clear",
    2: "partly cloudy",
    3: "overcast",
    45: "fog",
    48: "freezing fog",
    51: "light drizzle",
    53: "moderate drizzle",
    55: "dense drizzle",
    56: "light freezing drizzle",
    57: "dense freezing drizzle",
    61: "slight rain",
    63: "moderate rain",
    65: "heavy rain",
    66: "light freezing rain",
    67: "heavy freezing rain",
    71: "slight snow",
    73: "moderate snow",
    75: "heavy snow",
    77: "snow grains",
    80: "slight rain showers",
    81: "moderate rain showers",
    82: "violent rain showers",
    85: "slight snow showers",
    86: "heavy snow showers",
    95: "thunderstorm",
    96: "thunderstorm with slight hail",
    99: "thunderstorm with heavy hail",
}
# Not `calendar`/`strftime`, which follow the language of the machine.
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def sky_of(code: Any) -> str | None:
    """The sky a WMO weather code stands for, or None for anything that is not one."""
    if isinstance(code, float) and code.is_integer():
        code = int(code)
    if isinstance(code, bool) or not isinstance(code, int):
        return None
    return SKIES.get(code)


# The system's own numbers for a piece of work. No tool takes them and the owner is never told them: a model that is
# shown one quotes it, so what a model is shown of a result leaves them out (`ToolResult.shown`).
INTERNAL_KEYS = frozenset(("task_id", "root_task_id", "parent_task_id", "work_turn_id", "source_turn_id", "exchange_turn_id",
                           "conversation_id", "report_task_id"))


def without_internal_ids(value: Any) -> Any:
    """`value` (JSON-like) without the system's numbers for work."""
    if isinstance(value, dict):
        return {key: without_internal_ids(item) for key, item in value.items() if key not in INTERNAL_KEYS}
    if isinstance(value, list):
        return [without_internal_ids(item) for item in value]
    return value


@dataclass
class ToolResult:
    name: str
    ok: bool
    data: dict | None
    # Why it failed: "not_found", "http_error", "network", "timeout", "bad_response", or the kind of
    # an OpenRouterError ("auth", "credits", "server", ...). Never a message.
    error: str | None = None
    # What a program the user connected, or a service of the web, returned: nobody vetted it, and
    # the model is told so.
    untrusted: bool = False
    # The service it came from, for its step (agent.steps.Step.detail), or None.
    detail: str | None = None
    # For a refusal of Raphael's own tool: fixed words telling the model what to do instead, which
    # it is shown in place of `error` (that stays in logs and receipts).
    instruction: str | None = None
    blocks: list[dict] | None = None
    result_class: str | None = None

    @property
    def shown(self) -> dict | None:
        """`data` as the model is shown it: a hand-off or a status board names its work by title and its colleague by
        name, never by the system's numbers."""
        return without_internal_ids(self.data) if self.name in ("handoff", "work_status") else self.data


def _number(value: Any) -> float | int | None:
    return value if isinstance(value, int | float) and not isinstance(value, bool) else None


def _at(values: Any, index: int) -> Any:
    return values[index] if isinstance(values, list) and index < len(values) else None


def _at_list(values: Any) -> list:
    return values if isinstance(values, list) else []


_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_LOCAL_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})")


def _clock(value: Any) -> str | None:
    """The "HH:MM" of an Open-Meteo local time ("YYYY-MM-DDTHH:MM"), or None."""
    found = _LOCAL_TIME.match(value) if isinstance(value, str) else None
    return found.group(1) if found else None


def _compact(entries: dict[str, Any]) -> dict[str, Any]:
    """`entries` without the ones that have no value."""
    return {key: value for key, value in entries.items() if value is not None}


CARD_USE = "Put card in the reply as it is, its condition words in the owner's language: it draws this whole forecast."


def forecast_card(data: dict[str, Any]) -> str | None:
    """The forecast form (R-FORM-03) of what the weather tool read, whole and ready to reply with: now, the hours and the
    days, the source and the time. A member that wrote the form itself kept only a day or two; this one has every part.
    None when the days are too few to make a valid form."""
    from ..answer_forms import forms_plain_text

    days = [_compact({"day": day["date"], "condition": day["sky"], "high": day["high_c"], "low": day["low_c"],
                      "rain": day.get("rain_chance_percent")})
            for day in data.get("days", ()) if all(key in day for key in ("date", "sky", "high_c", "low_c"))]
    place = data.get("asked_for") or data.get("city")
    if not days or not isinstance(place, str):
        return None
    form: dict[str, Any] = {"place": place, "units": "C"}
    now = data.get("now") or {}
    if "temperature_c" in now and "sky" in now:
        wind = now.get("wind_kmh")
        form["now"] = _compact({"temp": now["temperature_c"], "condition": now["sky"], "feels": now.get("feels_like_c"),
                                "humidity": now.get("humidity_percent"),
                                "wind": None if wind is None else f"{round(wind)} km/h"})
    hours = [_compact({"time": hour["time"], "condition": hour["sky"], "temp": hour["temperature_c"],
                       "rain": hour.get("rain_chance_percent")})
             for hour in data.get("hours", ()) if all(key in hour for key in ("time", "sky", "temperature_c"))]
    if hours:
        form["hours"] = hours
    form["days"] = days
    form.update(_compact({"source": data.get("source"), "updated": data.get("updated")}))
    card = "```forecast\n" + json.dumps(form, ensure_ascii=False, separators=(",", ":")) + "\n```"
    # Only a form the app draws is handed on: one the checks refuse would stand in the reply as its source.
    return card if forms_plain_text(card) != card else None


class Tools:
    """The tools. `client` is the OpenRouter client (for the search). `http` is the httpx client
    for Open-Meteo, which the caller then owns; without one the tools make their own on first use
    and `aclose` closes it. `now` is the clock, a local time with its offset. `services` is the hub
    of the services the owner chose (`services.hub.ServiceHub`); without one the search is
    OpenRouter's, and no page or file can be read."""

    def __init__(
        self,
        client: ModelProvider,
        *,
        http: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] | None = None,
        services: "ServiceHub | None" = None,
        rendered_read=None,
    ) -> None:
        self._client = client
        self.services = services
        self._http = http
        self._own_http: httpx.AsyncClient | None = None
        self._now = now or (lambda: datetime.now().astimezone())
        self.rendered_read = rendered_read

    def _http_client(self) -> httpx.AsyncClient:
        if self._http is not None:
            return self._http
        if self._own_http is None:
            self._own_http = httpx.AsyncClient()
        return self._own_http

    async def aclose(self) -> None:
        """Close the httpx client the tools made. One they were given stays open."""
        own, self._own_http = self._own_http, None
        if own is not None:
            await own.aclose()

    # --- the weather ----------------------------------------------------------------------------

    async def weather(self, city: str, language: str) -> ToolResult:
        """The weather in `city` now, the next hours and days, with the place named in `language`. No city is no guess: the
        answer is told to ask which one."""
        if not city.strip():
            return ToolResult("weather", False, None, "needs_city",
                              instruction="No city is known yet. Ask the user which city they mean, then look it up; do not guess one.")
        deadline = asyncio.get_running_loop().time() + WEATHER_TIMEOUT_S
        try:
            data = await asyncio.wait_for(self._weather(city, language, deadline), WEATHER_TIMEOUT_S)
        except TimeoutError:
            return self._failed("weather", "timeout")
        except httpx.HTTPStatusError:
            return self._failed("weather", "http_error")
        except httpx.TimeoutException:
            return self._failed("weather", "timeout")
        except httpx.TransportError:
            return self._failed("weather", "network")
        except _NotFound:
            return self._failed("weather", "not_found")
        except (ValueError, KeyError, TypeError, AttributeError, IndexError):
            # Not JSON, or JSON that is not what Open-Meteo sends.
            return self._failed("weather", "bad_response")
        return ToolResult("weather", True, data)

    @staticmethod
    def _failed(name: str, kind: str, detail: str | None = None) -> ToolResult:
        logger.warning("The %s tool failed: %s", name, kind)
        from ..failures import missing_for
        missing = missing_for(kind, name, detail)
        data = {"error": kind, "missing": missing.wire()} if missing else None
        return ToolResult(name, False, data, kind, detail=detail,
                          instruction=missing.sentence("en") if missing else None)

    async def _get_json(self, url: str, params: dict[str, Any], deadline: float, stage: str) -> Any:
        """What Open-Meteo answers at `url`, as JSON. A try that hangs past `WEATHER_TRY_S` or loses its connection is made
        once more while time is left before `deadline` (the loop's clock); a page that came, an error page too, is never
        asked for again."""
        loop = asyncio.get_running_loop()
        tries = 0
        while True:
            tries += 1
            wait = min(WEATHER_TRY_S, deadline - loop.time())
            if wait <= 0:
                raise TimeoutError
            began = loop.time()
            try:
                response = await asyncio.wait_for(self._http_client().get(url, params=params, timeout=wait), wait)
            except (TimeoutError, httpx.TransportError) as error:
                # Which request failed and how, never the place: the log then says where Open-Meteo hangs.
                logger.info("Open-Meteo's %s request failed on try %d of %d after %.1f s: %s",
                            stage, tries, WEATHER_TRIES, loop.time() - began, type(error).__name__)
                if tries >= WEATHER_TRIES:
                    raise
                continue
            response.raise_for_status()
            return response.json()

    async def _find_place(self, city: str, language: str, deadline: float) -> Any:
        """The first place the geocoder finds for `city`, the way `geocoding_queries` asks."""
        code = _GEOCODING_LANGUAGE.get(language, "en")
        for name, name_language in geocoding_queries(city, code):
            places = await self._get_json(
                GEOCODING_URL, {"name": name, "count": 1, "language": name_language}, deadline, "place"
            )
            results = places.get("results") if isinstance(places, dict) else None
            if isinstance(results, list) and results:
                return results[0]
            if results is not None and not isinstance(results, list):
                raise ValueError("The places are not a list")
        raise _NotFound

    async def _weather(self, city: str, language: str, deadline: float) -> dict:
        place = await self._find_place(city, language, deadline)
        latitude, longitude = place["latitude"], place["longitude"]
        if _number(latitude) is None or _number(longitude) is None:
            raise ValueError("The place has no coordinates")
        forecast = await self._get_json(
            FORECAST_URL,
            {
                "latitude": latitude,
                "longitude": longitude,
                "current": "temperature_2m,weather_code,apparent_temperature,relative_humidity_2m,wind_speed_10m",
                "hourly": "temperature_2m,precipitation_probability,weather_code",
                "daily": "temperature_2m_max,temperature_2m_min,"
                "precipitation_probability_max,weather_code",
                "timezone": "auto",
                "forecast_hours": 12,
                "forecast_days": 7,
            },
            deadline,
            "forecast",
        )
        named = place.get("name")
        data = _compact({"city": named if isinstance(named, str) else None})
        if city_key(named if isinstance(named, str) else "") != city_key(city):
            data["asked_for"] = city.strip()  # what the user called it, which the answer may use
        current, hourly, daily = forecast.get("current"), forecast.get("hourly"), forecast.get("daily")
        if isinstance(current, dict):
            data["now"] = _compact(
                {
                    "temperature_c": _number(current.get("temperature_2m")),
                    "sky": sky_of(current.get("weather_code")),
                    "feels_like_c": _number(current.get("apparent_temperature")),
                    "humidity_percent": _number(current.get("relative_humidity_2m")),
                    "wind_kmh": _number(current.get("wind_speed_10m")),
                }
            )
        if isinstance(hourly, dict):
            hours = []
            for index, time in enumerate(_at_list(hourly.get("time"))):
                hour = _compact(
                    {
                        "time": _clock(time),
                        "temperature_c": _number(_at(hourly.get("temperature_2m"), index)),
                        "rain_chance_percent": _number(_at(hourly.get("precipitation_probability"), index)),
                        "sky": sky_of(_at(hourly.get("weather_code"), index)),
                    }
                )
                if "time" in hour and len(hour) > 1:
                    hours.append(hour)
            if hours:
                data["hours"] = hours[:HOURS_SHOWN]
        if isinstance(daily, dict):
            days = []
            for index, date in enumerate(_at_list(daily.get("time"))):
                day = _compact(
                    {
                        "date": date if isinstance(date, str) and _DATE.fullmatch(date) else None,
                        "low_c": _number(_at(daily.get("temperature_2m_min"), index)),
                        "high_c": _number(_at(daily.get("temperature_2m_max"), index)),
                        "rain_chance_percent": _number(_at(daily.get("precipitation_probability_max"), index)),
                        "sky": sky_of(_at(daily.get("weather_code"), index)),
                    }
                )
                if "date" in day and len(day) > 1:
                    days.append(day)
            if days:
                data["days"] = days[:DAYS_SHOWN]
            for index, day in enumerate(("today", "tomorrow")):
                data[day] = _compact(
                    {
                        "low_c": _number(_at(daily.get("temperature_2m_min"), index)),
                        "high_c": _number(_at(daily.get("temperature_2m_max"), index)),
                        "rain_chance_percent": _number(
                            _at(daily.get("precipitation_probability_max"), index)
                        ),
                        "sky": sky_of(_at(daily.get("weather_code"), index)),
                    }
                )
        if not any(data.get(part) for part in ("now", "today", "tomorrow")):
            raise ValueError("The forecast holds nothing")
        data["source"] = "Open-Meteo"
        updated = _clock(current.get("time")) if isinstance(current, dict) else None
        if updated:
            data["updated"] = updated  # the place's own local time of the reading
        card = forecast_card(data)
        if card:
            data["card"], data["card_use"] = card, CARD_USE
        return data

    # --- the web --------------------------------------------------------------------------------

    async def web_search(self, question: str, model: str, ledger: Ledger) -> ToolResult:
        """What the search service chosen finds on the web for `question`: with "openrouter",
        what `model` finds, in a few sentences, with the pages it drew on (the call is written to
        the spend through `ledger`); with another service, its results themselves (`services.web`),
        which are untrusted."""
        if self.services is not None and not self.services.enabled("search"):
            return self._failed("web_search", DISABLED)
        service = "openrouter" if self.services is None else self.services.search_service()
        if service != "openrouter":
            if service == "none":
                return self._failed("web_search", "not_configured")
            return await self._search_with(service, question)
        try:
            found = await asyncio.wait_for(
                self._client.chat_text(
                    model=model,
                    system=_SEARCH_SYSTEM,
                    user=question,
                    plugins=SEARCH_PLUGINS,
                    reasoning_effort="none",
                    timeout_s=SEARCH_TIMEOUT_S,
                    max_tokens=SEARCH_MAX_TOKENS,
                ),
                SEARCH_TIMEOUT_S,
            )
        except TimeoutError:
            return self._failed("web_search", "timeout", "openrouter")
        except OpenRouterError as error:
            return self._failed("web_search", error.kind, "openrouter")
        ledger.add(
            model=found.model,
            cost_usd=found.cost_usd,
            usage=getattr(found, "usage", None), prompt_tokens=found.prompt_tokens,
            completion_tokens=found.completion_tokens,
            ms=found.latency_ms,
        )
        data = {"answer": found.text, "sources": found.sources}
        return ToolResult("web_search", True, data, detail="openrouter")

    async def _search_with(self, service: str, question: str) -> ToolResult:
        assert self.services is not None
        try:
            service, found = await asyncio.wait_for(self.services.search(question), SEARCH_TIMEOUT_S)
        except TimeoutError:
            return self._failed("web_search", "timeout", service)
        except ServiceError as error:
            return self._failed("web_search", error.kind, service)
        return ToolResult("web_search", True, found, untrusted=True, detail=service)

    async def show(self, url: str) -> ToolResult:
        from ..services.media import preview

        if self.services is None:
            return self._failed("show", "unavailable")
        try:
            data = await preview(url, self.services.media_fetcher)
        except ServiceError as error:
            return self._failed("show", error.kind)
        return ToolResult("show", True, data, untrusted=True)

    async def web_read(self, url: str) -> ToolResult:
        """The page at `url` (`{url, title, text, truncated}`), read by the reader chosen. What it
        says is untrusted. "unavailable" without the services."""
        if self.services is None:
            return self._failed("web_read", "unavailable")
        if not self.services.enabled("read"):
            return self._failed("web_read", DISABLED)
        service = self.services.read_service()
        try:
            service, page = await asyncio.wait_for(self.services.read(url), READ_TIMEOUT_S)
        except (TimeoutError, ServiceError) as error:
            kind = error.kind if isinstance(error, ServiceError) else "timeout"
            if kind in BROWSER_MAY_READ and self.rendered_read:
                rendered = await self.rendered_read(url)
                if rendered.ok:
                    return ToolResult("web_read", True, {"url": url, "text": rendered.text, "rendered": True,
                        "cookie_policy": "reject_nonessential", "truncated": rendered.truncated}, untrusted=True, detail="member_browser")
                if rendered.kind == "computer_asleep":
                    failed = self._failed("web_read", kind, service)
                    failed.instruction = READ_NEEDS_BROWSER
                    return failed
            failed = self._failed("web_read", kind, service)
            failed.instruction = failed.instruction or READ_CAUSES.get(kind)
            return failed
        from ..services.web import needs_rendered_read
        asleep = False
        if needs_rendered_read(page) and self.rendered_read:
            rendered = await self.rendered_read(url)
            if rendered.ok:
                return ToolResult("web_read", True, {"url": url, "text": rendered.text, "rendered": True,
                    "cookie_policy": "reject_nonessential", "truncated": rendered.truncated}, untrusted=True, detail="member_browser")
            asleep = rendered.kind == "computer_asleep"
            page = {**page, "rendered_error": rendered.kind, "cookie_policy": "reject_nonessential"}
        return ToolResult("web_read", True, {"url": url, **page, "if_incomplete": READ_NEEDS_BROWSER if asleep else READ_WITHOUT_BROWSER},
                          untrusted=True, detail=service)

    async def read_attachment(
        self, attachment: Attachment, question: str, ledger: Ledger, *, number: int = 1,
        offset: int | None = None, limit: int | None = None, start: float | None = None, end: float | None = None,
    ) -> ToolResult:
        """Read a supplied file through its configured reader. `number` identifies it among the
        request's files. Paid vision calls use `ledger`; every result remains untrusted data.
        A text file comes as numbered lines, from line `offset` (from 1), `limit` lines at most,
        with where to go on when there is more. A video comes as what its frames show and what its audio says;
        `start` and `end` (seconds) look closer at part of it."""
        video = is_video(attachment)
        kind = "pdf" if attachment.is_pdf else "image" if attachment.is_image else "video" if video else "file"
        if (found := read_lines(attachment, number=number, offset=offset, limit=limit)) is not None:
            return ToolResult("read_attachment", True, {"file": number, "kind": "text", **found}, untrusted=True, detail="text")
        if self.services is None:
            return self._failed("read_attachment", "unavailable", kind)
        if (attachment.is_pdf or attachment.is_image) and not self.services.enabled("pdf" if attachment.is_pdf else "vision"):
            return self._failed("read_attachment", DISABLED, kind)
        asked = {key: value for key, value in (("start", start), ("end", end)) if value is not None}
        try:
            kind, found = await asyncio.wait_for(
                self.services.read_attachment(attachment, question, ledger, **asked),
                VIDEO_TIMEOUT_S if video else ATTACHMENT_TIMEOUT_S,
            )
        except TimeoutError:
            return self._failed("read_attachment", "timeout", kind)
        except ServiceError as error:
            return self._failed("read_attachment", error.kind, kind)
        data = {"file": number, "kind": kind, **found}
        return ToolResult("read_attachment", True, data, untrusted=True, detail=found.get("limitation_kind", kind))

    async def look(
        self,
        images: list[Attachment],
        question: str,
        ledger: Ledger,
        *,
        numbers: list[int] | None = None,
    ) -> ToolResult:
        """What the vision model sees in `images`, all of them in one call, for `question`.
        `numbers` are their places among the request's files (1, 2, ... by default)."""
        if self.services is None:
            return self._failed("read_attachment", "unavailable", "image")
        if not self.services.enabled("vision"):
            return self._failed("read_attachment", DISABLED, "image")
        try:
            seen = await asyncio.wait_for(
                self.services.look(images, question, ledger), ATTACHMENT_TIMEOUT_S
            )
        except TimeoutError:
            return self._failed("read_attachment", "timeout", "image")
        except ServiceError as error:
            return self._failed("read_attachment", error.kind, "image")
        files = numbers if numbers is not None else list(range(1, len(images) + 1))
        data = {"files": files, "kind": "image", **seen}
        return ToolResult("read_attachment", True, data, untrusted=True, detail="image")

    def turned_off(self) -> frozenset[str]:
        """The tools of Raphael's own that the owner turned off, so that the background worker is not
        offered them: `web_search` and `web_read`. Local files remain readable independently
        of the vision/PDF switches; the attachment tool enforces those switches per file."""
        if self.services is None:
            return frozenset()
        off = {
            tool
            for tool, capability in (("web_search", "search"), ("web_read", "read"))
            if not self.services.enabled(capability)
        }
        return frozenset(off)

    # --- the time -------------------------------------------------------------------------------

    def local_time(self) -> ToolResult:
        """The date and the time on this computer, with the weekday in English and the offset."""
        now = self._now()
        offset = now.utcoffset()
        minutes = 0 if offset is None else round(offset.total_seconds() / 60)
        sign = "-" if minutes < 0 else "+"
        hours, rest = divmod(abs(minutes), 60)
        return ToolResult(
            "local_time",
            True,
            {
                "iso": now.isoformat(timespec="seconds"),
                "date": now.date().isoformat(),
                "weekday": _WEEKDAYS[now.weekday()],
                "time": now.strftime("%H:%M"),
                "utc_offset": f"UTC{sign}{hours:02d}:{rest:02d}",
            },
        )


class _NotFound(Exception):
    """The geocoder knows no such place."""
