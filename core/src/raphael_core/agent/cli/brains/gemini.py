from pathlib import Path

from .. import drivers
from .base import Brain
from ....brain.meter import antigravity as antigravity_usage


class Gemini(Brain):
    id = "gemini"
    searches = True
    executable = "agy"
    low_priority = False
    listing_signs_in = True
    purge = "*/cli/*/gemini/home/.gemini/config/mcp_config.json"

    def roots(self, brains):
        return [Path(brains.environ["LOCALAPPDATA"]) / "agy" / "bin"] if brains.environ.get("LOCALAPPDATA") else []

    def store(self, brains):
        return brains._credentials

    def stored(self, brains, item):
        verdict = brains._verdict.get(self.id)
        return verdict[0] if verdict is not None and verdict[1] == item else item is not None

    async def list_models(self, brains, command):
        return await brains._ask_antigravity(command)

    def model(self, brains, reference, model):
        return brains.antigravity_model(reference) if model and hasattr(brains, "antigravity_model") else model

    def meter(self, loop, usage, main, *, resumed):
        return [(model, row, {**fields, "window": loop._context_window})
                for model, row, fields in super().meter(loop, usage, main, resumed=resumed)]

    def spent(self, usage):
        return antigravity_usage(usage)

    async def prepare(self, driver, launch):
        home = drivers.antigravity_home(launch.root, launch.endpoint, launch.token, launch.system,
                                        computer_endpoint=launch.computer_endpoint, native_search=launch.native_search)
        launch.command += [f"--gemini_dir={home / '.gemini'}", "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "-p="]
        if driver.model:
            launch.command += ["--model", driver.model]
        if launch.session:
            launch.command += ["--conversation", launch.session]
        launch.cwd = launch.work or launch.cwd
        return ()

    async def stream(self, driver, launch):
        await driver.child.send({"event": "user", "message": {"role": "user", "content": launch.user}})
        driver.child.process.stdin.close()
        async for event in driver._antigravity(drivers.antigravity_gemini_dir(launch.root), launch.session):
            yield event

    def forget(self, driver, launch):
        drivers.forget_antigravity_server(launch.root)

    def result_failed(self, packet):
        return (packet.get("result") or {}).get("status") != "SUCCESS"


BRAIN = Gemini()
