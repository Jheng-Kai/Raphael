import asyncio
import re

from .brain.clis import CLI
from .brain.model_ref import CODEX_ONLY_EFFORTS, EFFORTS, short_name
from .protocol import invalid_params, RpcError

MARKS = {"claude": "anthropic", "codex": "openai", "gemini": "google", "copilot": "githubcopilot"}
REASONS = {
    "no_structured_output": "picker.reasonJson",
    "reasoning_required": "picker.reasonReasoning",
    "no_reasoning_setting": "picker.reasonReasoningSetting",
    "no_max_tokens": "picker.reasonMaxTokens",
    "no_image_input": "picker.reasonImages",
}
LOCAL = {"ollama", "lmstudio", "lm_studio"}


def display_name(name, ref):
    if not re.fullmatch(r"[\w.]+(?:-[\w.]+)+", name) or (
            name.lower() != short_name(ref).lower() and not re.match(r"gpt-\d", name, re.I)):
        return name
    parts = re.split("[-_]", name)
    words = []
    previous = ""
    while parts:
        part = parts.pop(0)
        before, previous = previous, part
        if re.fullmatch(r"\d{8}", part):
            continue
        if (re.fullmatch(r"\d{1,2}", part) and parts and re.fullmatch(r"\d{1,2}", parts[0])
                and not before.isdigit()):
            previous = parts.pop(0)
            part += "." + previous
        words.append(part.upper() if part.lower() in ("gpt", "llm", "ai", "pdf", "tts", "stt") else part[:1].upper() + part[1:])
    if len(words) > 1 and words[0] == "GPT" and words[1][0].isdigit():
        words[:2] = ["-".join(words[:2])]
    return " ".join(words)


def option(row, ref, ready, cli=False):
    fit = row.get("roles", {}).get("answer", {})
    levels = row.get("reasoning_efforts") or []
    variants = row.get("effort_models") or {}
    choices = [{"id": level, "ref": variants.get(level) or f"{ref}?effort={level}"}
               for level in EFFORTS + CODEX_ONLY_EFFORTS
               if level in levels or level == "persistent" and row.get("persistent")]
    result = dict(id=ref, name=display_name(row["name"], ref), available=ready and (cli or fit.get("usable") is True),
                  default_effort=row.get("default_effort") or "", efforts=choices)
    if not result["available"]:
        result["reason_key"] = REASONS.get(fit.get("reason"), "picker.reasonOther" if fit.get("reason") else "missing.modelFormat")
    if cli and row.get("fast"):
        result["fast"] = True
    return result


def selection(member_id, current, sources, aliases):
    model, _, effort = current.partition("?effort=")
    model = aliases.get(model, model)
    for source in sources:
        for item in source["models"]:
            for level in item["efforts"]:
                if current == level["ref"]:
                    model, effort = item["id"], level["id"]
            if model == item["id"] and not any(level["id"] == effort for level in item["efforts"]):
                effort = item["default_effort"]
    return dict(member_id=member_id, current=current, model=model, effort=effort)


