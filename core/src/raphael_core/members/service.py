"""The members of the owner's team as RPC methods, with their pictures, their routines' scheduler and
the team as the assistant sees it.

The RPC methods (the main window only, through the shell's allow-list):

- `members.list {ui_language?}` -> `{members, groups}`. `members` is Raphael first (`id` 0, its name
  in the language, its picture when the owner chose one: `avatar_rev` and `avatar_crop`), then every member
  in its place: `{id, name, role, personality, instructions, avatar,
  avatar_rev?, cover?, group_id, model, tools, position, created, unread, unread_from, unread_kind, waiting, preview, last_at}`.
  `preview` is the last line of its thread (one line, cut) and `last_at` when it was said; `unread`
  says the thread has news the owner has not seen (`members.read` clears it), `unread_from` names
  its first unseen turn when known, `unread_kind` what that news is (`message`, `done` for a task or a routine
  that ended well, `failed` for work that went wrong; null when nothing is unread), and `waiting` that a
  question waits for the owner there. `groups` is `[{id, name, position, sources}]`.
- `members.create {name, role?, personality?, instructions?, group_id?, avatar?, tools?, model?, ui_language?, greet?}` ->
  `{member, routine_offer}`. `routine_offer` is the routine offered to a member of a group that
  has places to look (`sources`): `{title, prompt, schedule}` for 「每天早上的進度」 at 09:00, or
  null. It is offered, not made: `routines.create` makes it.
- `members.greet {id}` -> `{turn_id}`: start another hidden greeting before any owner message,
  replacing failed greetings. Only the member's own interactive brain answers it, and the one tool
  it may call is the question card that asks what to take on first (`agent.service.begin_setup`
  carries on from the owner's answer). `id` 0 is Raphael: its empty conversation begins its guided tour.
- `members.update {id, name?, role?, personality?, instructions?, group_id?, avatar?, tools?, model?, position?}`
  -> `{member}`. `avatar` here is "" or a slime, "slime:<character>" or "slime:color:<color>". Raphael (0) is not changed here: its picture is the app's to change.
- `members.delete {id}` -> `{deleted}`: the member, its conversation (and the exchanges of other
  threads with it), its memory folder, its routines, its tasks and its picture, and its own folder in the shared
  computer's workspace (#314). The app asks first. Its own
  computer, if it had one, is removed too, afterwards and in the background (`computer/removals.py`): the answer
  never waits for it, and nothing is asked of the caller about it.
- `members.set_primary {id}` -> `{primary_id}`: the owner's primary contact, the Bot that new work is brought
  to and that hands it to the colleague it belongs to. Raphael (0) until the owner chooses another; exactly one
  at a time. The roster says who it is to every model and to the window (`members.list`'s `team_context`,
  `primary_id`), which is the one place it is read from. It is Raphael again when the member is hidden or
  deleted. This unique contact holds the chief capability; changing it transfers team administration
  and the required room role without rewriting conversations or tasks.
- `members.set_avatar {id, name, mime, data}` -> `{member}`: a picture of the owner's own, in
  base64, checked as the images of a request are (`services.attachments`), copied into
  `<local>\\avatars\\members\\` under a name of its own: the path it came from is never known here.
- `members.set_cover {id, name, mime, data}` -> `{member}`: the same checked image upload, kept
  unchanged in `<local>/avatars/covers/`. `members.update {id, cover: "pattern:<id>" | null}`
  selects a built-in pattern or clears it. Views omit an unset cover; otherwise return
  `{kind:"pattern", id}` or `{kind:"image", rev, position?}`. Both support Raphael (id 0).
- `members.picture {id, kind: "avatar" | "cover"}` -> `{rev, url}`: the picture as a data URL, with the revision
  (a hash of its bytes) the views name it by; no view carries a picture (a roster with them was ten megabytes).
- `members.read {id}` -> `{}`; `members.viewing {id | null}` -> `{}`: which thread is on screen now
  (null for none), so that what arrives there is not news.
- `members.tool_choices {}` -> `{tools, connections}`: Raphael's own tools a member may be given, by
  id, and the connections, `{id, name, enabled}`.
- `groups.create {name}` -> `{group}`, `groups.update {id, name?, position?, sources?}` -> `{group}`,
  `groups.delete {id}` -> `{deleted}` (its members go to 未分組).
- `routines.list {member_id}` -> `{routines}`, `routines.create {member_id, title, prompt, schedule,
  enabled?}` -> `{routine}`, `routines.update {id, title?, prompt?, schedule?, enabled?}` ->
  `{routine}`, `routines.delete {id}` -> `{deleted}`, `routines.template {member_id, ui_language?}`
  -> `{offer}`. A routine is `{id, member_id, title, prompt, schedule, enabled, last_run, next_run}`,
  the times in ms (or null).

A refusal of what the owner wrote is a bad request whose `data.kind` names the field
(`store.MemberError`), never what was in it.

The routines. A scheduler ticks every TICK_S while the core runs (`start`). A routine that is due is
moved to its next time first and only then run, so it runs at most once each time it is due, however
the run goes. One that was due while the core was not running runs once if it was due within the
last CATCH_UP_MS (12 hours), and not at all if longer ago. A run is a background task of the
routine's member (`BackgroundService.submit`, `routine_id`), with the routine's prompt: it is written
as a turn of that thread (`route` and `source` "routine", the routine's title as its `question`) and
completed with the report. It never uses the desktop (the worker has no tool for it) and never asks
the owner at the overlay; every run counts toward the month's limit, as every task does.

Unread. A turn written or completed in a thread that is not on screen (`members.viewing`) marks it
unread, unless it is Raphael's reply heard on the voice overlay. A turn that is still running marks it only
once it has sent a message: a member that is thinking has said nothing.

Waiting. A thread is waiting while a question for a yes waits in it: a turn with the status
"confirm" (a question of the fast tier), or a question that a background task of that member waits
on (`add_waiting_source`, which the app gives `BackgroundService.waiting_members`), answered in the
app alone.

Nothing here logs a name, a role, an instruction, a routine's title or prompt, or a result.
"""

from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
from contextlib import suppress
from types import SimpleNamespace
import base64
import binascii
import hashlib
import logging
import os
import re
import json
import secrets
import shutil
import sqlite3
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import tzinfo
from pathlib import Path
from typing import Any

from ..agent.history import AgentHistory, Turn
from ..agent.persona import normalize_language, phrase
from ..agent.speaker import BUILTIN_TOOL_IDS, RAPHAEL_NAMES, Speaker, is_raphael_name
from ..background.tasks import ROUTINE_CATCH_UP_MS, Refused
from ..brain.settings import SettingsStore
from ..clock import wall_clock_ms
from ..folders import default_folders
from ..home_digest import FAILED_TASKS, FAILED_TURNS
from ..protocol import INVALID_PARAMS, RpcError, invalid_params
from ..router import Router
from ..slime_ids import current_avatar
from ..services.attachments import IMAGE_TYPES, MAX_IMAGE_BYTES, AttachmentError, checked, sniff_ok
from .capabilities import MemberCapabilities, download_skills, skill_metadata
from .skill_layouts import PluginTree
from .skill_packages import SkillPackages
from .skill_intake import hand_over, needs_agent, routed
from . import skill_progress
from .skill_references import named_files
from . import skill_git
from .skill_paths import as_local
from . import skill_sources
from .schedule import Schedule, first_eligible_slot, next_run
from .covers import Covers, selection as cover_selection
from .store import (
    notification_enabled,
    ROUTINE_RUN_STATUS_SQL,
    PROFILE_FIELDS,
    Group,
    Member,
    MemberError,
    MemberStore,
    Routine,
    Source,
    clean_schedule,
)

logger = logging.getLogger(__name__)

TICK_S = 30.0
# A routine due while the core was not running runs once if it was due within this long.
CATCH_UP_MS = ROUTINE_CATCH_UP_MS
ROUTINE_HOURLY_TOTAL = 300
ROUTINE_HOURLY_MEMBER = 200
OWNER_ABSENCE_MS = 30 * 24 * 3_600_000
# What the member column shows of the last line of a thread, at most.
PREVIEW_CHARS = 80
# The folders of the pictures, in the app's local folder.
AVATARS_DIR = "avatars"
SLIME = "slime:"
# What of a profile Raphael keeps: its name is the language's own and its look the first blue slime, fixed.
RAPHAEL_PROFILE_FIELDS = ("personality", "instructions")
MEMBERS_DIR = "members"
# Raphael's own picture, kept by the shell (app/src-tauri/src/avatar.rs): read here, never written.
_EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"}
# The template of the routine offered to a member of a group with places to look.
TEMPLATE_TIME = "09:00"
_TEMPLATE_TITLE = with_ui_words({"zh-TW": "每天早上的進度", "en": "Morning progress", "ja": "毎朝の進捗"})
_TEMPLATE_PROMPT = with_ui_words({
    "zh-TW": "用已連接的 GitHub 與 Notion 工具，查看下列地方從昨天到現在的進度，整理成一份簡短的進度報告：",
    "en": (
        "Using the connected GitHub and Notion tools, check the progress since yesterday at the "
        "places below and write a short progress report:"
    ),
    "ja": "接続済みの GitHub と Notion のツールで、以下の場所の昨日からの進捗を確認し、短い進捗報告にまとめてください：",
})
_SOURCE_LABEL = {"github": "GitHub", "notion": "Notion"}
_COLON = with_ui_words({"zh-TW": "：", "en": ": ", "ja": "："})
_ASCII_WORD = re.compile(r"[A-Za-z0-9 ._-]+")

# Live fields on members.list rows, including per-conversation status-light inputs.
ROSTER_ACTIVITY_FIELDS = (
    "waiting", "waiting_cards", "unread", "unread_from", "unread_kind", "unread_threads",
    "preview", "last_at", "activity", "activity_label",
)


def unread_kind(turns: Sequence[tuple]) -> str:
    """What the unseen news of a thread is, from its unseen turns as `(status, source, routine, task)`:
    `failed` when work went wrong (a turn or a task ended in error, a limit or an interruption; an owner's
    own no or stop is not one), else `done` when a task or a routine ended well, else `message`."""
    failed = any(status in FAILED_TURNS or task in FAILED_TASKS for status, _source, _routine, task in turns)
    done = any(status == "done" and (routine or source == "routine" or task == "done") for status, source, routine, task in turns)
    return "failed" if failed else "done" if done else "message"


class HandOff(Exception):
    """The direct import found material that is no skill: Raphael looks at it with the owner (skill_intake.py). `kept` is the
    folder a Git address was fetched into, which stays where Raphael reads it."""

    def __init__(self, error, kept=None):
        super().__init__()
        self.error, self.kept = error, kept


def _rpc_error(error: MemberError) -> RpcError:
    """A refusal of the store as a bad request whose data names the field."""
    return RpcError(INVALID_PARAMS, f"Invalid params: {error}", {"kind": error.kind})


def _library_error(error: MemberError) -> RpcError:
    """A refusal of the team skill library: its kind leads the message too, since the shell passes the window the message
    and not the data, and the window says each kind in words (skill-library.ts `failureText`). `library` tells the
    agent that the kind is the library's own answer (taken, not_found, ...) and not a wrong argument of its call."""
    text = f"Invalid params: {error.kind}: {error}"
    # What the window needs to say the cause in the owner's language rides at the end of the message, as the window reads
    # only the message: a file, a size, a limit, a line (skill-library.ts `failureText`).
    if getattr(error, "detail", None):
        text += " [[" + json.dumps(error.detail, ensure_ascii=False, separators=(",", ":")) + "]]"
    return RpcError(INVALID_PARAMS, text, {"kind": error.kind, "library": True})


def _io_error(error: BaseException, what: str) -> MemberError:
    """A disk that would not read or write a skill's file, with the file and the system's own words (a path too long for
    Windows, a full disk, a file another program holds)."""
    name = os.path.basename(str(getattr(error, "filename", "") or ""))
    why = str(getattr(error, "strerror", "") or error)
    return MemberError("io", f"could not {what}{f' ({name})' if name else ''}: {why}", reason="disk", file=name, why=why)


def _uploaded_picture(params, kind):
    name, mime, data = params.get("name"), params.get("mime"), params.get("data")
    if not isinstance(name, str) or not isinstance(mime, str) or not isinstance(data, str):
        raise invalid_params("name, mime and data must be strings")
    if len(data) > (MAX_IMAGE_BYTES * 4) // 3 + 8:
        raise RpcError(INVALID_PARAMS, f"Invalid params: {kind} (size)", {"kind": "size"})
    try:
        raw = base64.b64decode(data, validate=True)
        picture = checked(name, mime, raw, max_bytes=MAX_IMAGE_BYTES)
    except (binascii.Error, ValueError) as error:
        reason = error.kind if isinstance(error, AttachmentError) else "data"
        raise RpcError(INVALID_PARAMS, f"Invalid params: {kind} ({reason})", {"kind": reason}) from None
    if not picture.is_image:
        raise RpcError(INVALID_PARAMS, f"Invalid params: {kind} (type)", {"kind": "type"})
    return picture


def _whole(params: dict, name: str, *, least: int = 0) -> int:
    value = params.get(name)
    if type(value) is not int or value < least:
        raise invalid_params(f"{name} must be a whole number of {least} or more")
    return value


def _line(text: str) -> str:
    one = " ".join((text or "").split())
    return one if len(one) <= PREVIEW_CHARS else one[: PREVIEW_CHARS - 1] + "…"


def _preview(turn: Turn, said: dict[int, str] | None = None) -> str:
    """The last line of a thread as the member column shows it: what was answered; while there is no answer yet, what the
    member last said after the question (a reply or a line sent while it works, from `AgentHistory.last_words`), and only
    when it has said nothing, what was asked (a routine's title, while it runs)."""
    return _line(turn.text or (said or {}).get(turn.id, "") or turn.question)


def routine_view(routine: Routine) -> dict[str, Any]:
    return {
        "id": routine.id,
        "member_id": routine.member_id,
        "title": routine.title,
        "prompt": routine.prompt,
        "schedule": routine.schedule.to_json() if routine.schedule else None,
        "when": routine.when,
        "app_name": routine.app_name,
        "last_checked": routine.last_checked_ms,
        "last_error": routine.last_error,
        "enabled": routine.enabled,
        "last_run": routine.last_run_ms,
        "next_run": routine.next_run_ms,
        **({"precheck": routine.precheck, "last_skipped": routine.last_skipped_ms} if routine.precheck else {}),
    }


def group_view(group: Group) -> dict[str, Any]:
    return {
        "id": group.id,
        "name": group.name,
        "position": group.position,
        **({"mention": group.mention} if group.mention else {}),
        "sources": [source.to_json() for source in group.sources],
    }


def routine_template(sources: Sequence[Source], language: str) -> dict[str, Any] | None:
    """The routine offered to a member of a group with places to look: every morning at 09:00, a
    progress report read from those places through the connected GitHub and Notion tools. None
    when the group has no place."""
    if not sources:
        return None
    from ..ui_languages import fixed_language
    language = fixed_language(language)
    prompt = _TEMPLATE_PROMPT[language]
    for source in sources:
        line = f"\n- {_SOURCE_LABEL[source.kind]}{_COLON[language]}{source.ref}"
        prompt += line
    return {
        "title": _TEMPLATE_TITLE[language],
        "prompt": prompt,
        "schedule": {"kind": "daily", "time": TEMPLATE_TIME},
    }


@dataclass
class _Picture:
    key: tuple[int, int]  # the file's mtime and size when it was read
    url: str
    rev: str  # what the bytes hash to: the window keeps a picture by it and asks again only when it changes


def soul_document(speaker: Speaker) -> str:
    """Who a member is, as a plain document. Only what the owner filled in has a heading. It says where it
    comes from, since an edit of the file itself is replaced the next time the member changes."""
    parts = [f"# {speaker.name or 'Raphael'}"]
    if speaker.role:
        parts.append(speaker.role)
    if speaker.blurb:
        parts.append(speaker.blurb)
    if speaker.personality:
        parts.append(f"## Personality\n\n{speaker.personality}")
    if speaker.instructions:
        parts.append(f"## Instructions\n\n{speaker.instructions}")
    parts.append("<!-- Written from this member's details in Raphael. Change them there. -->")
    return "\n\n".join(part.strip() for part in parts) + "\n"


