import asyncio
import hashlib
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path

from ...bots.homes import merge
from ..speaker import RAPHAEL_ID
from .native_diagnostics import directory as native_directory
from .process import PRIVATE_PREFIX

CODEX_AUTH = "*/cli/*/codex/home/auth.json"
logger = logging.getLogger(__name__)

KEEP_S = 7 * 86_400
SWEEP_EVERY_S = 86_400
CHECK_EVERY_S = 3600
SESSION = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
SESSION_TABLES = ("agent_conversation_cli_sessions", "agent_cli_sessions", "room_cli_sessions")
IDENTITY_FOLDERS = ("Raphael", "Raphael Dev")
RUN = r"((?:[a-z]+(?:-[a-z]+)*-)?(?:\d+(?:-\d+)?-)?claude)"
ACTIVE = Counter()


@contextmanager
def at_work(member_id):
    ACTIVE[member_id] += 1
    try:
        yield
    finally:
        ACTIVE[member_id] -= 1
        if ACTIVE[member_id] <= 0:
            del ACTIVE[member_id]


def workspace_root(home):
    return native_directory("workspaces") or Path(home) / ".raphael" / "cli-workspaces"


def members_root(brains):
    return Path(getattr(brains, "members", None) or workspace_root(brains.home))


def member_root(brains, member_id):
    return members_root(brains) / str(member_id) / "cli"


def without_workspace(arguments, workspace):
    if isinstance(inner := arguments.get("arguments"), dict):
        return {**arguments, "arguments": without_workspace(inner, workspace)}
    folder = arguments.get("cwd")
    if workspace is None or not isinstance(folder, str) or not os.path.isabs(folder):
        return arguments
    if not Path(os.path.realpath(folder)).is_relative_to(os.path.realpath(workspace)):
        return arguments
    return {name: value for name, value in arguments.items() if name != "cwd"}


def project_name(path):
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def app_folders(projects, root, temp):
    member = re.compile(re.escape(project_name(root)) + r"-(\d+)-cli-" + RUN)
    private = re.compile(re.escape(project_name(Path(temp) / PRIVATE_PREFIX)) + r"[a-z0-9-]{8}")
    try:
        folders = sorted(projects.iterdir())
    except OSError:
        return []
    found = []
    for folder in folders:
        if folder.is_symlink() or not folder.is_dir():
            continue
        if match := member.fullmatch(folder.name):
            found.append((folder, int(match[1])))
        elif private.fullmatch(folder.name):
            found.append((folder, None))
    return found


def recorded(conn):
    tables = {row[0] for row in conn.execute("SELECT lower(name) FROM main.sqlite_master WHERE type IN ('table', 'view')")}
    ids = set()
    for table in SESSION_TABLES:
        if table in tables:
            ids.update(row[0] for row in conn.execute(f"SELECT session_id FROM main.{table}"))
    return ids


def other_databases(data_dir):
    data_dir = Path(data_dir)
    if data_dir.name not in IDENTITY_FOLDERS:
        return []
    paths = []
    for name in IDENTITY_FOLDERS:
        if name == data_dir.name:
            continue
        path = data_dir.parent / name / "raphael.db"
        try:
            path.lstat()
        except FileNotFoundError:
            continue
        paths.append(path)
    return paths


def recorded_elsewhere(paths):
    ids = set()
    for path in paths:
        try:
            conn = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=2)
            try:
                ids |= recorded(conn)
            finally:
                conn.close()
        except sqlite3.Error:
            return None
    return ids


def _newest(path):
    newest = path.lstat().st_mtime
    if path.is_dir() and not path.is_symlink():
        for folder, _, files in os.walk(path):
            for name in files:
                try:
                    newest = max(newest, os.lstat(os.path.join(folder, name)).st_mtime)
                except OSError:
                    pass
            newest = max(newest, os.lstat(folder).st_mtime)
    return newest


def sweep(projects, root, temp, keep, *, now, busy=lambda member: False, members=True, keep_s=KEEP_S):
    cutoff = now - keep_s
    sessions = folders = 0
    for folder, member in app_folders(projects, root, temp):
        if member is not None and (not members or busy(member)):
            continue
        if member is None and (Path(temp) / (PRIVATE_PREFIX + folder.name[-8:].replace("-", "_"))).exists():
            continue
        try:
            quiet = folder.lstat().st_mtime < cutoff
            entries = list(folder.iterdir())
        except OSError:
            continue
        removable, kept = [], False
        for entry in entries:
            stem = entry.name.removesuffix(".jsonl")
            if entry.is_symlink():
                kept = True
            elif SESSION.fullmatch(stem) and entry.is_dir() == (stem == entry.name):
                if stem in keep or _newest(entry) >= cutoff:
                    kept = True
                else:
                    removable.append(entry)
            elif entry.name == "memory" and entry.is_dir() and not any(entry.iterdir()):
                quiet = quiet and entry.lstat().st_mtime < cutoff
            else:
                kept = True
        for entry in removable:
            try:
                if entry.is_dir():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()
                    sessions += 1
            except OSError:
                kept = True
        if not kept and quiet:
            try:
                if (folder / "memory").is_dir():
                    (folder / "memory").rmdir()
                folder.rmdir()
                folders += 1
            except OSError:
                pass
    return sessions, folders


