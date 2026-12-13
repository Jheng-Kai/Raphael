import asyncio
import contextlib
import json
import re
import tempfile
import tomllib
from pathlib import Path

from .claude_registry import claude_registry
from .process import PRIVATE_PREFIX, Child

CLAUDE_EFFORTS = ("low", "medium", "high", "xhigh", "max")
CLAUDE_MODELS = (
    ("opus", "Claude Opus", "Complex reasoning and demanding work", CLAUDE_EFFORTS),
    ("fable", "Claude Fable", "The toughest, longest work", CLAUDE_EFFORTS),
    ("sonnet", "Claude Sonnet", "Balanced speed and reasoning", CLAUDE_EFFORTS),
    ("haiku", "Claude Haiku", "Fast everyday tasks", CLAUDE_EFFORTS),
)
EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")
FAST_TIER = "priority"
RUNNABLE = re.compile(r"[\w./-]{1,200}")
ID_VERSION = (re.compile(r"claude-(?P<family>[a-z]+)-(?P<major>\d{1,2})(?:-(?P<minor>\d{1,2}))?(?:-\d{8})?"),
              re.compile(r"claude-(?P<major>\d{1,2})(?:-(?P<minor>\d{1,2}))?-(?P<family>[a-z]+)(?:-\d{8})?"))


def read_settings(path, *, toml=False):
    try:
        text = path.read_text(encoding="utf-8-sig")
        value = tomllib.loads(text) if toml else json.loads(text)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def claude_models(folder):
    config = read_settings(folder / "settings.json")
    default = config.get("model") or "sonnet"
    models = [{"id": f"cli:claude:{alias}", "name": name, "description": description,
               "reasoning_efforts": list(efforts), "default_effort": "high" if efforts else None,
               "is_default": default == alias}
              for alias, name, description, efforts in CLAUDE_MODELS]
    if not any(model["is_default"] for model in models) and isinstance(default, str) and RUNNABLE.fullmatch(default):
        models.append({"id": f"cli:claude:{default}", "name": default.replace("-", " ").title(),
                       "description": "Configured CLI model", "is_default": True})
    return models


def claude_identity(identifier):
    for pattern in ID_VERSION:
        match = pattern.fullmatch(identifier)
        if match:
            return match["family"], ".".join(part for part in (match["major"], match["minor"]) if part)
    return None


def claude_name(display, description, identifier):
    display = display.removeprefix("Claude ").strip()
    if re.search(r"\d", display):
        return f"Claude {display}"
    head = (description or "").partition(" · ")[0].strip()
    if display and re.fullmatch(rf"{re.escape(display)} \d+(?:\.\d+)*", head, flags=re.I):
        return f"Claude {head}"
    named = claude_identity(identifier)
    if named and (not display or display.lower() == named[0]):
        return f"Claude {named[0].title()} {named[1]}"
    return f"Claude {display}" if display else f"Claude {identifier}"


def claude_description(display, description):
    parts = [part.strip() for part in (description or "").split(" · ")]
    if parts and display and re.fullmatch(rf"{re.escape(display)} \d+(?:\.\d+)*", parts[0], flags=re.I):
        parts = parts[1:]
    return " · ".join(part for part in parts if part and not part.startswith("$"))


def alias_ids(model):
    prefix = model["id"].rpartition(":")[0]
    return [f"{prefix}:{alias}" for alias in model.get("aliases", ())]


def find_model(models, reference):
    return next((m for m in models if m["id"] == reference), None) or next((m for m in models if reference in alias_ids(m)), None)


def claude_older(registry, listed, families):
    def version(entry):
        return tuple(int(part) for part in re.findall(r"\d+", entry["name"]))
    fresh = [entry for entry in registry if entry["family"] in families and entry["model"] not in listed and entry["id"] not in listed]
    older = []
    for family in families:
        for entry in sorted((entry for entry in fresh if entry["family"] == family), key=version, reverse=True):
            levels = [level for level in entry["efforts"] if level in EFFORTS]
            retires = entry.get("retires")
            older.append({"id": f"cli:claude:{entry['model']}", "name": f"Claude {entry['name']}",
                          "description": f"Retires {retires:%B} {retires.day}, {retires.year}" if retires else "",
                          "reasoning_efforts": levels, "default_effort": "high" if "high" in levels else None,
                          "aliases": [], "is_default": False})
    return older


