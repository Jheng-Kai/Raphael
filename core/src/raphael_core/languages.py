from collections.abc import Sequence
from typing import Any

MAX_LANGUAGES = 5
DEFAULT_LANGUAGES: tuple[str, ...] = ("zh-TW",)

_GROUPS: tuple[tuple[str, str, tuple[tuple[str, str, str], ...]], ...] = (
    (
        "zh",
        "中文",
        (
            ("zh-TW", "繁體中文（台灣）", "台灣用語，例如 軟體、視窗"),
            ("zh-HK", "繁體中文（香港）", "香港用語，例如 軟件、數據"),
            ("zh-CN", "簡體中文（中國）", "簡體字、大陸用語，例如 软件、数据"),
            ("yue-HK", "粵語（香港）", "書面粵語，保留 嘅、咗、唔"),
        ),
    ),
    (
        "en",
        "English",
        (
            ("en-US", "English (United States)", "color, center"),
            ("en-GB", "English (United Kingdom)", "colour, centre"),
            ("en-AU", "English (Australia)", "colour, centre"),
            ("en-IN", "English (India)", "colour, centre"),
        ),
    ),
    ("ja", "日本語", (("ja-JP", "日本語", ""),)),
    ("ko", "한국어", (("ko-KR", "한국어", ""),)),
    ("fr", "Français", (("fr-FR", "Français", ""),)),
    ("de", "Deutsch", (("de-DE", "Deutsch", ""),)),
    (
        "es",
        "Español",
        (
            ("es-ES", "Español (España)", "ordenador, vosotros"),
            ("es-MX", "Español (México)", "computadora, ustedes"),
        ),
    ),
    ("it", "Italiano", (("it-IT", "Italiano", ""),)),
    ("pt", "Português", (("pt-BR", "Português (Brasil)", ""),)),
    ("vi", "Tiếng Việt", (("vi-VN", "Tiếng Việt", ""),)),
    ("th", "ไทย", (("th-TH", "ไทย", ""),)),
    ("id", "Bahasa Indonesia", (("id-ID", "Bahasa Indonesia", ""),)),
)

LANGUAGE_IDS: tuple[str, ...] = tuple(v[0] for _, _, variants in _GROUPS for v in variants)
_GROUP_OF = {v[0]: group for group, _, variants in _GROUPS for v in variants}
_NAME_OF = {v[0]: v[1] for _, _, variants in _GROUPS for v in variants}

CHINESE_VARIANTS = ("zh-TW", "zh-HK", "zh-CN", "yue-HK")

_ISO_CODE = {language_id: language_id.split("-")[0] for language_id in LANGUAGE_IDS}
STT_CODES: tuple[str, ...] = tuple(dict.fromkeys(_ISO_CODE.values()))


def checked_languages(key: str, value: Any) -> list[str]:
    if type(value) is not list or not all(type(item) is str for item in value):
        raise TypeError(f"Setting {key!r} must be a list of language ids")
    if not value:
        raise ValueError(f"Setting {key!r} needs at least one language")
    if len(value) > MAX_LANGUAGES:
        raise ValueError(f"Setting {key!r} holds at most {MAX_LANGUAGES} languages")
    unknown = [item for item in value if item not in _GROUP_OF]
    if unknown:
        raise ValueError(
            f"Setting {key!r}: unknown language {unknown[0]!r}; use {', '.join(LANGUAGE_IDS)}"
        )
    groups = [_GROUP_OF[item] for item in value]
    if len(set(groups)) != len(groups):
        raise ValueError(f"Setting {key!r} may hold only one variant of each language")
    return list(value)


def language_groups() -> dict[str, Any]:
    return {
        "groups": [
            {
                "id": group,
                "name": name,
                "variants": [
                    {"id": variant, "name": variant_name, "note": note}
                    for variant, variant_name, note in variants
                ],
            }
            for group, name, variants in _GROUPS
        ]
    }


def display_name(language_id: str) -> str:
    return _NAME_OF[language_id]


def iso_code(language_id: str) -> str:
    return _ISO_CODE[language_id]


def stt_languages(languages: Sequence[str]) -> list[str]:
    return list(dict.fromkeys(iso_code(language_id) for language_id in languages))


def chinese_variant(languages: Sequence[str]) -> str | None:
    return next((item for item in languages if item in CHINESE_VARIANTS), None)