def purge(root, pattern, *, links_only=False):
    if not pattern:
        return
    base = Path(root).resolve()
    for path in Path(root).glob(pattern):
        if not path.parent.resolve().is_relative_to(base):
            continue
        if not links_only or path.is_symlink() or path.lstat().st_nlink > 1:
            path.unlink(missing_ok=True)


def gather(home, members, projects, ids):
    earlier = workspace_root(home)
    homes = native_directory("codex-brains") or Path(home) / ".raphael" / "codex-brains"
    named = re.compile(re.escape(project_name(earlier)) + r"-(\d+)-" + RUN)
    stale = ((homes, "*/auth.json"), (earlier, "*/*/codex/home/auth.json"), (members, CODEX_AUTH))
    links = ((members, "*/cli/*/copilot/home/config.json"),
             (members, "*/cli/*/gemini/home/.gemini/antigravity-cli/antigravity-oauth-token"),
             (earlier, "models/copilot/home/config.json"),
             (earlier, "models/antigravity/.gemini/antigravity-cli/antigravity-oauth-token"))
    for root, pattern in (*stale, *links):
        try:
            purge(root, pattern, links_only=(root, pattern) in links)
        except OSError:
            logger.warning("Could not remove an old CLI sign-in")
    try:
        sources = [path for path in sorted(earlier.iterdir()) if path.name in ids and path.is_dir() and not path.is_symlink()]
        runs = [path for path in sorted(projects.iterdir()) if path.is_dir() and not path.is_symlink()] if projects.is_dir() else []
    except OSError:
        return
    for source in sources:
        try:
            for workspace in sorted(source.glob("*/codex")):
                codex = homes / hashlib.sha256(os.path.normcase(str(workspace.resolve())).encode()).hexdigest()[:24]
                if codex.is_dir() and not codex.is_symlink() and not os.path.lexists(workspace / "home"):
                    codex.rename(workspace / "home")
                    for index in (workspace / "home").glob("state_*.sqlite*"):
                        index.unlink()
            for run in runs:
                if (match := named.fullmatch(run.name)) and match[1] == source.name:
                    merge(run, projects / f"{project_name(members)}-{source.name}-cli-{match[2]}")
            merge(source, Path(members) / source.name / "cli")
        except OSError as error:
            logger.warning("A member's CLI folders stay where they were until a later start (%s)", type(error).__name__)


class CliRecords:
    def __init__(self, conn, home, data_dir, *, members=None, claude_folder=None, clock=time.time, temp=None):
        self.conn, self.data_dir, self.clock = conn, Path(data_dir), clock
        self.home, self.temp = Path(home), temp
        self.members = Path(members) if members else workspace_root(self.home)
        self.projects = Path(claude_folder or self.home / ".claude") / "projects"
        self.stamp = self.data_dir / "cli-records-swept"
        self.task = None

    def gather(self):
        ids = {RAPHAEL_ID, *(row[0] for row in self.conn.execute("SELECT id FROM members"))}
        gather(self.home, self.members, self.projects, {str(member) for member in ids})

    def due(self):
        try:
            return self.clock() - self.stamp.stat().st_mtime >= SWEEP_EVERY_S
        except OSError:
            return True

    async def sweep_once(self):
        if not self.due():
            return None
        try:
            keep = recorded(self.conn)
        except sqlite3.Error as error:
            logger.warning("The members' CLI records were not swept (%s)", type(error).__name__)
            return None

        def work():
            elsewhere = recorded_elsewhere(other_databases(self.data_dir))
            if elsewhere is None:
                return None
            return sweep(self.projects, self.members, self.temp or tempfile.gettempdir(), keep | elsewhere,
                         now=self.clock(), busy=lambda member: ACTIVE.get(member, 0) > 0)
        removed = await asyncio.to_thread(work)
        if removed is None:
            logger.warning("The members' CLI records were not swept (another build's database could not be read)")
            return None
        self.stamp.touch()
        if any(removed):
            logger.info("Removed %d old CLI sessions and %d empty CLI record folders of the members' runs", *removed)
        return removed

    def start(self):
        if self.task is None:
            self.task = asyncio.create_task(self._run())

    async def _run(self):
        while True:
            try:
                await self.sweep_once()
            except Exception as error:
                logger.warning("The members' CLI records were not swept (%s)", type(error).__name__)
            await asyncio.sleep(CHECK_EVERY_S)

    async def aclose(self):
        if self.task is not None:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            self.task = None
