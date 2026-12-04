import math
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from .openrouter import STT_MODELS_WITH_HINTS
from .settings import AGENT_TEXT_MAX_CHARS, DEFAULTS

LLM = "llm"
STT = "stt"
KINDS = (LLM, STT)
TOOL_CALLING = "tool_calling"
IMAGE_INPUT = "image_input"
FILE_INPUT = "file_input"
VIDEO_INPUT = "video_input"
_INPUT_CAPABILITIES = {"image": IMAGE_INPUT, "file": FILE_INPUT, "video": VIDEO_INPUT}

_MAX_PER_MINUTE = 1.0
_PER_MTOK = 1_000_000
_SECONDS_PER_MINUTE = 60
_MINUTES_PER_HOUR = 60
_MS_PER_SECOND = 1000
_BATCH = ":batch"


@dataclass(frozen=True)
class ModelPrice:
    per_minute: float | None = None
    input_per_mtok: float | None = None
    output_per_mtok: float | None = None


@dataclass(frozen=True)
class Role:
    name: str
    setting: str
    kind: str
    needs: tuple[tuple[str, str], ...]

    @property
    def default(self) -> str:
        return DEFAULTS[self.setting]


_JSON_WITHOUT_REASONING = (
    ("structured_output", "no_structured_output"),
    ("max_tokens", "no_max_tokens"),
)
ROLES = (
    Role("cleanup", "cleanup_model", LLM, _JSON_WITHOUT_REASONING),
    Role("answer", "agent_model", LLM, _JSON_WITHOUT_REASONING),
    Role("stt", "stt_cloud_model", STT, ()),
)
ROLE_OF_SETTING = {role.setting: role for role in ROLES}

CAPABILITIES = {
    LLM: (
        "structured_output",
        "reasoning",
        "reasoning_off",
        "max_tokens",
        TOOL_CALLING,
        IMAGE_INPUT,
        FILE_INPUT,
        VIDEO_INPUT,
    ),
    STT: ("dictionary_hints",),
}


@dataclass(frozen=True)
class CatalogEntry:
    id: str
    kind: str
    name: str
    provider: str
    price: ModelPrice
    variable_price: bool
    context_length: int | None
    created_at_ms: int | None
    capabilities: frozenset[str]
    reasoning_efforts: tuple[str, ...] | None = None
    default_effort: str | None = None
    max_output_tokens: int | None = None

    @property
    def free(self) -> bool:
        price = self.price
        tokens = price.input_per_mtok == 0 and price.output_per_mtok == 0
        if self.variable_price:
            return False
        return tokens if self.kind == LLM else price.per_minute == 0 or tokens


def refusal(entry: CatalogEntry, role: Role) -> str | None:
    if entry.kind != role.kind:
        return "wrong_kind"
    for capability, reason in role.needs:
        if capability not in entry.capabilities:
            return reason
    return None


def find(entries: Iterable[CatalogEntry], kind: str, model_id: object) -> CatalogEntry | None:
    from .model_ref import split_api_ref
    if not isinstance(model_id, str):
        return None
    try:
        model_id, _ = split_api_ref(model_id)
    except ValueError:
        return None
    return next((e for e in entries if e.kind == kind and e.id == model_id), None)


def model_name(model_id: str) -> str:
    return model_id.partition("?")[0].rpartition(":")[2].rpartition("/")[2].lower().replace(".", "-")


def named_entry(entries: Iterable[CatalogEntry], model_id: object) -> CatalogEntry | None:
    from .model_ref import EFFORTS
    if not isinstance(model_id, str):
        return None
    name = model_name(model_id)
    family, _, effort = name.rpartition("-")
    listed = [entry for entry in entries if entry.kind == LLM]
    for wanted in (name, family if effort in EFFORTS else None):
        if wanted and (entry := next((e for e in listed if model_name(e.id) == wanted), None)):
            return entry
    return None


def cli_entry(entries: Iterable[CatalogEntry], model_id: object) -> CatalogEntry | None:
    return named_entry(entries, model_id) if isinstance(model_id, str) and model_id.startswith("cli:") else None


