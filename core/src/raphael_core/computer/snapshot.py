import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from itertools import takewhile
from typing import Any

MAX_ELEMENTS = 400
MAX_DEPTH = 40
MAX_NAME_CHARS = 120
MAX_VALUE_CHARS = 300
MAX_TITLE_CHARS = 160
MAX_WINDOWS = 40
_EXE = re.compile(r"[a-z0-9][a-z0-9 ._()\-]{0,126}\.exe")
_MAC_APP = re.compile(r"(?=.{3,127}$)[a-z0-9][a-z0-9_\-]*(?:\.[a-z0-9_\-]+)+")
_ROLE = re.compile(r"[A-Za-z]{1,32}")
_ACTIONS = frozenset({"invoke", "toggle", "select", "expand", "value", "scroll", "text"})
_STATES = frozenset({"on", "off", "mixed", "expanded", "collapsed", "selected"})
_ITEMS = frozenset({"ListItem", "TreeItem", "DataItem"})
_CONTROL = re.compile(r"[\x00-\x1f\x7f  ]+")


def clean_text(value: Any, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    text = " ".join(_CONTROL.sub(" ", value).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _int(value: Any) -> int | None:
    return value if type(value) is int else None


@dataclass(frozen=True)
class App:
    exe: str
    name: str


@dataclass(frozen=True)
class Window:
    id: int
    app: App
    title: str
    foreground: bool
    always_allowed: bool


@dataclass(frozen=True)
class Element:
    id: int
    depth: int
    role: str
    name: str
    value: str | None
    enabled: bool
    focused: bool
    password: bool
    state: str | None
    actions: frozenset[str]
    rect: tuple[int, int, int, int] | None


@dataclass
class Snapshot:
    window: int
    app: App
    title: str
    elements: dict[int, Element] = field(default_factory=dict)
    truncated: bool = False
    always_allowed: bool = False

    @property
    def focused(self) -> Element | None:
        return next((element for element in self.elements.values() if element.focused), None)

    @property
    def chosen(self) -> list[Element]:
        return [element for element in self.elements.values() if element.state == "selected" and element.role in _ITEMS]

    def place(self, element: Element) -> tuple:
        rows = list(self.elements.values())
        at = rows.index(element)
        above, depth = [], element.depth
        for index in range(at - 1, -1, -1):
            if rows[index].depth < depth:
                above.append(index)
                depth = rows[index].depth
        first = above[0] + 1 if above else 0
        beside = takewhile(lambda row: row.depth >= element.depth, rows[first:])
        return (tuple((rows[index].role, rows[index].name) for index in above),
                tuple((row.role, row.name) for row in beside if row.depth == element.depth))

    def twins(self, element: Element, place: tuple) -> list[Element]:
        return [other for other in self.elements.values() if _like(other) == _like(element) and self.place(other) == place]


def _like(element: Element) -> tuple:
    return element.role, element.name, element.value, element.state, element.enabled, element.password


def counterpart(before: Snapshot, after: Snapshot, element: Element) -> Element | None:
    place = before.place(element)
    twins = after.twins(element, place)
    if len(twins) == 1:
        return twins[0]
    same = after.elements.get(element.id)
    return same if same in twins and len(twins) == len(before.twins(element, place)) else None


def as_it_was(before: Snapshot, after: Snapshot) -> bool:
    if before.title != after.title or [*map(_like, before.chosen)] != [*map(_like, after.chosen)]:
        return False
    if before.focused is None:
        return True
    held = counterpart(before, after, before.focused)
    return held is not None and after.focused in (None, held)


def parse_app(data: Any) -> App | None:
    if not isinstance(data, Mapping):
        return None
    exe = data.get("exe")
    if sys.platform == "darwin" and isinstance(exe, str) and not _EXE.fullmatch(exe) and _MAC_APP.fullmatch(exe):
        return App(exe=exe, name=clean_text(data.get("name"), 60) or exe.rsplit(".", 1)[-1])
    if not isinstance(exe, str) or not _EXE.fullmatch(exe):
        return None
    name = clean_text(data.get("name"), 60) or exe[:-4]
    return App(exe=exe, name=name)


def parse_windows(result: Any) -> list[Window]:
    rows = result.get("windows") if isinstance(result, Mapping) else None
    windows: list[Window] = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, Mapping) or len(windows) >= MAX_WINDOWS:
            continue
        window_id, app = _int(row.get("id")), parse_app(row)
        if window_id is None or window_id <= 0 or app is None:
            continue
        windows.append(
            Window(
                id=window_id,
                app=app,
                title=clean_text(row.get("title"), MAX_TITLE_CHARS),
                foreground=row.get("foreground") is True,
                always_allowed=row.get("always_allowed") is True,
            )
        )
    return windows


def _rect(value: Any) -> tuple[int, int, int, int] | None:
    if not isinstance(value, list) or len(value) != 4 or any(type(n) is not int for n in value):
        return None
    x, y, w, h = value
    return (x, y, w, h) if w >= 0 and h >= 0 else None


def parse_element(row: Any) -> Element | None:
    if not isinstance(row, Mapping):
        return None
    element_id, depth = _int(row.get("id")), _int(row.get("depth"))
    role = row.get("role")
    if element_id is None or element_id <= 0 or depth is None or not 0 <= depth <= MAX_DEPTH:
        return None
    if not isinstance(role, str) or not _ROLE.fullmatch(role):
        return None
    password = row.get("password") is True
    value = None if password else clean_text(row.get("value"), MAX_VALUE_CHARS) or None
    actions = row.get("actions")
    state = row.get("state")
    return Element(
        id=element_id,
        depth=depth,
        role=role,
        name=clean_text(row.get("name"), MAX_NAME_CHARS),
        value=value,
        enabled=row.get("enabled") is not False,
        focused=row.get("focused") is True,
        password=password,
        state=state if state in _STATES else None,
        actions=frozenset(a for a in actions if a in _ACTIONS) if isinstance(actions, list) else frozenset(),
        rect=_rect(row.get("rect")),
    )


def parse_snapshot(result: Any, window: int) -> Snapshot | None:
    if not isinstance(result, Mapping) or _int(result.get("window")) != window:
        return None
    app = parse_app(result.get("app"))
    rows = result.get("elements")
    if app is None or not isinstance(rows, list):
        return None
    snapshot = Snapshot(
        window=window,
        app=app,
        title=clean_text(result.get("title"), MAX_TITLE_CHARS),
        truncated=result.get("truncated") is True or len(rows) > MAX_ELEMENTS,
        always_allowed=result.get("always_allowed") is True,
    )
    for row in rows[:MAX_ELEMENTS]:
        element = parse_element(row)
        if element is not None and element.id not in snapshot.elements:
            snapshot.elements[element.id] = element
    return snapshot


def _quoted(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def describe_element(element: Element) -> str:
    parts = [f"[{element.id}]", element.role]
    if element.name:
        parts.append(_quoted(element.name))
    if element.password:
        parts.append("PASSWORD-FIELD (never type here: hand over)")
    elif element.value is not None:
        parts.append(f"value={_quoted(element.value)}")
    if element.state:
        parts.append(element.state)
    if element.focused:
        parts.append("focused")
    if not element.enabled:
        parts.append("disabled")
    if element.actions:
        parts.append("(" + ",".join(sorted(element.actions)) + ")")
    if element.rect is not None:
        x, y, w, h = element.rect
        parts.append(f"@ {x},{y} {w}x{h}")
    return "  " * min(element.depth, 8) + " ".join(parts)


def describe(snapshot: Snapshot) -> str:
    head = f"window {snapshot.window} · {snapshot.app.name} ({snapshot.app.exe})"
    if snapshot.title:
        head += f" · title {_quoted(snapshot.title)}"
    lines = [head]
    lines += [describe_element(element) for element in snapshot.elements.values()]
    if not snapshot.elements:
        lines.append("(no elements could be read: the app may draw its own controls)")
    if snapshot.truncated:
        lines.append(f"(cut short: only the first {len(snapshot.elements)} elements are shown)")
    return "\n".join(lines)


def describe_windows(windows: list[Window]) -> str:
    if not windows:
        return "(no app windows are open)"
    lines = []
    for window in windows:
        line = f"[{window.id}] {window.app.name} ({window.app.exe})"
        if window.title:
            line += f" title {_quoted(window.title)}"
        if window.foreground:
            line += " (in front)"
        lines.append(line)
    return "\n".join(lines)
