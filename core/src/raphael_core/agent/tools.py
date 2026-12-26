import asyncio
import base64
import json
import logging
import math
import re
import threading
import time
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

import httpx

from .. import __version__
from ..answer_forms import MAP_KINDS, _words, map_url
from ..brain.openrouter import OpenRouterError
from ..brain.providers.base import ModelProvider
from ..brain.settings import api_model
from ..failures import redact_text_fields
from ..services.attachments import Attachment
from ..services.file_reader import read_lines
from ..services.video import is_video
from ..services.common import HELPER_FAILURES, ServiceError
from ..worker.makeup import text_parts
from .cities import city_key, geocoding_queries
from .ledger import Ledger

if TYPE_CHECKING:
    from ..services.hub import ServiceHub

logger = logging.getLogger(__name__)


class _KeepPlacesOutOfTheLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        return "open-meteo.com" not in message and "nominatim.openstreetmap.org" not in message


logging.getLogger("httpx").addFilter(_KeepPlacesOutOfTheLog())

GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
MAP_USER_AGENT = f"Raphael/{__version__}"
MAP_TIMEOUT_S = 90.0
_MAP_LOCK = threading.Lock()
_MAP_CACHE: dict[tuple[str, str], tuple[float, float, str] | None] = {}
_last_map_request = -math.inf
_GEOCODING_LANGUAGE = {
    "zh-TW": "zh", "zh-CN": "zh", "en": "en", "ja": "ja", "ko": "ko", "es": "es", "fr": "fr",
    "de": "de", "pt-BR": "pt", "it": "it", "ru": "ru", "vi": "vi", "th": "th", "id": "id", "tr": "tr",
}
DISABLED = "disabled"
WEATHER_TIMEOUT_S = 120.0
WEATHER_TRY_S = 30.0
WEATHER_TRIES = 2
HOURS_SHOWN = 12
DAYS_SHOWN = 7
SEARCH_TIMEOUT_S = 125.0
SEARCH_MAX_TOKENS = 500
SEARCH_PLUGINS = [{"id": "web"}]
READ_TIMEOUT_S = 125.0
ELSEWHERE_TIMEOUT_S = 30.0
BROWSER_MAY_READ = HELPER_FAILURES | {"bad_response", "redirects", "not_found"}
HELPER_CANNOT = "Tell the owner in one plain sentence that you could not do this."
SHOWN = "The pictures themselves are attached to this result."
READ_CAUSES = {
    "auth": "The site or the reading service refused the read (401 or 403), as sites often do to robots: no sign-in of the "
            "owner's is asked for. " + HELPER_CANNOT,
    "http_error": "The site answered with an error page (such as 403 or 404). " + HELPER_CANNOT,
}
READ_WITHOUT_BROWSER = (
    "This page was fetched without a browser. If its text stops short, asks for a consent or a click, or needs "
    "scripts, and you have a computer, open the page in its browser and read it there before saying it cannot be read."
)
OPEN_IN_BROWSER = "call browser_open with its address"
SEARCH_PAGE = "https://html.duckduckgo.com/html/?"
SEARCH_SETTINGS = "Settings > Tools > Services > Web search"
READ_NEEDS_BROWSER = (
    "This page needs a real browser: its text stops short, asks for a consent or a click, or needs scripts. Your computer "
    f"is asleep and reading a page does not wake it. If you need this page, {OPEN_IN_BROWSER} yourself: "
    "that wakes the computer, the conversation says you did, and you read the page there. Do not say the page cannot be "
    "read before you have tried that."
)
ATTACHMENT_TIMEOUT_S = 70.0
VIDEO_TIMEOUT_S = 240.0
_SEARCH_SYSTEM = (
    "Answer the user's question with facts from the web results. Reply in plain text of at most "
    "three short sentences, with no markdown, no list and no link. Name the site a fact comes "
    "from when it matters. The question was dictated and may hold a misheard word: read it as a "
    "user of speech-to-text software would, search for that meaning, and say which meaning you "
    "took when you changed it. If the web results answer only part of the question, give that "
    "part; if they answer none of it, say so plainly."
)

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
_WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def sky_of(code: Any) -> str | None:
    if isinstance(code, float) and code.is_integer():
        code = int(code)
    if isinstance(code, bool) or not isinstance(code, int):
        return None
    return SKIES.get(code)