def context_window(entries: Iterable[CatalogEntry], model_id: object) -> int | None:
    entries = list(entries)
    entry = find(entries, LLM, model_id) or cli_entry(entries, model_id)
    return None if entry is None else entry.context_length


def choice_problem(
    role: Role, model_id: str, entries: Sequence[CatalogEntry], current: object
) -> str | None:
    if model_id in (current, role.default):
        return None
    entry = find(entries, role.kind, model_id)
    if entry is None:
        return "not_listed"
    from .model_ref import split_api_ref
    _, effort = split_api_ref(model_id)
    if effort is not None and (role.name != "answer" or "reasoning" not in entry.capabilities
            or entry.reasoning_efforts is not None and effort not in entry.reasoning_efforts):
        return "unsupported_effort"
    return refusal(entry, role)


def listed_efforts(model: dict, kind: str) -> tuple[str, ...] | None:
    reasoning = model.get("reasoning")
    listed = reasoning.get("supported_efforts") if isinstance(reasoning, dict) else None
    if isinstance(listed, list) and all(isinstance(e, str) for e in listed):
        return tuple(listed)
    return ("low", "medium", "high") if "reasoning" in _capabilities(model, kind) else None


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, str | int | float):
        return None
    try:
        number = float(value)
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def _price(value: object) -> float | None:
    number = _number(value)
    return number if number is not None and number >= 0 else None


def _tidy(number: float) -> float:
    return float(f"{number:.6g}")


def _per_mtok(per_token: float | None) -> float | None:
    return None if per_token is None else _tidy(per_token * _PER_MTOK)


def token_price(pricing: Mapping) -> ModelPrice:
    return ModelPrice(
        input_per_mtok=_per_mtok(_price(pricing.get("prompt"))),
        output_per_mtok=_per_mtok(_price(pricing.get("completion"))),
    )


def stt_price(pricing: Mapping) -> ModelPrice:
    prompt, completion = _price(pricing.get("prompt")), _price(pricing.get("completion"))
    if completion is not None and completion > 0:
        return ModelPrice(input_per_mtok=_per_mtok(prompt), output_per_mtok=_per_mtok(completion))
    if prompt is None:
        return ModelPrice()
    per_minute = _tidy(prompt * _SECONDS_PER_MINUTE)
    if per_minute > _MAX_PER_MINUTE:
        per_minute = _tidy(prompt / _MINUTES_PER_HOUR)
    return ModelPrice(per_minute=per_minute if per_minute <= _MAX_PER_MINUTE else None)


def _modalities(architecture: object, key: str) -> list[str] | None:
    values = architecture.get(key) if isinstance(architecture, dict) else None
    if isinstance(values, list) and all(isinstance(value, str) for value in values):
        return values
    return None


def _modality(architecture: object) -> tuple[list[str], list[str]] | None:
    value = architecture.get("modality") if isinstance(architecture, dict) else None
    if not isinstance(value, str):
        return None
    reads, arrow, writes = value.partition("->")
    inputs = [part.strip() for part in reads.split("+") if part.strip()]
    outputs = [part.strip() for part in writes.split("+") if part.strip()]
    if not arrow or not inputs or not outputs:
        return None
    return inputs, outputs


def _reads_and_writes(model: Mapping) -> tuple[list[str], list[str]] | None:
    architecture = model.get("architecture")
    inputs = _modalities(architecture, "input_modalities")
    outputs = _modalities(architecture, "output_modalities")
    if inputs is None or outputs is None:
        return _modality(architecture)
    return inputs, outputs


def kind_of(model: Mapping) -> str | None:
    read = _reads_and_writes(model)
    if read is None:
        return None
    inputs, outputs = read
    if "transcription" in outputs:
        return STT
    if set(outputs) == {"text"} and "text" in inputs:
        return LLM
    return None


def _author(model_id: str) -> str:
    return model_id.split("/", 1)[0].lstrip("~")


