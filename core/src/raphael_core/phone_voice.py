import base64
import secrets

from .protocol import NOT_CONFIGURED, NO_LOCAL_MODEL, RpcError, invalid_params


class Recording:
    def __init__(self, app):
        from .device.dictation import DictationService

        self.token = secrets.token_hex(16)
        self.offset = 0
        self.finishing = False
        self.service = DictationService(app, recorder_factory=None, segmenter_factory=app.recording_segmenter,
                                        engine_provider=app._dictation_engine)

    def append(self, params):
        from .messaging.core import MAX_VOICE_BYTES

        if params["offset"] == self.offset:
            try:
                data = base64.b64decode(params["data"], validate=True)
            except ValueError:
                raise invalid_params("invalid recording data") from None
            if not data or len(data) % 2 or self.offset + len(data) > MAX_VOICE_BYTES:
                raise invalid_params("invalid recording range")
            self.service.feed_pcm(self.token, data)
            self.offset += len(data)
        return {"offset": self.offset}


class Recordings:
    def __init__(self, app):
        self.app = app
        self.active = {}

    async def close(self, connection):
        if item := self.active.pop(connection, None):
            await item.service._cancel({"session_id": item.token})

    async def begin(self, connection, params):
        if params.get("format") != "pcm_s16le" or params.get("sample_rate") != 16000 or params.get("channels") != 1:
            raise invalid_params("invalid recording format")
        previous = self.active.get(connection)
        item = self.active[connection] = Recording(self.app)
        try:
            if previous:
                await previous.service._cancel({"session_id": previous.token})
            await self.app._read_stt_engine()
            local = self.app._stt_engine == "local"
            if local and self.app._speech.engine_name is None:
                raise RpcError(NO_LOCAL_MODEL, "No speech model")
            self.app._speech.require_models(engine_needed=local)
            await self.app._wait_for(self.app._kit)
            if self.active.get(connection) is not item:
                raise invalid_params("recording closed")
            await item.service._start({"session_id": item.token, "purpose": "agent",
                                       "ui_language": self.app.agent._owner_language() or "en"})
            return {"token": item.token, "offset": 0}
        except BaseException:
            if self.active.get(connection) is item:
                await self.close(connection)
            raise

    async def call(self, connection, params):
        try:
            action = params["action"]
            if action == "begin":
                return await self.begin(connection, params)
            item = self.active.get(connection)
            if not item or item.token != params["token"]:
                if action == "status":
                    return {"offset": 0, "restart": True}
                raise invalid_params("unavailable recording")
            if action == "status":
                return {"offset": item.offset}
            if action == "cancel":
                await self.close(connection)
                return {}
            if item.finishing:
                raise invalid_params("recording in progress")
            if action == "append":
                return item.append(params)
            if action != "finish" or not item.offset or params.get("size") != item.offset:
                raise invalid_params("incomplete recording")
            item.finishing = True
            try:
                result = await item.service._stop({"session_id": item.token})
                return {"text": result["text"]}
            finally:
                if self.active.get(connection) is item:
                    del self.active[connection]
        except RpcError as error:
            if error.code in (NO_LOCAL_MODEL, NOT_CONFIGURED):
                return {"reason_key": "models.001"}
            raise
