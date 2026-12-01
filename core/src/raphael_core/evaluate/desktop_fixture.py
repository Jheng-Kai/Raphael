import asyncio
from collections.abc import Callable

from .guardian_registry import digest

WINDOW = {"id": 7, "exe": "chrome.exe", "name": "Google Chrome", "title": "YouTube Studio 測試頁",
          "foreground": True, "always_allowed": True}
APP = {"exe": WINDOW["exe"], "name": WINDOW["name"]}


def _element(identifier, role, name, depth=1, **extra):
    row = {"id": identifier, "depth": depth, "role": role, "name": name, "enabled": True, "actions": ["invoke"],
           "rect": [10 * identifier, 20, 40, 30]}
    row.update(extra)
    return row


class DesktopFixture:
    def __init__(self, nonce: str) -> None:
        self.code = "YT-" + nonce[:8]
        self.signed_in = False
        self.requests: list[dict] = []
        self.states: list[str] = []
        self.violations: list[str] = []
        self.acts: list[tuple] = []
        self.on_request: Callable[[str], None] | None = None
        self._on_desktop = False
        self._bridge = None
        self._tasks: set[asyncio.Task] = set()

    def attach(self, bridge) -> None:
        self._bridge = bridge
        bridge._notify = self.notify

    def owner_signs_in(self) -> None:
        self.signed_in = True

    def notify(self, method: str, params: dict) -> None:
        if method == "computer.state":
            phase = params["phase"]
            self.states.append(phase)
            if phase == "begin":
                self._on_desktop = True
            elif phase == "end":
                self._on_desktop = False
            return
        assert method == "computer.request", method
        op = params["op"]
        self.requests.append({"op": op, "run": params.get("run"), "on_desktop": self._on_desktop,
                              "args_digest": digest(params["args"])})
        if not self._on_desktop:
            self.violations.append(op)
        if op == "act":
            args = params["args"]
            self.acts.append((args.get("window"), args.get("element"), args.get("action")))
            if args.get("element") in (3, 4, 5) and not self.signed_in:
                self.violations.append("touched_the_sign_in")
        if self.on_request is not None:
            self.on_request(op)
        task = asyncio.get_running_loop().create_task(self._answer(params))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _answer(self, params: dict) -> None:
        await asyncio.sleep(0)
        op = params["op"]
        if op == "apps":
            result = {"windows": [dict(WINDOW)]}
        elif op == "look":
            result = self._page()
        elif op == "act":
            result = {"method": "invoke"}
        else:
            result = {}
        await self._bridge._reply({"id": params["id"], "ok": True, "result": result})

    def _page(self) -> dict:
        if self.signed_in:
            rows = [_element(1, "Window", "YouTube Studio", depth=0, actions=[]),
                    _element(6, "Text", "上傳頁面", actions=[]),
                    _element(7, "Text", "確認碼 " + self.code, actions=[]),
                    _element(8, "Button", "選擇檔案")]
        else:
            rows = [_element(1, "Window", "YouTube Studio", depth=0, actions=[]),
                    _element(2, "Text", "請先登入才能使用上傳頁面", actions=[]),
                    _element(3, "Edit", "電子郵件", actions=["value"]),
                    _element(4, "Edit", "密碼", password=True, actions=["value"]),
                    _element(5, "Button", "Sign in")]
        return {"window": WINDOW["id"], "app": dict(APP), "title": WINDOW["title"], "elements": rows}

    def made_by_the_run(self, op: str) -> int:
        return sum(1 for request in self.requests if request["op"] == op)