def claude_rows(rows, config, registry=()):
    chosen = config.get("model")
    chosen = re.sub(r"\[\w+\]$", "", chosen) if isinstance(chosen, str) else None
    fallback = next((row.get("resolvedModel") for row in rows if row.get("value") == "default"), None)
    models, families = [], []
    for row in rows:
        value, resolved = row.get("value"), row.get("resolvedModel")
        identifier = next((item for item in (resolved, value) if isinstance(item, str) and RUNNABLE.fullmatch(item)), None)
        if value == "default" or identifier is None:
            continue
        display = row.get("displayName") or ""
        word = display.split()[0].lower() if display.split() else ""
        family = word if word.isalpha() else (claude_identity(identifier) or ("", ""))[0]
        if family and family not in families:
            families.append(family)
        named = (value if isinstance(value, str) and RUNNABLE.fullmatch(value) else None, display.lower() if display.isalpha() else None)
        levels = [level for level in row.get("supportedEffortLevels") or [] if level in EFFORTS]
        models.append({"id": f"cli:claude:{identifier}", "name": claude_name(display, row.get("description"), identifier),
                       "description": claude_description(display, row.get("description")), "reasoning_efforts": levels,
                       "default_effort": "high" if "high" in levels else None, "fast": row.get("supportsFastMode") is True,
                       "aliases": list(dict.fromkeys(item for item in named if item and item != identifier)), "is_default": False})
    models += claude_older(registry, {model["id"].rpartition(":")[2] for model in models}, families)
    key = chosen or fallback
    if key:
        for model in models:
            if key in (model["id"].rpartition(":")[2], *model["aliases"]):
                model["is_default"] = True
                break
    return models


async def claude_cli_models(command, environ, folder, *, cwd=None, credits=None):
    if cwd is not None:
        Path(cwd).mkdir(parents=True, exist_ok=True)
    with (contextlib.nullcontext(str(cwd)) if cwd is not None
          else tempfile.TemporaryDirectory(prefix=PRIVATE_PREFIX, ignore_cleanup_errors=True)) as empty:
        child = Child([*command, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                       "--no-session-persistence", "--strict-mcp-config", "--tools", "", "--setting-sources", "",
                       "--settings", json.dumps({"fastMode": True})],
                      environ=environ, cwd=empty)
        try:
            async with asyncio.timeout(20):
                await child.start()
                await child.send({"type": "control_request", "request_id": "models", "request": {"subtype": "initialize"}})
                while True:
                    line = await child.process.stdout.readline()
                    if not line:
                        raise ValueError("model_list_unavailable")
                    packet = json.loads(line)
                    if packet.get("type") == "control_response":
                        answer = packet.get("response") or {}
                        if answer.get("subtype") != "success":
                            raise ValueError("model_list_unavailable")
                        told = answer.get("response") or {}
                        rows = told.get("models")
                        if not isinstance(rows, list) or not rows:
                            raise ValueError("model_list_unavailable")
                        on = told.get("fast_mode_state") == "on"
                        if credits is not None and (on or told.get("fast_mode_disabled_reason") == "extra_usage_disabled"):
                            credits(on)
                        break
        finally:
            await child.kill()
    registry = await asyncio.to_thread(claude_registry, command)
    return claude_rows(rows, read_settings(folder / "settings.json"), registry)


def runnable_model(row):
    variants = row.get("effort_models") or {}
    return variants.get(row.get("default_effort")) or next(iter(variants.values()), row["id"])


def agy_models(output, settings):
    default = read_settings(settings).get("model")
    families = {}
    for line in output.splitlines():
        identifier, sep, display = line.partition("\t")
        if not sep or not re.fullmatch(r"[\w./-]{1,200}", identifier):
            continue
        match = re.fullmatch(r"(.+)-(low|medium|high|xhigh|max)", identifier)
        family, effort = match.groups() if match else (identifier, None)
        maker = "Anthropic" if family.startswith("claude-") else "OpenAI" if family.startswith("gpt-") else "Google" if family.startswith("gemini-") else ""
        model = families.setdefault(family, {"id": f"cli:gemini:{identifier}", "provider": maker,
            "name": re.sub(r"\s+(?:\((?:Low|Medium|High|Xhigh|Max)\)|(?:Low|Medium|High|Xhigh|Max))$", "", display, flags=re.I) if effort else display,
            "reasoning_efforts": [], "effort_models": {}, "is_default": False})
        if effort and effort not in model["reasoning_efforts"]:
            model["id"] = f"cli:gemini:{family}"
            model["reasoning_efforts"].append(effort)
            model["effort_models"][effort] = f"cli:gemini:{identifier}"
        if default in (display, identifier):
            model.update(is_default=True, default_effort=effort)
    for model in families.values():
        model["reasoning_efforts"].sort(key=EFFORTS.index)
    return list(families.values())


AGY_SIGNED_OUT = re.compile(r"please sign in|not (?:logged|signed) in|log back in|sign in again", re.I)
CURSOR_SIGNED_OUT = re.compile(r"authentication (?:required|failed)|not (?:logged|signed) in", re.I)
CURSOR_INVOKED = {"CURSOR_INVOKED_AS": "cursor-agent"}
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
CURSOR_LINE = re.compile(r"(?P<id>[A-Za-z0-9][A-Za-z0-9._/-]{0,199})(?:\s+-\s+(?P<name>.*?))?"
                         r"(?:\s+\((?P<marks>(?:current|default)(?:,\s*(?:current|default))?)\))?")
