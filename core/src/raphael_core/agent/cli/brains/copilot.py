import asyncio
import shutil
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path

from ..process import login_file
from ..records import workspace_root
from ..signin import Login, output, scoped
from .acp import Acp, AuthenticationRequired, acp_models

BUILT_IN = ("bash", "powershell", "list_bash", "list_powershell", "read_bash", "read_powershell", "stop_bash", "stop_powershell",
            "write_bash", "write_powershell", "apply_patch", "create", "edit", "view", "str_replace_editor", "list_agents",
            "read_agent", "task", "write_agent", "ask_user", "glob", "grep", "rg", "skill", "web_fetch", "store_memory",
            "vote_memory", "read_memories")
DENIED = ("shell", "write", "read", "url", "memory")


def locked(servers):
    allowed = ",".join(servers)
    return ["--acp", "--stdio", "--no-auto-update", "--disable-builtin-mcps", "--no-ask-user",
            "--excluded-tools=" + ",".join(BUILT_IN), "--deny-tool=" + ",".join(DENIED),
            *(["--allow-tool=" + allowed] if allowed else [])]


def private(environ, root):
    home = root / "home"
    return {**{key: value for key, value in environ.items() if not key.upper().startswith("COPILOT_") and key.upper() != "GH_CONFIG_DIR"},
            "COPILOT_HOME": str(home), "XDG_CONFIG_HOME": str(root / "profile" / ".config"),
            "HOME": str(root / "profile"), "USERPROFILE": str(root / "profile")}


class Copilot(Acp):
    id = "copilot"
    executable = "copilot"
    login = ("login",)

    def roots(self, brains):
        return [Path(brains.environ["LOCALAPPDATA"]) / "GitHubCopilotCLI"] if brains.environ.get("LOCALAPPDATA") else []

    def find(self, brains):
        return brains._search(self.executable, self.roots(brains), shim="copilot-shim")

    def credential_files(self, brains):
        return (Path(brains.environ.get("COPILOT_HOME") or Path(brains.home) / ".copilot") / "config.json",)

    async def probe(self, brains, command, environ, tokens):
        async def check(login):
            try:
                models = await self.list_models(brains, command, login=login)
            except AuthenticationRequired:
                return None
            return replace(login, models=models)

        if stored := await check(Login(True)):
            return stored
        for key, token in tokens.items():
            if not token.startswith("ghp_") and (selected := await check(Login(True, key, token))):
                return selected
        if gh := shutil.which("gh", path=environ.get("PATH", "")):
            code, raw, _ = await output([gh, "auth", "token"], environ)
            token = raw.strip()
            if not code and brains.signins.accepts(self.id, token) and not token.startswith("ghp_") and token not in tokens.values():
                if selected := await check(Login(True, "COPILOT_GITHUB_TOKEN", token)):
                    return selected
        return Login(False)

    async def list_models(self, brains, command, *, login=None):
        folder = workspace_root(brains.home) / "models" / self.id
        await asyncio.to_thread((folder / "home").mkdir, parents=True, exist_ok=True)
        login = login or brains.signins.current(self.id)
        environ = private(scoped(brains.environ, self.id), folder)
        with nullcontext() if login.variable else login_file(self.credential_files(brains)[0], folder / "home"):
            return await acp_models(self.id, "GitHub", [*command, *locked(("raphael",))], environ, folder, login)

    async def prepare(self, driver, launch):
        await super().prepare(driver, launch)
        home, profile = Path(launch.root) / "home", Path(launch.root) / "profile"
        home.mkdir(parents=True, exist_ok=True)
        profile.mkdir(exist_ok=True)
        launch.command += [*locked(server["name"] for server in self.servers(launch)), *([f"--model={driver.model}"] if driver.model else [])]
        if driver.home and driver.login and not driver.login.variable:
            launch.files.login(self.credential_files(driver)[0], home)
        launch.environ = private(launch.environ, Path(launch.root))
        return ()


BRAIN = Copilot()
