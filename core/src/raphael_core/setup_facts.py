import shutil
import sys

DOCKER_DOWNLOAD = "https://www.docker.com/products/docker-desktop/"


async def computer(vm) -> dict:
    if vm is None or not vm.enabled:
        return {"state": "unavailable"}
    if vm.remote:
        return {"host": "remote", "state": "running" if await vm.available() else "unreachable"}
    if not await vm.installed():
        return {"host": "this_pc", "state": "docker_missing", "download": DOCKER_DOWNLOAD,
                "system": "windows" if sys.platform == "win32" else "macos" if sys.platform == "darwin" else sys.platform}
    return {"host": "this_pc", "state": "running" if await vm.available() else "docker_stopped"}


def dictation(engine: str | None, local_model: str | None, ready, voice_detector: str) -> dict:
    facts = {"engine": engine, "voice_detector_ready": bool(ready(voice_detector))}
    if local_model is not None:
        facts["local_model"] = local_model
        facts["local_model_ready"] = bool(ready(local_model))
    return facts


def programs() -> dict:
    return {"ffmpeg": shutil.which("ffmpeg") is not None}
