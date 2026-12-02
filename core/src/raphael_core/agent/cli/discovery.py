import asyncio
import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path

from .process import Child, subscription_env
from .records import workspace_root
from .terminal_login import TerminalSignIn
from .models import (ANSI, CURSOR_INVOKED, runnable_model, claude_cli_models, claude_models, codex_models, antigravity_models,
                     cursor_models, find_model)
from ...brain.model_ref import CLI_NAMES as NAMES

logger = logging.getLogger(__name__)

CLAUDE_KEYCHAIN_SERVICE = "Claude Code-credentials"
KEYCHAIN_TTL_S = 30


def keychain_stamp(service=CLAUDE_KEYCHAIN_SERVICE, account=None):
    try:
        found = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", service, *(["-a", account] if account else [])],
                               capture_output=True, text=True, errors="replace", timeout=15)
    except (OSError, subprocess.SubprocessError):
        return None
    if found.returncode != 0:
        return None
    return next((line.strip() for line in found.stdout.splitlines() if '"mdat"' in line), "present")


ANTIGRAVITY_KEYCHAIN = ("gemini", "antigravity")
ANTIGRAVITY_CREDENTIAL = "gemini:antigravity*"


def antigravity_keychain_stamp():
    return keychain_stamp(*ANTIGRAVITY_KEYCHAIN)


def credential_stamp(target=ANTIGRAVITY_CREDENTIAL):
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    class FileTime(ctypes.Structure):
        _fields_ = [("low", wintypes.DWORD), ("high", wintypes.DWORD)]

    class Credential(ctypes.Structure):
        _fields_ = [("Flags", wintypes.DWORD), ("Type", wintypes.DWORD), ("TargetName", wintypes.LPWSTR),
                    ("Comment", wintypes.LPWSTR), ("LastWritten", FileTime), ("CredentialBlobSize", wintypes.DWORD),
                    ("CredentialBlob", ctypes.c_void_p), ("Persist", wintypes.DWORD), ("AttributeCount", wintypes.DWORD),
                    ("Attributes", ctypes.c_void_p), ("TargetAlias", wintypes.LPWSTR), ("UserName", wintypes.LPWSTR)]

    try:
        advapi = ctypes.WinDLL("advapi32", use_last_error=True)
        enumerate_ = advapi.CredEnumerateW
        enumerate_.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
                               ctypes.POINTER(ctypes.POINTER(ctypes.POINTER(Credential))))
        enumerate_.restype = wintypes.BOOL
        count, found = wintypes.DWORD(), ctypes.POINTER(ctypes.POINTER(Credential))()
        if not enumerate_(target, 0, ctypes.byref(count), ctypes.byref(found)):
            return None
        try:
            times = [(found[i].contents.LastWritten.high << 32) | found[i].contents.LastWritten.low for i in range(count.value)]
        finally:
            advapi.CredFree(found)
        return max(times) if times else None
    except (OSError, AttributeError, ValueError):
        return None


LOGIN = {"claude": "claude auth login", "codex": "codex login", "gemini": "agy", "cursor": "cursor-agent login"}
EXECUTABLE = {"claude": "claude", "codex": "codex", "gemini": "agy", "cursor": "cursor-agent"}
MODEL_LISTS = ("claude", "codex", "gemini", "cursor")
CURSOR_BUILD = re.compile(r"(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2}-\d{2}-\d{2}))?-[a-f0-9]+")
CURSOR_STATUS_S = 30
DISCOVERY_TTL_S = 60
VERSION_CHECK_S = 2
SIGNIN_LOST_S = 30 * 60
SIGNIN_WATCH_S = 10
SIGNED_OUT_WATCH_S = 3
SIGNED_OUT_WATCH_FOR_S = 15 * 60
SIGNED_OUT_ASK_S = 5 * 60
SIGNIN_LOOK_S = 2
SIGNIN_ASK_S = 10
SIGNIN_ASK_FAST_FOR_S = 5 * 60
SIGNIN_ASK_LATER_S = 60
SIGNIN_ASK_UNTIL_S = 30 * 60


def brain_ref(value):
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"cli:(claude|codex|gemini|cursor)(?::([A-Za-z0-9][A-Za-z0-9._/-]{0,199}))?(?:\?effort=(none|minimal|low|medium|high|xhigh|max))?", value)
    return (match[1], match[2]) if match else None


