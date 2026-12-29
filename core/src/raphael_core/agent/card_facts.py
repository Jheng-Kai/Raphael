import json
import os
import re
from dataclasses import dataclass
from pathlib import PurePath, PurePosixPath, PureWindowsPath

from ..failures import scrub
from ..memory.scan import redact
from ..memory.tool_events import private_field, safe_text
from ..services import OFFER_SEARCHES, PAGE_READS
from .permissions import message_content, message_field, plain_words, routed_calls, routed_identity, shortened
from .team_admin import ADMIN_CARD_TOOLS, admin_parts, field_labels


@dataclass(frozen=True)
class CardSpec:
    kind: str
    service: str
    tool: str
    summary: str
    reason: str = ""
    always: bool = False
    message: dict[str, str] | None = None
    descriptor_change: bool = False
    explain: str = ""


MAX_VALUE_CHARS = 20_000
_WARNINGS = ("irreversible", "delete", "security", "replace", "outside")
_LABELS = {"title", "content", "to", "cc", "subject", "path", "date", "amount", "workspace", "thread",
           "old_string", "new_string", "query", "url", "text", "request", "command", "description"}
_FILES = {"write_file": "save", "edit_file": "edit", "read_file": "read", "grep": "find", "glob": "find"}


def _text(value, schema=None):
    if isinstance(value, (dict, list, tuple)):
        return safe_text(value, None, schema=schema)
    return redact(scrub(value)) if isinstance(value, str) else redact(json.dumps(value, ensure_ascii=False))


def _name(value):
    words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|[_-]+", " ", value).strip()
    words = words.lower() if words.isupper() else words
    return _text(words[:1].upper() + words[1:])


def _properties(schema):
    props = schema.get("properties") if isinstance(schema, dict) else None
    return props if isinstance(props, dict) else {}


def _fields(args, schema=None, labels=None, *, message=False, account=None):
    props = _properties(schema)
    fields, more = [], []
    if isinstance(account, str) and account:
        fields.append({"label": "account", "value": _text(account)})
    for key in dict.fromkeys((*props, *args)):
        if key not in args:
            continue
        value, prop = args[key], props.get(key)
        prop = prop if isinstance(prop, dict) else {}
        hidden = key == "key" or private_field(key, prop)
        label = message_field(key) if message else key
        if label in ("body", "message_body"):
            label = "content"
        title = plain_words(prop.get("title")) or (labels or {}).get(key)
        row = {"label": label} if label in _LABELS else {"name": _text(title) if title else _name(key)}
        row["value"] = "[redacted]" if hidden else shortened(_text(value, prop), MAX_VALUE_CHARS)
        (more if len(fields) >= 5 or isinstance(value, (dict, list)) else fields).append(row)
    if not fields and more:
        fields.append(more.pop(0))
    return dict(fields=fields, more=more)


def _facts(area, action, *, warnings=(), **values):
    info = {k: v for k, v in values.items() if v}
    flags = [flag for flag in _WARNINGS if flag in warnings][:2]
    if flags:
        info["warnings"] = flags
    return dict(area=area, action=action, **info)


def _management_area(name, item):
    if name in ("remove_key", "add_mcp_server", "manage_connection") or name.startswith(("connection_", "connector_")):
        return "connections"
    if name.startswith(("member_skill", "member_library", "member_command")):
        return "skills"
    if name.startswith(("routine_", "member_routine")):
        return "routines"
    if name.startswith(("group_", "room_", "conversation_")):
        return "groups"
    if name.startswith(("member_", "memory_")) or name == "create_member":
        return "members"
    if name.startswith(("task_", "idea_")):
        return "tasks"
    return "settings" if not item or item.setting or name.startswith(("dictionary_", "dictation_")) else "changes"