def _split_name(name: str) -> tuple[str, str] | None:
    maker, separator, rest = name.partition(": ")
    if not separator or not maker.strip() or not rest.strip():
        return None
    return maker.strip(), rest.strip()


def _makers(models: Iterable[Mapping]) -> dict[str, str]:
    seen: dict[str, Counter[str]] = {}
    for model in models:
        name = model.get("name")
        split = _split_name(name) if isinstance(name, str) else None
        if split is not None:
            seen.setdefault(_author(model["id"]), Counter())[split[0]] += 1
    return {author: counts.most_common(1)[0][0] for author, counts in seen.items()}


def _positive_int(value: object) -> int | None:
    return value if type(value) is int and value > 0 else None


def _can_skip_reasoning(reasoning: object) -> bool:
    if not isinstance(reasoning, dict):
        return True
    if reasoning.get("mandatory") is True:
        return False
    efforts = reasoning.get("supported_efforts")
    return not (isinstance(efforts, list) and efforts and "none" not in efforts)


def _capabilities(model: Mapping, kind: str) -> frozenset[str]:
    model_id = model["id"]
    found = set()
    if kind == STT:
        if model_id in STT_MODELS_WITH_HINTS:
            found.add("dictionary_hints")
        return frozenset(found)
    listed = model.get("supported_parameters")
    parameters = {p for p in listed if isinstance(p, str)} if isinstance(listed, list) else set()
    if {"response_format", "structured_outputs"} <= parameters:
        found.add("structured_output")
    if "reasoning" in parameters:
        found.add("reasoning")
    if _can_skip_reasoning(model.get("reasoning")):
        found.add("reasoning_off")
    if "max_tokens" in parameters:
        found.add("max_tokens")
    if {"tools", "tool_choice"} <= parameters:
        found.add(TOOL_CALLING)
    read = _reads_and_writes(model)
    for modality in [] if read is None else read[0]:
        if modality in _INPUT_CAPABILITIES:
            found.add(_INPUT_CAPABILITIES[modality])
    return frozenset(found)


def _entry(model: Mapping, kind: str, makers: Mapping[str, str]) -> CatalogEntry:
    model_id: str = model["id"]
    listed_name = model.get("name")
    listed_name = listed_name.strip() if isinstance(listed_name, str) else ""
    split = _split_name(listed_name)
    if split is None:
        author = _author(model_id)
        maker = makers.get(author) or author[:1].upper() + author[1:]
        split = maker, listed_name or model_id
    pricing = model.get("pricing")
    pricing = pricing if isinstance(pricing, dict) else {}
    created = _positive_int(model.get("created"))
    return CatalogEntry(
        id=model_id,
        kind=kind,
        name=split[1],
        provider=split[0],
        price=token_price(pricing) if kind == LLM else stt_price(pricing),
        variable_price=any((_number(pricing.get(f)) or 0) < 0 for f in ("prompt", "completion")),
        context_length=_positive_int(model.get("context_length")) if kind == LLM else None,
        max_output_tokens=_positive_int((model.get("top_provider") or {}).get("max_completion_tokens")) if isinstance(model.get("top_provider"), dict) else None,
        created_at_ms=None if created is None else created * _MS_PER_SECOND,
        capabilities=_capabilities(model, kind),
        reasoning_efforts=listed_efforts(model, kind),
    )


def _is_model_id(value: object) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= AGENT_TEXT_MAX_CHARS
        and not any(char.isspace() for char in value)
    )


def parse_catalog(models: object) -> list[CatalogEntry]:
    listed = [
        model
        for model in (models if isinstance(models, list) else [])
        if isinstance(model, dict)
        and _is_model_id(model.get("id"))
        and not model["id"].endswith(_BATCH)
    ]
    makers = _makers(listed)
    entries: list[CatalogEntry] = []
    seen: set[str] = set()
    for model in listed:
        kind = kind_of(model)
        if kind is None or model["id"] in seen:
            continue
        seen.add(model["id"])
        entries.append(_entry(model, kind, makers))
    return entries


