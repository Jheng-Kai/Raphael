from raphael_core.ui_words import ui_word, with_ui_words
from dataclasses import dataclass
from typing import Any

from .policy import Tier
from ..management import DEFINITIONS as MANAGEMENT_DEFINITIONS, MANAGEMENT_TOOLS, REGISTRY, TIERS as MANAGEMENT_TIERS


def own_memory(name: str, arguments: dict[str, Any], member_id: int) -> dict[str, Any]:
    if name not in REGISTRY or not REGISTRY[name].rpc.startswith("memory.") or arguments.get("space") == "shared":
        return arguments
    return {"member_id": member_id, **arguments}


@dataclass(frozen=True)
class MemberDraft:
    id: str
    name: str
    role: str = ""
    blurb: str = ""
    personality: str = ""
    instructions: str = ""
    group: str = ""
    avatar_preset: str = ""
    member_id: int | None = None

    def to_json(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "id": self.id,
            "name": self.name,
            "role": self.role,
            "blurb": self.blurb,
            "personality": self.personality,
            "instructions": self.instructions,
            "group": self.group,
            "avatar_preset": self.avatar_preset,
        }
        if self.member_id is not None:
            data["member_id"] = self.member_id
        return data


@dataclass(frozen=True)
class GroupDraft:
    id: str
    name: str
    group_id: int | None = None

    def to_json(self) -> dict[str, Any]:
        data: dict[str, Any] = {"id": self.id, "name": self.name}
        if self.group_id is not None:
            data["group_id"] = self.group_id
        return data


def definition(description, properties=None, required=()):
    return {"description": description, "parameters": {"type": "object", "properties": properties or {},
            "required": list(required), "additionalProperties": False}}


TEAM_READS = frozenset({"team_overview", "team_work"})
DEFINITIONS = {
    "team_overview": definition("Read a compact complete roster: IDs, names, roles, models and counts. Supply member_id for that member's full brain, grants, tools, skills, commands and routines. Rooms are limited to the caller's own membership.",
                                {"member_id": {"type": "integer", "minimum": 0}}),
    "team_work": definition("Read the team's recorded work for a report or status overview (報告, 統整, 總覽, 進度, 狀況, report, overview, status, progress): each member's role, recent finished and failed work, unfinished work, what waits for the owner, routines, outputs and hand-offs between members. "
                            "Read-only; every item is a stored record with its local time and nothing is estimated: write only these facts and say what is unknown. Only in your own conversation and your own routines' runs. member_id narrows it to one member; days (1-30, default 14) is the window.",
                            {"member_id": {"type": "integer", "minimum": 0},
                             "days": {"type": "integer", "minimum": 1, "maximum": 30}}),
    **MANAGEMENT_DEFINITIONS,
}
TIERS = {"team_overview": Tier.T0, "team_work": Tier.T0, **MANAGEMENT_TIERS}
BATCH_TOOLS = {"member_create", "create_member", "member_update", "group_create", "group_rename"}
CONFIRM_TOOLS = (set(DEFINITIONS) - TEAM_READS) | {"create_member", "routine_create", "routine_update", "routine_delete"}
ROUTINE_WRITES = frozenset({"routine_create", "routine_update", "routine_delete"})
STAGED_TOOLS = MANAGEMENT_TOOLS | ROUTINE_WRITES | {"remove_key"}
ADMIN_CARD_TOOLS = frozenset(CONFIRM_TOOLS | STAGED_TOOLS | {"team_admin_batch", "management_batch"})

DELEGATED_MANAGEMENT_GUIDANCE = (
    "Member management cannot be delegated through ask_member or handoff. Every member has management tools "
    "in its own conversation with the owner. Make the requested member changes yourself there; in a room, ask the owner "
    "to open your conversation (your name in the sidebar). Do not try file, database or shell workarounds."
)

LEADERSHIP = (
    "\nDo the work yourself. Use delegate_task, unasked, only for large separate parts that can run at once, a bulky "
    "search or when the owner asks. Meanwhile go on with your own part."
    "\nDiscover tools to create and change members, "
    "groups, routines, skills, commands, ideas and tasks. Change a model or effort only when the owner explicitly asks, never to recover from a failure. Tell the owner what failed. "
    "For pending approval, collect every requested change before your final reply. Pending creates lack IDs. "
    "Use returned IDs to hand off work in this turn. Report results briefly with new names and roles."
)


def proposal_operations(calls: list[dict]) -> list[dict]:
    operations: list[dict] = []
    targets: dict[tuple[str, int], dict] = {}
    for call in calls:
        operation = {"name": call["name"], "arguments": dict(call["arguments"])}
        name, args = operation["name"], operation["arguments"]
        if name in ("member_update", "group_rename") and type(args.get("id")) is int:
            key = (name, args["id"])
            if key in targets:
                targets[key]["arguments"].update(args)
                continue
            targets[key] = operation
        operations.append(operation)
    return operations


