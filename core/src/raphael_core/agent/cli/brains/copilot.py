import asyncio
from pathlib import Path

from ..records import workspace_root
from .acp import Acp, acp_models

BUILT_IN = ("bash", "powershell", "list_bash", "list_powershell", "read_bash", "read_powershell", "stop_bash", "stop_powershell",
            "write_bash", "write_powershell", "apply_patch", "create", "edit", "view", "str_replace_editor", "list_agents",
            "read_agent", "task", "write_agent", "ask_user", "glob", "grep", "rg", "skill", "web_fetch", "store_memory",
            "vote_memory", "read_memories")
DENIED = ("shell", "write", "read", "url", "memory")


def locked(servers):
    return ["--acp", "--stdio", "--no-auto-update", "--disable-builtin-mcps", "--no-ask-user",
            "--excluded-tools=" + ",".join(BUILT_IN), "--deny-tool=" + ",".join(DENIED), "--allow-tool=" + ",".join(servers)]


def private(environ, home):
    return {**{key: value for key, value in environ.items() if not key.upper().startswith("COPILOT_")}, "COPILOT_HOME": str(home)}


class Copilot(Acp):
    id = "copilot"
    executable = "copilot"
    login = ("login",)

    def roots(self, brains):
        return [Path(brains.environ["LOCALAPPDATA"]) / "GitHubCopilotCLI"] if brains.environ.get("LOCALAPPDATA") else []

    def find(self, brains):
        return brains._search(self.executable, self.roots(brains), shim="copilot-shim")

    def credential_files(self, brains):
        return (Path(brains.environ.get("COPILOT_HOME") or brains.home / ".copilot") / "config.json",)

    async def list_models(self, brains, command):
        folder = workspace_root(brains.home) / "models" / self.id
        await asyncio.to_thread((folder / "home").mkdir, parents=True, exist_ok=True)
        return await acp_models(self.id, "GitHub", [*command, *locked(("raphael",))], private(brains.environ, folder / "home"), folder)

    async def prepare(self, driver, launch):
        await super().prepare(driver, launch)
        home, profile = Path(launch.root) / "home", Path(launch.root) / "profile"
        home.mkdir(parents=True, exist_ok=True)
        profile.mkdir(exist_ok=True)
        launch.command += [*locked(server["name"] for server in self.servers(launch)), *([f"--model={driver.model}"] if driver.model else [])]
        launch.environ = {**private(launch.environ, home), "HOME": str(profile), "USERPROFILE": str(profile)}
        return ()


BRAIN = Copilot()