def _management(name, arguments, team, gate, language):
    from ..management import MODEL_SETTINGS, resolve
    from ..management_words import EFFECTS
    item, args = resolve(name, arguments)
    verb, target, notes = admin_parts(team, name, arguments, language)
    key = item.name if item else name
    area = _management_area(key, item)
    if key == "member_delete":
        return _facts(area, "member_delete", target=_text(target), verb=verb, warnings=["irreversible"],
                      fields=[{"label": "removes", "value_key": "memberData"}])
    warnings = []
    if key in ("member_primary", "remove_key") or key.endswith("_disconnect") or args.get("operation") == "disconnect" or "tools" in args or "access" in args:
        warnings.append("security")
    if key.endswith(("_delete", "_clear", "_retention_days")) and gate.destructive_change(name, arguments):
        warnings.append("irreversible")
    changes = [{"label": "change", "value": _text(note)} for note in notes]
    if item and item.setting:
        transition = item.setting == "history_retention_days" or item.setting in MODEL_SETTINGS
        value = target if transition and target else args.get("value")
        label = "url" if item.setting.endswith("_url") else item.setting
        fields = [{"label": label, "value": _text(value)}]
        return _facts(area, key, verb=verb, setting="" if key in EFFECTS else label, warnings=warnings, fields=fields, more=changes)
    if not target and key in ("group_create", "room_create"):
        target = args.get("name", "")
    shown = {k: v for k, v in args.items() if k not in ("id", "member_id", "room_id") and
             not (k in ("name", "title", "key") and v == target)}
    if changes and key in ("member_create", "create_member", "member_update"):
        shown.pop("model", None)
        shown.pop("effort", None)
    fields = _fields(shown, labels=field_labels(language))
    fields["fields"].extend(changes)
    return _facts(area, key, verb=verb, target=_text(target), warnings=warnings, **fields)


def _batch(operations, team, gate, language):
    from ..management_words import listed
    items = [_management(op["name"], op["arguments"], team, gate, language) for op in operations]
    if len(items) == 1:
        return items[0]
    warnings = {flag for item in items for flag in item.get("warnings", [])}
    first = items[0]
    same = all(item["action"] == first["action"] and item.get("target") for item in items)
    fields, more = [], []
    for item in items:
        details = [*item.get("fields", []), *item.get("more", [])]
        target = item.get("target", "")
        if not same:
            if item.get("setting"):
                fields.extend(item.get("fields", []))
                more.extend(item.get("more", []))
                continue
            if not target and details:
                target = details.pop(0).get("value", "")
            fields.append({"action": item["action"], "name": item["verb"], "value": target})
        if item["action"] != "member_delete":
            more.extend(dict(row, group=target) for row in details)
    if same:
        targets = listed([item["target"] for item in items], language)
        fields = [{"label": "targets", "value": targets}]
    return _facts(first["area"] if same else "changes", first["action"] if same else "changes",
                  verb=first["verb"] if same else "", count=len(items), warnings=warnings, fields=fields, more=more)


def _location(folder, *, local):
    path = _text(str(folder or ""))
    place = {"place": path}
    if local and path:
        home = PurePath(os.path.expanduser("~"))
        folder = PurePath(path)
        if home.is_absolute() and folder.is_relative_to(home) and ".." not in folder.parts:
            place["home_relative"] = list(folder.relative_to(home).parts)
    return place


def _command(key, args, gate, folder):
    from ..computer.local_tools import command_of
    from .data_floor import native_call
    flags = gate.command_facts(key, args)
    native = native_call(args)[1] if key == "cli_permission" else args
    command = command_of(args) or command_of(native)
    local = not key.endswith("/vm_exec")
    place = native.get("cwd") or args.get("cwd") or folder
    if not place and local and (location := getattr(gate.plugins, "permission_folder", None)):
        place = location()
    warnings = set()
    if "delete" in flags:
        warnings.add("delete")
    elif "destructive" in flags:
        warnings.add("irreversible")
    if "protected" in flags:
        warnings.add("security")
    if flags & {"send", "upload"}:
        warnings.add("outside")
    command = re.sub(r"""(?i)(?<!\S)(--?[\w-]*?(?:key|token|secret|password|authorization|cookie)\s+)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)""",
                     r"\1[redacted]", command)
    return _facts("computer", "command", machine="local" if local else "member", **_location(place, local=local),
                  description=_text(plain_words(native.get("description") or args.get("description"))),
                  command=_text(command), warnings=warnings)


def _file(key, args, operation, gate, placed):
    from .gate import protected_edit
    path = next((args[name] for name in ("path", "file_path") if isinstance(args.get(name), str) and args[name]), "")
    actual = gate.edit_path(key, args) if path else None
    if key == "cli_permission" and os.path.isabs(path):
        actual = path
    placed = actual or placed or path
    path = str(placed)
    located = PureWindowsPath(path) if PureWindowsPath(path).drive else PurePosixPath(path)
    warnings = ["delete"] if operation == "delete_file" else []
    exists = bool(actual and os.path.isfile(actual))
    if operation in ("save", "edit"):
        if exists and operation == "save":
            warnings.append("replace")
        if protected_edit(path):
            warnings.append("security")
    values = {k: v for k, v in args.items() if k not in ("path", "file_path", "overwrite")}
    if not values:
        values = {"path": path}
    return _facts("files", operation, target=_text(located.name), **_location(located.parent if located.parent.parts else "", local=bool(actual)),
                  warnings=warnings, **_fields(values))


