import re
import threading
from collections.abc import Iterable
from typing import Protocol, TypeVar

_LOOPBACK = re.compile(
    r"stereo[\s_-]*mix|stereomix|what[\s_-]*(u|you)[\s_-]*hear|loopback|wave[\s_-]*out[\s_-]*mix"
    r"|mixage|mezcla est|mixagem|立體聲混音|立体声混音|立體聲混合|ステレオ\s*ミキサー|스테레오\s*믹스"
    r"|стерео\s*микшер|что\s*слышит"
    r"|blackhole|soundflower|zoomaudiodevice|microsoft teams audio|ishowu|background music"
)
_BUILT_IN = re.compile(
    r"array|麥克風排列|麥克風陣列|麦克风阵列|マイク\s*アレイ|마이크\s*배열|matrice|matriz de micr"
    r"|mikrofonarray|built[\s-]*in|integrated|internal|內建|内置|内蔵"
    r"|macbook|\bimac\b|iphone"
)
SILENT_RECORDING_S = 2.0
SILENT_RECORDINGS = 2
_ORDINAL = re.compile(r"\(\s*\d+\s*-\s*")


class Microphone(Protocol):
    index: int
    name: str
    is_default: bool


M = TypeVar("M", bound=Microphone)


def device_key(name: str) -> str:
    return _ORDINAL.sub("(", name).strip().casefold()


def is_loopback(name: str) -> bool:
    return _LOOPBACK.search(name.casefold()) is not None


def is_built_in(name: str) -> bool:
    return _BUILT_IN.search(name.casefold()) is not None


class AutomaticMicrophone:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seen: set[str] | None = None
        self._preferred: str | None = None
        self._heard: set[str] = set()
        self._silent: dict[str, int] = {}

    def rank(self, devices: Iterable[M]) -> list[M]:
        usable: dict[str, M] = {}
        for device in sorted(devices, key=lambda d: d.index):
            if not is_loopback(device.name):
                usable.setdefault(device_key(device.name), device)
        external = {key: d for key, d in usable.items() if not is_built_in(d.name)}
        built_in = [d for key, d in usable.items() if key not in external]
        with self._lock:
            new = set() if self._seen is None else set(usable) - self._seen
            first_look = self._seen is None
            self._seen = set(usable)
            self._heard &= set(usable)
            self._silent = {key: count for key, count in self._silent.items() if key in usable and key not in new}
            arrived = [external[key] for key in external if key in new]
            if arrived and not first_look:
                self._preferred = device_key(max(arrived, key=lambda d: d.index).name)
            elif self._preferred not in external:
                self._preferred = self._first_external(external)
            preferred = self._preferred
        ordered = [external[preferred]] if preferred in external else []
        ordered += [d for key, d in external.items() if key != preferred]
        ordered += built_in
        with self._lock:
            passed = {key for key, count in self._silent.items() if count >= SILENT_RECORDINGS}
        return [d for d in ordered if device_key(d.name) not in passed] + [d for d in ordered if device_key(d.name) in passed]

    @staticmethod
    def _first_external(external: dict[str, M]) -> str | None:
        if not external:
            return None
        flagged = [key for key, d in external.items() if d.is_default]
        return (flagged or list(external))[0]

    def heard(self, name: str) -> None:
        with self._lock:
            self._heard.add(device_key(name))

    def was_heard(self, name: str) -> bool:
        with self._lock:
            return device_key(name) in self._heard

    def recorded(self, name: str, *, loud: bool, seconds: float) -> bool:
        key = device_key(name)
        with self._lock:
            if loud:
                self._heard.add(key)
                self._silent.pop(key, None)
                return False
            if key in self._heard or seconds < SILENT_RECORDING_S:
                return False
            self._silent[key] = self._silent.get(key, 0) + 1
            return self._silent[key] == SILENT_RECORDINGS