def choices(current, favorites, catalog, providers, clis, plan):
    sources = {}
    aliases = {}
    rank = {}
    order = {ref: i for i, ref in enumerate(favorites)}
    chosen = current.split("?")[0]

    def add(entry, row, ref, *, cli=False):
        item = option(row, ref, entry["available"], cli)
        key = entry["id"]
        names = [ref, *(f"{key}:{name}" for name in row.get("aliases") or [])]
        if cli and row.get("is_default"):
            names.append(key)
        for name in names[1:]:
            aliases[name] = ref
        active = chosen in names or any(current == effort["ref"] for effort in item["efforts"])
        liked = min((order[name] for name in names if name in order and item["available"]), default=len(order))
        date = 0 if entry["group"] == "subscriptions" else row.get("created_at_ms") or 0
        rank[ref] = liked, not active, not item["available"], -date
        entry["models"].append(item)

    def source(key, name, kind, group, ready):
        entry = dict(id=key, name=name, kind=kind, group=group, available=bool(ready), models=[])
        if not ready:
            entry.update(reason_key="chooser.off", params={"p0": name})
        sources[key] = entry
        return entry

    source("chatgpt", "ChatGPT", "openai", "subscriptions", plan.get("signed_in") is True)
    by_id = {cli["id"]: cli for cli in clis}
    for key in CLI:
        if not (cli := by_id.get(key)):
            continue
        prefix = "cli:" + key
        ready = cli.get("installed") and cli.get("available") and not cli.get("disconnected")
        entry = source(prefix, CLI[key].short if key == "codex" else CLI[key].name, MARKS.get(key, key),
                       "api" if cli.get("pay_per_use") else "subscriptions", ready)
        if ready:
            for row in cli.get("models", []):
                ref = row["id"]
                if ref != prefix:
                    add(entry, row, ref if ref.startswith(prefix + ":") else prefix + ":" + ref, cli=True)
    for key, cli in by_id.items():
        entry = sources.get("cli:" + key)
        if entry and any(item.get("fast") for item in entry["models"]):
            entry["fast_cost"] = "billed" if key == "claude" else "plan"
            if cli.get("fast_off"):
                entry["fast_off"] = cli["fast_off"]
    for provider in providers:
        if not provider.get("enabled") or provider["id"] == "chatgpt":
            continue
        local = provider["kind"] in LOCAL
        source(provider["id"], provider["name"], provider["kind"], "local" if local else "api",
               local or provider.get("has_key") or provider.get("status") == "ok")
    for row in catalog.get("llm", []):
        ref = row["id"]
        key = row.get("provider_id") or (ref[1:].split(":")[0] if ref.startswith("@") else "openrouter")
        if key not in sources or ref.startswith("cli:"):
            continue
        if not ref.startswith("@") and key != "openrouter":
            ref = f"@{key}:{ref}"
        add(sources[key], row, ref)
    for entry in sources.values():
        entry["models"].sort(key=lambda item: rank[item["id"]])
    chosen = aliases.get(chosen, chosen)
    current_source = (":".join(chosen.split(":")[:2]) if chosen.startswith("cli:") else
                      chosen[1:].split(":")[0] if chosen.startswith("@") else "openrouter")
    visible = [s for group in ("subscriptions", "api", "local") for s in sources.values()
               if s["group"] == group and (s["available"] and (s["models"] or s["id"].startswith("cli:"))
                                            or current and s["id"] == current_source)]
    return visible, aliases


def switch_fast(app, member, fast):
    settings = app.agent._settings
    others = [item for item in settings.get("fast_members") if item != member]
    settings.set("fast_members", [*others, member] if fast else others)
    app.notify("settings.changed", {})
    return dict(member_id=member, fast=fast)


async def models(app, method, params):
    member = params["member_id"]
    speaker = app.members.speaker(member)
    if speaker is None:
        raise invalid_params("no such member")
    if method == "members.set_fast" and not params["fast"]:
        return switch_fast(app, member, False)
    settings = app.agent._settings
    current = (speaker.model if member else "") or settings.get("agent_model")

    async def read(name):
        try:
            return await app.call(name, {})
        except RpcError:
            return {}

    catalog, providers, clis, plan = await asyncio.gather(
        *(read(name) for name in ("models.catalog", "providers.list", "brains.cli", "chatgpt.status")))
    sources, aliases = choices(current, settings.get("model_favorites").get("answer", []), catalog,
                               providers.get("providers", []), clis.get("clis", []), plan)
    if method == "members.models":
        return dict(selection(member, current, sources, aliases), sources=sources,
                    fast=member in settings.get("fast_members"))
    if method == "members.set_fast":
        model = selection(member, current, sources, aliases)["model"]
        if not any(item.get("fast") and item["id"] == model for s in sources for item in s["models"]):
            raise invalid_params("model cannot run fast")
        return switch_fast(app, member, True)
    wanted = params["model"]
    if not any(item["available"] and (wanted == item["id"] or any(e["ref"] == wanted for e in item["efforts"]))
               for s in sources for item in s["models"]):
        raise invalid_params("model unavailable")
    if member:
        result = await app.call("members.update", {"id": member, "model": wanted})
        saved = result["member"]["model"]
    else:
        result = await app.call("settings.set", {"key": "agent_model", "value": wanted})
        saved = result["settings"]["agent_model"]
    return selection(member, saved, sources, aliases)