def _service_place(values, schema):
    props = _properties(schema)
    for key in ("repository", "repo", "workspace"):
        place = values.get(key)
        if isinstance(place, str) and place.strip() and not private_field(key, props.get(key)):
            values.pop(key)
            if key != "workspace" and isinstance(values.get("owner"), str) and values["owner"] and not private_field("owner", props.get("owner")):
                place = values.pop("owner") + "/" + place
            return _text(place)


def _service_fields(name, values, schema, flags, account=None):
    message, _ = message_content(name, values)
    if message:
        flags.add("outside")
    return _fields(values, schema, message=bool(message), account=account)


def _routed(calls, args, managed, reason, flags):
    if not calls:
        tools = args.get("tools")
        asked = [_name(str(call["tool_slug"])) for call in tools if isinstance(call, dict) and call.get("tool_slug")] if isinstance(tools, list) else []
        return _facts("connections", "saved", fields=[{"label": "action", "value": ", ".join(asked)}] if asked else [])
    lookup = getattr(managed, "execution_metadata", None)
    connectors = getattr(getattr(managed, "store", None), "connectors", {})
    fields, more = [], []
    for call in calls:
        slug, values = call["tool_slug"], dict(call["arguments"])
        details = lookup and lookup(slug)
        if details:
            service, title, spec = details
        else:
            service, _ = routed_identity(slug, connectors.values())
            title, spec = _name(slug), {}
        tags = spec.get("tags") or []
        if "destructiveHint" in tags:
            flags.add("irreversible")
        elif "openWorldHint" in tags and "readOnlyHint" not in tags:
            flags.add("outside")
        schema = spec.get("input_parameters") or spec.get("input_schema") or {}
        place = _service_place(values, schema) if len(calls) == 1 else ""
        rows = _service_fields(slug, values, schema, flags, call.get("account"))
        if reason or not rows["fields"]:
            rows["fields"].insert(0, {"label": "action", "value": _text(title)})
        if len(calls) == 1:
            return _facts("service", "service", service=_text(service), target=_text(title), place=place,
                          description=_text(plain_words(reason)), warnings=flags, **rows)
        group = _text(f"{service} · {title}")
        fields.extend(dict(row, group=group) for row in rows["fields"])
        more.extend(dict(row, group=group) for row in rows.get("more", []))
    return _facts("connections", "changes", count=len(calls), description=_text(plain_words(reason)),
                  warnings=flags, fields=fields[:5], more=fields[5:] + more)


def _connected(key, args, gate, tool, record, descriptor, reason, language):
    hub = gate.plugins
    lookup = getattr(hub, "_usable", None)
    if descriptor:
        record = descriptor.tool
    elif not record and lookup and (pair := lookup(key)):
        record = pair[1]
    name = getattr(record, "name", None) or getattr(tool, "name", None) or key.split("/")[-1]
    schema = getattr(record, "input_schema", None) or getattr(tool, "schema", None) or {}
    service = getattr(tool, "server", "") or key.removeprefix("mcp:").split("/")[0]
    title = plain_words(getattr(record, "title", None))
    values = dict(args)
    flags = set()
    if getattr(record, "destructive_hint", None) is True:
        flags.add("irreversible")
    elif getattr(record, "open_world_hint", None) is True and getattr(record, "read_only_hint", None) is False:
        flags.add("outside")
    routed = routed_calls(tool, args) if tool else None
    if routed is not None:
        rows = _routed(routed, args, getattr(hub, "managed", None), reason, flags)
        if not descriptor:
            return rows
        rows = {key: rows[key] for key in ("fields", "more") if key in rows}
        place = ""
    else:
        place = _service_place(values, schema)
        rows = _service_fields(name, values, schema, flags)
    if descriptor:
        from ..integrations.descriptor import descriptor_card
        changed = descriptor_card(language, service, descriptor)
        rows.setdefault("fields", []).append({"label": "description", "value": _text("\n".join(changed[1:]))})
        return _facts("service", "descriptor", service=_text(service), target=_text(title or _name(name)),
                      place=place, warnings=flags, **rows)
    description = _text(plain_words(reason))
    if description:
        rows["fields"].insert(0, {"label": "action", "value": _text(title) if title else _name(name)})
    return _facts("service", "service", service=_text(service), target=_text(title or _name(name)),
                  description=description, place=place, warnings=flags, **rows)


