import asyncio
import struct

from ..protocol import invalid_params
from .rfb_view import keystrokes


KEYS = {
    "Enter": (0xff0d, 13), "Backspace": (0xff08, 8), "Tab": (0xff09, 9), "Escape": (0xff1b, 27),
    "ArrowLeft": (0xff51, 37), "ArrowUp": (0xff52, 38), "ArrowRight": (0xff53, 39), "ArrowDown": (0xff54, 40),
    "Delete": (0xffff, 46), "Home": (0xff50, 36), "End": (0xff57, 35), "PageUp": (0xff55, 33),
    "PageDown": (0xff56, 34), "Control": (0xffe3, 17), "Shift": (0xffe1, 16), "Alt": (0xffe9, 18),
    "Meta": (0xffeb, 91), "Space": (32, 32),
    **{f"F{i}": (0xffbd + i, 111 + i) for i in range(1, 13)},
}
MODIFIERS = {"Alt": 1, "Control": 2, "Meta": 4, "Shift": 8}
BUTTONS = {"left": 1, "middle": 2, "right": 4}


def key_packet(key, pressed):
    return struct.pack(">BBxxI", 4, pressed, key)


def typed(text):
    for ch in text.replace("\r\n", "\n").replace("\r", "\n"):
        if ch in ("\n", "\t") or " " <= ch <= "~":
            for symbol, pressed in keystrokes(ch):
                yield key_packet(symbol, pressed)
        elif ord(ch) >= 160:
            symbol = ord(ch) if ord(ch) <= 255 else 0x01000000 | ord(ch)
            yield key_packet(symbol, True)
            yield key_packet(symbol, False)
        else:
            raise invalid_params("unsupported control character")


class Input:
    def __init__(self):
        self.buttons = self.modifiers = 0

    async def send(self, view, params):
        viewer, session = view.viewer, view.session
        async with viewer.control_lock_for(view.token):
            view.check()
            if not view.held() or not view.size or not view.can_control() or not session.sockets:
                raise invalid_params("viewer is read only")
            if view.tab:
                async with viewer.host_browser.action_lock(view.tab):
                    view.check()
                    gate = await viewer.host_gate_for(view.token, session, view.tab)
                    for _, event in self.events(params, view.size, browser=True):
                        view.check()
                        if not await gate.dispatch(event):
                            raise invalid_params("input unavailable")
            else:
                packets = b"".join(packet for packet, _ in self.events(params, view.size, browser=False))
                await asyncio.to_thread(view.screen.sendall, packets)
            session.input_at = viewer.vm.clock()
        return {}

    def events(self, params, size, *, browser):
        kind = params["kind"]
        if kind in ("text", "paste"):
            text = params["text"]
            if not isinstance(text, str) or not 0 < len(text) <= 8192:
                raise invalid_params("invalid input size")
            yield (None if browser else b"".join(typed(text))), dict(type="text", text=text)
            return
        if kind == "key":
            key, pressed = params["key"], params["pressed"]
            if type(pressed) is not bool or not isinstance(key, str):
                raise invalid_params("invalid key")
            if key in KEYS:
                symbol, virtual = KEYS[key]
            elif len(key) == 1 and " " <= key <= "~":
                symbol, virtual = ord(key), ord(key.upper())
            else:
                raise invalid_params("unknown key")
            flag = MODIFIERS.get(key, 0)
            self.modifiers = self.modifiers | flag if pressed else self.modifiers & ~flag
            event = dict(type="keyDown" if pressed else "keyUp", key=" " if key == "Space" else key,
                         code=key, virtual=virtual, modifiers=self.modifiers)
            if pressed and len(key) == 1 and not self.modifiers & 7:
                event["text"] = key
            yield key_packet(symbol, pressed), event
            return
        x, y = params["x"], params["y"]
        if type(x) is not int or type(y) is not int or not 0 <= x < size[0] or not 0 <= y < size[1]:
            raise invalid_params("pointer outside picture")

        def pointer(wheel=0):
            return struct.pack(">BBHH", 5, self.buttons | wheel, x, y)

        position = dict(x=x, y=y, modifiers=self.modifiers)
        if kind == "move":
            yield pointer(), dict(position, type="mouseMoved", buttons=self.browser_buttons())
        elif kind == "scroll":
            dx, dy = params["dx"], params["dy"]
            if any(type(n) is not int or abs(n) > 1 for n in (dx, dy)) or not (dx or dy):
                raise invalid_params("invalid scroll")
            wheel = {-1: 8, 1: 16, 0: 0}[dy] | {-1: 32, 1: 64, 0: 0}[dx]
            yield pointer(wheel) + pointer(), dict(position, type="mouseWheel", deltaX=dx*100, deltaY=dy*100)
        elif kind in ("click", "down", "up") and params["button"] in BUTTONS:
            button = params["button"]
            bit = BUTTONS[button]
            for pressed in ([True, False] if kind == "click" else [kind == "down"]):
                self.buttons = self.buttons | bit if pressed else self.buttons & ~bit
                event = dict(position, type="mousePressed" if pressed else "mouseReleased",
                             button=button, buttons=self.browser_buttons(), count=1)
                yield pointer(), event
        else:
            raise invalid_params("unknown input")

    def browser_buttons(self):
        return (self.buttons & 1) | ((self.buttons & 2) << 1) | ((self.buttons & 4) >> 1)
