import json
import re
from collections.abc import Mapping, Sequence
from typing import Any


def clean_arguments(schema: Mapping[str, Any], arguments: Mapping[str, Any]) -> dict[str, Any]:
    properties = schema.get("properties")
    properties = properties if isinstance(properties, dict) else {}
    required = schema.get("required")
    required = set(required) if isinstance(required, list) else set()
    closed = schema.get("additionalProperties") is False and bool(properties)
    cleaned: dict[str, Any] = {}
    for name, value in arguments.items():
        if closed and name not in properties:
            continue
        if name not in required and (value is None or value == ""):
            continue
        cleaned[name] = value
    return cleaned


SHAPE_NAMES = 24
SHAPE_CHARS = 900
_SHAPE_ERROR = re.compile(
    r"validation error|invalid (?:arguments?|params?|parameters?|input|request body|tool input)|invalid_type|invalid_union"
    r"|unrecognized[_ ](?:key|field|argument)|unexpected (?:keyword )?(?:argument|field|property|parameter)"
    r"|(?:field|property|parameter|argument)s? (?:is |are )?required|missing (?:a )?required|required (?:field|property|parameter)"
    r"|does not match (?:the )?schema|is not valid under|additional properties|must (?:be|have) (?:of type|an? |one of)"
    r"|(?:expected|should be) (?:an? )?(?:string|number|integer|boolean|object|array)\b", re.I)


def _resolved(root: Any, spec: Any) -> Mapping[str, Any]:
    for _ in range(4):
        reference = spec.get("$ref") if isinstance(spec, Mapping) else None
        if not isinstance(reference, str) or not reference.startswith("#/"):
            break
        target: Any = root
        for part in reference[2:].split("/"):
            part = part.replace("~1", "/").replace("~0", "~")
            target = target.get(part) if isinstance(target, Mapping) else (
                target[int(part)] if isinstance(target, list) and part.isdigit() and int(part) < len(target) else None)
        spec = target
    return spec if isinstance(spec, Mapping) else {}