def _web(key, arguments, language):
    if key in OFFER_SEARCHES:
        from ..services.offer_client import SERVICES
        from .offer_words import DISCLOSURE
        rows = _fields(arguments)
        rows["fields"].insert(0, {"label": "outside", "value": DISCLOSURE[key][language]})
        return _facts("service", key, target=SERVICES[key][2], service=SERVICES[key][2], **rows)
    if key in PAGE_READS:
        from urllib.parse import urlsplit
        from ..services import page_urls
        urls = page_urls(key, arguments)
        try:
            hosts = dict.fromkeys(urlsplit(url).hostname for url in urls)
        except ValueError:
            hosts = {}
        return _facts("web", "web_read", target=", ".join(filter(None, hosts)),
                      fields=[{"label": "url", "value": _text(url)} for url in urls])
    return _facts("web", "web_search", target=_text(arguments.get("query", "")), **_fields(arguments))


def _device(name, args, target, summary):
    if name in ("computer_use_app", "computer_open", "open"):
        app = target or args.get("app") or args.get("name") or args.get("target")
        return _facts("computer", "use" if name == "computer_use_app" else "open", target=_text(app or ""),
                      **_fields({key: value for key, value in args.items() if value != app}))
    if name in ("computer_act", "computer_act_final"):
        fields = [{"label": "action", "value": _text(summary)}]
        if args.get("text"):
            fields.append({"label": "content", "value": _text(args["text"])})
        return _facts("computer", "computer", target=_text(target), fields=fields)
    if name == "computer":
        return _facts("computer", "computer", **_fields(args))
    return _facts("computer", "computer", target=_text(target), **_fields(args or {"request": summary}))


def card_facts(key, arguments, *, gate, language="en", team=None, tool=None, reason="", descriptor=None, record=None,
               folder="", placed=None, target="", summary=""):
    from ..computer.local_tools import command_of, owner_file_tool
    from ..services import WEB_ACTIONS
    from .data_floor import native_call

    if team and key in ADMIN_CARD_TOOLS:
        if key in ("management_batch", "team_admin_batch"):
            return _batch(arguments["operations"], team, gate, language)
        return _management(key, arguments, team, gate, language)
    if key in WEB_ACTIONS:
        return _web(key, arguments, language)
    local = key == "cli_permission"
    name = key.rsplit("/", 1)[-1]
    if local:
        name, native = native_call(arguments)
        if command_of(arguments) or command_of(native):
            return _command(key, arguments, gate, folder)
        path = native.get("file_path") or native.get("path")
        if isinstance(path, str) and path:
            operation = _FILES.get(name, {"Write": "save", "Edit": "edit", "Read": "read"}.get(name))
            if operation:
                return _file(key, native, operation, gate, placed)
        flags = gate.command_facts(key, arguments)
        if "delete" in flags and path:
            return _file(key, native, "delete_file", gate, placed)
        return _device(key, native, arguments.get("operation", ""), summary)
    computer = key.startswith(("mcp:computer/", "mcp:computer-host-")) or gate.is_vm_tool(key)
    if key == "mcp:local/local_exec" or (computer and name == "vm_exec"):
        return _command(key, arguments, gate, folder)
    if key == "mcp:computer/fill_card":
        return _facts("payments", "payment", target=_text(arguments.get("site", "")),
                      fields=[{"label": "card", "value": _text(arguments.get("label", ""))},
                              {"label": "amount", "value": _text(arguments["amount"])} if arguments.get("amount")
                              else {"label": "amount", "value_key": "notShown"},
                              {"label": "payment", "value_key": "paymentNotice"}])
    if owner_file_tool(key) or computer:
        if name in _FILES:
            return _file(key, arguments, _FILES[name], gate, placed)
        return _device(name, arguments, target, summary)
    if key.startswith("mcp:"):
        return _connected(key, arguments, gate, tool, record, descriptor, reason, language)
    return _device(key, arguments, target, summary)