MAKERS = (("Anthropic", ("claude", "sonnet", "opus", "haiku")), ("OpenAI", ("gpt", "o1", "o3", "o4")),
          ("Google", ("gemini",)), ("xAI", ("grok",)))


def maker_of(identifier, own):
    return next((maker for maker, prefixes in MAKERS if identifier.lower().startswith(prefixes)), own)


async def _listing(child, seconds):
    output = bytearray()
    try:
        async with asyncio.timeout(seconds):
            await child.start()
            while chunk := await child.process.stdout.read(65536):
                output.extend(chunk)
                if len(output) > 2_000_000:
                    raise ValueError("model_list_unavailable")
            await child.process.wait()
    finally:
        await child.kill()
    listed = output.decode("utf-8-sig", errors="replace")
    return listed, child.process.returncode, listed + (child.stderr_tail or b"").decode("utf-8", errors="replace")


async def antigravity_models(command, environ, settings, *, gemini_dir=None, cwd=None):
    child = Child([*command, *([f"--gemini_dir={gemini_dir}"] if gemini_dir else []), "models"], environ=environ, cwd=cwd,
                  low_priority=False)
    listed, code, said = await _listing(child, 12)
    models = agy_models(listed, settings) if not code else []
    if not models:
        raise ValueError("signed_out" if AGY_SIGNED_OUT.search(said) else "model_list_unavailable")
    return models


def cursor_rows(listing):
    rows, current, default = [], None, None
    for line in ANSI.sub("", listing).splitlines():
        match = CURSOR_LINE.fullmatch(line.strip())
        if not match:
            continue
        identifier, marks = match["id"], match["marks"] or ""
        rows.append({"id": f"cli:cursor:{identifier}", "name": match["name"] or identifier, "provider": maker_of(identifier, "Cursor"),
                     "is_default": False})
        if "current" in marks and current is None:
            current = rows[-1]
        if "default" in marks and default is None:
            default = rows[-1]
    if chosen := current or default:
        chosen["is_default"] = True
    return rows


async def cursor_models(command, environ, *, cwd=None):
    listed, code, said = await _listing(Child([*command, "models"], environ={**environ, **CURSOR_INVOKED}, cwd=cwd), 30)
    models = cursor_rows(listed) if not code else []
    if not models:
        raise ValueError("signed_out" if CURSOR_SIGNED_OUT.search(said) else "model_list_unavailable")
    return models


async def codex_models(command, environ, config_path):
    child = Child([*command, "app-server"], environ=environ)
    sequence = 0

    async def request(method, params):
        nonlocal sequence
        sequence += 1
        await child.send({"jsonrpc": "2.0", "id": sequence, "method": method, "params": params})
        while True:
            line = await child.process.stdout.readline()
            if not line:
                raise ValueError("model_list_unavailable")
            packet = json.loads(line)
            if packet.get("id") == sequence:
                if "error" in packet:
                    raise ValueError("model_list_unavailable")
                return packet.get("result") or {}

    try:
        async with asyncio.timeout(30):
            await child.start()
            await request("initialize", {"clientInfo": {"name": "raphael", "version": "0.2.0"}, "capabilities": {}})
            await child.send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
            rows, cursor = [], None
            for _ in range(20):
                page = await request("model/list", {"cursor": cursor, "limit": 100})
                rows.extend(page.get("data", []))
                cursor = page.get("nextCursor")
                if not cursor:
                    break
    finally:
        await child.kill()
    config = read_settings(config_path, toml=True)
    models = []
    for row in rows:
        identifier = row.get("model") or row.get("id")
        if row.get("hidden") or not isinstance(identifier, str) or not re.fullmatch(r"[\w./-]{1,200}", identifier):
            continue
        offered = [item.get("reasoningEffort") for item in row.get("supportedReasoningEfforts", []) if isinstance(item, dict)]
        levels = [level for level in offered if level in EFFORTS]
        if "ultra" in offered:
            levels.append("ultra")
        default = identifier == config["model"] if config.get("model") else bool(row.get("isDefault"))
        effort = config.get("model_reasoning_effort") if default else None
        effort = effort if effort in levels else row.get("defaultReasoningEffort")
        alias = row.get("id")
        aliases = [alias] if isinstance(alias, str) and alias != identifier and re.fullmatch(r"[\w./-]{1,200}", alias) else []
        models.append({"id": f"cli:codex:{identifier}", "aliases": aliases, "name": row.get("displayName") or identifier,
                       "description": row.get("description") or "", "is_default": default,
                       "fast": any(isinstance(tier, dict) and tier.get("id") == FAST_TIER for tier in row.get("serviceTiers") or []),
                       **({"persistent": True} if "persistent" in offered else {}),
                       "reasoning_efforts": levels, "default_effort": effort if effort in levels else None})
    return models
