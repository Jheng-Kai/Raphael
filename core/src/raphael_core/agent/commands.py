import asyncio
import difflib
import logging
import re
import time
import unicodedata
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ..system_words import for_this_system
from .device import DeviceActions, StartApp
from .policy import Tier

logger = logging.getLogger(__name__)

NONE = "none"
VOLUME_STEPS = 5
APPS_TTL_S = 600.0
APPS_MISS_REFRESH_S = 30.0
MAX_APP_NAMES = 250
_FUZZY_CUTOFF = 0.75


@dataclass(frozen=True)
class Command:
    name: str
    tier: Tier
    guidance: str
    kind: str
    target: str = ""
    times: int = 1


def _key(name: str, key: str, guidance: str, times: int = 1) -> Command:
    return Command(name, Tier.T1, guidance, "key", key, times)


_COMMAND_LIST = (
    Command(
        "open",
        Tier.T1,
        for_this_system("Open a website, an installed application or a Windows settings page by its name on the owner's screen, or "
                        "search on a site."),
        "open",
    ),
    _key("volume_up", "volume_up", "Raise the volume of the computer.", VOLUME_STEPS),
    _key("volume_down", "volume_down", "Lower the volume of the computer.", VOLUME_STEPS),
    _key("volume_mute", "volume_mute", "Mute the computer, or unmute it."),
    _key(
        "media_play_pause",
        "play_pause",
        "Pause the music or video that is playing, or play it again.",
    ),
    _key("media_next", "next_track", "Skip to the next song or video."),
    _key("media_previous", "previous_track", "Go back to the previous song or video."),
    Command("lock_screen", Tier.T1, "Lock the screen of the computer.", "lock"),
    Command(
        "copy_text",
        Tier.T1,
        "Copy Raphael's last answer, or a text the speaker quotes, to the clipboard.",
        "copy",
    ),
)
COMMANDS: dict[str, Command] = {command.name: command for command in _COMMAND_LIST}
COMMAND_NAMES = tuple(COMMANDS)


_OPENERS = {"url": "open_url", "app": "launch_app", "settings": "open_settings"}


async def run_command(command: Command, args: Mapping[str, Any], actions: DeviceActions) -> None:
    kind = command.kind
    if kind == "open":
        target_kind, target = args.get("target_kind"), args.get("target")
        opener = _OPENERS.get(target_kind) if isinstance(target_kind, str) else None
        if opener is None or not isinstance(target, str) or not target.strip():
            raise ValueError("open needs a target_kind and a target")
        await asyncio.to_thread(getattr(actions, opener), target)
    elif kind == "key":
        await asyncio.to_thread(actions.press_key, command.target, command.times)
    elif kind == "lock":
        await asyncio.to_thread(actions.lock_screen)
    elif kind == "copy":
        text = args.get("text")
        if not isinstance(text, str) or not text:
            raise ValueError("copy_text needs a text")
        await asyncio.to_thread(actions.copy_to_clipboard, text)
    else:
        raise ValueError(f"Cannot run a command of kind {kind!r}")


