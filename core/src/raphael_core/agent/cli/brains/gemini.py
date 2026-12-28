from pathlib import Path

from .. import drivers
from ..models import ANSI
from ..signin import Login, output
from .base import Brain
from ....brain.meter import antigravity as antigravity_usage


class Gemini(Brain):
    id = "gemini"
    searches = True
    executable = "agy"
    low_priority = False
    login = ("login",)
    purge = "*/cli/*/gemini/home/.gemini/config/mcp_config.json"

    def roots(self, brains):
        return [Path(brains.environ["LOCALAPPDATA"]) / "agy" / "bin"] if brains.environ.get("LOCALAPPDATA") else []

    def credential_files(self, brains):
        return (Path(brains.home) / ".gemini" / "antigravity-cli" / "antigravity-oauth-token",)

    def store(self, brains):
        return brains._credentials

    async def probe(self, brains, command, environ, tokens):
        code, raw, error = await output([*command, "login", "--status"], environ)
        text = ANSI.sub("", raw + "\n" + error).strip().casefold()
        if code == 0 and "signed in as " in text:
            return Login(True)
        if code == 1 and "not signed in" in text:
            return Login(False)
        if not any(part in text for part in ("unknown command", "unknown flag", "unrecognized", "unknown option", "unexpected argument")):
            return Login(None)
        try:
            models = await self.list_models(brains, command)
        except ValueError as error:
            if str(error) != "signed_out":
                return Login(None, legacy=True)
            models = None
        return Login(models is not None, legacy=True, models=models)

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
        if driver.home and driver.login:
            launch.files.login(self.credential_files(driver)[0], home / ".gemini" / "antigravity-cli")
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
