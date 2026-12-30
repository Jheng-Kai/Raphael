import asyncio
import json
import math
from contextlib import suppress

from .host_keys import as_typed, let_go


class Screencast:
    def __init__(self, browser, tab):
        self.browser, self.tab = browser, tab
        self.watchers = set()
        self.lock = asyncio.Lock()
        self.latest = None
        self.pointer = None
        self.picture = None

    @staticmethod
    def offer(queue, frame):
        if queue.full():
            queue.get_nowait()
        queue.put_nowait(frame)

    def point(self, x, y):
        point = {"x": int(x), "y": int(y)}
        if point != self.pointer:
            self.pointer = point
            if self.latest:
                for queue in self.watchers:
                    self.offer(queue, self.latest)

    def frame(self, params):
        if not self.watchers:
            return
        meta = params["metadata"]
        size = meta["deviceWidth"], meta["deviceHeight"]
        if all(self.tab.viewport) and size != self.tab.viewport:
            if self.latest is None:
                self.take_picture()
            return
        self.publish(params["data"], *size)

    def publish(self, data, width, height):
        self.latest = image = json.dumps({"image": data, "target": self.tab.id,
                                          "width": width, "height": height}).encode() + b"\n"
        for queue in self.watchers:
            self.offer(queue, image)

    async def first_picture(self):
        with suppress(ValueError, OSError, TimeoutError):
            shot = await self.browser.command(self.tab, "Page.captureScreenshot",
                                              {"format": "jpeg", "quality": 75, "fromSurface": True})
            if not self.latest and self.watchers and shot and shot.get("data"):
                self.publish(shot["data"], *self.tab.viewport)

    def take_picture(self):
        if self.picture is None or self.picture.done():
            self.picture = asyncio.create_task(self.first_picture())

    def drop_picture(self):
        if self.picture is not None:
            self.picture.cancel()
            self.picture = None

    async def watch(self):
        queue = asyncio.Queue(maxsize=1)
        async with self.lock:
            first = not self.watchers
            self.watchers.add(queue)
            try:
                if first:
                    await self.browser.command(self.tab, "Page.startScreencast", {"format": "jpeg", "quality": 75})
                if self.latest:
                    self.offer(queue, self.latest)
                else:
                    self.take_picture()
            except BaseException:
                await self._unwatch(queue)
                raise
        return queue

    async def restart(self):
        async with self.lock:
            self.latest = None
            if self.watchers:
                with suppress(ValueError, OSError, TimeoutError):
                    await self.browser.command(self.tab, "Page.startScreencast", {"format": "jpeg", "quality": 75})

    async def unwatch(self, queue):
        async with self.lock:
            await self._unwatch(queue)

    async def _unwatch(self, queue):
        self.watchers.discard(queue)
        if not self.watchers:
            self.latest = None
            self.drop_picture()
            with suppress(ValueError, OSError, TimeoutError):
                async with asyncio.timeout(2):
                    await self.browser.command(self.tab, "Page.stopScreencast")

    def close(self):
        self.latest = None
        self.drop_picture()
        for queue in self.watchers:
            self.offer(queue, None)


SELECT_GROUP = "raphael-select"
SELECT_OPTIONS = 500
SELECT_LABEL_CHARS = 200
SELECT_AT = """(() => {
  let doc = document, x = %s, y = %s, element = null;
  for (let depth = 0; depth < 8; depth++) {
    element = doc.elementFromPoint(x, y);
    if (!element || element.localName !== 'iframe') break;
    let inner = null;
    try { inner = element.contentDocument; } catch (error) { inner = null; }
    if (!inner) break;
    const box = element.getBoundingClientRect();
    x -= box.left + element.clientLeft;
    y -= box.top + element.clientTop;
    doc = inner;
  }
  const select = element && element.closest ? element.closest('select') : null;
  return select && !select.multiple && select.size <= 1 && !select.disabled ? select : null;
})()"""
SELECT_MENU = """function (limit, chars) {
  this.focus({ preventScroll: true });
  const box = this.getBoundingClientRect();
  let left = box.left, top = box.top, view = this.ownerDocument.defaultView;
  while (view && view.frameElement) {
    const frame = view.frameElement, outer = frame.getBoundingClientRect();
    left += outer.left + frame.clientLeft;
    top += outer.top + frame.clientTop;
    view = frame.ownerDocument.defaultView;
  }
  const options = Array.from(this.options).slice(0, limit).map(option => {
    const parent = option.parentElement, group = parent && parent.localName === 'optgroup' ? parent : null;
    return { label: (option.label || option.text || '').slice(0, chars), disabled: option.disabled || Boolean(group && group.disabled),
             group: group ? (group.label || '').slice(0, chars) : '' };
  });
  return { options, selected: this.selectedIndex, rect: { x: left, y: top, width: box.width, height: box.height } };
}"""
SELECT_CHOOSE = """function (index) {
  const option = this.options[index], parent = option && option.parentElement;
  if (!option || option.disabled || (parent && parent.localName === 'optgroup' && parent.disabled)) return false;
  if (this.selectedIndex !== index) {
    this.selectedIndex = index;
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return true;
}"""


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def select_menu(value):
    if not isinstance(value, dict) or not isinstance(value.get("options"), list) or not isinstance(value.get("rect"), dict):
        return None
    rect = {name: value["rect"].get(name) for name in ("x", "y", "width", "height")}
    if not all(map(_number, rect.values())) or type(value.get("selected")) is not int:
        return None
    options = []
    for option in value["options"][:SELECT_OPTIONS]:
        if not isinstance(option, dict):
            return None
        label, group = option.get("label"), option.get("group")
        if not isinstance(label, str) or not isinstance(group, str):
            return None
        options.append({"label": label[:SELECT_LABEL_CHARS], "group": group[:SELECT_LABEL_CHARS],
                        "disabled": option.get("disabled") is True})
    return {"options": options, "selected": value["selected"], "rect": rect}