def _variants(root: Any, spec: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    union = spec.get("anyOf") if isinstance(spec.get("anyOf"), list) else spec.get("oneOf")
    return [_resolved(root, item) for item in union] if isinstance(union, list) else []


def has_parameter(schema, name):
    pending, seen = [schema], set()
    while pending:
        item = _resolved(schema, pending.pop())
        if id(item) in seen:
            continue
        seen.add(id(item))
        if name in (item.get("properties") or {}) or name in (item.get("required") or ()):
            return True
        for key in ("oneOf", "anyOf", "allOf"):
            if isinstance(item.get(key), list):
                pending.extend(item[key])
    return False


def _kind(root: Any, spec: Mapping[str, Any]) -> str:
    if "const" in spec:
        return json.dumps(spec["const"], ensure_ascii=False)[:40]
    options = spec.get("enum")
    if isinstance(options, list) and options and len(options) <= 8:
        return "one of " + "|".join(str(option) for option in options)
    kind = spec.get("type")
    if isinstance(kind, list):
        return "/".join(str(item) for item in kind)
    if kind == "array":
        items = _resolved(root, spec.get("items"))
        return f"array of {items['type']}" if isinstance(items.get("type"), str) else "array"
    if isinstance(kind, str):
        return kind
    variants = _variants(root, spec)
    return f"one of {len(variants)} shapes" if variants else "any"


def argument_shape(schema: Mapping[str, Any], root: Any = None) -> str:
    root = schema if root is None else root
    properties = schema.get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(properties, Mapping) or not properties:
        return ""
    required = schema.get("required")
    required = set(required) if isinstance(required, list) else set()
    parts = []
    for name, spec in list(properties.items())[:SHAPE_NAMES]:
        parts.append(f"{name} ({_kind(root, _resolved(root, spec))}{', required' if name in required else ''})")
    more = len(properties) - SHAPE_NAMES
    text = "; ".join(parts) + (f"; and {more} more" if more > 0 else "")
    return text if len(text) <= SHAPE_CHARS else text[: SHAPE_CHARS - 1] + "…"


def inner_shape(schema: Mapping[str, Any], name: str) -> str:
    properties = schema.get("properties") if isinstance(schema, Mapping) else None
    spec = _resolved(schema, properties.get(name)) if isinstance(properties, Mapping) else {}
    shapes = [shape for shape in (argument_shape(variant, schema) for variant in (_variants(schema, spec) or [spec])) if shape]
    text = " | ".join(f"{{{shape}}}" for shape in shapes)
    return text if len(text) <= SHAPE_CHARS else text[: SHAPE_CHARS - 1] + "…"


_WRAPPERS = ("data", "input", "params")


def _shape_words(tool: str, schema: Mapping[str, Any], said: str, named: Sequence[str] = (), unwrap: bool = True) -> str:
    properties = schema.get("properties") if isinstance(schema, Mapping) else None
    words = [said]
    if unwrap and not (isinstance(properties, Mapping) and any(name in properties for name in _WRAPPERS)):
        words.append("Send the arguments directly, never inside another object (such as `data`, `input` or `params`).")
    if shape := argument_shape(schema):
        words.append(f"The top-level arguments of {tool} are: {shape}.")
    for name in named:
        if inner := inner_shape(schema, name):
            words.append(f"`{name}` takes {'one of these shapes' if ' | ' in inner else 'this shape'}: {inner}.")
    return " ".join(words).strip()


def _misfit(error: Any) -> str:
    where = ".".join(str(part) for part in error.absolute_path)
    if error.validator == "required":
        return f"`{where}` needs {', '.join(name for name in error.validator_value if name not in error.instance)}"
    if error.validator == "enum":
        return f"`{where}` must be one of {'|'.join(str(option) for option in error.validator_value)}"
    kinds = error.validator_value
    return f"`{where}` must be {kinds if isinstance(kinds, str) else ' or '.join(kinds)}"


def shape_problem(tool: str, schema: Mapping[str, Any], arguments: Mapping[str, Any]) -> str | None:
    properties = schema.get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(properties, Mapping):
        return None
    required = schema.get("required")
    missing = [name for name in required if isinstance(name, str) and name not in arguments] if isinstance(required, list) else []
    if not missing:
        from jsonschema import Draft202012Validator
        try:
            errors = [error for error in Draft202012Validator(schema).iter_errors(clean_arguments(schema, arguments))
                      if error.validator in ("type", "enum", "required") and error.absolute_path]
        except Exception:
            return None
        if not errors:
            return None
        said = f"{tool} was not called: {'; '.join(_misfit(error) for error in errors)}."
        said = said if len(said) <= SHAPE_CHARS else said[: SHAPE_CHARS - 1] + "…"
        named = list(dict.fromkeys(str(error.absolute_path[0]) for error in errors))[:2]
        return _shape_words(tool, schema, said, named, unwrap=False)
    sent = [str(key)[:40] for key in list(arguments)[:12]]
    wrapped = [key for key, value in arguments.items() if key not in properties and isinstance(value, Mapping)
               and any(name in value for name in properties)]
    said = f"{tool} was not called: it needs {', '.join(missing)} at the top level of the arguments. You sent: {', '.join(sent) or 'nothing'}."
    if wrapped:
        said += f" The names it takes are inside `{str(wrapped[0])[:40]}`; they belong at the top level."
    return _shape_words(tool, schema, said, missing[:2])


def shape_reminder(tool: str, schema: Mapping[str, Any], arguments: Mapping[str, Any]) -> str:
    return shape_problem(tool, schema, arguments) or (
        _shape_words(tool, schema, f"{tool} refused these arguments.", unwrap=False) if argument_shape(schema) else "")


def shape_advice(tool: str, schema: Mapping[str, Any], error: str) -> str | None:
    if not _SHAPE_ERROR.search(error or "") or not argument_shape(schema):
        return None
    said = " ".join(error.split())
    said = said if len(said) <= 300 else said[:299] + "…"
    properties = schema.get("properties")
    named = [name for name in properties if re.search(rf"(?<![\w-]){re.escape(str(name))}(?![\w-])", said)][:2]
    return _shape_words(tool, schema, f"{tool} refused these arguments. It said: {said}", named)