_ACTION_NAMES = ("member_create", "member_update", "member_delete", "group_create", "group_rename", "member_skill_import", "member_command_save", "routine_create", "routine_update", "routine_delete")
_ACTION_TITLES = {
    "en": ("Create member", "Update member", "Permanently delete member and all its data", "Create group", "Rename group", "Import member skills", "Save member command", "Create routine", "Update routine", "Delete routine"),
    "zh-TW": ("建立角色", "更新設定", "永久刪除這個角色和它的所有資料", "建立群組", "重新命名群組", "匯入技能", "儲存指令", "建立例行任務", "更新例行任務", "刪除例行任務"),
    "ja": ("メンバーを作成", "メンバーを更新", "メンバーと全データを完全に削除", "グループを作成", "グループ名を変更", "スキルをインポート", "コマンドを保存", "定期タスクを作成", "定期タスクを更新", "定期タスクを削除"),
}


def title_of(name: str, language: str) -> str:
    from ..ui_languages import fixed_language
    language = fixed_language(language)
    name = "member_create" if name == "create_member" else name
    return with_ui_words(_ACTION_TITLES)[language][_ACTION_NAMES.index(name)] if name in _ACTION_NAMES else name


def field_labels(language: str) -> dict[str, str]:
    from ..ui_languages import fixed_language
    language = fixed_language(language)
    fields = ("name", "role", "blurb", "personality", "instructions", "group", "avatar_preset", "source", "description", "template", "title", "prompt", "schedule", "enabled")
    labels = with_ui_words({
        "en": ("Name", "Role", "About", "Personality", "Instructions", "Group", "Avatar preset", "Skill source", "Description", "Template", "Title", "Prompt", "Schedule", "Enabled"),
        "zh-TW": ("名稱", "職責", "簡介", "個性", "工作指示", "群組", "預設頭像", "技能來源", "說明", "指令範本", "任務名稱", "任務內容", "排程", "啟用"),
        "ja": ("名前", "役割", "紹介", "性格", "指示", "グループ", "アバター", "スキルの取得元", "説明", "テンプレート", "タスク名", "内容", "スケジュール", "有効"),
    })
    return dict(zip(fields, labels[language]))


def confirmation(name: str, arguments: dict, language: str, target: str = "", *, question: bool = True) -> str:
    from ..ui_languages import fixed_language
    language = fixed_language(language)
    title = title_of(name, language)
    separator = ": " if language == "en" else "："
    lines = [title + (separator + target if target else "")]
    for field, label in field_labels(language).items():
        if field in arguments:
            value = arguments[field]
            if field == "schedule" and isinstance(value, dict):
                value = "; ".join(f"{key}{separator}{item}" for key, item in value.items())
            lines.append(f"{label}{separator}{value}")
    return "\n".join(lines) + (with_ui_words({"en": "\nAllow this change?", "zh-TW": "\n允許這項變更嗎？", "ja": "\nこの変更を許可しますか？"})[language] if question else "")


def admin_parts(team, name, arguments, language):
    from .speaker import RAPHAEL_NAMES
    from ..management import resolve
    from ..management_words import effect

    if name == "remove_key":
        return effect(name, language), arguments["key"], []
    action, values = resolve(name, arguments)
    if action is None or name in team.TRADITIONAL:
        identifier = arguments.get("member_id", arguments.get("id"))
        target = team.name_of(identifier) if type(identifier) is int and name != "group_rename" else ""
        if name == "group_rename" and type(identifier) is int:
            group = team.store.group(identifier)
            target = group.name if group else ""
        if name.startswith("routine_"):
            routine = team.store.routine(arguments["id"]) if type(arguments.get("id")) is int else None
            target = routine.title if routine else str(arguments.get("title", "")) if isinstance(arguments.get("title", ""), str) else ""
        if name == "member_skill_import" and isinstance(arguments.get("source"), str):
            target = " ".join(filter(None, [target, arguments["source"]]))
        if name in ("member_create", "create_member"):
            target = arguments.get("name", "")
        elif name == "member_update" and identifier == 0:
            target = RAPHAEL_NAMES[language]
        changes = {key: arguments[key] for key in ("model", "effort") if key in arguments}
        notes = team.readable_values(changes, language, member_id=identifier) if name in ("member_create", "create_member", "member_update") else []
        return title_of(name, language), target or "", notes
    detail, notes = team.management_target(name, arguments, language)
    return effect(team.management_effect(action, values), language), detail, notes
