import asyncio
import json
import secrets

from .computer.phone_input import Input
from .computer.phone_screen import Screen
from .computer.viewer import LEASE_SECONDS
from .protocol import invalid_params


class View:
    def __init__(self, app, params):
        self.app = app
        self.viewer = app.desktop_viewer
        self.params = params
        self.target = secrets.token_hex(16)
        self.token = self.screen = self.tab = None
        self.closed = False
        self.seq = 0
        self.input = Input()
        self.size = None
        self.reading = None
        self.previous = None

    def conversation(self):
        self.app.agent.conversations.get(self.params["conversation_id"], self.params["member_id"])

    async def open(self):
        self.conversation()
        viewer = self.viewer
        state = await viewer.status(self.params)
        if self.closed or not state.get("ready") or state.get("state") != "running":
            raise invalid_params("viewer unavailable")
        result = await viewer.open(self.params, existing_only=True)
        self.token = result["session"]
        self.session = session = viewer.sessions[self.token]
        self.revision = session.revision
        self.version = self.revision + 1
        self.tab = session.host_tab
        self.kind = "browser" if self.tab else "desktop"
        self.view = (self.tab.view, self.tab.target, self.tab.session) if self.tab else viewer.vm.changes
        self.request = self.takeover()
        self.check()
        if self.tab:
            if not await viewer._register_peer(self.token, self.revision, self.target):
                raise invalid_params("viewer unavailable")
        else:
            _, password = await viewer.connection_for(session)
            self.screen = Screen()
            await asyncio.to_thread(self.screen.connect, viewer.origin, self.token, self.revision, password)
        self.check()
        return self.state()

    def check(self):
        if self.closed or not self.token:
            raise invalid_params("viewer closed")
        self.conversation()
        viewer, session = self.viewer, self.session
        viewer.session({"session": self.token})
        if self.tab:
            current = (viewer.host_current(session) and viewer.host_selected(session) is self.tab
                       and (self.tab.view, self.tab.target, self.tab.session) == self.view
                       and self.tab.conversation == session.conversation_id)
        else:
            current = (viewer.target_current(session.target, session.member_id) and viewer.vm.changes == self.view
                       and session.revision == self.revision and viewer.transport(self.params) == "docker")
        if not current:
            raise invalid_params("viewer target changed")

    def takeover(self):
        if self.tab:
            _, card = self.viewer.host_selection(self.session.member_id, self.session.conversation_id)
            return card.id if card else None
        pending = self.viewer.vm.work.pending(self.session.target)
        return pending.request_id if pending else None

    async def control(self, held):
        if not self.seq or not self.can_control() or self.takeover() != self.request:
            raise invalid_params("viewer is read only")
        async with self.viewer.control_lock_for(self.token):
            self.check()
            if self.takeover() != self.request or not self.can_control():
                raise invalid_params("takeover changed")
            if held and not self.held():
                self.input = Input()
            await self.viewer._control({"session": self.token, "held": held, "takeover": self.request})
            self.check()
            if not held:
                self.input = Input()
                self.request = self.takeover()
        return self.state()

    def can_control(self):
        session, viewer = self.session, self.viewer
        if session.preview:
            return False
        if self.tab:
            return self.tab.conversation == session.conversation_id
        pending = viewer.vm.work.pending(session.target)
        owner = viewer.owners.get(session.owner_key)
        if owner and viewer.teaching and viewer.teaching.active(owner):
            return False
        return not pending or (pending.member_id, pending.conversation_id) == (session.member_id, session.conversation_id)

    def held(self):
        return self.viewer.owners.get(self.session.owner_key) == self.token

    def state(self):
        return dict(target=self.target, version=self.version, kind=self.kind, lease_ms=LEASE_SECONDS * 1000,
                    can_control=self.can_control(), held=self.held())

    async def picture(self):
        if self.screen:
            data, pointer = await asyncio.to_thread(self.screen.picture)
            return data, pointer, (self.screen.width, self.screen.height)
        cast = self.tab.cast
        notice = await self.viewer.host_frame(self.target)
        self.check()
        if not notice:
            raise invalid_params("viewer closed")
        frame = json.loads(notice)
        return frame["image"], cast.pointer, (frame["width"], frame["height"])

    async def next_frame(self):
        while not self.closed:
            self.check()
            if self.reading is None:
                self.reading = asyncio.create_task(self.picture())
            done, _ = await asyncio.wait([self.reading], timeout=1)
            if not done:
                continue
            self.check()
            current = self.reading.result()
            self.reading = None
            if current == self.previous:
                continue
            self.previous = current
            data, pointer, size = current
            if self.size and size != self.size:
                raise invalid_params("viewer size changed")
            self.size = size
            self.seq += 1
            return dict(target=self.target, version=self.version, kind=self.kind, seq=self.seq,
                        width=size[0], height=size[1], pointer=pointer, mime="application/x-bgrx-zlib" if self.screen else "image/jpeg", data=data)

    async def close(self):
        self.closed = True
        if self.reading:
            self.reading.cancel()
            await asyncio.gather(self.reading, return_exceptions=True)
        if self.token:
            token, self.token = self.token, None
            try:
                await self.viewer.close({"session": token})
            finally:
                if self.screen:
                    self.screen.close()
                if self.tab:
                    self.viewer._unregister_peer(token, self.target)
        self.previous = None


class Views:
    def __init__(self, app):
        self.app = app
        self.active = {}

    async def mark_available(self, member, conversations):
        viewer = self.app.desktop_viewer
        desktop = None
        for row in conversations:
            conversation = row["id"]
            transport = viewer.transport({"member_id": member, "conversation_id": conversation})
            if transport == "host":
                tab, _ = viewer.host_selection(member, conversation)
                ready = bool(tab and tab.member == member and tab.conversation == conversation and viewer.host_browser.live(tab))
            elif transport == "docker":
                if desktop is None:
                    desktop = False
                    if await viewer.vm.installed():
                        target = viewer.target({"member_id": member})
                        if viewer.target_current(target, member):
                            desktop = (await viewer.unwatched_status(target)).get("ready") is True
                ready = desktop
            else:
                ready = False
            row["viewer_available"] = ready

    async def close(self, connection):
        if view := self.active.pop(connection, None):
            await view.close()

    async def call(self, connection, method, params):
        view = self.active.get(connection)
        if method == "viewer.open":
            previous = view
            view = self.active[connection] = View(self.app, params)
        elif not view or params["target"] != view.target or params["version"] != view.version:
            raise invalid_params("wrong viewer")
        try:
            if method == "viewer.open":
                if previous:
                    await previous.close()
                return await view.open()
            if method == "viewer.close":
                await self.close(connection)
                return {}
            view.check()
            if method == "viewer.renew":
                await view.viewer.renew({"session": view.token})
                view.check()
                return view.state()
            if method == "viewer.frame":
                return await view.next_frame()
            if method == "viewer.control":
                return await view.control(params["held"])
            if method == "viewer.input":
                try:
                    return await view.input.send(view, params)
                except Exception:
                    raise invalid_params("viewer input unavailable") from None
            raise invalid_params("unsupported viewer request")
        except BaseException:
            if self.active.get(connection) is view:
                del self.active[connection]
            await view.close()
            raise