def entry_to_json(entry: CatalogEntry) -> dict[str, Any]:
    return {
        "id": entry.id,
        "kind": entry.kind,
        "name": entry.name,
        "provider": entry.provider,
        "per_minute": entry.price.per_minute,
        "input_per_mtok": entry.price.input_per_mtok,
        "output_per_mtok": entry.price.output_per_mtok,
        "variable_price": entry.variable_price,
        "context_length": entry.context_length,
        "max_output_tokens": entry.max_output_tokens,
        "created_at_ms": entry.created_at_ms,
        "capabilities": sorted(entry.capabilities),
        "reasoning_efforts": list(entry.reasoning_efforts) if entry.reasoning_efforts is not None else None,
        "default_effort": entry.default_effort,
    }


def entry_from_json(data: object) -> CatalogEntry | None:
    if not isinstance(data, dict) or data.get("kind") not in KINDS:
        return None
    kind = data["kind"]
    texts = data.get("name"), data.get("provider")
    capabilities = data.get("capabilities")
    if (
        not _is_model_id(data.get("id"))
        or not all(isinstance(text, str) and text for text in texts)
        or type(data.get("variable_price")) is not bool
        or not isinstance(capabilities, list)
    ):
        return None
    return CatalogEntry(
        id=data["id"],
        kind=kind,
        name=data["name"],
        provider=data["provider"],
        price=ModelPrice(
            per_minute=_price(data.get("per_minute")),
            input_per_mtok=_price(data.get("input_per_mtok")),
            output_per_mtok=_price(data.get("output_per_mtok")),
        ),
        variable_price=data["variable_price"],
        context_length=_positive_int(data.get("context_length")),
        max_output_tokens=_positive_int(data.get("max_output_tokens")),
        created_at_ms=_positive_int(data.get("created_at_ms")),
        capabilities=frozenset(c for c in capabilities if c in CAPABILITIES[kind]),
        reasoning_efforts=tuple(data["reasoning_efforts"]) if isinstance(data.get("reasoning_efforts"), list)
        and all(isinstance(e, str) for e in data["reasoning_efforts"]) else None,
        default_effort=data["default_effort"] if isinstance(data.get("default_effort"), str) else None,
    )


def input_modalities(entry: CatalogEntry) -> list[str]:
    if entry.kind == STT:
        return ["audio"]
    extra = [name for name, capability in _INPUT_CAPABILITIES.items() if capability in entry.capabilities]
    return ["text", *extra]


def entry_view(entry: CatalogEntry) -> dict[str, Any]:
    roles = [role for role in ROLES if role.kind == entry.kind]
    return {
        "id": entry.id,
        "name": entry.name,
        "provider": entry.provider,
        "input_per_mtok": entry.price.input_per_mtok,
        "output_per_mtok": entry.price.output_per_mtok,
        "per_minute": entry.price.per_minute,
        "free": entry.free,
        "variable_price": entry.variable_price,
        "context_length": entry.context_length,
        "max_output_tokens": entry.max_output_tokens,
        "created_at_ms": entry.created_at_ms,
        "capabilities": {name: name in entry.capabilities for name in CAPABILITIES[entry.kind]},
        "reasoning_efforts": list(entry.reasoning_efforts) if entry.reasoning_efforts is not None else None,
        "default_effort": entry.default_effort,
        "input_modalities": input_modalities(entry),
        "roles": {
            role.name: {"usable": reason is None, "reason": reason}
            for role in roles
            for reason in [refusal(entry, role)]
        },
    }


def catalog_view(
    entries: Iterable[CatalogEntry],
    fetched_at_ms: int | None,
    source: str,
    replaced: Sequence[Mapping[str, str]] = (),
) -> dict[str, Any]:
    views: dict[str, list[dict[str, Any]]] = {kind: [] for kind in KINDS}
    for entry in entries:
        views[entry.kind].append(entry_view(entry))
    return {
        LLM: views[LLM],
        STT: views[STT],
        "fetched_at_ms": fetched_at_ms,
        "source": source,
        "replaced": [dict(item) for item in replaced],
    }