def brain_effort(value):
    return value.partition("?effort=")[2] or None if brain_ref(value) else None


def cli_available(installed, logged_in, disconnected=False):
    return bool(installed) and logged_in is True and not bool(disconnected)


WINDOWS_LAUNCHERS = (".exe", ".bat", ".cmd", ".ps1")


def _windows_path(path):
    return [folder for part in path.split(";") if (folder := Path(part.strip().strip('"'))).is_absolute()]


def _windows_node(path):
    return next((str(folder / "node.exe") for folder in _windows_path(path) if (folder / "node.exe").is_file()), None)


def _registered_windows_node():
    import winreg

    for hive, location in ((winreg.HKEY_CURRENT_USER, "Environment"),
                           (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")):
        try:
            with winreg.OpenKey(hive, location) as key:
                path, kind = winreg.QueryValueEx(key, "Path")
            if kind == winreg.REG_EXPAND_SZ:
                path = winreg.ExpandEnvironmentStrings(path)
        except OSError:
            continue
        if isinstance(path, str) and (node := _windows_node(path)):
            return node
    return None


def _suffixes(environ):
    if sys.platform != "win32":
        return (".exe", ".cmd", ".ps1", "")
    listed = environ.get("PATHEXT", "").lower().split(";")
    return [suffix for suffix in dict.fromkeys((*listed, *WINDOWS_LAUNCHERS)) if suffix in WINDOWS_LAUNCHERS]


def _path_candidates(executable, environ):
    path_value = environ.get("PATH", "")
    if sys.platform == "win32":
        return [folder / (executable + suffix) for folder in _windows_path(path_value) for suffix in _suffixes(environ)]
    found = shutil.which(executable, path=path_value)
    return [Path(found)] if found else []


def resolve_command(path, environ=None):
    path = Path(path).resolve()
    environ = os.environ if environ is None else environ
    suffix = path.suffix.lower()
    if sys.platform == "win32" and suffix not in WINDOWS_LAUNCHERS:
        raise ValueError("unsupported_launcher")
    if suffix not in (".cmd", ".ps1", ".bat"):
        return [str(path)]
    text = path.read_text(encoding="utf-8-sig")
    match = re.search(r'["\'](?:%~dp0|%dp0%|\$basedir)[/\\]([^"\'\r\n]+\.(?:js|cjs|mjs))["\']', text, re.I)
    if not match:
        raise ValueError("unsupported_shim")
    entry = (path.parent / match[1].replace("\\", "/")).resolve()
    if not entry.is_file() or not entry.is_relative_to(path.parent):
        raise ValueError("unsupported_shim")
    node = path.parent / "node.exe"
    found = str(node) if node.is_file() else _path_node(environ)
    if not found:
        raise ValueError("node_missing")
    return [found, str(entry)]


def _path_node(environ):
    path_value = environ.get("PATH", "")
    if sys.platform == "win32":
        return _windows_node(path_value) or _registered_windows_node()
    return shutil.which("node", path=path_value)


def cursor_command(root, environ):
    try:
        builds = [(CURSOR_BUILD.fullmatch(folder.name), folder) for folder in (Path(root) / "versions").iterdir()]
    except OSError:
        return None
    builds = [(match, folder) for match, folder in builds if match and (folder / "index.js").is_file()]
    if not builds:
        return None
    _, latest = max(builds, key=lambda build: (*(int(part) for part in build[0].groups()[:3]), build[0][4] or "", build[1].name))
    node = next((str(latest / name) for name in ("node.exe", "node") if (latest / name).is_file()), None) or _path_node(environ)
    return [node, str(latest / "index.js")] if node else None


def cursor_verdict(text):
    said = ANSI.sub("", text or "")
    start, end = said.find("{"), said.rfind("}")
    try:
        value = json.loads(said[start:end + 1]) if 0 <= start < end else None
    except ValueError:
        return None
    if not isinstance(value, dict) or value.get("status") == "error" or not isinstance(value.get("isAuthenticated"), bool):
        return None
    return value["isAuthenticated"]


def cursor_status(command, environ):
    try:
        done = subprocess.run([*command, "status", "--format", "json"], env={**subscription_env(environ), **CURSOR_INVOKED},
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=CURSOR_STATUS_S,
                              **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}))
    except (OSError, subprocess.SubprocessError):
        return None
    return cursor_verdict(done.stdout.decode("utf-8", errors="replace"))