class HostInputGate:
    def __init__(self, browser, tab, allowed):
        self.browser, self.tab, self.allowed = browser, tab, allowed
        self.keys = {}
        self.buttons = {}
        self.choosing = None
        self.held_back = None

    async def dispatch(self, event):
        if not self.allowed() or not isinstance(event, dict):
            return False
        kind = event.get("type")
        modifiers = event.get("modifiers", 0)
        if type(modifiers) is not int or not 0 <= modifiers <= 15:
            return False
        if kind == "select":
            index = event.get("index")
            return type(index) is int and 0 <= index < SELECT_OPTIONS and await self.choose(index)
        if kind == "mousePressed" and event.get("button") == "left" and event.get("count") == 1 and not modifiers:
            x, y = event.get("x"), event.get("y")
            if _number(x) and _number(y) and (menu := await self.select_at(x, y)):
                self.held_back = "left"
                return {"select": menu}
        if kind == "mouseReleased" and self.held_back is not None and event.get("button") == self.held_back:
            self.held_back = None
            return True
        if kind == "release":
            self.held_back = None
            await self.release()
        elif kind == "text":
            value = event.get("text")
            if not isinstance(value, str) or len(value) > 8192:
                return False
            await self.command("Input.insertText", {"text": value})
        elif kind in ("keyDown", "keyUp"):
            key, code, virtual = (event.get(name) for name in ("key", "code", "virtual"))
            value = event.get("text", "")
            if (not all(isinstance(item, str) and len(item) <= 64 for item in (key, code, value))
                    or type(virtual) is not int or not 0 <= virtual <= 255):
                return False
            args = {"type": kind, "key": key, "code": code, "windowsVirtualKeyCode": virtual, "modifiers": modifiers}
            if kind == "keyDown":
                args = {**args, "text": value} if value else as_typed(args)
                if "text" not in args:
                    args["type"] = "rawKeyDown"
                self.keys[code] = {**let_go(args), "modifiers": 0}
            else:
                self.keys.pop(code, None)
            await self.command("Input.dispatchKeyEvent", args)
        elif kind in ("mouseMoved", "mousePressed", "mouseReleased", "mouseWheel"):
            args = {"type": kind, "modifiers": modifiers}
            for name in ("x", "y", "deltaX", "deltaY") if kind == "mouseWheel" else ("x", "y"):
                value = event.get(name)
                if type(value) not in (int, float) or not -100_000 <= value <= 100_000 or not math.isfinite(value):
                    return False
                args[name] = value
            buttons = event.get("buttons", 0)
            if type(buttons) is not int or not 0 <= buttons <= 31:
                return False
            args["buttons"] = buttons
            if kind in ("mousePressed", "mouseReleased"):
                button, count = event.get("button"), event.get("count")
                if button not in ("left", "middle", "right", "back", "forward") or type(count) is not int or not 1 <= count <= 3:
                    return False
                args.update(button=button, clickCount=count)
                if kind == "mousePressed":
                    self.buttons[button] = {**args, "type": "mouseReleased", "buttons": 0, "modifiers": 0}
                else:
                    self.buttons.pop(button, None)
            await self.command("Input.dispatchMouseEvent", args)
        else:
            return False
        return True

    async def command(self, method, args):
        async with asyncio.timeout(2):
            return await self.browser.command(self.tab, method, args)

    async def select_at(self, x, y):
        with suppress(ValueError, OSError, TimeoutError):
            if self.choosing is not None:
                await self.forget_choice()
            found = await self.command("Runtime.evaluate", {
                "expression": SELECT_AT % (json.dumps(x), json.dumps(y)), "objectGroup": SELECT_GROUP})
            handle = ((found or {}).get("result") or {}).get("objectId")
            if not isinstance(handle, str):
                return None
            read = await self.command("Runtime.callFunctionOn", {
                "objectId": handle, "functionDeclaration": SELECT_MENU, "returnByValue": True,
                "arguments": [{"value": SELECT_OPTIONS}, {"value": SELECT_LABEL_CHARS}]})
            menu = select_menu(((read or {}).get("result") or {}).get("value"))
            if menu is not None:
                self.choosing = handle
            return menu
        return None

    async def choose(self, index):
        handle, self.choosing = self.choosing, None
        if handle is None:
            return False
        try:
            done = await self.command("Runtime.callFunctionOn", {
                "objectId": handle, "functionDeclaration": SELECT_CHOOSE, "returnByValue": True,
                "arguments": [{"value": index}]})
        finally:
            await self.forget_choice()
        return ((done or {}).get("result") or {}).get("value") is True

    async def forget_choice(self):
        self.choosing = None
        with suppress(ValueError, OSError, TimeoutError):
            await self.command("Runtime.releaseObjectGroup", {"objectGroup": SELECT_GROUP})

    async def release(self):
        keys, buttons = self.keys, self.buttons
        self.keys, self.buttons = {}, {}
        with suppress(ValueError, OSError, TimeoutError):
            async with asyncio.timeout(2):
                for method, events in (("Input.dispatchKeyEvent", keys), ("Input.dispatchMouseEvent", buttons)):
                    for args in events.values():
                        await self.command(method, args)