def _norm(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _ascii_word_char(char: str) -> bool:
    return char.isascii() and char.isalnum()


def _contains(haystack: str, needle: str) -> bool:
    start = haystack.find(needle)
    while start != -1:
        end = start + len(needle)
        before_ok = (
            start == 0 or not _ascii_word_char(needle[0]) or not _ascii_word_char(haystack[start - 1])
        )
        after_ok = (
            end == len(haystack)
            or not _ascii_word_char(needle[-1])
            or not _ascii_word_char(haystack[end])
        )
        if before_ok and after_ok:
            return True
        start = haystack.find(needle, start + 1)
    return False


_WORD = re.compile(r"[a-z0-9]+")
_MIN_TOKEN = 3


def match_app(
    utterance: str, apps: Sequence[StartApp], *, loose: bool = True
) -> StartApp | None:
    spoken = _norm(utterance)
    if not spoken:
        return None
    best: StartApp | None = None
    best_length = 0
    for app in apps:
        name = _norm(app.name)
        if len(name) >= 2 and len(name) > best_length and _contains(spoken, name):
            best, best_length = app, len(name)
    if best is not None or not loose:
        return best
    words = set(_WORD.findall(spoken))
    scores: dict[int, list[StartApp]] = {}
    for app in apps:
        shared = [w for w in _WORD.findall(_norm(app.name)) if len(w) >= _MIN_TOKEN and w in words]
        if shared:
            scores.setdefault(max(len(w) for w in shared), []).append(app)
    if not scores:
        return None
    winners = scores[max(scores)]
    return winners[0] if len(winners) == 1 else None


def lookup_app(name: str, apps: Sequence[StartApp]) -> StartApp | None:
    wanted = _norm(name)
    if len(wanted) < 2:
        return None
    named = [(app, _norm(app.name)) for app in apps]
    for app, spelled in named:
        if spelled == wanted:
            return app
    related = [
        (abs(len(spelled) - len(wanted)), index, app)
        for index, (app, spelled) in enumerate(named)
        if _contains(spelled, wanted) or (len(spelled) >= _MIN_TOKEN and _contains(wanted, spelled))
    ]
    if related:
        return min(related, key=lambda entry: entry[:2])[2]
    near = difflib.get_close_matches(
        wanted, [spelled for _, spelled in named], n=1, cutoff=_FUZZY_CUTOFF
    )
    return next((app for app, spelled in named if near and spelled == near[0]), None)


class AppCatalog:
    def __init__(
        self, actions: DeviceActions, *, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._actions = actions
        self._clock = clock
        self._apps: list[StartApp] = []
        self._loaded_at: float | None = None
        self._lock = asyncio.Lock()
        self._refreshing: asyncio.Task[None] | None = None

    def _age(self) -> float | None:
        return None if self._loaded_at is None else self._clock() - self._loaded_at

    async def apps(self, *, refresh_after_s: float = APPS_TTL_S) -> list[StartApp]:
        if self._loaded_at is None:
            async with self._lock:
                if self._loaded_at is None:
                    try:
                        self._apps = await asyncio.to_thread(self._actions.list_start_apps)
                        self._loaded_at = self._clock()
                    except Exception as exc:
                        logger.warning(
                            "Could not list the apps of the Start menu: %s", type(exc).__name__
                        )
                        self._apps = []
        else:
            age = self._age()
            if age is not None and age >= refresh_after_s:
                self._refresh_soon()
        return list(self._apps)

    def _refresh_soon(self) -> None:
        if self._refreshing is None or self._refreshing.done():
            self._refreshing = asyncio.ensure_future(self._reload())

    async def _reload(self) -> None:
        try:
            self._apps = await asyncio.to_thread(self._actions.list_start_apps)
        except Exception as exc:
            logger.warning("Could not read the apps of the Start menu again: %s", type(exc).__name__)
        self._loaded_at = self._clock()

    def cancel(self) -> asyncio.Task[None] | None:
        task = self._refreshing
        if task is not None:
            task.cancel()
        return task

    async def settle(self) -> None:
        task = self._refreshing
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)

    async def warm(self) -> None:
        await self.apps()

    async def find(self, utterance: str, *, loose: bool = True) -> StartApp | None:
        hit = match_app(utterance, await self.apps(), loose=loose)
        if hit is None and self._missed():
            self._refresh_soon()
        return hit

    async def lookup(self, name: str) -> StartApp | None:
        hit = lookup_app(name, await self.apps())
        if hit is None and self._missed():
            self._refresh_soon()
        return hit

    def _missed(self) -> bool:
        age = self._age()
        return age is not None and age >= APPS_MISS_REFRESH_S

    async def names(self) -> list[str]:
        seen: set[str] = set()
        names: list[str] = []
        for app in await self.apps():
            key = _norm(app.name)
            if key not in seen:
                seen.add(key)
                names.append(app.name)
            if len(names) == MAX_APP_NAMES:
                break
        return names