def owners_keychain(home):
    return keychain_stamp if home is None and sys.platform == "darwin" else None


def owners_credentials(home):
    if home is not None:
        return None
    return {"darwin": antigravity_keychain_stamp, "win32": credential_stamp}.get(sys.platform)


class CliBrains:
    def work_folder(self, member_id):
        if self.settings is None:
            return None
        from ...folders import choice
        try:
            return choice(self.settings, member_id)
        except (KeyError, TypeError, ValueError, sqlite3.Error):
            return None

    def __init__(self, *, home=None, environ=None, commands=None, notify=None, settings=None, clock=time.monotonic, keychain=None,
                 credentials=None):
        self._keychain = keychain if keychain is not None else owners_keychain(home)
        self._credentials = credentials if credentials is not None else owners_credentials(home)
        self._store_seen = {}
        self._status_seen = {}
        self._verdict = {}
        self._agy_lock = asyncio.Lock()
        self.home = Path.home() if home is None else Path(home)
        self.environ = dict(os.environ if environ is None else environ)
        self.commands = commands
        self.notify = notify
        self.settings = settings
        self.context_windows = {}
        self._disconnected = set()
        self._signing = {}
        self._signed = {}
        self._cancelled = set()
        self._closed = False
        self._sign_in_start = {}
        self._sign_in_watch = {}
        self._checking = {}
        self._lost = {}
        self._lost_watch = None
        self.on_back = []
        self._previous = None
        self._lock = asyncio.Lock()
        self._watcher = None
        self._last_used = 0.0
        self._read_stamps = {}
        self._wake = asyncio.Event()
        self._models = {}
        self._fill_after_refresh = set()
        self._model_refresh = None
        self._models_at = {}
        self._clock = clock
        self._commands_cache = {}
        self._versions = {}
        self._discovery_generation = {}
        self._command_lock = threading.RLock()

    def command(self, name):
        with self._command_lock:
            cached = self._commands_cache.get(name)
            if cached and self._clock() < cached[0]:
                return list(cached[1]) if cached[1] is not None else None
            command = self._find_command(name)
            self._commands_cache[name] = (self._clock() + DISCOVERY_TTL_S, tuple(command) if command else None)
            return list(command) if command else None

    def invalidate(self, name=None):
        with self._command_lock:
            for identifier in (NAMES if name is None else (name,)):
                self._commands_cache.pop(identifier, None)
                self._versions.pop(identifier, None)
                self._store_seen.pop(identifier, None)
                self._status_seen.pop(identifier, None)
                self._discovery_generation[identifier] = self._discovery_generation.get(identifier, 0) + 1

    def _find_command(self, name):
        if self.commands is not None:
            return self.commands.get(name)
        if name == "cursor" and self.environ.get("LOCALAPPDATA"):
            if found := cursor_command(Path(self.environ["LOCALAPPDATA"]) / "cursor-agent", self.environ):
                return found
        executable = EXECUTABLE.get(name, name)
        roots = [self.home / ".local" / "bin", self.home / ".bun" / "bin"]
        if sys.platform == "darwin":
            roots.extend([Path("/opt/homebrew/bin"), Path("/usr/local/bin"), self.home / ".npm-global" / "bin",
                          self.home / ".volta" / "bin", self.home / ".claude" / "local"])
        if self.environ.get("APPDATA"):
            roots.append(Path(self.environ["APPDATA"]) / "npm")
        if self.environ.get("LOCALAPPDATA"):
            local = Path(self.environ["LOCALAPPDATA"])
            roots.extend([local / "Microsoft" / "WinGet" / "Links", local / "Programs" / executable,
                          local / "Programs" / "Claude", local / "npm", local / "agy" / "bin"])
        candidates = _path_candidates(executable, self.environ)
        candidates.extend(root / (executable + suffix) for root in roots for suffix in _suffixes(self.environ))
        for path in candidates:
            if path.is_file():
                try:
                    return resolve_command(path, self.environ)
                except (ValueError, OSError):
                    continue
        return None

    def _credential_files(self, name):
        claude = Path(self.environ.get("CLAUDE_CONFIG_DIR", self.home / ".claude"))
        codex = Path(self.environ.get("CODEX_HOME", self.home / ".codex"))
        return {
            "claude": (claude / ".credentials.json", claude / "credentials.json"),
            "codex": (codex / "auth.json",),
            "gemini": (),
            "cursor": (self._cursor_auth(),),
        }[name]

    def _cursor_auth(self):
        if sys.platform == "win32":
            return Path(self.environ.get("APPDATA") or self.home / "AppData" / "Roaming") / "Cursor" / "auth.json"
        if sys.platform == "darwin":
            return self.home / ".cursor" / "auth.json"
        return Path(self.environ.get("XDG_CONFIG_HOME") or self.home / ".config") / "cursor" / "auth.json"

    def _cursor_signed_in(self):
        stamp = self._credential_stamp("cursor")
        if stamp == (None,):
            return False
        seen = self._status_seen.get("cursor")
        if seen is not None and seen[0] == stamp:
            return seen[1]
        command = self.command("cursor")
        verdict = cursor_status(command, self.environ) if command else False
        if verdict is not None:
            self._status_seen["cursor"] = (stamp, verdict)
        return verdict

    def logged_in(self, name):
        if name == "cursor":
            return self._cursor_signed_in()
        try:
            if any(path.is_file() for path in self._credential_files(name)):
                return True
        except OSError:
            return None
        stored = self._store_item(name, fresh=False)
        if name == "gemini":
            verdict = self._verdict.get(name)
            return verdict[0] if verdict is not None and verdict[1] == stored else stored is not None
        if name == "claude" and stored is not None:
            return True
        return None if name == "claude" else False

    def _store(self, name):
        return {"claude": self._keychain, "gemini": self._credentials}.get(name)

    def _store_item(self, name, *, fresh):
        look = self._store(name)
        if look is None:
            return None
        seen = self._store_seen.get(name)
        if fresh or seen is None or self._clock() >= seen[0]:
            seen = self._store_seen[name] = (self._clock() + KEYCHAIN_TTL_S, look())
        return seen[1]

    def _store_seen_item(self, name):
        seen = self._store_seen.get(name)
        return seen[1] if seen else None

    def _credential_stamp(self, name, *, fresh=True):
        stamp = []
        for path in self._credential_files(name):
            try:
                stamp.append(path.stat().st_mtime_ns)
            except OSError:
                stamp.append(None)
        if self._store(name) is not None:
            stamp.append(self._store_item(name, fresh=fresh))
        return tuple(stamp)

    def sign_in_lost(self, name, cause):
        if name not in NAMES or cause not in ("expired", "signed_out"):
            return
        if name == "gemini":
            self._models_at.pop(name, None)
        self._status_seen.pop(name, None)
        before = self._lost.get(name)
        self._lost[name] = (cause, self._clock(), self._credential_stamp(name))
        if before is None or before[0] != cause:
            self._changed()
        self._watch_lost()

    def sign_in_back(self, name):
        self._came_back(name)

    def sign_in_cause(self, name):
        lost = self._lost.get(name)
        return lost[0] if lost else None

    def sign_in_missing(self, name):
        lost = self._lost.get(name)
        if lost is None:
            return None
        cause, at, stamp = lost
        if self._credential_stamp(name) != stamp:
            self._came_back(name)
            return None
        return None if self._clock() - at >= SIGNIN_LOST_S else cause

    def _changed(self):
        self._previous = None
        if self.notify:
            self.notify("brains.changed", {})

    def _came_back(self, name, *, always=False):
        held = self._lost.pop(name, None) is not None
        if held:
            self._changed()
        if held or always:
            for callback in list(self.on_back):
                try:
                    callback(name)
                except Exception as error:
                    logger.warning("The cleanup after a CLI sign-in failed: %s", type(error).__name__)

    def _watch_lost(self):
        if self._lost_watch is not None or not self._lost:
            return
        try:
            self._lost_watch = asyncio.get_running_loop().create_task(self._watch_lost_loop())
        except RuntimeError:
            self._lost_watch = None

    async def _watch_lost_loop(self):
        try:
            while self._lost:
                await asyncio.sleep(SIGNIN_WATCH_S)
                await self.check_lost()
        finally:
            self._lost_watch = None

    async def check_lost(self):
        for name in list(self._lost):
            stamp = await asyncio.to_thread(self._credential_stamp, name)
            lost = self._lost.get(name)
            if lost is not None and stamp != lost[2]:
                self._came_back(name)

    def disconnected(self, name):
        if self.settings is not None:
            return name in self.settings.get("disconnected_clis")
        return name in self._disconnected

    def _set_disconnected(self, name, value):
        if name not in NAMES:
            raise ValueError("cli_unknown")
        if self.settings is not None:
            items = [item for item in self.settings.get("disconnected_clis") if item != name]
            if value:
                items.append(name)
            self.settings.set("disconnected_clis", items)
        elif value:
            self._disconnected.add(name)
        else:
            self._disconnected.discard(name)

    def available(self, name, *, command=None, logged_in=None):
        if command is None:
            command = self.command(name)
        if logged_in is None:
            logged_in = self.logged_in(name) if command else False
        return cli_available(command, logged_in, self.disconnected(name))

    def _claude_folder(self):
        return Path(self.environ.get("CLAUDE_CONFIG_DIR", self.home / ".claude"))

    def _known_models(self, name):
        return self._models.get(name) or (claude_models(self._claude_folder()) if name == "claude" else [])

    def antigravity_model(self, reference):
        _, model = brain_ref(reference)
        row = find_model(self._known_models("gemini"), reference.partition("?")[0])
        if row and row.get("effort_models"):
            chosen = row["effort_models"].get(brain_effort(reference)) or runnable_model(row)
            return brain_ref(chosen)[1]
        return model

    def model_ids(self, reference):
        name, model = brain_ref(reference)
        row = find_model(self._known_models(name), reference.partition("?effort=")[0])
        return (row["id"].rpartition(":")[2], *row.get("aliases", ())) if row else (model,)

    def model_name(self, reference):
        found = brain_ref(reference)
        if not found:
            return None
        base = reference.partition("?effort=")[0]
        row = find_model(self._known_models(found[0]), base)
        return row["name"] if row and row.get("name") else NAMES[found[0]]

    def with_effort(self, model, effort):
        name, _ = brain_ref(model)
        base = model.partition("?effort=")[0]
        models = self._known_models(name)
        entry = find_model(models, base) or next((m for m in models if base in m.get("effort_models", {}).values()), None)
        if entry is None and base == f"cli:{name}":
            entry = next((m for m in models if m.get("is_default")), None)
            if entry is not None:
                base = entry["id"]
        if entry is None:
            return f"{base}?effort={effort}"
        levels = entry.get("reasoning_efforts", [])
        if not levels:
            return base
        chosen = effort if effort in levels else next((e for e in ("low", "medium", "none", "minimal") if e in levels), levels[0])
        return entry.get("effort_models", {}).get(chosen) or f"{base}?effort={chosen}"

    def _recommended_models(self, name, models=None):
        from ...brain.first_models import recommendations

        rows = self._known_models(name) if models is None else models
        rows = rows or [{"id": f"cli:{name}"}]
        return recommendations([{**row, "id": runnable_model(row)} for row in rows])

    def starting_answer_model(self) -> str:
        for name in NAMES:
            if self.available(name) and (answer := self._recommended_models(name).get("answer")):
                return answer
        return ""

    def _fill_models(self, name, models=None):
        from ...brain.settings import SettingsStore
        if isinstance(self.settings, SettingsStore):
            choices = {role: model for role, model in self._recommended_models(name, models).items() if role in ("answer", "quick")}
            self.settings.fill_models(NAMES[name], choices, self.notify)

    async def _one(self, name):
        command = await asyncio.to_thread(self.command, name)
        if command:
            self._read_stamps[name] = await asyncio.to_thread(self._credential_stamp, name, fresh=False)
        logged_in = await asyncio.to_thread(self.logged_in, name) if command else False
        disconnected = self.disconnected(name)
        available = cli_available(command, logged_in, disconnected)
        models = await asyncio.to_thread(self._known_models, name) if available else []
        item = {"id": name, "name": NAMES[name], "installed": bool(command),
                "logged_in": logged_in, "disconnected": disconnected, "available": available,
                "login_command": LOGIN[name], "models": models,
                "signing_in": self._signing_in(name), "login_result": self._signed.get(name),
                "sign_in_lost": self.sign_in_cause(name)}
        if command:
            cached = self._versions.get(name)
            if cached and self._clock() < cached[0] and cached[1] == tuple(command):
                version = cached[2]
            else:
                generation = self._discovery_generation.get(name, 0)
                version = await self._read_version(name, command)
                if generation == self._discovery_generation.get(name, 0):
                    self._versions[name] = (self._clock() + DISCOVERY_TTL_S, tuple(command), version)
            item.update(version)
        return item

    async def _read_version(self, name, command):
        child = Child([*command, "--version"], environ=self.environ)
        try:
            async with asyncio.timeout(VERSION_CHECK_S):
                await child.start()
                line = await child.process.stdout.readline()
                await child.process.wait()
            if child.process.returncode == 0:
                return {"version": " ".join(line.decode("utf-8", errors="replace").split())[:120]}
        except (OSError, ValueError, TimeoutError):
            return {"notes": "Version check unavailable"}
        finally:
            await child.kill()
        return {}

    async def list(self, _params=None):
        self._last_used = asyncio.get_running_loop().time()
        async with self._lock:
            waiting = set(self._signed_out())
            value = {"clis": list(await asyncio.gather(*(self._one(name) for name in NAMES)))}
            before = {item["id"] for item in (self._previous or {}).get("clis", []) if item["available"]}
            for item in value["clis"]:
                if item["available"] and item["id"] not in before:
                    if item["models"] or not self._needs_models(item["id"]):
                        self._fill_models(item["id"], item["models"])
                    else:
                        self._fill_after_refresh.add(item["id"])
            if self._previous is not None and self._previous != value and self.notify:
                self.notify("brains.changed", {})
            self._previous = value
            if set(self._signed_out()) - waiting:
                self._wake.set()
        if self._watcher is None:
            self._watcher = asyncio.create_task(self._watch())
        if self._model_refresh is None and any(self._needs_models(name) for name in MODEL_LISTS):
            self._model_refresh = asyncio.create_task(self._refresh_models())
        return value

    def _needs_models(self, name):
        verdict = self._verdict.get(name)
        if self._models.get(name):
            lifetime = 3600
        elif verdict is not None and verdict[0] is False:
            if verdict[1] != self._store_seen_item(name):
                return True
            lifetime = SIGNED_OUT_ASK_S
        else:
            lifetime = 60
        return name not in self._models_at or self._last_used - self._models_at[name] > lifetime

    async def _may_list(self, name, command):
        if name == "gemini":
            return bool(command) and not self.disconnected(name)
        return await self._available_for_command(name, command)

    async def _available_for_command(self, name, command):
        logged_in = await asyncio.to_thread(self.logged_in, name) if command else False
        return cli_available(command, logged_in, self.disconnected(name))

    def _antigravity_folder(self):
        return workspace_root(self.home) / "models" / "antigravity" / ".gemini"

    async def _ask_antigravity(self, command):
        async with self._agy_lock:
            stamp = await asyncio.to_thread(self._store_item, "gemini", fresh=True)
            folder = self._antigravity_folder()
            await asyncio.to_thread(folder.mkdir, parents=True, exist_ok=True)
            try:
                models = await antigravity_models(command, self.environ,
                    self.home / ".gemini" / "antigravity-cli" / "settings.json", gemini_dir=folder, cwd=folder.parent)
            except ValueError as error:
                if str(error) != "signed_out":
                    raise
                models = None
            was = await asyncio.to_thread(self.logged_in, "gemini")
            self._verdict["gemini"] = (models is not None, stamp)
            if models is None:
                self._models.pop("gemini", None)
            if await asyncio.to_thread(self.logged_in, "gemini") != was:
                self._changed()
            return models

    async def _refresh_one(self, name):
        command = await asyncio.to_thread(self.command, name)
        if not self._needs_models(name) or not await self._may_list(name, command):
            return
        try:
            if name == "claude":
                models = await claude_cli_models(command, self.environ, self._claude_folder(),
                                                 cwd=workspace_root(self.home) / "models")
            elif name == "codex":
                models = await codex_models(command, self.environ,
                    Path(self.environ.get("CODEX_HOME", self.home / ".codex")) / "config.toml")
            elif name == "cursor":
                folder = workspace_root(self.home) / "models" / "cursor"
                await asyncio.to_thread(folder.mkdir, parents=True, exist_ok=True)
                models = await cursor_models(command, self.environ, cwd=folder)
            else:
                models = await self._ask_antigravity(command)
                if models is None:
                    self._models_at[name] = asyncio.get_running_loop().time()
                    return
            if models != self._models.get(name):
                self._models[name] = models
                if self.notify:
                    self.notify("brains.changed", {})
        except (OSError, ValueError, TimeoutError):
            self._models_at[name] = asyncio.get_running_loop().time() - (0 if self._models.get(name) else 50)
            return
        finally:
            if name in self._fill_after_refresh:
                self._fill_after_refresh.discard(name)
                if await self._available_for_command(name, command):
                    self._fill_models(name, await asyncio.to_thread(self._known_models, name))
        self._models_at[name] = asyncio.get_running_loop().time()

    async def _refresh_models(self):
        try:
            await asyncio.gather(*(self._refresh_one(name) for name in MODEL_LISTS))
        finally:
            self._model_refresh = None

    def _purge_raphael_credentials(self, name):
        paths = []
        if name == "codex":
            root = self.home / ".raphael" / "codex-brains"
            paths = list(root.glob("*/auth.json"))
        elif name == "gemini":
            root = self.home / ".raphael" / "cli-workspaces"
            paths = list(root.glob("*/*/gemini/home/.gemini/config/mcp_config.json"))
        elif name == "cursor":
            root = self.home / ".raphael" / "cli-workspaces"
            paths = list(root.glob("*/*/cursor/workspace/.cursor/mcp.json"))
        else:
            return
        if not root.resolve().is_relative_to((self.home / ".raphael").absolute()):
            raise ValueError("cli_credential_path")
        for path in paths:
            if not path.parent.resolve().is_relative_to(root.resolve()):
                raise ValueError("cli_credential_path")
            path.unlink(missing_ok=True)

    def disconnect(self, name):
        self.invalidate(name)
        self._set_disconnected(name, True)
        self._purge_raphael_credentials(name)
        self._previous = None
        if self.notify:
            self.notify("brains.changed", {})
        return {"disconnected": True}

    def login(self, name, *, again=False):
        if name not in NAMES:
            raise ValueError("cli_unknown")
        self.invalidate(name)
        command = self.command(name)
        if not command:
            raise ValueError("cli_missing")
        if self._signing_in(name):
            return {"started": True, "running": True}
        if self.logged_in(name) is True and not again:
            self._reconnect(name)
            self._fill_models(name)
            if self.notify:
                self.notify("brains.changed", {})
            return {"started": False, "reconnected": True}
        if os.name != "nt" and sys.platform != "darwin":
            raise ValueError("cli_missing")
        arguments = {"claude": ["auth", "login"], "codex": ["login"], "gemini": [], "cursor": ["login"]}[name]
        start = self._store_seen_item(name) if name == "gemini" else None
        if sys.platform == "darwin":
            process = TerminalSignIn([*command, *arguments])
        else:
            process = subprocess.Popen([*command, *arguments], env=subscription_env(self.environ),
                                       creationflags=subprocess.CREATE_NEW_CONSOLE, close_fds=True)
        self._signing[name] = process
        self._signed.pop(name, None)
        self._reconnect(name)
        self._follow_login(name, process)
        if name == "gemini":
            self._sign_in_start[name] = start
            self._look_for_sign_in(name, process, start)
        if self.notify:
            self.notify("brains.changed", {})
        return {"started": True}

    def cancel_login(self, name):
        if name not in NAMES:
            raise ValueError("cli_unknown")
        process = self._signing.get(name)
        if process is not None and process.poll() is None:
            self._cancelled.add(process)
            process.terminate()
        elif (check := self._checking.pop(name, None)) is not None:
            check.cancel()
            self.invalidate(name)
            self._previous = None
            if self.notify:
                self.notify("brains.changed", {})
        return {"cancelled": True}

    def _signing_in(self, name):
        process = self._signing.get(name)
        return process is not None and process.poll() is None or name in self._checking

    async def _sign_in_there(self, name, start, *, ask=True):
        stamp = await asyncio.to_thread(self._store_item, name, fresh=True)
        if stamp is not None and stamp != start:
            return True
        if not ask:
            return False
        try:
            command = await asyncio.to_thread(self.command, name)
            return bool(command) and await self._ask_antigravity(command) is not None
        except (OSError, ValueError, TimeoutError):
            return False

    def _look_for_sign_in(self, name, process, start):
        if self._closed:
            return
        try:
            task = asyncio.get_running_loop().create_task(self._sign_in_look(name, process, start))
        except RuntimeError:
            return
        self._stop_looking(name)
        self._sign_in_watch[name] = task

    def _stop_looking(self, name):
        task = self._sign_in_watch.pop(name, None)
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def _sign_in_look(self, name, process, start):
        opened, asked = self._clock(), None
        try:
            while True:
                await asyncio.sleep(SIGNIN_LOOK_S)
                if self._signing.get(name) is not process or process.poll() is not None or process in self._cancelled:
                    return
                open_for = self._clock() - opened
                every = SIGNIN_ASK_S if open_for < SIGNIN_ASK_FAST_FOR_S else SIGNIN_ASK_LATER_S
                ask = open_for < SIGNIN_ASK_UNTIL_S and (asked is None or self._clock() - asked >= every)
                found = await self._sign_in_there(name, start, ask=ask)
                if ask:
                    asked = self._clock()
                if (found and self._signing.get(name) is process and process.poll() is None
                        and process not in self._cancelled):
                    del self._signing[name]
                    self._sign_in_start.pop(name, None)
                    release = getattr(process, "release", None)
                    if release is not None:
                        release()
                    self._settle_login(name, True)
                    return
        finally:
            if self._sign_in_watch.get(name) is asyncio.current_task():
                del self._sign_in_watch[name]

    async def _check_sign_in(self, name, start):
        try:
            found = await self._sign_in_there(name, start)
        except Exception as error:
            logger.warning("Looking for Antigravity's sign-in failed: %s", type(error).__name__)
            found = False
        finally:
            if self._checking.get(name) is asyncio.current_task():
                del self._checking[name]
        self._settle_login(name, found)

    def _follow_login(self, name, process):
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        def wait():
            code = process.wait()
            if loop is None:
                self._login_ended(name, process, code)
            else:
                try:
                    loop.call_soon_threadsafe(self._login_ended, name, process, code)
                except RuntimeError:
                    pass

        threading.Thread(target=wait, name=f"{name}-sign-in", daemon=True).start()

    def _login_ended(self, name, process, code):
        if self._closed or self._signing.get(name) is not process:
            return
        del self._signing[name]
        self._stop_looking(name)
        start = self._sign_in_start.pop(name, None)
        if process in self._cancelled:
            self._cancelled.discard(process)
            self.invalidate(name)
            self._previous = None
            if self.notify:
                self.notify("brains.changed", {})
            return
        if name != "gemini":
            self._settle_login(name, code == 0)
            return
        try:
            self._checking[name] = asyncio.get_running_loop().create_task(self._check_sign_in(name, start))
        except RuntimeError:
            stamp = self._store_item(name, fresh=True)
            self._settle_login(name, stamp is not None and stamp != start or self.logged_in(name) is True)

    def _settle_login(self, name, done):
        self.invalidate(name)
        self._signed[name] = "done" if done else "stopped"
        if done:
            self._came_back(name, always=True)
            self._reconnect(name)
            self._fill_models(name)
        self._previous = None
        if self.notify:
            self.notify("brains.changed", {})

    def _reconnect(self, name):
        self._set_disconnected(name, False)
        self._models_at.pop(name, None)
        self._previous = None

    def _signed_out(self):
        return [item["id"] for item in (self._previous or {}).get("clis", [])
                if item["installed"] and not item["disconnected"] and item["logged_in"] is not True
                and not item["signing_in"]]

    async def _watch(self):
        loop = asyncio.get_running_loop()
        try:
            read_at = loop.time()
            while True:
                self._wake.clear()
                idle = loop.time() - self._last_used
                waiting = self._signed_out() if idle < SIGNED_OUT_WATCH_FOR_S else []
                if idle >= 180 and not waiting:
                    break
                try:
                    async with asyncio.timeout(SIGNED_OUT_WATCH_S if waiting else 60):
                        await self._wake.wait()
                    continue
                except TimeoutError:
                    pass
                changed = False
                for name in waiting:
                    stamp = await asyncio.to_thread(self._credential_stamp, name)
                    changed |= stamp != self._read_stamps.get(name)
                if changed or idle < 180 and loop.time() - read_at >= 60:
                    previous = self._last_used
                    await self.list()
                    self._last_used = previous
                    read_at = loop.time()
        finally:
            self._watcher = None

    async def aclose(self):
        self._closed = True
        tasks = [*self._sign_in_watch.values(), *self._checking.values()]
        self._sign_in_watch.clear()
        self._checking.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self._lost_watch:
            self._lost_watch.cancel()
            await asyncio.gather(self._lost_watch, return_exceptions=True)
        if self._model_refresh:
            self._model_refresh.cancel()
            await asyncio.gather(self._model_refresh, return_exceptions=True)
        if self._watcher:
            self._watcher.cancel()
            await asyncio.gather(self._watcher, return_exceptions=True)