INTERNAL_KEYS = frozenset(("task_id", "root_task_id", "parent_task_id", "work_turn_id", "source_turn_id", "exchange_turn_id",
                           "conversation_id", "report_task_id"))


def without_internal_ids(value: Any) -> Any:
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
    error: str | None = None
    untrusted: bool = False
    detail: str | None = None
    instruction: str | None = None
    blocks: list[dict] | None = None
    result_class: str | None = None
    context_limit: int | None = None
    file_preview: tuple[str, str] | None = None
    note: str = ""

    @property
    def shown(self) -> dict | None:
        return without_internal_ids(self.data) if self.name in ("handoff", "work_status") else self.data


RESULT_READ_CHARS = 4000
RESULT_READER = {
    "type": "function",
    "function": {
        "name": "read_attachment",
        "description": "Read a saved tool result of this conversation by its file ID and character range.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "offset": {"type": "integer", "description": "First character, from 1."},
                "limit": {"type": "integer", "description": f"Number of characters, at most {RESULT_READ_CHARS}."},
            },
            "required": ["id"],
        },
    },
}


def picture(image: Attachment) -> dict:
    return {"type": "image", "data": base64.b64encode(image.data).decode("ascii"), "mimeType": image.mime}


def read_result_attachment(attachment_store, arguments):
    from ..protocol import RpcError

    name = "read_attachment"
    offset, limit = arguments.get("offset", 1), arguments.get("limit", RESULT_READ_CHARS)
    if ("index" in arguments or type(offset) is not int or offset < 1
            or type(limit) is not int or limit < 1):
        return ToolResult(name, False, None, "bad_arguments",
                          instruction="Use the result file's id with offset and limit in characters, starting at 1.")
    if attachment_store is not None:
        try:
            data = attachment_store.read_tool_result(arguments["id"], offset, min(limit, RESULT_READ_CHARS))
            return ToolResult(name, True, data, untrusted=True, detail="text")
        except (RpcError, OSError, UnicodeError):
            pass
    return ToolResult(name, False, None, "unavailable")


def _number(value: Any) -> float | int | None:
    return value if isinstance(value, int | float) and not isinstance(value, bool) else None


def _at(values: Any, index: int) -> Any:
    return values[index] if isinstance(values, list) and index < len(values) else None


def _at_list(values: Any) -> list:
    return values if isinstance(values, list) else []


_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_LOCAL_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})")


def _clock(value: Any) -> str | None:
    found = _LOCAL_TIME.match(value) if isinstance(value, str) else None
    return found.group(1) if found else None


def _compact(entries: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in entries.items() if value is not None}


CARD_USE = "Put card in the reply as it is, its condition words in the owner's language: it draws this whole forecast."
BESIDE_CARD = " Add only a sentence or two and your pick where useful. Never repeat the items."
MAP_CARD_USE = "Put card in the reply as it is: it draws these places on a map. Never write a map block or coordinates yourself." + BESIDE_CARD


def forecast_card(data: dict[str, Any]) -> str | None:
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
    return card if forms_plain_text(card) != card else None


def _valid_map_place(place: Any) -> bool:
    return (isinstance(place, dict) and place.keys() <= {"label", "query", "kind", "line", "url"}
            and _words(place.get("label")) and _words(place.get("query"))
            and place.get("kind", "pin") in MAP_KINDS and ("line" not in place or _words(place["line"])))


def _map_match(results: Any) -> tuple[float, float, str] | None:
    if not isinstance(results, list):
        raise ValueError("The places are not a list")
    if not results:
        return None
    match = results[0]
    lat, lng, name = match["lat"], match["lon"], match["display_name"]
    if isinstance(lat, bool) or isinstance(lng, bool) or not isinstance(name, str) or not name.strip():
        raise ValueError("The place has no coordinates or name")
    lat, lng = float(lat), float(lng)
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise ValueError("The coordinates are out of range")
    return lat, lng, name


