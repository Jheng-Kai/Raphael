from raphael_core.brain.dictionary import DictionaryStore, Learned
from raphael_core.brain.history import HistoryItem


WIRE_FALLBACKS = ["anthropic/claude-haiku-5.5", "google/gemini-3.1-flash-lite"]


def item(**overrides) -> HistoryItem:
    fields = {
        "id": None,
        "created_at_ms": 1_000,
        "kind": "dictation",
        "raw_text": "嗯 你好",
        "text": "你好。",
        "cleaned": True,
        "fallback_reason": None,
        "target_app": "Code.exe",
        "audio_seconds": 1.5,
        "stt_ms": 300,
        "llm_ms": 400,
        "model": "google/gemini-3.1-flash-lite",
        "cost_usd": 0.0002,
    }
    return HistoryItem(**{**fields, **overrides})


def learn(dictionary: DictionaryStore, word: str, misheard: str) -> bool:
    return dictionary.learn_pair(word, misheard) is not Learned.NOTHING