class MembersService:
    """The members (see the module). `conn` is the open database (used on the event loop only),
    `local_dir` the app's local folder (the pictures: `avatars\\`, and Raphael's own in `avatar\\`),
    `background` the background worker the routines run on, `memory` the memory (a member's
    folder and summary go with it). `language` is the language of the latest request (the
    assistant's), `notify` sends a notification to the app, `connections` lists the connections
    (`IntegrationsService.connections`). `now_ms` is the wall clock and `tz` the time zone of the
    routines' times (this PC's, by default)."""

    def __init__(
        self,
        conn: sqlite3.Connection,
        local_dir: Path,
        *,
        background: Any,
        memory: Any = None,
        language: Callable[[], str] = lambda: "zh-TW",
        notify: Callable[[str, dict], None] | None = None,
        connections: Callable[[], list[dict[str, Any]]] = lambda: [],
        now_ms: Callable[[], int] = wall_clock_ms,
        tz: tzinfo | None = None,
        tick_s: float = TICK_S,
        vault=None,
        default_answer_model: Callable[[], str] | None = None,
        homes_later: bool = False,
    ) -> None:
        self.store = MemberStore(conn, now_ms)
        self.capabilities = MemberCapabilities(conn, local_dir / "member-skills", self.store)
        self.packages = SkillPackages(self.capabilities)
        self.greeting = None  # Bound by the interactive AgentService, never the routine worker.
        self._delivered: set[tuple[int, int, str]] = set()
        self._conn = conn
        self._history = AgentHistory(conn, now_ms)
        self._settings = SettingsStore(conn)
        self._default_answer_model = default_answer_model
        from .activity import Activity
        self.activity = getattr(background, "activity", None) or Activity(notify)
        self.activity.owner_waiting = self.waiting_members
        self.activity.language = lambda: self._ui_language({})
        self._background = background
        self._memory = memory
        self._language = language
        self._notify = notify
        # The imports of Team skills under way, by the id the window gave each (skill_progress.py).
        self._imports: dict[str, SimpleNamespace] = {}
        # Told each zone the window says (`members.viewing`): the calendar's own zone and the computers' clock follow it (app.py).
        self.timezone_seen: Callable[[str], None] | None = None
        # The record of the computers (computer/removals.py `ComputerData`): who has one, and what a deleted member owes.
        self.computer_data = None
        self.remove_messaging = None
        self.deleting: set[int] = set()
        self._connections = connections
        self._now_ms = now_ms
        if not self._settings.get("routine_owner_seen_ms"):
            self._settings.set("routine_owner_seen_ms", now_ms())
        self._tz = tz
        self._tick_s = tick_s
        self._avatars = local_dir / AVATARS_DIR
        self._pictures: dict[Path, _Picture] = {}
        self._covers = Covers(self._avatars / "covers", self._picture, self._pictures.pop)
        self._viewing: int | None = None
        self._viewing_conversation: int | None = None
        self.activity.viewing = lambda: self._viewing
        self._waiting_sources: list[Callable[[], Iterable[int | tuple[int, str, int | None]]]] = []
        self._events = None
        self._prechecks: dict[asyncio.Task, int] = {}
        self._event_poll_task: asyncio.Task | None = None
        self._ticking: asyncio.Task[None] | None = None
        self._ingress_start: asyncio.Task[None] | None = None
        from .webhooks import Webhooks
        from ..integrations.vault import MemoryVault
        self.webhooks = Webhooks(self, vault if vault is not None else MemoryVault())
        from .template_cards import TemplateCards
        self.template_cards = TemplateCards(self)
        self._homes_later: list[int] = []
        self._homes_task: asyncio.Task[None] | None = None
        self._homes_writing: tuple[int, asyncio.Future[None]] | None = None
        self._homes_stopping = False
        self.sync_homes(existing_later=homes_later)
        if memory is not None:
            from .skill_review import SkillReview
            memory.skill_review = SkillReview(self, memory)

    def sync_homes(self, *, existing_later: bool = False) -> None:
        """Keep every member's home as it should be, the built-in member's too: its SOUL.md, written from
        its details (the details pane is where the owner edits who it is, and the file is how it reads
        anywhere else), its skills' mirror and a MEMORY.md."""
        later = []
        for identifier in [0, *(member.id for member in self.store.members())]:
            if existing_later and (self.capabilities.homes.home(identifier) / "SOUL.md").exists():
                later.append(identifier)
            else:
                self._initialize_home(self.speaker(identifier))
        self._homes_later = later

    def _initialize_home(self, speaker: Speaker, *, skills_mirrored=False) -> None:
        inputs = None if skills_mirrored else self.capabilities._owned_skill_inputs(speaker.id)
        self._write_home(speaker.id, soul_document(speaker), inputs)

    def _write_home(self, member_id: int, soul: str, skill_inputs) -> None:
        homes = self.capabilities.homes
        homes.soul(member_id, soul)
        if skill_inputs is not None:
            self.capabilities._write_skill_mirror(member_id, skill_inputs)
        if not (homes.home(member_id) / "MEMORY.md").exists():
            homes.keep(member_id, "MEMORY.md", "")
        homes.safe(homes.state(member_id) / "SOUL.md").unlink(missing_ok=True)  # the old JSON mirror

    def _home_wanted(self, member_id: int) -> bool:
        return (not self._homes_stopping and member_id not in self.deleting
                and (member_id == 0 or self.store.member(member_id) is not None))

    async def _sync_homes_later(self) -> None:
        pending, self._homes_later = self._homes_later, []
        for member_id in pending:
            if self._homes_stopping:
                return
            try:
                await self._sync_home_off_loop(member_id)
            except Exception as exc:
                logger.warning("A member's home could not be brought up to date: %s", type(exc).__name__)

    async def _sync_home_off_loop(self, member_id: int) -> None:
        while self._home_wanted(member_id):
            soul = soul_document(self.speaker(member_id))
            revision = self.capabilities.skill_revision()
            inputs = self.capabilities._owned_skill_inputs(member_id)
            writing = asyncio.ensure_future(asyncio.to_thread(self._write_home, member_id, soul, inputs))
            self._homes_writing = member_id, writing
            try:
                await writing
            finally:
                self._homes_writing = None
            if not self._home_wanted(member_id):
                return
            if revision == self.capabilities.skill_revision() and soul_document(self.speaker(member_id)) == soul:
                return

    def register(self, router: Router) -> None:
        self._management_rpc = router.call
        self.template_cards.register(router)
        from .avatar_generation import AvatarGeneration
        self.avatar_generation = AvatarGeneration(self, lambda: getattr(router, "generation", None))
        router.register("members.avatar_generate", self.avatar_generation.generate)
        router.register("members.library", self._library)
        router.register("members.library_file", self._library_file)
        methods = {
            "skills.library.list": self._packages_list,
            "skills.library.import": self._packages_import,
            "skills.library.cancel_import": self._packages_cancel,
            "skills.library.update": self._packages_update,
            "skills.library.delete": self._packages_delete,
            "members.skills.list": self._skills_list,
            "members.skills.read": self._skills_read,
            "members.skills.import": self._skills_import,
            "members.skills.update": self._skills_update,
            "members.skills.delete": self._skills_delete,
            "members.commands.list": self._commands_list,
            "members.commands.save": self._commands_save,
            "members.commands.delete": self._commands_delete,
            "members.duplicate": self._duplicate,
            "members.template": self._member_template,
            "members.mark_all_read": self._mark_all_read,
            "members.list": self._list,
            "members.notification_enabled": self._notification_enabled,
            "members.create": self._create,
            "members.greet": self._greet,
            "members.update": self._update,
            "members.delete": self._delete,
            "members.set_primary": self._set_primary,
            "members.set_avatar": self._set_avatar,
            "members.set_cover": self._set_cover,
            "members.picture": self._picture_of,
            "members.read": self._read,
            "members.unread": self._unread,
            "members.viewing": self._viewing_now,
            "members.tool_choices": self._tool_choices,
            "groups.create": self._group_create,
            "groups.update": self._group_update,
            "groups.delete": self._group_delete,
            "routines.list": self._routines_list,
            "routines.create": self._routine_create,
            "routines.update": self._routine_update,
            "routines.delete": self._routine_delete,
            "routines.template": self._routine_template,
            "routines.runs": self._routine_runs,
            "routines.run": self._routine_run,
            "routines.webhook": self._routine_webhook,
        }
        for method, handler in methods.items():
            router.register(method, handler)

    # --- the team, as the assistant sees it (agent.team.Team) ----------------------------------------

    def speaker(self, member_id: int) -> Speaker | None:
        if member_id == 0:
            tools = self._settings.get("raphael_tools")
            # Raphael is the guide, not a slime: its name and look are fixed (`speaker.RAPHAEL_NAMES`), it keeps a personality
            # and instructions, and it is never the chief of staff.
            profile = {field: text for field, text in self.first_bot_profile().items() if field in RAPHAEL_PROFILE_FIELDS}
            return Speaker(**profile, draft_first=self._settings.get("raphael_draft_first"),
                           tools=None if tools is None else frozenset(tools))
        return self.store.speaker(member_id)

    def first_bot_profile(self) -> dict:
        from ..brain.settings import SettingsStore

        return SettingsStore(self._conn).get("first_bot_profile")

    def find(self, name: str) -> Speaker | None:
        if not isinstance(name, str) or not name.strip():
            return None
        if is_raphael_name(name):
            return self.speaker(0)
        member = self.store.by_name(name)
        return None if member is None else self.speaker(member.id)

    def named_in(self, text: str) -> list[Speaker]:
        """The members whose names `text` holds: a name in Latin letters as a whole word, any
        other name of two characters or more as it is written."""
        folded = (text or "").casefold()
        if not folded:
            return []
        found = []
        # Raphael is reached by its own names (`names_raphael`), not by a name in the roster.
        for member_id, name in [(member.id, member.name) for member in self.store.members()]:
            name = name.casefold()
            if _ASCII_WORD.fullmatch(name):
                hit = re.search(rf"(?<![a-z0-9]){re.escape(name)}(?![a-z0-9])", folded)
            else:
                hit = len(name) >= 2 and name in folded
            if hit:
                found.append(self.speaker(member_id))
        return found

    def has_members(self) -> bool:
        return self._conn.execute("SELECT 1 FROM members LIMIT 1").fetchone() is not None

    def roster(self, *, with_raphael: bool = False) -> list[Speaker]:
        """The slimes, in the sidebar's order. Public inventory never carries another member's private persona or brain.
        Raphael, the app's guide, is no slime and not in it; a group chat that has it as a participant asks for it
        (`with_raphael`), never as the chief."""
        primary = self.primary_id()
        rows = self._conn.execute("SELECT id,name,role,blurb FROM members ORDER BY pinned DESC,position,id")
        people = [Speaker(id=row["id"], name=row["name"], role=row["role"], blurb=row["blurb"],
                          capabilities=frozenset({"chief"}) if row["id"] == primary else frozenset())
                  for row in rows]
        return [Speaker(id=0, name=RAPHAEL_NAMES[normalize_language(self._language())]), *people] if with_raphael else people

    def primary_id(self) -> int:
        """The owner's primary contact, the chief of staff (0 while there is no slime: Raphael is never it): the one place
        the roster, the window and the prompts read it from."""
        return self.store.primary_id()

    def team_context(self, self_id=0, language="zh-TW", room_member_ids=None):
        from ..agent.team_context import snapshot
        return snapshot(self, self_id, language, room_member_ids).wire()

    def create(self, *, name: Any, role: Any, instructions: Any, group: Any, personality: Any = "") -> Speaker:
        """Add a member at the owner's request (`create_member`): in the group of that name, made
        when there is none, or in none. MemberError when it cannot be added."""
        group_id = None
        if isinstance(group, str) and group.strip():
            found = self.store.group_by_name(group)
            if found is None:
                found = self.store.create_group(group)
                self._changed()
            group_id = found.id
        member = self.store.create_member(
            name=name, role=role or "", instructions=instructions or "", group_id=group_id,
            personality=personality, model=self._starting_model(),
        )
        self._initialize_home(member.speaker())
        self._changed()
        return member.speaker()

    def _starting_model(self) -> str:
        """Pin the available default when creating a member so later changes to Raphael's choice do not move it."""
        if self._default_answer_model is not None:
            return self._default_answer_model()
        model = self._settings.get("agent_model")
        return model.strip() if isinstance(model, str) and model.strip() else ""

    def _changed(self, method: str = "members.changed", member_id: int | None = None) -> None:
        """Announce committed data changes using identifiers only."""
        if self._notify is not None:
            self._notify(method, {} if member_id is None else {"member_id": member_id})

    def member_exists(self, member_id: int) -> bool:
        return self.store.exists(member_id)

    def name_of(self, member_id: int) -> str | None:
        """What the member `member_id` is called (for the overlay's notice of a question that waits
        in its thread); None for one that is not there."""
        try:
            speaker = self.speaker(member_id)
        except sqlite3.Error as exc:
            logger.warning("Could not read a member: %s", type(exc).__name__)
            return None
        return None if speaker is None else speaker.name

    # --- unread and waiting --------------------------------------------------------------------------

    def turn_arrived(self, turn_id: int) -> None:
        """A turn was written or completed: its thread is unread, unless it is on screen or the
        owner heard Raphael's turn said (`source` "voice", member 0)."""
        try:
            self._finish_run(turn_id)
            turn = self._history.get(turn_id)
            if turn is not None and turn.scope != "private":
                return
            if turn is not None:
                self._deliver_turn(turn)
            if turn is None or (turn.source == "voice" and turn.member_id == 0):
                return
            if turn.member_id == self._viewing and self._viewing_conversation in (None, turn.conversation_id):
                return
            if turn.status == "running" and not self._has_reply(turn):
                return  # still thinking, nothing sent yet: the activity shows it, the list stays quiet
            if self.store.mark_unread(turn.member_id, turn_id, turn.conversation_id or 0):
                self._changed()
        except sqlite3.Error as exc:
            logger.warning("Could not mark a thread unread: %s", type(exc).__name__)

    def forget_delivery(self, turn_id: int) -> None:
        """A turn was removed: what was told of it is forgotten, for another may be written with its id and time (an edit)."""
        self._delivered = {key for key in self._delivered if key[0] != turn_id}

    def _has_reply(self, turn: Turn) -> bool:
        """Whether a turn that is still running has already sent the owner a message."""
        return turn.id is not None and any(m["kind"] == "reply" for m in self._history.messages([turn.id]).get(turn.id, []))

    def unread_kinds(self, unread: dict[int, int | None], conversation_id: int = 0) -> dict[int, str]:
        """What the unseen news of each unread thread is, by member: `failed`, `done` (a task or a routine
        ended) or `message` (see `unread_kind`). Only the turns from the first unseen one on are read."""
        kinds: dict[int, str] = {}
        for member_id, first in unread.items():
            if first is None:
                kinds[member_id] = "message"  # marked unread by hand: no turn is behind it
                continue
            try:
                rows = self._conn.execute(
                    "SELECT t.status, t.source, EXISTS(SELECT 1 FROM routine_runs r WHERE r.turn_id=t.id) AS routine,"
                    " (SELECT w.state FROM worker_tasks w WHERE w.turn_id=t.id ORDER BY w.id DESC LIMIT 1) AS task"
                    " FROM agent_turns t WHERE t.member_id=? AND t.scope='private' AND t.id>=?"
                    " AND (?=0 OR t.conversation_id=?) ORDER BY t.id DESC LIMIT 200",
                    (member_id, first, conversation_id, conversation_id),
                ).fetchall()
            except sqlite3.Error as exc:
                logger.warning("Could not read what is unread: %s", type(exc).__name__)
                rows = []
            kinds[member_id] = unread_kind([tuple(row) for row in rows])
        return kinds

    def _deliver_turn(self, turn: Turn) -> None:
        kind = "needs_input" if turn.status == "confirm" else "finished" if turn.status == "done" else None
        if kind is None or turn.id is None or (turn.id, turn.created_at_ms, kind) in self._delivered:
            return
        self._delivered.add((turn.id, turn.created_at_ms, kind))
        # Bound the delivery cache without retaining any message contents.
        if len(self._delivered) > 2000:
            self._delivered = {(turn.id, turn.created_at_ms, kind)}
        member = self.speaker(0) if turn.member_id == 0 else self.store.member(turn.member_id)
        if member is None:
            return
        self._notice(member, kind)

    async def _notification_enabled(self, params: dict) -> dict:
        return {"notify": notification_enabled(self._conn, _whole(params, "member_id"))}

    def _notice(self, member: Member | Speaker, kind: str) -> None:
        if self._notify is not None and notification_enabled(self._conn, member.id):
            self._notify("member.notice", {"member_id": member.id, "name": member.name or RAPHAEL_NAMES[self._language()],
                                          "kind": kind, "notify": True})

    def needs_input(self, member_id: int) -> None:
        member = self.speaker(0) if member_id == 0 else self.store.member(member_id)
        if member is not None:
            self._notice(member, "needs_input")

    def add_waiting_source(self, source: Callable[[], Iterable[int | tuple[int, str, int | None]]]) -> None:
        """Add waiting members, with card and conversation identities when the source has them."""
        self._waiting_sources.append(source)

    def waiting_members(self) -> set[int]:
        """The members (Raphael as 0) in whose thread a question waits for the owner."""
        return set(self._waiting_cards())

    def _waiting_cards(self) -> dict[int, list[dict]]:
        waiting: dict[int, list[dict]] = {}
        for member, turn, conversation, card in self._conn.execute(
            "SELECT t.member_id, t.id, t.conversation_id, p.id FROM agent_turns t"
            " LEFT JOIN permission_cards p ON p.turn_id=t.id AND p.state='pending'"
            " WHERE t.scope='private' AND t.status='confirm'"
            " ORDER BY t.id DESC, p.created_at_ms DESC"
        ):
            waiting.setdefault(member or 0, []).append({"id": card or f"turn:{turn}", "conversation_id": conversation})
        for source in self._waiting_sources:
            try:
                for entry in source():
                    if type(entry) is int:
                        waiting.setdefault(entry, [])
                    elif isinstance(entry, tuple):
                        member, card, conversation = entry
                        waiting.setdefault(member, []).append({"id": card, "conversation_id": conversation})
            except Exception as exc:  # a source that breaks must not break the list
                logger.warning("A source of waiting questions failed: %s", type(exc).__name__)
        return waiting

    # --- the pictures --------------------------------------------------------------------------------

    def _picture(self, path: Path) -> _Picture | None:
        """The picture at `path`, if it is one of the four kinds and not too large. Read again only when
        the file changed."""
        try:
            stat = path.stat()
        except OSError:
            return None
        key = (stat.st_mtime_ns, stat.st_size)
        known = self._pictures.get(path)
        if known is not None and known.key == key:
            return known
        if stat.st_size > MAX_IMAGE_BYTES:
            return None
        try:
            data = path.read_bytes()
        except OSError:
            return None
        mime = next((kind for kind in IMAGE_TYPES if sniff_ok(kind, data)), None)
        if mime is None:
            return None
        url = f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
        picture = self._pictures[path] = _Picture(key, url, hashlib.sha1(data).hexdigest()[:12])
        return picture

    def _avatar_picture(self, avatar: str) -> _Picture | None:
        """The picture a member's `avatar` names; None for none, or one that is gone (the app shows the
        default silhouette)."""
        kind, _, name = avatar.partition(":")
        return self._picture(self._avatars / MEMBERS_DIR / name) if kind == "file" and name else None

    def _remove_picture(self, avatar: str) -> None:
        kind, _, name = avatar.partition(":")
        if kind != "file" or not name:
            return
        path = self._avatars / MEMBERS_DIR / name
        self._pictures.pop(path, None)
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.warning("Could not delete a member's picture: %s", type(exc).__name__)

    # --- views ---------------------------------------------------------------------------------------

    def _member_view(
        self, member: Member, unread: dict[int, int | None], waiting: set[int], latest: dict[int, Turn], *, tasks=None,
        kinds: dict[int, str] | None = None, said: dict[int, str] | None = None,
    ) -> dict[str, Any]:
        last = latest.get(member.id)
        activity, activity_label = self.activity.describe(member.id, waiting, tasks=tasks)
        view: dict[str, Any] = {
            **{field: getattr(member, field) for field in PROFILE_FIELDS},
            "id": member.id,
            "chief": self.store.is_chief(member.id),
            "name": member.name,
            "role": member.role,
            "personality": member.personality,
            "instructions": member.instructions,
            "avatar": member.avatar,
            "group_id": member.group_id,
            "model": member.model,
            "tools": None if member.tools is None else list(member.tools),
            "position": member.position,
            "created": member.created_at_ms,
            "unread": member.id in unread,
            "unread_from": unread.get(member.id),
            "unread_kind": (kinds or {}).get(member.id),
            "waiting": member.id in waiting,
            "activity": activity,
            "activity_label": activity_label,
            "preview": "" if last is None else _preview(last, self._said(latest) if said is None else said),
            "last_at": None if last is None else last.created_at_ms,
        }
        # The picture itself is `members.picture`: a roster with the pictures in it was ten megabytes.
        picture = self._avatar_picture(member.avatar) if member.avatar else None
        if picture is not None:
            view["avatar_rev"] = picture.rev
        if cover := self._covers.view(member.id):
            view["cover"] = cover
        return view

    def _raphael_view(
        self, language: str, unread: dict[int, int | None], waiting: set[int], latest: dict[int, Turn], *, tasks=None,
        kinds: dict[int, str] | None = None, said: dict[int, str] | None = None,
    ) -> dict[str, Any]:
        last = latest.get(0)
        activity, activity_label = self.activity.describe(0, waiting, tasks=tasks)
        view: dict[str, Any] = {
            "blurb": "", "reply_style": "full", "raphael": True,
            "notify": self._settings.get("raphael_notify"), "ask_before_members": False, "pinned": False, "hidden": False, "draft_first": self._settings.get("raphael_draft_first"),
            "id": 0,
            "chief": False,
            "name": RAPHAEL_NAMES[language],
            "role": "",
            "personality": "",
            "instructions": "",
            "avatar": "",
            "group_id": None,
            "model": "",
            "tools": self._settings.get("raphael_tools"),
            "position": -1,
            "created": 0,
            "unread": 0 in unread,
            "unread_from": unread.get(0),
            "unread_kind": (kinds or {}).get(0),
            "waiting": 0 in waiting,
            "activity": activity,
            "activity_label": activity_label,
            "preview": "" if last is None else _preview(last, self._said(latest) if said is None else said),
            "last_at": None if last is None else last.created_at_ms,
        }
        view.update({field: text for field, text in self.first_bot_profile().items() if field in RAPHAEL_PROFILE_FIELDS})
        if cover := self._covers.view(0):
            view["cover"] = cover
        return view

    def _said(self, latest: dict[int, Turn]) -> dict[int, str]:
        """What each member last said in its latest turn that has no answer yet: the column's line until the answer comes."""
        return self._history.last_words(turn.id for turn in latest.values() if not turn.text)

    def view_of(self, member: Member) -> dict[str, Any]:
        """One member as `members.list` shows it."""
        latest = {}
        last = self._history.list(1, member_id=member.id)
        if last:
            latest[member.id] = last[0]
        unread = self.store.unread_from()
        return self._member_view(member, unread, self.waiting_members(), latest, kinds=self.unread_kinds({member.id: unread[member.id]} if member.id in unread else {}))

    def _ui_language(self, params: dict) -> str:
        language = params.get("ui_language")
        if language is None:
            return normalize_language(self._language())
        if not isinstance(language, str):
            raise invalid_params("ui_language must be a string")
        return normalize_language(language)

    # --- members.* -----------------------------------------------------------------------------------

    def expand_command(self, member_id: int, text: str) -> str:
        return self.capabilities.expand(member_id, text)

    def resolve_slash(self, member_id: int, text: str, *, on_failure=None) -> tuple[str, bool]:
        return self.capabilities.resolve_slash(member_id, text, on_failure=on_failure)

    async def resolve_slash_async(self, member_id, text, *, on_failure=None):
        return await self.capabilities.resolve_slash_async(member_id, text, on_failure=on_failure)

    def enabled_skills(self, member_id: int) -> list[dict]:
        return [skill for skill in self.capabilities.skills(member_id) if skill["enabled"]]

    def enabled_skill_summaries(self, member_id: int) -> list[dict]:
        return [skill for skill in self.capabilities.skills(member_id, details=False) if skill["enabled"]]

    def native_skills(self, member_id: int) -> list[dict]:
        return self.capabilities.native_skills(member_id)

    async def native_skills_async(self, member_id: int) -> list[dict]:
        return await self.capabilities.native_skills_async(member_id)

    def learn_skill(self, member_id, args, turn_id=None, *, source="tool"):
        """A skill the member writes itself. Logged with its name and source only, so the app's log can count them."""
        cap = self.capabilities
        identifier = args.get("id")
        if identifier is None and args.get("provenance", "learned") == "learned":
            cap.check_new_learned_skill(member_id, args.get("text"))
        # Compare stored text and references, not timestamps or newline-only revisions.
        before = None if identifier is None else (
            cap.document(member_id, identifier)[1], cap.reference_hashes(member_id, identifier))
        skill = cap.manage_skill(member_id, args)
        after = (cap.document(member_id, skill["id"])[1], cap.reference_hashes(member_id, skill["id"]))
        logger.info("Skill %s: member=%d skill=%s source=%s changed=%s", "updated" if before is not None else "created",
                    member_id, skill["name"], source, before != after)
        self.skill_learned(member_id, skill, turn_id, existed=before is not None, changed=before != after)
        return skill

    def skill_learned(self, member_id, skill, turn_id=None, *, existed, changed=True):
        self._changed("members.skills.changed", member_id)
        self._changed()
        if changed and turn_id and skill["provenance"] == "learned":
            turn = self._history.get(turn_id)
            if turn is not None and turn.member_id == member_id:
                self._history.add_message(turn_id, "event", json.dumps({"type": "skill_learned", "name": skill["name"],
                    "action": "updated" if existed else "created"}, ensure_ascii=False))
                if self._notify:
                    # A review can run hours after its turn (a restart, a quiet PC, the six-hour gap): the line is drawn in the
                    # turn, but a turn that already ended is not news again, no "finished" notice and no light (R-SKILL-12).
                    late = turn.status not in ("running", "confirm")
                    self._notify("agent.turn", {"turn_id": turn_id, "member_id": member_id, **({"activity_only": True} if late else {})})

    def skill_read(self, member_id: int, name: object) -> str | None:
        try:
            return self.capabilities.read_skill(member_id, name)
        except (OSError, MemberError):
            return None

    async def skill_read_async(self, member_id: int, name: object) -> str | None:
        try:
            return await self.capabilities.read_skill_async(member_id, name)
        except (OSError, MemberError):
            return None

    def skill_file(self, member_id: int, name: object, reference: object) -> str:
        """A file of an enabled skill's own folder, by its path there (`MemberCapabilities.read_skill_file`); MemberError
        says why it cannot be read."""
        return self.capabilities.read_skill_file(member_id, name, reference)

    async def skill_file_async(self, member_id: int, name: object, reference: object) -> str:
        return await self.capabilities.read_skill_file_async(member_id, name, reference)

    def _cap(self, method, *args):
        from ..bots.homes import HomeError
        try:
            return method(*args)
        except MemberError as error:
            raise _rpc_error(error) from None
        except HomeError as error:
            raise invalid_params(str(error)) from None

    def _cap_member(self, params: dict) -> int:
        member_id = _whole(params, "member_id")
        self._cap(self.capabilities.check, member_id)
        return member_id

    def _skill_scope(self, params: dict) -> int:
        member_id = self._cap_member(params)
        if type(params.get("shared", False)) is not bool:
            raise invalid_params("shared must be true or false")
        return -1 if params.get("shared") else member_id

    async def _skills_list(self, params: dict) -> dict:
        member_id = self._skill_scope(params)
        self._package_fields(params, ("member_id", "shared", "discover", "marketplace"))
        if "discover" in params and type(params["discover"]) is not bool:
            raise invalid_params("discover must be true or false")
        result = {"skills": await self.capabilities.detailed_skills(member_id)}
        result["sets"] = await self.capabilities.plugin_sets_async() if member_id == -1 or params.get("discover") is True else []
        if params.get("discover") is True:
            result["sources"] = await asyncio.to_thread(self.capabilities.plugin_sources)
            result["marketplaces"] = [json.loads(row[0]) for row in self._conn.execute("SELECT catalog FROM skill_marketplaces ORDER BY repo")]
        if "marketplace" in params:
            try:
                result["marketplace"] = await self.capabilities.add_marketplace(params["marketplace"])
                result["sets"] = await self.capabilities.plugin_sets_async()
            except MemberError as error:
                raise _rpc_error(error) from None
        if member_id != -1:
            result["library"] = self.packages.for_member(member_id)
            allowed = {p["key"] for p in result["library"]}
            result["sets"] = [s for s in result["sets"] if f"set:{s['id']}" in allowed]
        return result

    async def _skills_import(self, params: dict) -> dict:
        member_id = self._skill_scope(params)
        args = {k: v for k, v in params.items() if k not in ("shared", "member_id")}
        if "source" in args:
            args["source"] = as_local(args["source"])
        if member_id != -1 and set(args) == {"source"} and isinstance(args["source"], str) and args["source"].startswith("local:"):
            # Keep version discovery and reimport semantics of an installed private skill.
            try:
                snapshot = await self._private_local_skill(member_id, args["source"])
                if snapshot is not None:
                    self._changed("members.skills.changed", member_id)
                    self._changed()
                    return {"skill": snapshot, "skills": [snapshot]}
            except MemberError as error:
                raise _rpc_error(error) from None
            except (OSError, UnicodeError) as error:
                raise _rpc_error(_io_error(error, "read or keep the skill files")) from error
        _, ids, plugin, skipped = await self._import_package(member_id, args)
        left_out = {"skipped": skipped} if skipped else {}
        if plugin:
            return {"set": plugin, "skills": await self.capabilities.detailed_skills(-1), **left_out}
        installed = {s["id"]: s for s in await self.capabilities.detailed_skills(member_id)}
        skills = [installed[i] for i in ids]
        return {"skill": skills[0], "skills": skills, **left_out}

    async def _private_local_skill(self, member_id, source):
        await asyncio.to_thread(skill_sources.local_path, source)
        cap = self.capabilities
        revision = cap.skill_revision()
        skills = self._conn.execute("SELECT id,name,source FROM member_skills WHERE member_id=? AND source LIKE 'local:%' ORDER BY id",
                                    (member_id,)).fetchall()
        snapshot = await asyncio.to_thread(cap._local_import_snapshot, source, skills, cap.homes.home(member_id) / "skills")
        if snapshot is None:
            return None
        if revision != cap.skill_revision():
            raise MemberError("not_found", "the skill library changed during import")
        files, local = snapshot
        current = local["metadata"]["source"]
        _, [identifier] = await self.packages.install(member_id, [(current, files)], current, "source", "", local=local)
        return next(skill for skill in await cap.detailed_skills(member_id) if skill["id"] == identifier)

    @staticmethod
    def _package_fields(params, allowed):
        if not isinstance(params, dict) or set(params) - set(allowed):
            raise invalid_params("unknown skill library fields")

    async def _packages_list(self, params):
        self._package_fields(params, ())
        return {"packages": await self.packages.list_async(), "members": [{"id": m.id, "name": m.name} for m in self.store.members()]}

    async def _packages_import(self, params):
        """The one box of Team skills: whatever is a skill or a plugin imports directly, with no model and no agent. What is
        not one is no work of the dialog: the answer is `handoff`, what the window needs to give the material to Raphael's own
        conversation (skill_intake.py). The window gives its import an `import_id`: what the import is doing is sent as
        `skills.import_progress`, and `skills.library.cancel_import` stops it (skill_progress.py)."""
        params = dict(params) if isinstance(params, dict) else params
        import_id = params.pop("import_id", None) if isinstance(params, dict) else None
        if import_id is None:
            return await self._packages_import_run(params)
        if not isinstance(import_id, str) or not 0 < len(import_id) <= 64 or import_id in self._imports:
            raise invalid_params("import_id must be a short text that no running import has")
        token, loop = skill_progress.Token(), asyncio.get_running_loop()

        def reporter(step, done, total):
            event = {"import_id": import_id, "step": step, **({"done": done, "total": total} if total else {})}
            with suppress(RuntimeError):  # the loop is closed
                loop.call_soon_threadsafe(lambda: self._notify and self._notify("skills.import_progress", event))

        task = asyncio.ensure_future(self._packages_import_run(params, token, reporter))
        entry = self._imports[import_id] = SimpleNamespace(token=token, task=task, stopped=False)
        try:
            return await task
        except asyncio.CancelledError:
            if not entry.stopped:
                token.event.set()  # the caller itself is gone: nothing goes on behind it
                raise
            raise _library_error(MemberError("cancelled", "the import was stopped")) from None
        finally:
            self._imports.pop(import_id, None)

    async def _packages_cancel(self, params):
        """Stop the import the window started with this `import_id`: its download or clone is ended and nothing of it is kept. False
        when there is none (it finished, or is writing the library and finishes)."""
        self._package_fields(params, ("import_id",))
        entry = self._imports.get(params.get("import_id"))
        if entry is None or entry.task.done() or not entry.token.cancel():
            return {"cancelled": False}
        entry.stopped = True
        entry.task.cancel()
        await asyncio.wait([entry.task], timeout=15)
        return {"cancelled": True}

    async def _packages_import_run(self, params, token=None, reporter=None):
        if token is not None:
            skill_progress.start(token, reporter)
        # The window asks for the hand-off (the default); a member's tool never does: it is told why the material is no skill.
        handoff = params.pop("handoff", True) if isinstance(params, dict) else True
        if type(handoff) is not bool:
            raise invalid_params("handoff must be true or false")
        # `alone`: the owner knows the text needs no other file and wants it as it is.
        alone = params.pop("alone", False) if isinstance(params, dict) else False
        if type(alone) is not bool:
            raise invalid_params("alone must be true or false")
        try:
            params = routed(params)
        except MemberError as error:
            raise _library_error(error) from None
        if isinstance(params, dict) and not alone:
            text = params.get("text")
            if isinstance(params.get("file"), dict) and str(params["file"].get("name", "")).lower().endswith((".md", ".markdown")):
                # A lone SKILL.md dropped on the box has no folder with it either.
                with suppress(MemberError, UnicodeError):
                    text = skill_sources.uploaded_bytes(params["file"]).decode("utf-8-sig")
            if isinstance(text, str):
                self._text_alone_is_a_skill(text)
        if "files" in params:
            self._package_fields(params, ("files", "access", "name"))
        try:
            key, _, _, skipped = await self._import_package(-1, params, new_package=True)
        except HandOff as instead:
            if not handoff:
                if instead.kept is not None:
                    shutil.rmtree(instead.kept, ignore_errors=True)
                raise _library_error(instead.error) from None
            try:
                parent = getattr(self, "member_folders", default_folders)(0)[0]
                return {"handoff": await hand_over(params, parent, kept=instead.kept)}
            except MemberError as error:
                raise _library_error(error) from None
        # What was left out because its name is taken is named with who holds it (#313): the rest is in the library.
        return {"package": await self.packages.view_async(key), **({"skipped": skipped} if skipped else {})}

    @staticmethod
    def _text_alone_is_a_skill(text):
        """Pasted text that is a skill but sends the model to other files cannot bring them: it is said, and the folder is asked
        for, instead of a skill that reads nothing (R-SKILL-37)."""
        try:
            skill_metadata(text, writing=True)
        except MemberError:
            return  # no skill: the import says so (and the text is handed to Raphael)
        named = named_files(text)
        if named:
            raise _library_error(MemberError("source", "this text names other files that pasted text cannot bring: choose the "
                                             "skill's folder instead", reason="needs_files", file=named[0], files=named[:6]))

    async def _package_documents(self, params, plugins=False, keep=False):
        """What a source holds, as the documents to install: `(documents, source, origin, name)`. With `plugins`, a source that is
        a plugin of any kind (skill_layouts.py) is its `PluginTree` instead, so that the whole of it is kept."""
        if "text" in params:
            text = params["text"]
            if not isinstance(text, str):
                raise invalid_params("text must be Markdown")
            return [("paste", {"SKILL.md": text.encode()})], "pasted text", "paste", ""
        if "file" in params:
            files, name = await skill_progress.threaded(skill_sources.uploaded, params["file"], plugins)
            return files if plugins and isinstance(files, PluginTree) else ([("upload", f) for f in files], name, "upload", name)
        if "files" in params:
            files, name = await skill_progress.threaded(skill_sources.uploaded_tree, params["files"], plugins)
            return files if plugins and isinstance(files, PluginTree) else ([("upload", f) for f in files], name, "upload", name)
        source = params["source"]
        if not isinstance(source, str) or not source.strip():
            raise invalid_params("source must be a nonempty string")
        if source.startswith("local:"):
            files, name = await skill_progress.threaded(skill_sources.local, source, plugins)
            return files if plugins and isinstance(files, PluginTree) else ([(source, f) for f in files], source, "source", name)
        where = skill_git.address(source)
        if where is not None:
            return await self._git_documents(where, plugins, keep)
        documents = await (download_skills(source, plugins=True) if plugins else download_skills(source))
        if isinstance(documents, PluginTree):
            return documents
        from .skill_github import label

        try:
            name = label(source)
        except MemberError:
            name = source.rstrip("/").split("/")[-1]
        return documents, source, "source", name

    async def _git_documents(self, where, plugins, keep):
        """The skills of a Git address, cloned by the system's git into Raphael's own folder and read there as a folder is. The
        clone is removed once read, unless `keep` and the material is no skill: then it stays, for Raphael to look at."""
        from .skill_intake import folder_for

        parent = await asyncio.to_thread(folder_for, getattr(self, "member_folders", default_folders)(0)[0])
        folder = await skill_git.fetch(where, parent)
        try:
            files, _ = await skill_progress.threaded(skill_sources.local, "local:" + str(folder), plugins)
        except MemberError as error:
            if keep and needs_agent(error):
                error.material = folder
            else:
                await asyncio.to_thread(shutil.rmtree, folder, True)
            raise
        except BaseException:
            await asyncio.to_thread(shutil.rmtree, folder, True)
            raise
        await asyncio.to_thread(shutil.rmtree, folder, True)
        if isinstance(files, PluginTree):
            return replace(files, source=where.url, identity=where.key, label=files.label if files.label != folder.name else where.name)
        return [(where.url, f) for f in files], where.url, "source", where.name

    async def _import_package(self, member, params, *, new_package=False):
        self._package_fields(params, ("source", "text", "file", "files", "access", "name", "plugin", "set_id", "marketplace"))
        if "source" in params:
            # A path written any way is a folder on this computer, never a GitHub source.
            params = {**params, "source": as_local(params["source"])}
        if "access" in params:
            if member != -1:
                raise invalid_params("access is for shared packages")
            self._cap(self.packages.validate_access, params["access"])
        for field in ("name", "marketplace", "source"):
            if field in params and (not isinstance(params[field], str) or not params[field].strip()):
                raise invalid_params(f"{field} must be a nonempty string")
        if "plugin" in params and type(params["plugin"]) is not bool:
            raise invalid_params("plugin must be true or false")
        plugin, skipped = None, []
        skill_progress.report("fetch")
        try:
            as_plugin = bool(params.get("plugin") or "marketplace" in params or "set_id" in params)
            if as_plugin:
                if member != -1 or "text" in params or "file" in params or "files" in params:
                    raise invalid_params("a plugin needs a shared plugin source")
                if (not any(k in params for k in ("set_id", "marketplace", "source"))
                        or "set_id" in params and "marketplace" in params
                        or "marketplace" in params and "name" not in params):
                    raise invalid_params("choose one installed plugin, marketplace entry or local source")
                identifier = _whole(params, "set_id", least=1) if "set_id" in params else None
                try:
                    plugin = await self.capabilities.import_plugin(params.get("source"), set_id=identifier,
                        marketplace=params.get("marketplace"), name=params.get("name"), access=params.get("access"),
                        require_new=new_package and identifier is None)
                except MemberError as error:
                    # The plugin option on a source that is no plugin (no manifest) imports its skills as a package.
                    if not (error.detail.get("reason") == "no_manifest" and "source" in params
                            and identifier is None and "marketplace" not in params):
                        raise
                    as_plugin = False
            data = None
            if not as_plugin:
                if sum(k in params for k in ("source", "text", "file", "files")) != 1:
                    raise invalid_params("choose exactly one source, text or file")
                # The one box takes a plugin of any kind whole (skill_layouts.py); `plugin: false` asks for its skills only.
                data = await self._package_documents(params, plugins=new_package and member == -1 and params.get("plugin") is not False,
                                                     keep=new_package and member == -1 and "plugin" not in params)
                skill_progress.commit()
                if isinstance(data, PluginTree):
                    plugin, as_plugin = await self.capabilities.import_tree(data, access=params.get("access")), True
            if as_plugin:
                skipped = plugin.pop("skipped", [])
                key = f"set:{plugin['id']}"
                ids = [s["id"] for s in (await self.packages.view_async(key))["skills"]]
            else:
                key, ids = await self.packages.install(member, *data, access=params.get("access"), name=params.get("name"),
                                                         skipped=skipped)
        except MemberError as error:
            if new_package and member == -1 and "plugin" not in params and needs_agent(error):
                raise HandOff(error, getattr(error, "material", None)) from None
            if getattr(error, "material", None) is not None:
                shutil.rmtree(error.material, ignore_errors=True)
            raise (_library_error if member == -1 else _rpc_error)(error) from None
        except (OSError, UnicodeError) as error:
            raise (_library_error if member == -1 else _rpc_error)(_io_error(error, "read or keep the skill files")) from error
        self._changed("members.skills.changed", max(member, 0))
        self._changed()
        return key, ids, plugin, skipped

    async def _packages_update(self, params):
        self._package_fields(params, ("key", "enabled", "access", "skill", "refresh", "rename"))
        key = params.get("key")
        revision = self.capabilities.skill_revision()
        try:
            package = await self.packages.view_async(key)
        except MemberError as error:
            raise _library_error(error) from None
        if len(params) < 2:
            raise invalid_params("give a package change")
        if "enabled" in params and type(params["enabled"]) is not bool:
            raise invalid_params("enabled must be true or false")
        if "refresh" in params and params["refresh"] is not True:
            raise invalid_params("refresh must be true")
        if "access" in params:
            self._cap(self.packages.validate_access, params["access"])
        rename = params.get("rename")
        if "rename" in params and (not isinstance(rename, dict) or set(rename) != {"id", "name"} or type(rename["id"]) is not int
                                   or not isinstance(rename["name"], str)):
            raise invalid_params("give the skill to rename and its new name")
        skill = params.get("skill")
        if "skill" in params:
            if (not isinstance(skill, dict) or set(skill) != {"id", "enabled"} or type(skill["id"]) is not int
                    or type(skill["enabled"]) is not bool or skill["id"] not in {s["id"] for s in package["skills"]}):
                raise invalid_params("give a skill in this package and its switch")
        try:
            if revision != self.capabilities.skill_revision():
                raise MemberError("not_found", "the skill library changed during update")
            changes = {"access": params.get("access"), "enabled": params.get("enabled"), "skill": skill}
            if rename:
                self.packages.rename_skill(key, rename["id"], rename["name"])
            if params.get("refresh"):
                if not package["updatable"]:
                    raise MemberError("source", "this package has no available update source")
                required = skill["id"] if skill else None
                if key.startswith("set:"):
                    await self.capabilities.import_plugin(set_id=int(key[4:]), required_skill=required, **changes)
                else:
                    data = await self._refresh_documents(key, package)
                    if revision != self.capabilities.skill_revision():
                        raise MemberError("not_found", "the skill library changed during refresh")
                    await self.packages.install(-1, *data, key=key, required_skill=required, **changes)
            else:
                with self._conn:
                    self.packages.apply_changes(key, **changes)
        except MemberError as error:
            raise _library_error(error) from None
        except (OSError, UnicodeError) as error:
            raise _library_error(_io_error(error, "refresh the skill files")) from error
        self._changed("members.skills.changed", 0)
        self._changed()
        return {"package": await self.packages.view_async(key)}

    async def _refresh_documents(self, key, package):
        """What a package is made again from: its source, or for a group (skills joined one by one) each skill's own."""
        if self._conn.execute("SELECT origin FROM skill_packages WHERE key=?", (key,)).fetchone()["origin"] != "group":
            return await self._package_documents({"source": package["source"]})
        documents = []
        for source in dict.fromkeys(row["source"] for row in self._conn.execute(
                "SELECT source FROM member_skills WHERE package_key=? ORDER BY id", (key,))):
            documents += (await self._package_documents({"source": source}))[0]
        return documents, package["source"], "group", package["name"]

    async def _packages_delete(self, params):
        self._package_fields(params, ("key", "skill"))
        package = None
        try:
            if "skill" in params:
                # One skill of a package, files and all; the package stays unless it was its last skill.
                package = await self.packages.delete_skill_async(params.get("key"), params["skill"])
            else:
                await self.packages.delete_async(params.get("key"))
        except MemberError as error:
            raise _library_error(error) from None
        except OSError as error:
            raise _library_error(_io_error(error, "remove the skill files")) from error
        self._changed("members.skills.changed", 0)
        self._changed()
        return {"deleted": True, **({"package": package} if package else {})}

    async def _skills_read(self, params: dict) -> dict:
        """A skill and its whole document, for the owner's page of it (the model reads one by `skill_read`)."""
        from ..bots.homes import HomeError
        try:
            skill, text = await self.capabilities.document_async(self._skill_scope(params), _whole(params, "id", least=1))
        except MemberError as error:
            raise _rpc_error(error) from None
        except HomeError as error:
            raise invalid_params(str(error)) from None
        return {"skill": skill, "text": text}

    async def _skills_update(self, params: dict) -> dict:
        """The skill switched on or off (`enabled`), its document edited (`text`), or both: the switch is
        checked first, so that a refused edit changes nothing."""
        member_id = self._skill_scope(params)
        skill_id = _whole(params, "id", least=1)
        enabled = params.get("enabled")
        if "text" in params:
            if "enabled" in params and type(enabled) is not bool:
                raise _rpc_error(MemberError("enabled", "enabled must be true or false"))
            if "expected_hash" in params:
                current = self._cap(self.capabilities.document, member_id, skill_id)[0]
                if params["expected_hash"] != current["revision"]:
                    raise invalid_params("skill changed; read it again before writing")
            skill = self._cap(self.capabilities.rewrite_skill, member_id, skill_id, params["text"])
            if "enabled" in params:
                skill = self._cap(self.capabilities.update_skill, member_id, skill_id, enabled)
        else:
            skill = self._cap(self.capabilities.update_skill, member_id, skill_id, enabled)
        self._changed("members.skills.changed", member_id)
        self._changed()
        return {"skill": skill}

    async def _skills_delete(self, params: dict) -> dict:
        member_id = self._skill_scope(params)
        if "set_id" in params:
            if member_id != -1:
                raise invalid_params("plugin sets belong to the shared library")
            identifier = _whole(params, "set_id", least=1)
            if not self._conn.execute("SELECT 1 FROM skill_sets WHERE id=?", (identifier,)).fetchone():
                return {"deleted": False}
            return await self._packages_delete({"key": f"set:{identifier}"})
        identifier = _whole(params, "id", least=1)
        if member_id == -1:
            row = self._conn.execute("SELECT package_key FROM member_skills WHERE id=? AND member_id=-1", (identifier,)).fetchone()
            if row:
                package = self.packages.view(row[0])
                if package["kind"] != "single":
                    raise invalid_params("remove the package through the team skill library")
                return await self._packages_delete({"key": row[0]})
        deleted = self._cap(self.capabilities.delete_skill, member_id, identifier)
        self._changed("members.skills.changed", member_id)
        self._changed()
        return {"deleted": deleted}

    async def _commands_list(self, params: dict) -> dict:
        return {"commands": self._cap(self.capabilities.commands, self._cap_member(params))}

    async def _commands_save(self, params: dict) -> dict:
        member_id = self._cap_member(params)
        command_id = _whole(params, "id", least=1) if "id" in params else None
        command = self._cap(self.capabilities.save_command, member_id, command_id,
                            params.get("name"), params.get("description", ""), params.get("template"))
        self._changed("members.commands.changed", member_id)
        self._changed()
        return {"command": command}

    async def _commands_delete(self, params: dict) -> dict:
        member_id = self._cap_member(params)
        deleted = self._cap(self.capabilities.delete_command, member_id, _whole(params, "id", least=1))
        self._changed("members.commands.changed", member_id)
        self._changed()
        return {"deleted": deleted}

    async def _mark_all_read(self, params: dict) -> dict:
        with self._conn:
            self._conn.execute("DELETE FROM member_unread")
        self._changed()
        return {}

    async def _duplicate(self, params: dict) -> dict:
        member_id = self._member_id(params)
        original = self.store.member(member_id)
        assert original is not None
        for number in range(2, 1000):
            suffix = f" ({number})"
            name = original.name + suffix
            if self.store.by_name(name) is None:
                break
        fields = {field: getattr(original, field) for field in
                  ("role", "personality", "instructions", "group_id", "avatar", "model", *PROFILE_FIELDS)}
        copy = None
        try:
            copy = self.store.create_member(name=name, **fields)
            for command in self.capabilities.commands(member_id):
                self.capabilities.save_command(copy.id, None, command["name"], command["description"], command["template"])
            # Its own skills only: the shared library's skills stay shared (#278), and the copy has them as the original
            # does, switched on or off for it the same way.
            inputs = self.capabilities._owned_skill_inputs(member_id)
            if inputs:
                revision = self.capabilities.skill_revision()
                documents = await asyncio.to_thread(self._copy_skill_documents, inputs)
                if revision != self.capabilities.skill_revision():
                    raise MemberError("not_found", "the member's skills changed during copy")
                await self.packages.install(copy.id, documents, "member-copy", "copy", "",
                                            skill_switches=[row["enabled"] for _, row, _, _ in inputs])
            self.capabilities.copy_package_access(member_id, copy.id)
            self._initialize_home(copy.speaker(), skills_mirrored=bool(inputs))
        except (MemberError, OSError, asyncio.CancelledError) as error:
            if copy is not None and self.store.exists(copy.id):
                for skill in self.capabilities.owned_skills(copy.id):
                    self.capabilities.delete_skill(copy.id, skill["id"])
                self.store.delete_member(copy.id)
            if isinstance(error, asyncio.CancelledError):
                raise
            raise _rpc_error(error if isinstance(error, MemberError) else MemberError("io", "could not copy skills")) from None
        self._changed()
        return {"member": self.view_of(copy)}

    def _copy_skill_documents(self, inputs):
        return [(skill["source"], {"SKILL.md": self.capabilities.homes.safe(path).read_bytes()})
                for _, skill, path, _ in inputs]

    async def _list(self, params: dict) -> dict:
        if "panel_member_id" in params:
            return await self._library({"member_id": params["panel_member_id"], "limit": params.get("panel_limit", 12)})
        language = self._ui_language(params)
        unread = self.store.unread_from()
        cards = self._waiting_cards()
        waiting = set(cards)
        latest = self._history.latest_by_member()
        said = self._said(latest)
        roster = self.store.members()
        task_source = self.activity.task_batch_source
        tasks = task_source([0, *(m.id for m in roster)]) if task_source else None
        kinds = self.unread_kinds(unread)
        members = [self._raphael_view(language, unread, waiting, latest, tasks=tasks.get(0, []) if tasks is not None else None, kinds=kinds, said=said)]
        members += [self._member_view(m, unread, waiting, latest, tasks=tasks.get(m.id, []) if tasks is not None else None, kinds=kinds, said=said) for m in roster]
        threads: dict[int, list[dict]] = {}
        for member, conversation, first in self.store.unread_threads():
            kind = self.unread_kinds({member: first}, conversation)[member]
            threads.setdefault(member, []).append({"conversation_id": conversation or None, "from": first, "kind": kind})
        main = dict(self._conn.execute("SELECT member_id, id FROM conversations WHERE kind='standard'"))
        for member in members:
            member["main_conversation_id"] = main.get(member["id"])
            member["unread_threads"] = threads.get(member["id"], [])
            member["waiting_cards"] = cards.get(member["id"], [])
        return {"members": members, "groups": [group_view(g) for g in self.store.groups()],
                "team_context": self.team_context(0, language)}

    def _library_snapshot(self, params, paths=None):
        from .panel import snapshot
        member = _whole(params, "member_id")
        if not self.member_exists(member):
            raise invalid_params("no such member")
        from ..folders import default_folders, work_folder
        folders = getattr(self, "member_folders", default_folders)
        workspaces = getattr(self, "panel_workspaces", lambda member: [("team", folders(member)[1])])(member)
        return snapshot(self._conn, member, workspaces, _whole({"limit": 12, **params}, "limit", least=1),
                        work_folder=work_folder(self._settings, member, folders),
                        work_mount=getattr(self, "project_mount", lambda member: None)(member), tz=self._tz, paths=paths)

    async def _library(self, params):
        return self._library_snapshot(params)

    async def _library_file(self, params):
        paths = {}
        self._library_snapshot(params, paths)
        identifier = params.get("id")
        if not isinstance(identifier, str) or identifier not in paths:
            raise invalid_params("delivered file unavailable")
        from ..services.attachment_store import OPENABLE
        path, receipt = paths[identifier]
        if receipt:
            from ..background.tasks import TaskStore
            if TaskStore(self._conn).artifact_path(*receipt) != path:
                raise invalid_params("delivered file changed or unavailable")
        if path.suffix.lower().lstrip(".") not in OPENABLE:
            raise invalid_params("delivered file type cannot be opened")
        return {"path": str(path)}

    def _member_id(self, params: dict) -> int:
        """The `id` of a member that is there (never Raphael's: it is not changed here)."""
        member_id = _whole(params, "id")
        if member_id == 0:
            raise RpcError(
                INVALID_PARAMS, "Invalid params: Raphael is not changed here", {"kind": "raphael"}
            )
        if self.store.member(member_id) is None:
            raise RpcError(INVALID_PARAMS, "Invalid params: no such member", {"kind": "not_found"})
        return member_id

    async def _create(self, params: dict) -> dict:
        avatar = params.get("avatar", "")
        if isinstance(avatar, str) and avatar.startswith("file:"):
            raise RpcError(
                INVALID_PARAMS, "Invalid params: a picture comes by members.set_avatar",
                {"kind": "avatar"},
            )  # fmt: skip
        try:
            member = self.store.create_member(
                name=params.get("name"),
                role=params.get("role", ""),
                instructions=params.get("instructions", ""),
                personality=params.get("personality", ""),
                group_id=params.get("group_id"),
                avatar=avatar if avatar is not None else "",
                tools=params.get("tools"),
                model=params.get("model", "") or self._starting_model(),
                **{field: params[field] for field in PROFILE_FIELDS if field in params},
            )
        except MemberError as error:
            raise _rpc_error(error) from None
        self._initialize_home(member.speaker())
        logger.info("A member was added")
        group = None if member.group_id is None else self.store.group(member.group_id)
        language = self._ui_language(params)
        offer = routine_template(group.sources if group else (), language)
        if params.get("greet") is True and self.greeting is not None:
            self.greeting(member.id, language)
        self._changed()
        return {"member": self.view_of(member), "routine_offer": offer}

    async def _greet(self, params: dict) -> dict:
        # Raphael (0) greets too: its empty conversation begins its guided tour (`AgentService.start_greeting`).
        member_id = 0 if _whole(params, "id") == 0 else self._member_id(params)
        owner = self._conn.execute(
            "SELECT 1 FROM agent_turns WHERE member_id=? AND scope='private' AND trim(question)<>'' "
            "AND source NOT IN ('greeting','member','routine','resumed') LIMIT 1", (member_id,),
        ).fetchone()
        running = self._conn.execute(
            "SELECT 1 FROM agent_turns WHERE member_id=? AND source='greeting' AND status='running' LIMIT 1",
            (member_id,),
        ).fetchone()
        if owner or running:
            raise invalid_params("greeting requires a conversation without an owner message or running greeting")
        failed = self._conn.execute(
            "SELECT id FROM agent_turns WHERE member_id=? AND source='greeting' AND status='error'", (member_id,),
        ).fetchall()
        result = self.greeting(member_id, self._ui_language(params))
        for row in failed:
            self._history.delete(row['id'])
            if self._notify is not None:
                self._notify("agent.turn", {"turn_id": row['id'], "member_id": member_id})
        return result

    async def _member_template(self, params):
        from .templates import handle
        try:
            return await handle(self, params)
        except MemberError as error:
            raise _rpc_error(error) from None

    async def set_my_job(self, member_id: int, arguments: dict) -> dict:
        """A new member saves the job its owner has just given it. Once only: after that the job is the owner's to edit."""
        member = self.store.member(member_id)
        if member is None or self.store.is_chief(member_id):
            raise invalid_params("only a member can take a job")
        if member.role or member.instructions:
            raise invalid_params("this member has a job already")
        saved = await self._update({"id": member_id, "role": arguments.get("role"), "instructions": arguments.get("instructions")})
        return {"role": saved["member"]["role"], "note": "Saved. The owner can see it in your details."}

    def _updated_cover(self, member_id: int, params: dict):
        cover = cover_selection(params["cover"]) if "cover" in params else None
        if "cover_position" in params:
            if "cover" in params:
                raise RpcError(INVALID_PARAMS, "Invalid params: a cover picture is required", {"kind": "cover"})
            cover = self._covers.reposition(member_id, params["cover_position"])
        return cover

    def _update_raphael(self, params: dict, *, profile_fields=RAPHAEL_PROFILE_FIELDS) -> dict:
        from ..brain.settings import checked

        preferences = {"tools": "raphael_tools", "notify": "raphael_notify", "draft_first": "raphael_draft_first"}
        if set(params) - {"id", *profile_fields, *preferences, "cover", "cover_position"}:
            raise RpcError(INVALID_PARAMS, "This field is not editable for the first Bot", {"kind": "raphael"})
        cover = self._updated_cover(0, params)
        values = {}
        changes = {key: params[key] for key in profile_fields if key in params}
        try:
            if changes:
                key, profile = checked("first_bot_profile", {**self.first_bot_profile(), **changes})
                values[key] = profile
            for field, setting in preferences.items():
                if field in params:
                    key, value = checked(setting, params[field])
                    values[key] = value
        except (ValueError, TypeError):
            raise invalid_params("invalid first Bot settings") from None
        # SettingsStore.set would commit part of this batch prematurely.
        with self.store.transaction():
            for key, value in values.items():
                self._conn.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                                   (key, json.dumps(value)))
            if "cover" in params or "cover_position" in params:
                self._save_cover(0, cover)
        self.capabilities.homes.soul(0, soul_document(self.speaker(0)))
        self._changed()
        return {"member": self._raphael_view(self._language(), {}, set(), {})}

    async def _update(self, params: dict) -> dict:
        if type(params.get("id")) is int and params["id"] == 0:
            return self._update_raphael(params)
        member_id = self._member_id(params)
        cover = self._updated_cover(member_id, params)
        fields = {
            name: params[name]
            for name in ("name", "role", "personality", "instructions", "group_id", "avatar", "tools", "model", "position", *PROFILE_FIELDS)
            if name in params
        }
        avatar = fields.get("avatar")
        if isinstance(avatar, str) and avatar.startswith("file:"):
            raise RpcError(
                INVALID_PARAMS, "Invalid params: a picture comes by members.set_avatar",
                {"kind": "avatar"},
            )  # fmt: skip
        if fields.get("model", "") is None:
            fields["model"] = ""
        old = self.store.member(member_id)
        try:
            with self.store.transaction():
                member = self.store.update_member(member_id, **fields)
                if "cover" in params or "cover_position" in params:
                    self._save_cover(member_id, cover)
        except MemberError as error:
            raise _rpc_error(error) from None
        if old is not None and "avatar" in fields and old.avatar != member.avatar:
            if not any(other.id != member_id and other.avatar == old.avatar for other in self.store.members()):
                self._remove_picture(old.avatar)
        self.capabilities.homes.soul(member_id, soul_document(member.speaker()))
        self._changed()
        return {"member": self.view_of(member)}

    async def _delete(self, params: dict) -> dict:
        member_id = self._member_id(params)
        member = self.store.member(member_id)
        assert member is not None
        # Read before the member goes, with nothing contacted: its computer is the app's to remove afterwards.
        computers = self.computer_data.claim(member_id) if self.computer_data is not None else []
        self.deleting.add(member_id)
        try:
            writing = self._homes_writing
            if writing is not None and writing[0] == member_id:
                await asyncio.wait([writing[1]])
            if self.remove_messaging is not None:
                await self.remove_messaging(member_id)
            # Its own skills, and only those: a shared skill is the library's, and its grant to this member goes with the
            # member's row (#278). They go before what cannot be undone, so a failure here leaves the conversation and memory.
            for skill in self.capabilities.owned_skills(member_id):
                self.capabilities.delete_skill(member_id, skill["id"])
            self._background.forget_member(member_id)
            try:
                self._history.clear_member(member_id)
            except sqlite3.Error as exc:
                logger.warning("Could not delete a member's conversation: %s", type(exc).__name__)
            if self._memory is not None:
                await self._memory.forget_member(member_id)
            # Uploaded avatars can be shared by a duplicated profile.
            if not any(other.id != member_id and other.avatar == member.avatar for other in self.store.members()):
                self._remove_picture(member.avatar)
            self._save_cover(member_id, None)
            with self.store.transaction():  # the member and what is owed for its computer, or neither
                deleted = self.store.delete_member(member_id)
                if deleted and computers:
                    self.computer_data.owe(computers)
            if self._viewing == member_id:
                self._viewing = None
            if deleted and computers:
                self.computer_data.settle_soon()  # in the background: the answer below never waits for it
            if deleted:
                if self.computer_data is not None:
                    await self.computer_data.vm.release_member_seats(member_id)
                    await self._remove_shared_folders(member_id)
                await self.webhooks.sync()
                self._changed()
                self._changed("routines.changed", member_id)
            logger.info("A member was deleted")
            return {"deleted": deleted}
        finally:
            self.deleting.discard(member_id)

    async def _remove_shared_folders(self, member_id: int) -> None:
        """A deleted member's own folder in the shared computer's workspace goes with it (#314): the card says the member
        and all its data are deleted for good. Only that one folder is removed (`shared_member_folder`): it must lie
        directly inside the shared members folder and be neither a link nor a junction, and nothing else in the workspace
        is touched, whatever it is named. A folder that cannot be removed is left and logged. A remote computer's folders
        are its own: they go with that computer (`computer/removals.py`)."""
        vm = self.computer_data.vm
        parent = vm.shared_members_folder()
        entry = vm.shared_member_folder(member_id)
        if (not parent.is_dir() or entry.parent != parent or entry.is_symlink() or os.path.isjunction(entry)
                or not entry.is_dir() or entry.resolve().parent != parent.resolve()):
            return
        await asyncio.to_thread(shutil.rmtree, entry, True)
        if entry.exists():
            logger.warning("A deleted member's folder in the shared computer's workspace could not be removed")

    async def _set_primary(self, params: dict) -> dict:
        member_id = _whole(params, "id")
        try:
            changed = self.store.set_primary(member_id)
        except MemberError as error:
            raise _rpc_error(error) from None
        if changed:
            logger.info("The primary contact was changed")
            self._changed()
        return {"primary_id": member_id}

    def _save_cover(self, member_id, value):
        try:
            self._covers.save(member_id, value)
        except OSError:
            raise RpcError(INVALID_PARAMS, "Invalid params: cover (io)", {"kind": "io"}) from None

    async def _picture_of(self, params: dict) -> dict:
        """`members.picture {id, kind: "avatar" | "cover"}` -> `{rev, url}`: the picture as a data URL, with the
        `avatar_rev` or `cover.rev` the roster names it by; both null when the member has none (any more)."""
        member_id = _whole(params, "id")
        kind = params.get("kind")
        if kind not in ("avatar", "cover"):
            raise invalid_params("kind must be avatar or cover")
        member = self.store.member(member_id) if member_id else None
        if member_id and member is None:
            raise invalid_params("no such member")
        if kind == "cover":
            picture = self._covers.picture(member_id)
        elif member is None:
            picture = None  # Raphael's look is fixed: the first blue slime, never a picture
        else:
            picture = self._avatar_picture(member.avatar)
        return {"rev": None, "url": None} if picture is None else {"rev": picture.rev, "url": picture.url}

    async def _set_cover(self, params: dict) -> dict:
        member_id = _whole(params, 'id')
        if member_id:
            self._member_id(params)
        picture = _uploaded_picture(params, 'cover')
        stored = f"{member_id}-{secrets.token_hex(6)}.{_EXTENSIONS[picture.mime]}"
        writing = asyncio.create_task(asyncio.to_thread(self._covers.stage, stored, picture.data))
        try:
            await asyncio.shield(writing)
            if member_id:
                self._member_id(params)
            self._save_cover(member_id, {'kind': 'image', 'file': stored})
        except BaseException as error:
            if not writing.done():
                try:
                    await writing
                except Exception:
                    pass
            self._covers.remove_image(stored)
            if isinstance(error, OSError):
                raise RpcError(INVALID_PARAMS, "Invalid params: cover (io)", {"kind": "io"}) from None
            raise
        self._changed()
        return {'member': self.view_of(self.store.member(member_id)) if member_id else self._raphael_view(self._language(), {}, set(), {})}

    async def _set_avatar(self, params: dict) -> dict:
        member_id = _whole(params, "id")
        self._member_id(params)  # Raphael's look is fixed: 0 is refused here
        picture = _uploaded_picture(params, "avatar")
        folder = self._avatars / MEMBERS_DIR
        stored = f"{member_id}-{secrets.token_hex(6)}.{_EXTENSIONS[picture.mime]}"

        def write() -> None:
            folder.mkdir(parents=True, exist_ok=True)
            part = folder / f"{stored}.part"
            part.write_bytes(picture.data)
            part.replace(folder / stored)

        try:
            await asyncio.to_thread(write)
        except OSError as exc:
            logger.warning("Could not keep a member's picture: %s", type(exc).__name__)
            raise RpcError(INVALID_PARAMS, "Invalid params: avatar (io)", {"kind": "io"}) from None
        old = self.store.member(member_id)
        member = self.store.update_member(member_id, avatar=f"file:{stored}")
        if old is not None and old.avatar != member.avatar:
            if not any(other.id != member_id and other.avatar == old.avatar for other in self.store.members()):
                self._remove_picture(old.avatar)
        logger.info("A member's picture was set (%s, %d bytes)", picture.mime, len(picture.data))
        self._changed()
        return {"member": self.view_of(member)}

    async def _unread(self, params: dict) -> dict:
        member_id = _whole(params, "id")
        if not self.store.exists(member_id):
            raise invalid_params("no such member")
        self.store.mark_unread(member_id)
        self._changed()
        return {}

    async def _read(self, params: dict) -> dict:
        member_id = _whole(params, "id")
        if not self.store.exists(member_id):
            raise RpcError(INVALID_PARAMS, "Invalid params: no such member", {"kind": "not_found"})
        conversation_id = self._read_conversation(params, member_id)
        self.activity.seen(member_id)
        if self.store.mark_read(member_id, conversation_id):
            self._changed()
        return {}

    def _read_conversation(self, params: dict, member_id: int) -> int | None:
        if "conversation_id" not in params:
            return None
        from ..agent.conversations import Conversations
        return Conversations(self._conn, self._now_ms).resolve(member_id, params["conversation_id"])

    async def _viewing_now(self, params: dict) -> dict:
        if "tz" in params:
            from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
            try:
                name = params["tz"]
                if not isinstance(name, str) or len(name) > 100:
                    raise ValueError
                ZoneInfo(name)
            except (ValueError, ZoneInfoNotFoundError):
                raise invalid_params("tz must be an IANA time zone") from None
        if params.get("activity_only") is True:
            self.pause_absent_routines()
            if "tz" in params:
                self.observe_timezone(name)
            self._settings.set("routine_owner_seen_ms", self._now_ms())
            return {}
        member_id = params.get("id")
        conversation_id = None
        if member_id is not None:
            member_id = _whole(params, "id")
            if not self.store.exists(member_id):
                raise RpcError(
                    INVALID_PARAMS, "Invalid params: no such member", {"kind": "not_found"}
                )
            conversation_id = self._read_conversation(params, member_id)
            self.activity.seen(member_id)
            if self.store.mark_read(member_id, conversation_id):
                self._changed()
        self.pause_absent_routines()
        if "tz" in params:
            self.observe_timezone(name)
        self._settings.set("routine_owner_seen_ms", self._now_ms())
        self._viewing = member_id
        self._viewing_conversation = conversation_id
        return {}

    async def _tool_choices(self, params: dict) -> dict:
        try:
            connections = self._connections()
        except Exception as exc:  # the list of connections must not break the panel
            logger.warning("Could not list the connections: %s", type(exc).__name__)
            connections = []
        return {"tools": list(BUILTIN_TOOL_IDS), "connections": connections}

    # --- groups.* ------------------------------------------------------------------------------------

    def _group_id(self, params: dict) -> int:
        group_id = _whole(params, "id", least=1)
        if self.store.group(group_id) is None:
            raise RpcError(INVALID_PARAMS, "Invalid params: no such group", {"kind": "not_found"})
        return group_id

    async def _group_create(self, params: dict) -> dict:
        try:
            group = self.store.create_group(params.get("name"))
        except MemberError as error:
            raise _rpc_error(error) from None
        self._changed()
        return {"group": group_view(group)}

    async def _group_update(self, params: dict) -> dict:
        group_id = self._group_id(params)
        try:
            group = self.store.update_group(
                group_id,
                name=params.get("name"),
                position=params.get("position"),
                sources=params.get("sources"),
            )
        except MemberError as error:
            raise _rpc_error(error) from None
        self._changed()
        return {"group": group_view(group)}

    async def _group_delete(self, params: dict) -> dict:
        deleted = self.store.delete_group(self._group_id(params))
        if deleted:
            self._changed()
        return {"deleted": deleted}

    # --- routines.* ----------------------------------------------------------------------------------

    def observe_timezone(self, name: str) -> None:
        """Pin legacy schedules before following a changed computer zone for new routines."""
        if self.timezone_seen is not None:
            self.timezone_seen(name)
        previous = self._settings.get("routine_detected_timezone") or name
        if self._settings.get("routine_detected_timezone") == name:
            return
        with self._conn:
            for routine in self.store.routines():
                if routine.schedule and not routine.schedule.timezone:
                    plan = replace(routine.schedule, timezone=self._settings.get("routine_timezone") or previous)
                    self._conn.execute("UPDATE routines SET schedule=? WHERE id=?", (json.dumps(plan.to_json()), routine.id))
        self._settings.set("routine_detected_timezone", name)

    def _saved_schedule(self, value, existing=None):
        if not isinstance(value, dict):
            return value
        zone = (existing.schedule.timezone if existing and existing.schedule else "") or value.get("timezone") or self._settings.get("routine_timezone") or self._settings.get("routine_detected_timezone") or getattr(self._tz, "key", "")
        return {**value, **({"timezone": zone} if zone else {})}

    def _next(self, schedule: Schedule) -> int | None:
        return next_run(schedule, self._now_ms(), tz=self._tz)

    def _routine_member(self, params: dict) -> int:
        member_id = _whole(params, "member_id")
        if not self.store.exists(member_id):
            raise RpcError(INVALID_PARAMS, "Invalid params: no such member", {"kind": "not_found"})
        return member_id

    def _routine_id(self, params: dict) -> int:
        routine_id = _whole(params, "id", least=1)
        if self.store.routine(routine_id) is None:
            raise RpcError(INVALID_PARAMS, "Invalid params: no such routine", {"kind": "not_found"})
        return routine_id

    async def routine_tool(self, member_id: int, name: str, arguments: dict) -> dict:
        """Shared work tools act on the speaker's own routines only."""
        handlers = {"routine_list": self._routines_list, "routine_create": self._routine_create,
                    "routine_update": self._routine_update, "routine_delete": self._routine_delete}
        if name not in handlers:
            raise invalid_params("unknown routine tool")
        target = _whole(arguments, "member_id") if "member_id" in arguments else member_id
        if target != member_id:
            raise invalid_params("Use member-management tools in the owner's interactive private chat for another member's routines")
        params = {**arguments, "member_id": target}
        if name in ("routine_update", "routine_delete"):
            routine_id = self._routine_id(params)
            routine = self.store.routine(routine_id)
            if routine.member_id != target:
                raise invalid_params("routine belongs to another speaker")
        result = await handlers[name](params)
        if name == "routine_delete":
            result["routine"] = {"id": routine.id, "title": routine.title, "member_id": routine.member_id}
        return result

    def admin_confirmation(self, name: str, arguments: dict, language: str, *, question: bool = True) -> str:
        """The card of one change, in words: what it does, to what (by name), and the question. No ID and no JSON
."""
        from ..agent.team_admin import confirmation
        from ..management import resolve
        from ..management_words import effect, question as asked
        from ..ui_languages import fixed_language

        language = fixed_language(language)
        if name == "remove_key":
            text = self.admin_line(name, arguments, language)
            return text + ("\n" + asked(language, several=False) if question else "")
        action, values = resolve(name, arguments)
        if action is not None and name not in self.TRADITIONAL:
            detail, notes = self.management_target(name, arguments, language)
            lines = [effect(self.management_effect(action, values), language)]
            if detail:
                lines.append(detail)
            lines += notes
            if not action.destructive:
                lines += self.readable_values(values, language)
            return "\n".join(lines) + ("\n" + asked(language, several=False) if question else "")

        identifier = arguments.get("member_id", 0) if name.startswith("routine_") else arguments.get("member_id", arguments.get("id"))
        target = ""
        if type(identifier) is int:
            if name == "group_rename":
                group = self.store.group(identifier)
                target = group.name if group else ""
            else:
                target = self.name_of(identifier) or ""
        if name in ("routine_update", "routine_delete") and type(arguments.get("id")) is int:
            routine = self.store.routine(arguments["id"])
            if routine:
                target += f" / {routine.title}"
        if name in ("member_create", "create_member", "member_update"):
            current = self.store.member(identifier) if name == "member_update" and type(identifier) is int else None
            group = self.store.group(current.group_id) if current and current.group_id else None
            arguments = {"name": current.name if current else "", "role": current.role if current else "",
                         "blurb": current.blurb if current else "", "group": group.name if group else "", **arguments}
        text = confirmation(name, arguments, language, target, question=False)
        original_fields = {"id", "name", "role", "blurb", "personality", "instructions", "group", "avatar_preset", "source", "member_id", "description", "template"}
        text += "".join("\n" + line for line in self.readable_values({key: value for key, value in arguments.items() if key not in original_fields}, language))
        return text + ("\n" + asked(language, several=False) if question else "")

    #: Tools whose card lists the fields the owner approves (`confirmation`), not an effect and a target.
    TRADITIONAL = frozenset({"member_create", "member_update", "member_delete", "group_create", "group_rename",
                             "member_skill_import", "member_command_save"})

    @staticmethod
    def management_effect(action, values) -> str:
        """The key of the words that say what a registry action does."""
        if action.setting == "history_retention_days":
            return "settings_history_retention_days"
        if action.name == "manage_connection" and values.get("operation") != "disconnect":
            return "manage_connection"
        return action.name

    def readable_values(self, values: dict, language: str) -> list[str]:
        """The fields of a change that have words, one line each; what has none (flags, IDs, raw structures) is not shown."""
        from ..agent.team_admin import confirmation
        from ..management_words import joined, say

        shown = {key: value for key, value in values.items() if isinstance(value, str) and value and key in (
            "name", "role", "blurb", "personality", "instructions", "group", "avatar_preset", "source", "description", "template", "title", "prompt")}
        lines = confirmation("-", shown, language, question=False).split("\n")[1:] if shown else []
        if type(values.get("enabled")) is bool:
            switch = say(language, "On", "開啟", "オン") if values["enabled"] else say(language, "Off", "關閉", "オフ")
            lines.extend(confirmation("-", {"enabled": switch}, language, question=False).split("\n")[1:])
        extra = {"model": ("Model", "模型", "モデル"), "effort": ("Effort", "思考強度", "思考の強さ")}
        for key, words in extra.items():
            if isinstance(values.get(key), str) and values[key]:
                lines.append(joined(say(language, *words), values[key], language))
        if isinstance(values.get("tools"), list) and values["tools"]:
            lines.append(joined(say(language, "Tools", "工具", "ツール"), "、".join(str(tool) for tool in values["tools"]) if language in ("zh-TW", "zh-CN", "ja") else ", ".join(str(tool) for tool in values["tools"]), language))
        return lines

    def admin_line(self, name: str, arguments: dict, language: str) -> str:
        """One change as one line of a card that lists several: its effect, then its target by name."""
        from ..agent.team_admin import title_of
        from ..management import resolve
        from ..management_words import effect, joined
        from ..ui_languages import fixed_language

        language = fixed_language(language)
        if name == "remove_key":
            from ..management_words import quoted
            return joined(effect(name, language), quoted(arguments["key"], language), language)
        action, values = resolve(name, arguments)
        if action is None or name in self.TRADITIONAL:
            identifier = arguments.get("member_id", arguments.get("id"))
            target = self.name_of(identifier) if type(identifier) is int and name != "group_rename" else ""
            if name == "group_rename" and type(identifier) is int:
                group = self.store.group(identifier)
                target = group.name if group else ""
            if name.startswith("routine_"):  # the speaker's own routine, named by its title
                routine = self.store.routine(arguments["id"]) if type(arguments.get("id")) is int else None
                target = routine.title if routine else str(arguments.get("title", "")) if isinstance(arguments.get("title", ""), str) else ""
            from ..management_words import quoted
            if name == "member_skill_import" and isinstance(arguments.get("source"), str):
                target = " ".join(filter(None, [target, arguments["source"]]))
            return joined(title_of(name, language), quoted(target, language) if target else "", language)
        detail, notes = self.management_target(name, arguments, language)
        return joined(effect(self.management_effect(action, values), language), " ".join([detail, *notes]).strip(), language)

    def admin_batch_confirmation(self, operations: list[dict], language: str, *, asker: str = "") -> str:
        """One card for the changes asked for in one turn: a line each, one question. `asker` is the member that asks,
        named on the first line of a card of several (one change is titled with the asker by the window)."""
        from ..management_words import batch
        from ..ui_languages import fixed_language

        language = fixed_language(language)
        if len(operations) == 1:
            return self.admin_confirmation(operations[0]["name"], operations[0]["arguments"], language)
        return batch([self.admin_line(op["name"], op["arguments"], language) for op in operations], language, asker=asker)

    def management_target(self, name: str, arguments: dict, language: str) -> tuple[str, list[str]]:
        """What a change is about, by name, resolved at card time: the quoted names, and the notes under them.
        Nothing here is an ID, and nothing is in a language the owner did not choose."""
        from ..management import resolve
        from ..management_words import joined, listed, say

        item, arguments = resolve(name, arguments)
        name = item.name
        identifier = arguments.get("room_id", arguments.get("member_id", arguments.get("id")))
        routine = None
        if item.rpc.startswith("routines."):
            identifier = arguments.get("id")
            routine = self.store.routine(identifier) if type(identifier) is int else None
        names: list[str] = []
        notes: list[str] = []
        if item.rpc.startswith("members.") or name.startswith(("member_history", "member_routine", "member_skill", "member_command")):
            member_id = (arguments.get("member_id", routine.member_id if routine else None)
                         if item.rpc.startswith(("routines.", "members.skills", "members.commands")) or name.startswith("member_history")
                         else arguments.get("member_id", arguments.get("id")))
            who = self.name_of(member_id) if type(member_id) is int else None
        else:
            who = None
        table = ("member_groups" if item.rpc.startswith("groups.") else "rooms" if item.rpc.startswith("rooms.")
                 else "conversations" if item.rpc.startswith("conversations.") else "routines" if item.rpc.startswith("routines.") else None)
        if table and type(identifier) is int:
            # Table names are fixed above, never model input.
            record = self._conn.execute(f"SELECT * FROM {table} WHERE id=?", (identifier,)).fetchone()
            if record:
                data = dict(record)
                label = str(data.get("name", data.get("title", "")))
                if label:
                    names.append(label)
        if item.rpc.startswith("skills.library."):
            if isinstance(arguments.get("key"), str):
                try:
                    package = self.packages.view(arguments["key"])
                    names.append(package["name"])
                    if arguments.get("refresh"):
                        notes.append(package["source"])
                except MemberError:
                    pass
            if "set_id" in arguments and type(arguments["set_id"]) is int:
                existing = self._conn.execute("SELECT name FROM skill_sets WHERE id=?", (arguments["set_id"],)).fetchone()
                if existing:
                    names.append(existing[0])
            if "text" in arguments and isinstance(arguments["text"], str):
                from .capabilities import skill_metadata
                try:
                    names.append(skill_metadata(arguments["text"], writing=True)[0])
                except MemberError:
                    pass
            if isinstance(arguments.get("skill"), dict):
                change = arguments["skill"]
                row = self._conn.execute("SELECT name FROM member_skills WHERE package_key=? AND id=?",
                    (arguments.get("key"), change.get("id"))).fetchone() if type(change.get("id")) is int else None
                if row:
                    names.append(row[0])
                if type(change.get("enabled")) is bool:
                    notes.extend(self.readable_values({"enabled": change["enabled"]}, language))
            if type(arguments.get("skill")) is int:
                # A delete of one skill of the package: the card names that skill beside its package.
                row = self._conn.execute("SELECT name FROM member_skills WHERE package_key=? AND id=?",
                                         (arguments.get("key"), arguments["skill"])).fetchone()
                if row:
                    names.append(row[0].rsplit(":", 1)[-1])
            if type(arguments.get("enabled")) is bool:
                notes.extend(self.readable_values({"enabled": arguments["enabled"]}, language))
            for field in ("source", "marketplace", "name"):
                if isinstance(arguments.get(field), str):
                    names.append(arguments[field])
            if isinstance(arguments.get("file"), dict):
                names.append(str(arguments["file"].get("name", "")))
            if "access" in arguments:
                access = arguments["access"]
                if access == "all":
                    notes.append(say(language, "All members", "全部成員", "全メンバー"))
                elif isinstance(access, list):
                    notes.append(listed([self.name_of(i) for i in access if type(i) is int and self.name_of(i)], language)
                                 or say(language, "No members", "沒有成員", "メンバーなし"))
        if name in ("member_skill_delete", "member_command_delete"):
            member = arguments.get("member_id", 0)
            try:
                resources = (self.capabilities.skills(-1 if arguments.get("shared") else member, details=False)
                             if name == "member_skill_delete" else self.capabilities.commands(member))
            except MemberError:
                resources = []
            names += [str(entry["name"]) for entry in resources if entry["id"] == arguments.get("id")]
        if name == "member_history_delete":
            turn = self._history.get(arguments.get("turn_id"))
            if turn is not None and turn.question:
                names.append(turn.question)
        if name == "room_members":
            previous = [row[0] for row in self._conn.execute("SELECT member_id FROM room_members WHERE room_id=?", (identifier,))]
            removed = sorted(set(previous) - set(arguments.get("member_ids", [])))
            if removed:
                notes.append(joined(say(language, "Removed members", "移除的參與者", "外すメンバー"),
                                    listed([self.name_of(member) or "" for member in removed if self.name_of(member)], language), language))
        if name == "dictionary_delete":
            record = self._conn.execute("SELECT word FROM dictionary WHERE id=?", (identifier,)).fetchone()
            if record:
                names.append(record[0])
        if who and name not in ("member_primary",) or name == "member_primary" and who:
            names.append(who)
        if item.setting == "history_retention_days":
            def span(days) -> str:
                return say(language, "forever", "永久保留", "無期限") if days is None or days < 0 else say(language, "{days} days", "{days} 天", "{days} 日").format(days=days)
            return f"{span(self._settings.get(item.setting))} → {span(arguments.get('value'))}", notes
        value = arguments.get("value")
        if item.setting and isinstance(value, (str, int)) and not isinstance(value, bool) and str(value).strip():
            return listed([str(value).strip()[:120]], language), notes  # the new value of a setting, as the owner reads it
        if item.rpc in ("integrations.disconnect", "connectors.disconnect") or name == "manage_connection":
            connection = arguments.get("id", arguments.get("connection"))
            names = [str(next((entry.get("name", connection) for entry in self._connections() if entry.get("id") == connection), connection))]
        if name == "member_history_clear" and who:
            names = [who]
        return listed(names, language) if names else "", notes

    async def admin_drafts(self, operations: list[dict]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Build structured member and group drafts for a pending team administration batch."""
        from ..agent.team_admin import GroupDraft, MemberDraft

        existing_groups = {group.name.casefold() for group in self.store.groups()}
        drafts: list[dict[str, Any]] = []
        groups: list[dict[str, Any]] = []
        seen_groups: set[str] = set()
        for op in operations:
            name = op.get("name")
            arguments = dict(op.get("arguments") or {})
            if name in ("member_create", "create_member", "member_update"):
                is_update = name == "member_update"
                target_id = arguments.get("id") if is_update else None
                current = self.store.member(target_id) if is_update and type(target_id) is int else None
                if is_update and target_id == 0:
                    from types import SimpleNamespace
                    current = SimpleNamespace(name=RAPHAEL_NAMES[self._language()], role="", personality="", instructions="",
                                              blurb="", avatar="", group_id=None)
                    for field, value in self.first_bot_profile().items():
                        if field in RAPHAEL_PROFILE_FIELDS:
                            setattr(current, field, value)
                current_group = self.store.group(current.group_id) if current and current.group_id else None
                group_val = arguments.get("group", current_group.name if current_group else "")
                group_name = group_val.strip() if isinstance(group_val, str) else ""
                wanted = arguments.get("avatar_preset", current.avatar if current else "")
                avatar_preset = current_avatar(wanted) if isinstance(wanted, str) and wanted.startswith(SLIME) else ""
                draft = MemberDraft(
                    id=f"draft-{len(drafts) + 1}",
                    name=str(arguments.get("name", current.name if current else "") or ""),
                    role=str(arguments.get("role", current.role if current else "") or ""),
                    blurb=str(arguments.get("blurb", current.blurb if current else "") or ""),
                    personality=str(arguments.get("personality", current.personality if current else "") or ""),
                    instructions=str(arguments.get("instructions", current.instructions if current else "") or ""),
                    group=group_name,
                    avatar_preset=avatar_preset,
                    member_id=target_id if is_update and type(target_id) is int else None,
                )
                drafts.append(draft.to_json())
                if group_name and group_name.casefold() not in existing_groups and group_name.casefold() not in seen_groups:
                    seen_groups.add(group_name.casefold())
                    groups.append(GroupDraft(id=f"group-{len(groups) + 1}", name=group_name).to_json())
            elif name == "group_create":
                raw_gname = arguments.get("name")
                group_name = raw_gname.strip() if isinstance(raw_gname, str) else ""
                if group_name and group_name.casefold() not in seen_groups:
                    seen_groups.add(group_name.casefold())
                    groups.append(GroupDraft(id=f"group-{len(groups) + 1}", name=group_name).to_json())
            elif name == "group_rename":
                raw_gname = arguments.get("name")
                group_name = raw_gname.strip() if isinstance(raw_gname, str) else ""
                gid = arguments.get("id")
                groups.append(
                    GroupDraft(
                        id=f"group-{len(groups) + 1}",
                        name=group_name,
                        group_id=gid if type(gid) is int else None,
                    ).to_json()
                )
        return drafts, groups

    def plan_admin_batch(
        self,
        operations: list[dict],
        *,
        drafts: list[dict] | None = None,
        groups: list[dict] | None = None,
    ) -> list[dict]:
        """Resolve a batch into the operations to execute, applying any owner edits to drafts."""
        if drafts is None and groups is None:
            return list(operations)
        planned: list[dict] = []
        if groups is not None:
            if not isinstance(groups, list):
                raise invalid_params("groups must be a list")
            for item in groups:
                if not isinstance(item, dict):
                    raise invalid_params("invalid group draft")
                raw = dict(item)
                raw_id = raw.pop("id", None)
                gid = raw.pop("group_id", raw_id if type(raw_id) is int else None)
                if gid is not None:
                    raw["id"] = gid
                    planned.append({"name": "group_rename", "arguments": raw})
                else:
                    planned.append({"name": "group_create", "arguments": raw})
        else:
            had_member_ops = any(
                op["name"] in ("member_create", "create_member", "member_update") for op in operations
            )
            member_groups = {
                op["arguments"].get("group", "").strip().casefold()
                for op in operations
                if op["name"] in ("member_create", "create_member", "member_update")
                and isinstance(op["arguments"].get("group"), str)
            }
            for op in operations:
                if op["name"] == "group_rename" and (drafts or not had_member_ops):
                    planned.append(op)
                elif op["name"] == "group_create":
                    raw_name = op["arguments"].get("name")
                    gname = raw_name.strip().casefold() if isinstance(raw_name, str) else ""
                    if gname not in member_groups and (drafts or not had_member_ops):
                        planned.append(op)
        if drafts is not None:
            if not isinstance(drafts, list):
                raise invalid_params("drafts must be a list")
            creates = sum(
                1
                for item in drafts
                if isinstance(item, dict) and item.get("member_id") is None and type(item.get("id")) is not int
            )
            if creates > 10:
                raise invalid_params("member_create_limit")
            for item in drafts:
                if not isinstance(item, dict):
                    raise invalid_params("invalid member draft")
                raw = dict(item)
                raw_id = raw.pop("id", None)
                target_id = raw.pop("member_id", raw_id if type(raw_id) is int else None)
                if target_id is not None:
                    original = next((op["arguments"] for op in operations
                                     if op["name"] == "member_update" and op["arguments"].get("id") == target_id), {})
                    # The editable draft contains persona fields. Preserve the
                    # other fields the owner saw in the full permission details.
                    raw = {**original, **raw}
                    raw["id"] = target_id
                    planned.append({"name": "member_update", "arguments": raw})
                else:
                    index = sum(op["name"] == "member_create" for op in planned)
                    originals = [op["arguments"] for op in operations if op["name"] in ("member_create", "create_member")]
                    if index < len(originals):
                        raw = {**originals[index], **raw}
                    raw.setdefault("role", "")
                    planned.append({"name": "member_create", "arguments": raw})
        else:
            planned.extend(
                op for op in operations if op["name"] in ("member_create", "create_member", "member_update")
            )
        return planned

    async def admin_batch(
        self,
        member_id: int,
        operations: list[dict],
        *,
        drafts: list[dict] | None = None,
        groups: list[dict] | None = None,
        interactive: bool = False,
    ) -> list[dict]:
        """Apply the approved list atomically and publish only committed roster changes."""
        from ..agent.team_admin import BATCH_TOOLS

        if not interactive or not self.store.exists(member_id) or not operations or any(op["name"] not in BATCH_TOOLS for op in operations):
            raise invalid_params("invalid team administration batch")
        planned = self.plan_admin_batch(operations, drafts=drafts, groups=groups)
        allowed_targets = {op["arguments"].get("id") for op in operations if op["name"] == "member_update"}
        allowed_groups = {op["arguments"].get("id") for op in operations if op["name"] == "group_rename"}
        create_limit = sum(op["name"] in ("member_create", "create_member") for op in operations)
        if (sum(op["name"] == "member_create" for op in planned) > create_limit
                or any(op["arguments"].get("id") not in allowed_targets for op in planned if op["name"] == "member_update")
                or any(op["arguments"].get("id") not in allowed_groups for op in planned if op["name"] == "group_rename")):
            raise invalid_params("edited drafts exceed the proposed scope")
        if not planned:
            return []
        notifications, pictures, greetings = [], [], []
        notify, remove_picture, greeting = self._notify, self._remove_picture, self.greeting
        self._notify = lambda method, data: notifications.append((method, data))
        self._remove_picture = pictures.append
        self.greeting = (lambda identifier, language: greetings.append((identifier, language))) if greeting is not None else None
        try:
            with self.store.transaction():
                results = [await self.admin_tool(member_id, "member_create" if op["name"] == "create_member" else op["name"], op["arguments"], interactive=True)
                           for op in planned]
        finally:
            self._notify, self._remove_picture, self.greeting = notify, remove_picture, greeting
        for picture in pictures:
            remove_picture(picture)
        if notify is not None:
            for method, data in notifications:
                notify(method, data)
        if greeting is not None:
            for identifier, language in greetings:
                greeting(identifier, language)
        return results

    def authorize_management(self, member_id, name, arguments, *, interactive=False, approval=None):
        """Recheck live authority and the consumed exact-action gate token before a write."""
        from ..agent.team_admin import DEFINITIONS, TEAM_READS
        from ..management import REGISTRY, destructive, BACKGROUND_MEMBER_TOOLS, BACKGROUND_READS, background_actor, background_requires_approval, refreshes_skill_package
        from ..agent.policy import Approval, action_digest

        if not self.store.exists(member_id) or name not in DEFINITIONS and name not in REGISTRY:
            raise invalid_params("unknown team administration tool")
        background = background_actor() == member_id and (name in BACKGROUND_MEMBER_TOOLS or name in BACKGROUND_READS)
        # A routine's run of the member reads the team's work as the member does in the owner's private chat.
        if name == "team_work" and not interactive and background_actor() != member_id:
            raise invalid_params("team_work is only available in the owner's private chat")
        if name not in TEAM_READS and not (background or interactive):
            raise invalid_params("Team management requires the owner's interactive private chat or an approved background member action")
        schema = DEFINITIONS[name]["parameters"] if name in DEFINITIONS else REGISTRY[name].schema
        if (set(arguments) - set(schema["properties"]) or
                any(field not in arguments for field in schema["required"])):
            raise invalid_params("invalid team administration fields")
        if name not in TEAM_READS:
            from ..management import validate, resolve
            validate(arguments, schema)
            item, values = resolve(name, arguments)
            validate(values, item.schema)
            if refreshes_skill_package(name, arguments) or (
                self._settings.get("action_mode") != "bypass" and
                (destructive(name, arguments, self._settings.get("history_retention_days")) or background_requires_approval(name, arguments))
            ):
                # The legacy alias names the same exact creation, never a broader permission.
                aliases = (name, "create_member") if name == "member_create" else (name,)
                if (not isinstance(approval, Approval) or not approval.spent
                        or approval.digest not in {action_digest(alias, arguments) for alias in aliases}):
                    raise invalid_params("This destructive change requires the owner's approval for this exact action")
                used = getattr(self, "_management_approvals", set())
                if approval.pending_id in used:
                    raise invalid_params("This approval has already been used")
                used.add(approval.pending_id)
                self._management_approvals = used

    async def admin_tool(self, member_id: int, name: str, arguments: dict, *, interactive: bool = False, approval=None) -> dict:
        """Run the same services as the UI after live authorization."""
        from ..management import REGISTRY, resolve
        self.authorize_management(member_id, name, arguments, interactive=interactive, approval=approval)
        if name == "team_work":
            from zoneinfo import ZoneInfo
            from .team_work import read

            if "member_id" in arguments and type(arguments["member_id"]) is not int:
                raise invalid_params("member_id must identify an existing member")
            # The owner's own time zone (General), else the device's, as routines read their times.
            zone_name = self._settings.get("routine_timezone") or self._settings.get("routine_detected_timezone")
            zone = ZoneInfo(zone_name) if zone_name else self._tz
            return read(self._conn, await self._list({}), zone, self._now_ms(),
                        arguments.get("member_id"), arguments.get("days", 14))
        if name == "team_overview":
            roster = await self._list({})
            detail_id = arguments.get('member_id')
            if 'member_id' in arguments and (type(detail_id) is not int or not any(item['id'] == detail_id for item in roster['members'])):
                raise invalid_params('member_id must identify an existing member')
            groups = {group["id"]: group["name"] for group in roster["groups"]}
            members = []
            for item in roster["members"]:
                identifier = item["id"]
                if detail_id is not None and identifier != detail_id:
                    continue
                speaker = self.speaker(identifier)
                model = speaker.model or self._starting_model()
                routines = (await self._routines_list({"member_id": identifier}))["routines"]
                counts = {"skills_count": len(self.capabilities.skills(identifier, details=False)),
                          "commands_count": len(self.capabilities.commands(identifier)) if identifier else 0,
                          "routines_count": len(routines)}
                if detail_id is None:
                    members.append({"id":identifier, "name":item['name'], "role":item['role'][:160], "model":model,
                                    "group":groups.get(item['group_id']), **counts})
                    continue
                capabilities = getattr(self._background, "capabilities_for", lambda speaker: {"tools": [], "brain": {"model": model}})(speaker)
                members.append({**{field: item[field] for field in ("id", "name", "role", "blurb")},
                                **capabilities,
                                "computer": {"local_commands": self._settings.get("local_commands_mode")},
                                "group": groups.get(item["group_id"]),
                                **counts, "model":model, "routines": routines})
            rooms = getattr(self, "rooms", None)
            return {"members": members, "groups": roster["groups"], "primary_id": roster["team_context"]["primary_id"],
                    "rooms": rooms.member_rooms(member_id)["rooms"] if rooms else [],
                    "detail": "Call team_overview with member_id for one member's full details."}
        if name in ("member_create", "member_update"):
            params = dict(arguments)
            if "effort" in params:
                identifier = params.get("id", 0)
                current = self.speaker(identifier)
                model = params.get("model", current.model if current else "") or self._starting_model()
                params["model"] = model.partition("?effort=")[0] + "?effort=" + params.pop("effort")
            if name == "member_update" and params.get("id") == 0:
                from ..brain.settings import checked

                preferences = {"model": "agent_model"}
                # Profile drafts include these empty fields for ordinary members.
                for field in ("blurb", "group", "avatar_preset", "role"):
                    if params.get(field) == "":
                        params.pop(field)
                # ...and Raphael's own name, which the draft shows and cannot change.
                if isinstance(params.get("name"), str) and is_raphael_name(params["name"]):
                    params.pop("name")
                if set(params) - {"id", "personality", "instructions", "cover", "cover_position", "tools", "notify", "draft_first", *preferences}:
                    raise RpcError(INVALID_PARAMS, "This field is not editable for Raphael", {"kind": "raphael"})
                # Validate the whole request before any profile/preference write.
                for field, setting in preferences.items():
                    if field in params:
                        checked(setting, params[field])
                self._update_raphael({key: value for key, value in params.items() if key not in preferences},
                                     profile_fields=RAPHAEL_PROFILE_FIELDS)
                for field, setting in preferences.items():
                    if field in params:
                        await self._management_rpc("settings.set", {"key": setting, "value": params[field]})
                return {"member": self._raphael_view(self._language(), {}, set(), {})}
            if name == "member_update":
                self._member_id(params)
            if "avatar_preset" in params:
                avatar = params.pop("avatar_preset")
                if not isinstance(avatar, str) or (avatar and not avatar.startswith(SLIME)):
                    raise invalid_params("a member's avatar is a slime")
                params["avatar"] = avatar
            created_group = None
            if "group" in params:
                group_name = params.pop("group")
                if not isinstance(group_name, str):
                    raise invalid_params("invalid group name")
                group_name = group_name.strip()
                try:
                    group = self.store.group_by_name(group_name) if group_name else None
                except MemberError as error:
                    raise _rpc_error(error) from None
                if group_name and group is None:
                    created_group = (await self._group_create({"name": group_name}))["group"]
                params["group_id"] = group.id if group else created_group["id"] if created_group else None
            try:
                result = await (self._create({**params, "greet": True}) if name == "member_create" else self._update(params))
                return result
            except RpcError:
                # Failed validation must not leave behind the automatically created group.
                if created_group:
                    await self._group_delete({"id": created_group["id"]})
                raise
        action, arguments = resolve(name, arguments)
        if action.service != "rpc":
            raise invalid_params("This action requires its existing owner card service")
        params = {"key": action.setting, "value": arguments["value"]} if action.setting else dict(arguments)
        if action.rpc == "skills.library.import":
            # A member's import is a tool call: material that is no skill is refused with its reason (no_skill), never handed over.
            params["handoff"] = False
        result = await self._management_rpc(action.rpc, params)
        if action.setting or name == "settings_read":
            # The UI response includes internal provider/device/authority state.
            # Management tools return only the explicitly managed preferences.
            managed = {item.setting for item in REGISTRY.values() if item.setting}
            result = {**result, "settings": {key: value for key, value in result.get("settings", {}).items() if key in managed}}
        return result

    async def _routines_list(self, params: dict) -> dict:
        member_id = self._routine_member(params) if "member_id" in params else None
        from .event_catalog import available_events, connected_apps, pick_event
        connections = self._connections()
        routines = self.store.routines(member_id)
        # `last_failed` stands only on a routine whose latest ended run did not work: its view says so beside the reason (`last_error`).
        failed = {row[0] for row in self._conn.execute(
            "SELECT routine_id FROM routine_runs r WHERE finished IS NOT NULL AND status IN ('error','expired') AND id="
            "(SELECT MAX(id) FROM routine_runs x WHERE x.routine_id=r.routine_id AND x.finished IS NOT NULL)")}
        result = {"routines": [{**routine_view(r), **({"last_failed": True} if r.id in failed else {})} for r in routines], "events": available_events(connections, self._language()),
                  "event_apps": [c.get("name", c["id"]) for c in connected_apps(connections)]}
        if "event" in params:
            result.update(await pick_event(self, self._routine_member(params), params["event"], params.get("value", ""), params.get("contains", "")))
        return result

    async def _routine_webhook(self, params: dict) -> dict:
        from .webhooks import is_webhook
        routine = self.store.routine(self._routine_id(params))
        if not is_webhook(routine.when):
            raise invalid_params("This routine is not a webhook")
        if type(params.get("reveal", False)) is not bool:
            raise invalid_params("reveal must be a boolean")
        if "url" in params:
            return await self.webhooks.test_external(routine.id, params["url"])
        if type(params.get("rotate", False)) is not bool:
            raise invalid_params("rotate must be a boolean")
        return await self.webhooks.details(routine.id, reveal=params.get("reveal", False), rotate=params.get("rotate", False))

    def _finish_run(self, turn_id: int) -> None:
        run = self._conn.execute(
            "SELECT id, routine_id FROM routine_runs WHERE turn_id = ? AND finished IS NULL", (turn_id,)
        ).fetchone()
        if run is None:
            return
        turn = self._history.get(turn_id)
        if turn is None or turn.status in ("queued", "running", "confirm"):
            return
        summary = _line(turn.text or turn.detail or "")
        if turn.status == "error":
            # A run that broke in our own code says where (an exception type and our frames, never a value), so that the
            # owner can read it and the next occurrence can be found; any other failure keeps its own words alone.
            cause = self._conn.execute("SELECT reason, report_detail FROM worker_tasks WHERE turn_id=? ORDER BY id DESC LIMIT 1", (turn_id,)).fetchone()
            if cause is not None and (cause[0] or "").startswith("worker_") and cause[1]:
                summary = f"{summary} ({' '.join(cause[1].split())[:160]})"
        with self._conn:
            self._conn.execute(
                "UPDATE routine_runs SET finished = ?, status = ?, summary = ?, cost = ? WHERE id = ?",
                (self._now_ms(), turn.status, summary, turn.cost_usd, run["id"]),
            )
            # Only the routine's newest run speaks for it: an older one that ends late neither sets a reason over a newer run
            # nor leaves its own after a newer run worked.
            newest = self._conn.execute("SELECT 1 FROM routine_runs WHERE routine_id=? AND id>? LIMIT 1", (run["routine_id"], run["id"])).fetchone() is None
            if newest and turn.status in ("error", "expired"):
                # The routine says its last run did not work, and why in a sentence: its view shows it.
                self._conn.execute("UPDATE routines SET last_error=? WHERE id=?",
                                   (_line((turn.text or turn.detail or "").strip().split("\n\n")[0]), run["routine_id"]))
            elif newest and turn.status == "done":
                # A run that worked ends what an earlier failure said (a run started again does not clear it when it starts).
                self._conn.execute("UPDATE routines SET last_error='' WHERE id=?", (run["routine_id"],))
        routine = self.store.routine(run["routine_id"])
        if routine is not None:
            self._changed("routines.changed", routine.member_id)

    async def _routine_run(self, params: dict) -> dict:
        routine = self.store.routine(self._routine_id(params))
        if self.routine_busy(routine.id):
            words = with_ui_words({"zh-TW": "這個例行任務仍在執行，請等候完成。", "ja": "このルーティンは実行中です。完了をお待ちください。", "en": "This routine is still running. Wait for it to finish."})
            return {"status": "refused", "reason": words.get(self._language(), words["en"])}
        before = self._conn.execute("SELECT COALESCE(MAX(id),0) FROM routine_runs").fetchone()[0]
        self._run(routine, test_run=True)
        row = self._conn.execute("SELECT id,turn_id FROM routine_runs WHERE id>? AND routine_id=?", (before, routine.id)).fetchone()
        if row is None:
            reason = self.store.routine(routine.id).last_error or self._guard_reason("member")
            return {"status": "refused", "reason": reason}
        self._finish_run(row["turn_id"])
        self._changed("routines.changed", routine.member_id)
        return {"run_id": row["id"], "turn_id": row["turn_id"]}

    async def _routine_runs(self, params: dict) -> dict:
        routine_id = _whole(params, "routine_id", least=1)
        if self.store.routine(routine_id) is None:
            raise invalid_params("no such routine")
        for row in self._conn.execute(
            "SELECT turn_id FROM routine_runs WHERE routine_id = ? AND finished IS NULL", (routine_id,)
        ).fetchall():
            if row[0] is not None:
                self._finish_run(row[0])
        rows = self._conn.execute(
            "SELECT * FROM (SELECT r.id, r.routine_id, r.scheduled, r.started, r.finished,"
            f" {ROUTINE_RUN_STATUS_SQL} AS status, r.turn_id, r.summary, r.cost,"
            " (SELECT w.reason FROM worker_tasks w WHERE w.turn_id=r.turn_id AND w.reason='stale_queue' LIMIT 1) AS reason"
            " FROM routine_runs r LEFT JOIN agent_turns t ON t.id=r.turn_id WHERE r.routine_id=?"
            " UNION ALL SELECT -id,routine_id,scheduled,NULL,skipped_at,'skipped',NULL,NULL,0,reason"
            " FROM routine_slots WHERE routine_id=? AND skipped_at IS NOT NULL)"
            " ORDER BY COALESCE(started,finished) DESC, id DESC LIMIT 20", (routine_id, routine_id),
        )
        runs = []
        for row in rows:
            run = dict(row)
            if run["summary"] is None:
                del run["summary"]
            runs.append(run)
        total = self.store.run_count(routine_id)
        return {"runs": runs, "total": total}

    def _event_name(self, when) -> str:
        app = when.get("app") if isinstance(when, dict) else None
        return next((c.get("name", app) for c in self._connections() if c["id"] == app), app or "")

    def _check_routine_tools(self, member_id: int, prompt: object) -> None:
        """A routine's instructions name only tools its run has (`routine_tools`): a name that it will not have is
        refused to the model, with the tools that exist, when the instructions are written."""
        names = getattr(self._background, "routine_tool_names", None)
        available = names(member_id) if names is not None and isinstance(prompt, str) else None
        if available is None:
            return
        from .routine_tools import refusal, unknown_in
        if unknown := unknown_in(prompt, available):
            raise invalid_params(refusal(unknown, available))

    def _check_precheck(self, member_id: int, precheck: object) -> None:
        """A routine's precheck is only a read: the tool it names must be one this member may call as a read now. Where the
        gate that says so is not there (the core before its tools are up), the form alone was checked."""
        from .events import clean_precheck
        from .store import MemberError
        check = clean_precheck(precheck) if precheck is not None else None
        if check is None or self._events is None:
            return
        probe = Routine(id=0, member_id=member_id, title="", prompt="", schedule=None, enabled=True, last_run_ms=None,
                        next_run_ms=None, created_at_ms=0, precheck=check)
        if self._events.precheck_tool(probe) is None:
            raise _rpc_error(MemberError("precheck", "A precheck must be a read-only tool of a connected app that this member may use; "
                                                     "this one is not (it writes, is not enabled for the member, or its app is not connected)."))

    async def _routine_create(self, params: dict) -> dict:
        member_id = self._routine_member(params)
        self._check_routine_tools(member_id, params.get("prompt"))
        self._check_precheck(member_id, params.get("precheck"))
        if params.get("schedule") is not None and params.get("when") is not None:
            raise invalid_params("Choose either a schedule or when")
        params = {**params, "schedule": self._saved_schedule(params.get("schedule"))}
        try:
            schedule = clean_schedule(params.get("schedule")) if params.get("when") is None else None
            routine = self.store.create_routine(
                member_id=member_id,
                title=params.get("title"),
                prompt=params.get("prompt"),
                schedule=params.get("schedule") if schedule else None,
                when=params.get("when"),
                app_name=self._event_name(params.get("when")),
                enabled=params.get("enabled", True),
                next_run_ms=self._next(schedule) if schedule else self._now_ms(),
                precheck=params.get("precheck"),
            )
        except MemberError as error:
            raise _rpc_error(error) from None
        self._changed("routines.changed", routine.member_id)
        await self.webhooks.sync()
        return {"routine": routine_view(routine)}

    async def _routine_update(self, params: dict) -> dict:
        routine_id = self._routine_id(params)
        existing = self.store.routine(routine_id)
        self._check_routine_tools(existing.member_id, params.get("prompt"))
        self._check_precheck(existing.member_id, params.get("precheck"))
        params = {**params, "schedule": self._saved_schedule(params.get("schedule"), existing)}
        was_webhook = existing.when == {"webhook": True}
        try:
            routine = self.store.update_routine(
                routine_id,
                title=params.get("title"),
                prompt=params.get("prompt"),
                schedule=params.get("schedule"),
                when=params.get("when"),
                app_name=self._event_name(params.get("when")),
                enabled=params.get("enabled"),
                next_run=self._next,
                precheck=params.get("precheck"),
            )
        except MemberError as error:
            raise _rpc_error(error) from None
        self._changed("routines.changed", routine.member_id)
        if was_webhook and routine.when != {"webhook": True}:
            self.webhooks.vault.delete(self.webhooks.key(routine.id))
        await self.webhooks.sync()
        return {"routine": routine_view(routine)}

    async def _routine_delete(self, params: dict) -> dict:
        routine = self.store.routine(self._routine_id(params))
        assert routine is not None
        deleted = self.store.delete_routine(routine.id)
        if deleted:
            if routine.when == {"webhook": True}:
                self.webhooks.vault.delete(self.webhooks.key(routine.id))
            self.webhooks.last_fire.pop(routine.id, None)
            await self.webhooks.sync()
            self._changed("routines.changed", routine.member_id)
        return {"deleted": deleted}

    async def _routine_template(self, params: dict) -> dict:
        member_id = self._routine_member(params)
        member = self.store.member(member_id) if member_id else None
        group = None if member is None or member.group_id is None else self.store.group(member.group_id)
        return {"offer": routine_template(group.sources if group else (), self._ui_language(params))}

    # --- the scheduler -------------------------------------------------------------------------------

    def use_event_tools(self, gate) -> None:
        from .events import EventPoller
        self._events = EventPoller(self, gate)

    async def poll_events(self) -> None:
        self.pause_absent_routines()
        if self._events is not None:
            try:
                await self._events.poll()
            except Exception as exc:
                logger.warning("The event routines could not be checked: %s", type(exc).__name__)

    def start_ingress(self) -> None:
        """Listen for signed webhook deliveries without starting scheduled or model work."""
        if self._ingress_start is None:
            self._ingress_start = asyncio.get_running_loop().create_task(self._start_ingress())

    async def _start_ingress(self) -> None:
        try:
            await self.webhooks.sync()
        except Exception as exc:
            logger.warning("The webhook receiver could not be started: %s", type(exc).__name__)

    def start(self) -> None:
        """Tick from now on, every TICK_S, the first time at once (a routine that was missed while
        the core was not running). Needs the running loop; does nothing without one, or twice."""
        if self._ticking is not None and not self._ticking.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        if self._homes_later and self._homes_task is None:
            self._homes_task = loop.create_task(self._sync_homes_later())
        for row in self._conn.execute(
            "SELECT DISTINCT r.turn_id FROM routine_runs r JOIN agent_turns t ON t.id=r.turn_id "
            "WHERE r.finished IS NULL AND t.status NOT IN ('queued','running','confirm')"
        ).fetchall():
            self._finish_run(row["turn_id"])
        self._ticking = loop.create_task(self._tick_forever())

    async def _tick_forever(self) -> None:
        while True:
            try:
                self.tick()
                await self.webhooks.sync()
                if self._event_poll_task is None or self._event_poll_task.done():
                    self._event_poll_task = asyncio.create_task(self.poll_events())
            except Exception as exc:  # one bad tick must not stop the routines for good
                logger.warning("The routines could not be run: %s", type(exc).__name__)
            await asyncio.sleep(self._tick_s)

    def tick(self, now_ms: int | None = None) -> list[int]:
        """Recover claims before taking new slots. Each routine catches up at most once per tick."""
        now = self._now_ms() if now_ms is None else now_ms
        self.pause_absent_routines()
        ran: list[int] = []
        handled = set()
        for routine in self.store.routines():
            if (routine.enabled and routine.schedule is not None and routine.next_run_ms is None
                    and not self._run_limit_reached(routine)
                    and (due := next_run(routine.schedule, now, tz=self._tz)) is not None):
                self.store.advance(routine.id, next_run_ms=due, ran_at_ms=None)
        for claim in self.store.pending_slots(now):
            routine = self.store.routine(claim["routine_id"])
            if routine is None:
                continue
            if routine.id in self._prechecks.values():
                handled.add(routine.id)
            elif self._handle_slot(routine, claim["id"], claim["scheduled"], now):
                handled.add(routine.id)
                ran.append(routine.id)
        for routine in self.store.due(now):
            if routine.id in handled:
                continue
            assert routine.next_run_ms is not None and routine.schedule is not None
            slot = first_eligible_slot(routine.schedule, routine.next_run_ms, now - CATCH_UP_MS, tz=self._tz)
            following = next_run(routine.schedule, now, tz=self._tz)
            reason = None
            if self._run_limit_reached(routine):
                following = None
                reason = "run_limit"
            elif slot is None or slot > now:
                reason = "outside_window"
            elif self.routine_busy(routine.id):
                reason = "busy"
            elif not self.admit_routine(routine):
                following = now + 60_000
                reason = "refused"
            scheduled = slot if slot is not None and slot <= now else routine.next_run_ms
            claim_id = self.store.claim_slot(
                routine, scheduled, following, skipped_at=now if reason else None, reason=reason,
            )
            if claim_id is None:
                continue
            self._changed("routines.changed", routine.member_id)
            if reason is None and self._handle_slot(routine, claim_id, scheduled, now):
                ran.append(routine.id)
        return ran

    def _skip_slot(self, routine: Routine, claim_id: int, reason: str) -> None:
        if self.store.skip_slot(claim_id, self._now_ms(), reason):
            self._changed("routines.changed", routine.member_id)

    def _run_limit_reached(self, routine: Routine) -> bool:
        limit = routine.schedule.max_runs
        return limit is not None and self.store.run_count(routine.id) >= limit

    def _handle_slot(self, routine: Routine, claim_id: int, scheduled: int, now: int) -> bool:
        if scheduled < now - CATCH_UP_MS:
            self._skip_slot(routine, claim_id, "outside_window")
        elif not routine.enabled:
            self._skip_slot(routine, claim_id, "paused")
        elif routine.schedule is None:
            self._skip_slot(routine, claim_id, "routine_changed")
        elif self.routine_busy(routine.id):
            self._skip_slot(routine, claim_id, "busy")
        elif self._run_limit_reached(routine):
            self._skip_slot(routine, claim_id, "run_limit")
        else:
            routine = replace(routine, next_run_ms=scheduled)
            if routine.precheck is not None and self._events is not None:
                self._start_checked(routine, claim_id)
            else:
                self._run(routine, claim_id=claim_id)
            return True
        return False

    def _start_checked(self, routine: Routine, claim_id: int) -> None:
        """A due routine that has a precheck: its tool is read first, off the loop, and the run is made only if what it returned
        is not what it returned the time before (`_checked_run`)."""
        try:
            task = asyncio.get_running_loop().create_task(self._checked_run(routine, claim_id))
        except RuntimeError:  # no loop to wait on: the run is made, as it is when the precheck cannot be read
            self._run(routine, claim_id=claim_id)
            return
        self._prechecks[task] = routine.id
        task.add_done_callback(self._precheck_done)

    def _precheck_done(self, task: asyncio.Task) -> None:
        self._prechecks.pop(task, None)
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.warning("A routine precheck could not finish: %s", type(error).__name__)

    async def _checked_run(self, routine: Routine, claim_id: int) -> None:
        digest = None
        try:
            result = await self._events.read_precheck(routine)
            if result is not None and result.kind == "descriptor_changed":
                self._events.report_held(routine)
            if result is not None and result.ok and not result.truncated:
                self._events.forget_held(routine)
                data = result.mcp_result.get("structuredContent") if result.mcp_result else None
                digest = hashlib.sha256(json.dumps(data if data is not None else result.text, sort_keys=True, ensure_ascii=False,
                                                   default=str).encode("utf-8")).hexdigest()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # a precheck that cannot be read never holds the work back
            logger.info("A routine precheck could not be read: %d (%s)", routine.id, type(exc).__name__)
        current = self.store.routine(routine.id)
        if current is None:
            return
        if not current.enabled or current.schedule is None or current.precheck != routine.precheck:
            self._skip_slot(routine, claim_id, "routine_changed")
            return
        if self.routine_busy(routine.id):
            self._skip_slot(routine, claim_id, "busy")
            return
        if self._run_limit_reached(current):
            self._skip_slot(routine, claim_id, "run_limit")
            return
        if digest is not None and digest == current.precheck_hash:
            self._skip_slot(routine, claim_id, "precheck_unchanged")
            return
        self._run(replace(current, next_run_ms=routine.next_run_ms), claim_id=claim_id, digest=digest)

    def _guard_reason(self, kind: str) -> str:
        messages = with_ui_words({
            "zh-TW": {"absence": "已暫停：擁有者超過 30 天未使用。請確認後重新開啟。", "member": "最近一小時已執行 200 次，稍後自動重試。", "total": "團隊最近一小時已執行 300 次，稍後自動重試。"},
            "ja": {"absence": "30 日間利用がないため停止しました。確認して再開してください。", "member": "このメンバーは過去 1 時間に 200 回実行しました。後で再試行します。", "total": "チームは過去 1 時間に 300 回実行しました。後で再試行します。"},
            "en": {"absence": "Paused after 30 days without owner activity. Review and enable to resume.", "member": "This member reached 200 runs in the last hour. Retrying later.", "total": "The team reached 300 runs in the last hour. Retrying later."},
        })
        return messages.get(self._language(), messages["en"])[kind]

    def pause_absent_routines(self) -> None:
        if self._now_ms() - self._settings.get("routine_owner_seen_ms") < OWNER_ABSENCE_MS:
            return
        members = {routine.member_id for routine in self.store.routines() if routine.enabled}
        with self._conn:
            self._conn.execute("UPDATE routines SET enabled=0,next_run_ms=NULL,last_error=? WHERE enabled=1", (self._guard_reason("absence"),))
        for member in members:
            self._changed("routines.changed", member)

    def admit_routine(self, routine: Routine, *, allow_paused: bool = False) -> bool:
        self.pause_absent_routines()
        current = self.store.routine(routine.id)
        if current is None or (not current.enabled and not allow_paused):
            return False
        counts = self._conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(r.member_id=?),0) FROM routine_runs rr JOIN routines r ON r.id=rr.routine_id WHERE rr.started>?",
            (routine.member_id, self._now_ms() - 3_600_000),
        ).fetchone()
        window = self._run_window()
        total = max(counts[0], len(window))
        member = max(counts[1], sum(entry[0] == routine.member_id for entry in window))
        kind = "total" if total >= ROUTINE_HOURLY_TOTAL else "member" if member >= ROUTINE_HOURLY_MEMBER else None
        if kind:
            with self._conn:
                self._conn.execute("UPDATE routines SET last_error=? WHERE id=?", (self._guard_reason(kind), routine.id))
            self._changed("routines.changed", routine.member_id)
            return False
        return True

    def _run_window(self) -> list[list[int]]:
        """Keep admission receipts across restarts and routine deletion; at most 300 per hour."""
        since = self._now_ms() - 3_600_000
        return [entry for entry in self._settings.get("routine_run_window")
                if isinstance(entry, list) and len(entry) == 2
                and all(type(value) is int for value in entry) and entry[1] > since]

    def routine_busy(self, routine_id: int) -> bool:
        return self._conn.execute("SELECT 1 FROM worker_tasks WHERE routine_id=? AND state IN ('queued','running','waiting') LIMIT 1", (routine_id,)).fetchone() is not None

    def _run(self, routine: Routine, *, text: str | None = None, session: str | None = None, test_run: bool = False,
             claim_id: int | None = None, digest: str | None = None) -> int | None:
        """A routine's run: a turn of its thread, and a background task of its member that
        completes it."""
        if not self.admit_routine(routine, allow_paused=test_run):
            if claim_id is not None:
                self._skip_slot(routine, claim_id, "refused")
            return None
        speaker = self.store.speaker(routine.member_id)
        if speaker is None:
            if claim_id is not None:
                self._skip_slot(routine, claim_id, "member_unavailable")
            return
        language = normalize_language(self._language())
        session_id = session or f"routine:{routine.id}"
        from ..agent.conversations import Conversations
        conversation = Conversations(self._conn, self._now_ms).main(routine.member_id)

        def add_turn(*, status="running", report="", in_transaction=False):
            return self._history.add(
                session_id=session_id, question=routine.title, route="routine", prefix="", text=report,
                status=status, source="routine", member_id=routine.member_id, conversation_id=conversation,
                in_transaction=in_transaction,
            )

        turn_id = None

        def prepare_turn(*, status="running", report="") -> int:
            nonlocal turn_id
            started = self._now_ms()
            self._settings.set("routine_run_window", [*self._run_window(), [routine.member_id, started]], in_transaction=True)
            turn_id = add_turn(status=status, report=report, in_transaction=True)
            trigger = {key: value for key, value in routine_view(routine).items()
                       if key in ("id", "member_id", "title", "schedule", "when", "app_name")}
            trigger["manual"] = test_run
            run = self._conn.execute(
                "INSERT INTO routine_runs (routine_id, scheduled, started, status, turn_id, trigger_json)"
                " VALUES (?, ?, ?, 'running', ?, ?)", (routine.id, routine.next_run_ms, started, turn_id, json.dumps(trigger)),
            )
            if claim_id is not None:
                settled = self._conn.execute(
                    "UPDATE routine_slots SET run_id=? WHERE id=? AND run_id IS NULL AND skipped_at IS NULL",
                    (run.lastrowid, claim_id),
                )
                if not settled.rowcount:
                    raise RuntimeError("The routine slot has already been settled")
                self._conn.execute(
                    "UPDATE routines SET last_run_ms=?,precheck_hash=COALESCE(?,precheck_hash),"
                    " next_run_ms=CASE WHEN ? THEN NULL ELSE next_run_ms END WHERE id=?",
                    (started, digest, self._run_limit_reached(routine), routine.id),
                )
            self._conn.execute("UPDATE routines SET last_error='' WHERE id=?", (routine.id,))
            return turn_id

        model = speaker.model or self._settings.get("agent_model")
        model = model.strip() if isinstance(model, str) and model.strip() else ""
        task_id = None
        try:
            task_id = self._background.submit(
                session_id=session_id,
                text=routine.prompt if text is None else text,
                language=language,
                model=model,
                member_id=routine.member_id,
                routine_id=routine.id,
                prepare_routine_turn=prepare_turn,
            )
        except Refused as refused:
            report = phrase(language, refused.kind)
            if claim_id is None:
                with self._conn:
                    prepare_turn(status="error", report=report)
            else:
                self._skip_slot(routine, claim_id, refused.kind)
                turn_id = add_turn(status="error", report=report)
            logger.info("A routine could not run: %s", refused.kind)
        else:
            logger.info("A routine runs: %d (task %d)", routine.id, task_id)
        assert turn_id is not None
        self.turn_arrived(turn_id)
        if self._notify is not None:
            self._notify("agent.turn", {"turn_id": turn_id, "member_id": routine.member_id})
        return task_id

    async def aclose(self) -> None:
        self._homes_stopping = True
        homes, self._homes_task = self._homes_task, None
        if homes is not None:
            await asyncio.gather(homes, return_exceptions=True)
        ingress, self._ingress_start = self._ingress_start, None
        if ingress is not None:
            ingress.cancel()
            await asyncio.gather(ingress, return_exceptions=True)
        ticking, self._ticking = self._ticking, None
        if ticking is not None and not ticking.done():
            ticking.cancel()
            await asyncio.gather(ticking, return_exceptions=True)
        polling, self._event_poll_task = self._event_poll_task, None
        if polling is not None:
            polling.cancel()
            await asyncio.gather(polling, return_exceptions=True)
        prechecks = tuple(self._prechecks)
        for task in prechecks:
            task.cancel()
        if prechecks:
            await asyncio.gather(*prechecks, return_exceptions=True)
        await self.webhooks.close()