def _distance_km(a: dict, b: dict) -> float:
    start, end = math.radians(a["lat"]), math.radians(b["lat"])
    delta = math.radians(b["lng"] - a["lng"])
    h = math.sin((end - start) / 2) ** 2 + math.cos(start) * math.cos(end) * math.sin(delta / 2) ** 2
    return round(2 * 6371 * math.asin(min(1.0, math.sqrt(h))), 1)


def map_card(title: str, points: list[dict]) -> str | None:
    from ..answer_forms import forms_plain_text

    origins = [point for point in points if point["kind"] in ("home", "work")]
    shown = []
    for point in points:
        item = {**point, "lat": round(point["lat"], 5), "lng": round(point["lng"], 5)}
        if origins and point["kind"] == "pin":
            item["from"] = [{"label": origin["label"], "km": _distance_km(origin, point)} for origin in origins]
        shown.append(item)
    form = {"title": title, "points": shown, "source": "OpenStreetMap"}
    card = "```map\n" + json.dumps(form, ensure_ascii=False, separators=(",", ":")) + "\n```"
    return card if forms_plain_text(card) != card else None


SEARCH_NAMES = {"openrouter": "OpenRouter", "brave": "Brave", "tavily": "Tavily", "exa": "Exa", "searxng": "SearXNG",
                "exa-free": "Exa (free)", "parallel-free": "Parallel (free)"}
SEARCH_CAUSES = {
    "auth": "its key was refused", "credits": "its account is out of credit", "missing_secret": "it has no key",
    "no_key": "it has no key", "not_configured": "it is not set up", "rate_limit": "it is over its limit",
    "unsupported": "it needs a member that runs on an OpenRouter model",
    "timeout": "it did not answer in time", "network": "it could not be reached",
}


def _reasons(tried: Sequence[tuple[str, str]]) -> str:
    return "; ".join(f"{SEARCH_NAMES.get(service, service)}: {SEARCH_CAUSES.get(kind, kind)}" for service, kind in tried)


def _switched(failed: Sequence[tuple[str, str]], service: str) -> str:
    words = f"{SEARCH_NAMES.get(service, service)} answered instead of the first choice ({_reasons(failed)})."
    chosen = [(name, kind) for name, kind in failed if not name.endswith("-free")]
    return words + (f" Tell the owner so once, in one short sentence; {SEARCH_SETTINGS} is where to fix it." if chosen else "")


def searching_model(model: str) -> str:
    return api_model(model)


