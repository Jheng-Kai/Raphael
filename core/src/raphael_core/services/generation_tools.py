# Adapted from NousResearch/hermes-agent (MIT).

from raphael_core.ui_words import ui_word, with_ui_words
import json

from jsonschema import Draft202012Validator

from ..agent.plugins import PluginResult, PluginTool, tool_key
from ..agent.policy import Tier
from ..agent.ledger import Ledger
from ..brain.spend import SpendTracker
from ..integrations.audit import AuditLog
from ..brain.model_ref import split_api_ref
from ..brain.settings import SettingsStore
from ..protocol import RpcError
from .common import ServiceError
from .attachment_store import active_turn
from .generated_media import Draft

SPEECH_KEY = tool_key("media", "text_to_speech")
SPEECH_TOOL = PluginTool(
    SPEECH_KEY, "media", "text_to_speech",
    "Turn text into an attachment in this conversation using the owner's speech provider. Use attachment_to_computer to take a copy.",
    {"type": "object", "properties": {"text": {"type": "string", "minLength": 1}},
     "required": ["text"], "additionalProperties": False},
    Tier.T1, pinned=True,
)


class GenerationTools:
    def __init__(self, delegate, service, conn=None, *, speech=None):
        self.delegate, self.service = delegate, service
        self.conn = conn
        self.audit = AuditLog(conn) if conn is not None else None
        self.speech = speech

    def __getattr__(self, name):
        return getattr(self.delegate, name)

    def selected_model(self, kind):
        if self.conn is None:
            return ""
        return SettingsStore(self.conn).get(kind + "_model")

    def choices_for(self, kind, selected):
        selected, _ = split_api_ref(selected)
        choices = self.service.media_choices(kind, selected) if hasattr(self.service, "media_choices") else self.service.providers.media_choices(kind)
        return [row for row in choices if row["reference"] == selected]

    def offered_for(self, member):
        tools = []
        for kind in ("image", "video"):
            choices = self.choices_for(kind, self.selected_model(kind))
            models = [row["reference"] for row in choices]
            properties = {"prompt": {"type": "string", "minLength": 1, "maxLength": 12000}}
            properties["replaces"] = {"type": "array", "items": {"type": "string"}, "uniqueItems": True,
                                      "description": "IDs of earlier images or videos from this turn to replace on success."}
            if models:
                properties["model"] = {"type": "string", "enum": models}
            if kind == "image" and any(row.get("image_input") for row in choices):
                properties["images"] = {"type": "array", "maxItems": 4, "items": {"type": "string"}, "description": "Stored attachment IDs to edit; never URLs or host paths."}
            schema = {"type": "object", "properties": properties, "required": ["prompt"], "additionalProperties": False}
            description = ("Generate or edit an image for this conversation. " if kind == "image" else
                           "Generate a video in an existing background task; delegate this long job first. Stop cancels polling. ")
            description += "Uses only the owner's explicit media model setting, independent of the conversational brain. The selected source bills API or subscription usage. If unset or unavailable, call once to show the existing media model row; never choose or substitute a model."
            tools.append(PluginTool(tool_key("media", kind + "_generate"), "media", kind + "_generate", description, schema, Tier.T1, pinned=True))
        if self.speech is not None and self.speech.enabled():
            tools.append(SPEECH_TOOL)
        return [*self.delegate.offered_for(member), *tools]

    def offered(self):
        return self.offered_for(0)

    def tier_of(self, key):
        return Tier.T1 if key in (tool_key("media", "image_generate"), tool_key("media", "video_generate"), SPEECH_KEY) else self.delegate.tier_of(key)

    def tier_for_call(self, key, arguments):
        return self.tier_of(key) if key.startswith("mcp:media/") else self.delegate.tier_for_call(key, arguments)

    def kind_of(self, server, name, **live):
        return "write" if server == "media" else self.delegate.kind_of(server, name, **live)

    def kind_for_call(self, server, name, arguments, **live):
        return self.kind_of(server, name) if server == "media" else self.delegate.kind_for_call(server, name, arguments, **live)

    def record_unrun(self, key, *, outcome, task_id=None):
        if key.startswith("mcp:media/"):
            if self.audit:
                self.audit.add(server="media", tool=key.split("/")[-1], tier="T1", approver="none", outcome=outcome, task_id=task_id)
        else:
            self.delegate.record_unrun(key, outcome=outcome, task_id=task_id)

    async def call(self, key, arguments, *, approver, task_id=None, pool=None):
        if not key.startswith("mcp:media/"):
            return await self.delegate.call(key, arguments, approver=approver, task_id=task_id, pool=pool)
        if task_id:
            row = self.conn.execute("SELECT member_id, turn_id FROM worker_tasks WHERE id=?", (task_id,)).fetchone() if self.conn is not None else None
            if row is None:
                return PluginResult(False, "blocked")
        tool = next((t for t in self.offered_for(0) if t.key == key), None)
        if tool is None or not Draft202012Validator(tool.schema).is_valid(arguments):
            return PluginResult(False, "bad_arguments")
        if approver == "none":
            return PluginResult(False, "blocked")
        if key == SPEECH_KEY:
            answer = await self.speech.say(arguments)
            error = answer.get("error")
            if error:
                result = PluginResult(False, error, f"Speech generation failed ({error}).")
            else:
                try:
                    from .attachment_store import active_scope, attachment_access
                    if active_scope() is None:
                        with attachment_access("owner"):
                            file, = self.speech.attachments.select([answer["id"]])
                    else:
                        file, = self.speech.attachments.select([answer["id"]])
                    result = PluginResult(True, text=json.dumps({"attachment": file, "tool": "attachment_to_computer"}))
                except (OSError, ValueError, RpcError):
                    result = PluginResult(False, "storage", "The speech attachment is unavailable.")
            if self.audit:
                self.audit.add(server="media", tool=tool.name, tier="T1", approver=approver,
                               outcome="ok" if result.ok else "error", task_id=task_id)
            return result
        kind = tool.name.removesuffix("_generate")
        turn = row["turn_id"] if task_id else active_turn()
        draft = Draft(turn, task_id, tuple(arguments.get("replaces", ())))
        if not draft.accepts(self.conn):
            return PluginResult(False, "bad_arguments", "Use only IDs of images or videos you made in this turn.")
        selected = self.selected_model(kind)
        if kind == "video" and not task_id and self.choices_for("video", selected):
            return PluginResult(False, "background_required", "Delegate this video request to the existing background task, then call video_generate there. Do not call a provider in this chat.")
        try:
            from ..computer.vm_tools import _NOTE
            progress, language = _NOTE.get()
            def update(state):
                if progress:
                    line = with_ui_words({"zh-TW": "正在製作影片", "ja": "動画を生成しています", "en": "Generating the video"}).get(language, "Generating the video")
                    value = state.get("progress")
                    progress(line + (f" · {int(value)}%" if isinstance(value, (int, float)) and 0 <= value <= 100 else ""))
            ledger = Ledger(SpendTracker(self.conn), purpose=kind) if self.conn is not None else None
            data = await self.service.make(kind, arguments, selected_model=selected, progress=update, ledger=ledger, draft=draft)
            data["note"] = f"The person gets this {kind} with your next answer, so name its ID in replaces if you redo it."
            result = PluginResult(True, text=json.dumps(data), billing={"model": data["model"], "cost_usd": data["cost_usd"]})
            if data.get("billing_source") == "subscription":
                result.billing["billing_source"] = "subscription"
        except ServiceError as error:
            label = "drawing" if kind == "image" else "video"
            place = "Settings > Models > Draw images" if kind == "image" else "Settings > Models > Make videos"
            result = PluginResult(False, error.kind, f"No available {label} model is chosen. Choose one in {place}. The selected source uses paid API billing or subscription usage; no model is chosen automatically." if error.kind == "not_configured" else f"Media generation{(' with ' + error.service) if error.service else ''} did not finish ({error.kind}); no file was delivered.",
                                  billing={"model": selected, "cost_usd": ledger.total if ledger.calls[-1]["outcome"] != "cost_unknown" else None} if ledger and ledger.calls else None)
            if ledger and ledger.calls and ledger.calls[-1].get("billing_source") == "subscription":
                result.billing.update(cost_usd=None, billing_source="subscription")
            if error.service == "codex" and error.kind == "auth_expired":
                from ..failures import Missing
                result.text = json.dumps({"missing": Missing("codex", "cli", "missing", "models").wire(),
                                          "target": {"pane": "models", "resource": "codex"}})
        if self.audit:
            outcome = "ok" if result.ok else result.kind if result.kind in ("timeout", "denied", "expired", "blocked") else "error"
            self.audit.add(server="media", tool=tool.name, tier="T1", approver=approver, outcome=outcome, task_id=task_id)
        return result