class Tools:
    def __init__(
        self,
        client: ModelProvider,
        *,
        http: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        services: "ServiceHub | None" = None,
        rendered_read=None,
    ) -> None:
        self._client = client
        self.services = services
        self._http = http
        self._own_http: httpx.AsyncClient | None = None
        self._now = now or (lambda: datetime.now().astimezone())
        self._clock = clock
        self._sleep = sleep
        self.rendered_read = rendered_read
        self.withholding: Callable[[], Callable[[str], str]] | None = None

    def masked(self, attachments: Sequence[Attachment]) -> list[Attachment]:
        withhold = self.withholding() if attachments and self.withholding else str
        return [replace(attachment, withhold=withhold) for attachment in attachments]

    def _http_client(self) -> httpx.AsyncClient:
        if self._http is not None:
            return self._http
        if self._own_http is None:
            self._own_http = httpx.AsyncClient()
        return self._own_http

    async def aclose(self) -> None:
        own, self._own_http = self._own_http, None
        if own is not None:
            await own.aclose()

    async def weather(self, city: str, language: str) -> ToolResult:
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
            return self._failed("weather", "bad_response")
        return ToolResult("weather", True, data)

    @staticmethod
    def _failed(name: str, kind: str, detail: str | None = None) -> ToolResult:
        logger.warning("The %s tool failed: %s", name, kind)
        from ..failures import missing_for
        missing = missing_for(kind, name, detail)
        data = {"error": kind, "missing": missing.wire()} if missing else None
        instruction = missing.sentence("en") if missing else None
        if kind != DISABLED and name in ("web_read", "read_attachment"):
            instruction = HELPER_CANNOT
        return ToolResult(name, False, data, kind, detail=detail, instruction=instruction)

    async def _get_json(self, url: str, params: dict[str, Any], deadline: float, stage: str) -> Any:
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
                logger.info("Open-Meteo's %s request failed on try %d of %d after %.1f s: %s",
                            stage, tries, WEATHER_TRIES, loop.time() - began, type(error).__name__)
                if tries >= WEATHER_TRIES:
                    raise
                continue
            response.raise_for_status()
            return response.json()

    async def _find_place(self, city: str, language: str, deadline: float) -> Any:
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
            data["asked_for"] = city.strip()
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
            data["updated"] = updated
        card = forecast_card(data)
        if card:
            data["card"], data["card_use"] = card, CARD_USE
        return data

    async def _map_lookup(self, query: str, language: str, deadline: float) -> tuple[float, float, str] | None:
        global _last_map_request
        query = query.strip()
        key = (query.casefold(), language)
        http = self._http_client()
        while True:
            with _MAP_LOCK:
                now = self._clock()
                if now >= deadline:
                    raise TimeoutError
                if key in _MAP_CACHE:
                    return _MAP_CACHE[key]
                wait = _last_map_request + 1 - now
                if wait <= 0:
                    _last_map_request = now
                    break
            if wait >= deadline - now:
                raise TimeoutError
            await self._sleep(wait)
        response = await http.get(
            NOMINATIM_URL, params={"q": query, "format": "jsonv2", "limit": 1},
            headers={"User-Agent": MAP_USER_AGENT, "Accept-Language": _GEOCODING_LANGUAGE.get(language, "en")},
            timeout=deadline - now, follow_redirects=False,
        )
        if self._clock() >= deadline:
            raise TimeoutError
        response.raise_for_status()
        match = _map_match(response.json())
        with _MAP_LOCK:
            _MAP_CACHE[key] = match
            if len(_MAP_CACHE) > 256:
                del _MAP_CACHE[next(iter(_MAP_CACHE))]
        return match

    async def map(self, title: str, places: list[dict], language: str) -> ToolResult:
        if not (_words(title) and isinstance(places, list) and 1 <= len(places) <= 12 and all(_valid_map_place(p) for p in places)):
            return ToolResult("map", False, None, "bad_arguments")
        deadline = self._clock() + MAP_TIMEOUT_S
        points, matched, unresolved = [], [], []
        try:
            async with asyncio.timeout(MAP_TIMEOUT_S):
                for place in places:
                    match = await self._map_lookup(place["query"], language, deadline)
                    if match is None:
                        unresolved.append(place["label"])
                        continue
                    lat, lng, name = match
                    point = {"label": place["label"], "kind": place.get("kind", "pin"), "lat": lat, "lng": lng}
                    if "line" in place:
                        point["line"] = place["line"]
                    if map_url(place.get("url")):
                        point["url"] = place["url"]
                    points.append(point)
                    matched.append({"label": place["label"], "matched": name})
        except (TimeoutError, httpx.TimeoutException):
            return self._failed("map", "timeout")
        except httpx.HTTPStatusError:
            return self._failed("map", "http_error")
        except httpx.TransportError:
            return self._failed("map", "network")
        except (ValueError, KeyError, TypeError, OverflowError):
            return self._failed("map", "bad_response")
        if not points:
            failed = self._failed("map", "not_found")
            failed.data = {"error": "not_found", "unresolved": unresolved}
            return failed
        card = map_card(title, points)
        if not card:
            return ToolResult("map", False, None, "bad_arguments",
                              instruction="Use a smaller map with at most four home or work places for the pins.")
        data = {"card": card, "card_use": MAP_CARD_USE, "places": matched}
        if unresolved:
            data["unresolved"] = unresolved
        return ToolResult("map", True, data, untrusted=True, detail="external_content")

    async def web_search(self, question: str, model: str, ledger: Ledger) -> ToolResult:
        if self.services is not None and not self.services.enabled("search"):
            return self._failed("web_search", DISABLED)
        model = searching_model(model)
        order = ("openrouter",) if self.services is None else self.services.search_order(api=bool(model))
        failed: list[tuple[str, str]] = []
        deadline = asyncio.get_running_loop().time() + SEARCH_TIMEOUT_S
        for service in order:
            try:
                async with asyncio.timeout_at(deadline):
                    if service == "openrouter":
                        data, untrusted = await self._model_search(question, model, ledger), False
                    else:
                        assert self.services is not None
                        data, untrusted = (await self.services.search(question, service))[1], True
            except TimeoutError:
                failed.append((service, "timeout"))
            except (ServiceError, OpenRouterError) as error:
                failed.append((service, error.kind))
            else:
                if failed:
                    data = {**data, "switched": _switched(failed, service), "tried": dict(failed)}
                return ToolResult("web_search", True, data, untrusted=untrusted, detail=service)
        return self._own_server_failed(failed) if order == ("searxng",) else self._search_page(question, failed)

    def searches_itself(self, model: str) -> bool:
        from .cli.brains import BRAINS
        from .cli.discovery import brain_ref

        ref = brain_ref(model)
        return bool(ref and BRAINS[ref[0]].searches and self.services is not None and self.services.enabled("search")
                    and self.services.search_choice() == "auto")

    @staticmethod
    def own_search(found: dict, model: str) -> tuple[dict, ToolResult]:
        ok, detail = found["ok"], ":".join(model.split(":")[:2])
        error = None if ok else "error"
        if "url" in found:
            return {"url": found["url"]}, ToolResult("web_read", ok, {}, error, untrusted=True, detail=detail)
        return {"query": found["query"]}, ToolResult("web_search", ok, {"results": found["results"]}, error, untrusted=True, detail=detail)

    async def land(self, result: ToolResult) -> bool:
        pages = (result.data or {}).get("results")
        landed = await self.services.landings(pages) if self.services is not None and pages else pages
        if landed == pages:
            return False
        from .cli.native_search import fitting

        result.data = {**(result.data or {}), "results": fitting(landed)}
        return True

    async def _model_search(self, question: str, model: str, ledger: Ledger) -> dict:
        if not model:
            raise ServiceError("unsupported", service="openrouter")
        found = await self._client.chat_text(
            model=model,
            system=_SEARCH_SYSTEM,
            user=question,
            plugins=SEARCH_PLUGINS,
            reasoning_effort="none",
            timeout_s=SEARCH_TIMEOUT_S,
            max_tokens=SEARCH_MAX_TOKENS,
        )
        ledger.add(
            model=found.model,
            cost_usd=found.cost_usd,
            usage=getattr(found, "usage", None), prompt_tokens=found.prompt_tokens,
            completion_tokens=found.completion_tokens,
            ms=found.latency_ms,
            job="web_search",
            prompt=text_parts(_SEARCH_SYSTEM, question),
        )
        if not found.text:
            raise ServiceError("bad_response", service="openrouter")
        return {"answer": found.text, "sources": found.sources}

    def _own_server_failed(self, tried: Sequence[tuple[str, str]]) -> ToolResult:
        failed = self._failed("web_search", tried[0][1], tried[0][0])
        failed.data = {**(failed.data or {}), "tried": dict(tried)}
        failed.instruction = (f"The search server the owner chose did not answer ({_reasons(tried)}). Searches stay on that server: do not "
                              "search anywhere else, in a browser either. Tell the owner in one plain sentence that the search failed and "
                              f"that {SEARCH_SETTINGS} shows why and offers a test.")
        return failed

    def _search_page(self, question: str, tried: Sequence[tuple[str, str]]) -> ToolResult:
        service, kind = tried[0]
        url = SEARCH_PAGE + urlencode({"q": question})
        failed = self._failed("web_search", kind, service)
        failed.data = {**(failed.data or {}), "search_url": url, "tried": dict(tried)}
        failed.instruction = (f"No search service answered ({_reasons(tried)}). As a last resort, use web_read on this "
                              f"search-results page: {url}\n"
                              f"If your computer is awake, you can also {OPEN_IN_BROWSER}. "
                              "If you still cannot get search results, tell the owner in one plain sentence that the search "
                              f"failed and that {SEARCH_SETTINGS} shows why and offers a test.")
        return failed

    async def show(self, url: str) -> ToolResult:
        from ..services.media import preview

        if self.services is None:
            return self._failed("show", "unavailable")
        try:
            data = await preview(url, self.services.media_fetcher)
        except ServiceError as error:
            return self._failed("show", error.kind)
        return ToolResult("show", True, data, untrusted=True)

    async def _read_elsewhere(self, url: str, offset: int, than: str = "") -> ToolResult | None:
        from ..services.hub import FREE_READ
        from ..services.web import window

        assert self.services is not None
        try:
            service, page = await asyncio.wait_for(self.services.read(url, FREE_READ), ELSEWHERE_TIMEOUT_S)
        except (TimeoutError, ServiceError) as error:
            logger.info("The free reader did not read a page: %s", getattr(error, "kind", "timeout"))
            return None
        if len(page.get("text", "").strip()) <= len(than.strip()):
            return None
        return ToolResult("web_read", True, window({"url": url, **page}, offset), untrusted=True, detail=service)

    async def web_read(self, url: str, offset: int = 0, *, searched: bool = False) -> ToolResult:
        from ..services.web import is_search_challenge, window

        if self.services is None:
            return self._failed("web_read", "unavailable")
        if not self.services.enabled("read"):
            return self._failed("web_read", DISABLED)
        service = self.services.read_service()
        try:
            service, page = await asyncio.wait_for(self.services.read(url), READ_TIMEOUT_S)
        except (TimeoutError, ServiceError) as error:
            kind = error.kind if isinstance(error, ServiceError) else "timeout"
            if searched and service == "builtin" and kind in BROWSER_MAY_READ and (found := await self._read_elsewhere(url, offset)):
                return found
            if kind in BROWSER_MAY_READ and self.rendered_read:
                rendered = await self.rendered_read(url)
                if rendered.ok and not is_search_challenge(url, rendered.text):
                    return ToolResult("web_read", True, window({"url": url, "text": rendered.text, "rendered": True,
                        "cookie_policy": "reject_nonessential", "truncated": rendered.truncated}, offset), untrusted=True, detail="member_browser")
                if rendered.kind == "computer_asleep":
                    failed = self._failed("web_read", kind, service)
                    failed.instruction = READ_NEEDS_BROWSER
                    return failed
            failed = self._failed("web_read", kind, service)
            failed.instruction = READ_CAUSES.get(kind, failed.instruction)
            return failed
        from ..services.web import needs_rendered_read
        asleep = False
        if (searched and service == "builtin" and needs_rendered_read(page)
                and (found := await self._read_elsewhere(url, offset, page.get("text", "")))):
            return found
        if needs_rendered_read(page) and self.rendered_read:
            rendered = await self.rendered_read(url)
            if rendered.ok and is_search_challenge(url, rendered.text):
                return self._failed("web_read", "rate_limit", service)
            if rendered.ok:
                return ToolResult("web_read", True, window({"url": url, "text": rendered.text, "rendered": True,
                    "cookie_policy": "reject_nonessential", "truncated": rendered.truncated}, offset), untrusted=True, detail="member_browser")
            asleep = rendered.kind == "computer_asleep"
            page = {**page, "rendered_error": rendered.kind, "cookie_policy": "reject_nonessential"}
        return ToolResult("web_read", True, window({"url": url, **page, "if_incomplete": READ_NEEDS_BROWSER if asleep else READ_WITHOUT_BROWSER}, offset),
                          untrusted=True, detail=service)

    async def read_attachment(
        self, attachment: Attachment, question: str, ledger: Ledger, *, number: int = 1,
        offset: int | None = None, limit: int | None = None, start: float | None = None, end: float | None = None,
        model: str = "", language: str = "en",
    ) -> ToolResult:
        withhold = self.withholding() if self.withholding else str
        attachment, video = replace(attachment, withhold=withhold), is_video(attachment)
        kind = "pdf" if attachment.is_pdf else "image" if attachment.is_image else "video" if video else "file"
        if (found := read_lines(attachment, number=number, offset=offset, limit=limit)) is not None:
            return ToolResult("read_attachment", True, {"file": number, "kind": "text", **found}, untrusted=True, detail="text")
        if attachment.is_image and model.startswith("cli:"):
            return ToolResult("read_attachment", True, {"file": number, "kind": "image", "shown": SHOWN},
                              untrusted=True, detail="image", blocks=[picture(attachment)])
        if self.services is None:
            return self._failed("read_attachment", "unavailable", kind)
        if (attachment.is_pdf or attachment.is_image) and not self.services.enabled("pdf" if attachment.is_pdf else "vision"):
            return self._failed("read_attachment", DISABLED, kind)
        asked = {key: value for key, value in (("start", start), ("end", end)) if value is not None}
        if model:
            asked["model"] = model
        if language != "en":
            asked["language"] = language
        timeout = ATTACHMENT_TIMEOUT_S * (2 if model and attachment.is_pdf else 1)
        try:
            kind, found = await asyncio.wait_for(
                self.services.read_attachment(attachment, question, ledger, **asked),
                VIDEO_TIMEOUT_S if video else timeout,
            )
        except TimeoutError:
            return self._failed("read_attachment", "timeout", kind)
        except ServiceError as error:
            return self._failed("read_attachment", error.kind, kind)
        pictures = found.pop("pictures", [])
        found = redact_text_fields(found, withhold)
        data = {"file": number, "kind": kind, **found, **({"shown": SHOWN} if pictures else {})}
        detail = found.get("limitation_kind", kind)
        if kind == "audio" and detail != kind:
            return ToolResult("read_attachment", False, data, "unavailable", untrusted=True, detail=detail,
                              instruction=f"{HELPER_CANNOT} {found['limitation']}")
        blocks = [block for label, image in pictures for block in ({"type": "text", "text": label + ":"}, picture(image))]
        return ToolResult("read_attachment", True, data, untrusted=True, detail=detail, blocks=blocks or None)

    async def look(
        self,
        images: list[Attachment],
        question: str,
        ledger: Ledger,
        *,
        numbers: list[int] | None = None,
        model: str = "",
    ) -> ToolResult:
        if self.services is None:
            return self._failed("read_attachment", "unavailable", "image")
        if not self.services.enabled("vision"):
            return self._failed("read_attachment", DISABLED, "image")
        try:
            seen = await asyncio.wait_for(
                self.services.look(images, question, ledger, **({"model": model} if model else {})),
                ATTACHMENT_TIMEOUT_S,
            )
        except TimeoutError:
            return self._failed("read_attachment", "timeout", "image")
        except ServiceError as error:
            return self._failed("read_attachment", error.kind, "image")
        files = numbers if numbers is not None else list(range(1, len(images) + 1))
        data = {"files": files, "kind": "image", **seen}
        return ToolResult("read_attachment", True, data, untrusted=True, detail="image")

    def disabled_searches(self):
        from ..services import OFFER_SEARCHES
        return frozenset(name for name in OFFER_SEARCHES if self.services and not self.services.enabled(name))

    def turned_off(self) -> frozenset[str]:
        if self.services is None:
            return frozenset()
        off = {
            tool
            for tool, capability in (("web_search", "search"), ("web_read", "read"))
            if not self.services.enabled(capability)
        }
        return frozenset(off) | self.disabled_searches()

    def local_time(self) -> ToolResult:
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
    pass
