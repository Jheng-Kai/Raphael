from __future__ import annotations

import enum
import json
import sqlite3
import secrets
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace

from ..clock import wall_clock_ms
from .learning import accepted, target_term
from .mishearing import may_become_rule
from .textnorm import apply_replacements, replacement_key

_SOURCES = ("manual", "suggested", "learned")
_PENDING, _RULE, _BLOCKED = "pending", "rule", "blocked"
RULE_AFTER_SIGHTINGS = 2


@dataclass
class Entry:
    id: int
    word: str
    misheard: list[str]
    source: str


class Learned(enum.StrEnum):
    NOTHING = "nothing"
    TERM = "term"
    PENDING = "pending"
    RULE = "rule"
    REVERTED = "reverted"


def _clean_word(word: str) -> str:
    word = word.strip()
    if not word:
        raise ValueError("The word is empty")
    return word


def _clean_forms(misheard: Sequence[str]) -> list[str]:
    if isinstance(misheard, str):
        raise TypeError("misheard must be a list of strings, not a single string")
    forms: list[str] = []
    for form in misheard:
        form = form.strip()
        if form and form not in forms:
            forms.append(form)
    return forms


def _to_entry(row: sqlite3.Row) -> Entry:
    return Entry(
        id=row["id"], word=row["word"], misheard=json.loads(row["misheard"]), source=row["source"]
    )


def _rules(entries: Sequence[Entry]) -> list[tuple[str, str]]:
    pairs = [(form, entry.word) for entry in entries for form in entry.misheard]
    return sorted(pairs, key=lambda pair: len(pair[0]), reverse=True)


def _keeps_replacements_working(
    entries: Sequence[Entry], known: Entry | None, word: str, form: str
) -> bool:
    if known is None:
        grown = [Entry(0, word, [form], "learned"), *entries]
    else:
        grown = [
            replace(entry, misheard=[*entry.misheard, form]) if entry.id == known.id else entry
            for entry in entries
        ]
    rules = _rules(grown)
    return apply_replacements(form, rules) == word and apply_replacements(word, rules) == word


class DictionaryStore:
    def __init__(
        self, conn: sqlite3.Connection, now_ms: Callable[[], int] = wall_clock_ms
    ) -> None:
        self._conn = conn
        self._now_ms = now_ms
        self._learning_undo: dict[str, tuple[float, list[dict]]] = {}
        self._held_learning_undo: dict[str, list[dict]] = {}

    def add(self, word: str, misheard: Sequence[str] = (), source: str = "manual") -> Entry:
        word = _clean_word(word)
        forms = _clean_forms(misheard)
        if source not in _SOURCES:
            raise ValueError(f"Unknown source {source!r}: expected one of {_SOURCES}")
        with self._conn:
            self._conn.executemany(
                "DELETE FROM dictionary_evidence WHERE word_key = ? AND form_key = ?",
                [(replacement_key(word), replacement_key(form)) for form in forms],
            )
            return self._put(word, forms, source)

    def import_words(self, words: Sequence[str]) -> tuple[int, int, int]:
        added = skipped = invalid = 0
        with self._conn:
            rows = self._conn.execute("SELECT word FROM dictionary")
            known = {row["word"].casefold() for row in rows}
            for raw in words:
                try:
                    word = _clean_word(raw)
                except ValueError:
                    invalid += 1
                    continue
                if word.casefold() in known:
                    skipped += 1
                    continue
                known.add(word.casefold())
                self._put(word, [], "manual")
                added += 1
            for dismissed in self.dismissed():
                if dismissed.casefold() in known:
                    self._conn.execute(
                        "DELETE FROM dismissed_suggestions WHERE word = ?", (dismissed,)
                    )
        return added, skipped, invalid

    def _put(self, word: str, forms: list[str], source: str) -> Entry:
        if source == "learned" and (not target_term(word) or any(not accepted(word, form) for form in forms)):
            raise ValueError("Automatic entries must be uncommon single terms")
        row = self._conn.execute(
            "SELECT id, word, misheard, source FROM dictionary WHERE word = ?", (word,)
        ).fetchone()
        if row is None:
            cursor = self._conn.execute(
                "INSERT INTO dictionary (word, misheard, source, created_at_ms)"
                " VALUES (?, ?, ?, ?)",
                (word, json.dumps(forms, ensure_ascii=False), source, self._now_ms()),
            )
            return Entry(id=cursor.lastrowid, word=word, misheard=forms, source=source)
        entry = _to_entry(row)
        merged = entry.misheard + [form for form in forms if form not in entry.misheard]
        if merged != entry.misheard:
            self._conn.execute(
                "UPDATE dictionary SET misheard = ? WHERE id = ?",
                (json.dumps(merged, ensure_ascii=False), entry.id),
            )
            entry.misheard = merged
        return entry

    def list(self) -> list[Entry]:
        rows = self._conn.execute(
            "SELECT id, word, misheard, source FROM dictionary ORDER BY created_at_ms DESC, id DESC"
        )
        return [_to_entry(row) for row in rows]

    def delete(self, id: int) -> bool:
        with self._conn:
            row = self._conn.execute(
                "SELECT word, source, misheard FROM dictionary WHERE id = ?", (id,)
            ).fetchone()
            cursor = self._conn.execute("DELETE FROM dictionary WHERE id = ?", (id,))
            if row is not None and row["source"] == "learned":
                key = replacement_key(row["word"])
                self._conn.execute(
                    "UPDATE dictionary_evidence SET status = ?, updated_at_ms = ? WHERE word_key = ?",
                    (_BLOCKED, self._now_ms(), key),
                )
                for form in json.loads(row["misheard"]):
                    if self._evidence(key, replacement_key(form)) is None:
                        self._set_evidence(key, replacement_key(form), form, 1, _BLOCKED)
                self._conn.execute(
                    "INSERT OR IGNORE INTO dismissed_suggestions (word) VALUES (?)", (row["word"],)
                )
            elif row is not None:
                self._conn.execute(
                    "DELETE FROM dictionary_evidence WHERE word_key = ? AND status != ?",
                    (replacement_key(row["word"]), _BLOCKED),
                )
        return cursor.rowcount > 0

    def learn_pair(self, word: str, misheard: str, *, before: dict[str, dict] | None = None) -> Learned:
        word, misheard = word.strip(), misheard.strip()
        if not word or not misheard or word.casefold() == misheard.casefold():
            return Learned.NOTHING
        entries = self.list()
        word_key, form_key = replacement_key(word), replacement_key(misheard)
        by_key: dict[str, Entry] = {}
        for entry in entries:
            by_key.setdefault(replacement_key(entry.word), entry)

        undone = self._evidence(form_key, word_key)
        if undone is not None and undone["status"] != _BLOCKED and form_key in by_key:
            self._withdraw(by_key[form_key], word_key)
            return Learned.REVERTED
        if not accepted(word, misheard):
            return Learned.NOTHING
        own = self._evidence(word_key, form_key)
        if own is not None and own["status"] == _BLOCKED:
            return Learned.NOTHING
        withdrawn = by_key.get(form_key)
        if withdrawn is not None and any(
            entry.source != "learned" for entry in entries if replacement_key(entry.word) == form_key
        ):
            return Learned.NOTHING
        owners = self._form_owners(entries)
        if word_key in owners or owners.get(form_key, word_key) != word_key:
            return Learned.NOTHING
        known = by_key.get(word_key)
        if known is not None and form_key in {replacement_key(form) for form in known.misheard}:
            return Learned.NOTHING

        spelled = word if known is None else known.word
        form = misheard if own is None else own["form"]
        if withdrawn is not None:
            entries.remove(withdrawn)
        sightings = (0 if own is None else own["count"]) + 1
        rule = (
            sightings >= RULE_AFTER_SIGHTINGS
            and may_become_rule(spelled, form)
            and _keeps_replacements_working(entries, known, spelled, form)
        )
        if before is not None:
            if word_key not in before:
                before[word_key] = self.learning_snapshot(spelled)
            if withdrawn is not None and form_key not in before:
                before[form_key] = self.learning_snapshot(withdrawn.word)
        with self._conn:
            self._put(spelled, [form] if rule else [], "learned")
            self._set_evidence(word_key, form_key, form, sightings, _RULE if rule else _PENDING)
            if withdrawn is not None:
                self._conn.execute("DELETE FROM dictionary WHERE id = ?", (withdrawn.id,))
                self._conn.execute(
                    "DELETE FROM dictionary_evidence WHERE word_key = ? AND status != ?", (form_key, _BLOCKED)
                )
            self._conn.execute("DELETE FROM dismissed_suggestions WHERE word = ? COLLATE NOCASE", (spelled,))
        if rule:
            return Learned.RULE
        return Learned.TERM if known is None else Learned.PENDING

    def learning_snapshot(self, word: str) -> dict:
        key = replacement_key(word)
        row = next((row for row in self._conn.execute("SELECT * FROM dictionary")
                    if replacement_key(row["word"]) == key), None)
        evidence = self._conn.execute("SELECT * FROM dictionary_evidence WHERE word_key = ?", (key,)).fetchall()
        dismissed = self._conn.execute(
            "SELECT word FROM dismissed_suggestions WHERE word = ? COLLATE NOCASE ORDER BY word", (word,)
        )
        return {
            "word": row["word"] if row else word, "row": dict(row) if row else None,
            "evidence": [dict(e) for e in evidence], "dismissed": [dict(d) for d in dismissed],
        }

    def remember_learning(self, before: list[dict], *, hold: bool = False) -> str:
        token = secrets.token_urlsafe(24)
        changes = [{"before": item, "after": self.learning_snapshot(item["word"])} for item in before]
        if hold:
            self._held_learning_undo[token] = changes
            return token
        now = time.monotonic()
        self._learning_undo = {k: v for k, v in self._learning_undo.items() if now - v[0] < 600}
        self._learning_undo[token] = (now, changes)
        if len(self._learning_undo) > 64:
            del self._learning_undo[next(iter(self._learning_undo))]
        return token

    def discard_learning_undo(self, token: str) -> None:
        self._held_learning_undo.pop(token, None)
        self._learning_undo.pop(token, None)

    def undo_learning(self, token: str) -> bool:
        changes = self._held_learning_undo.pop(token, None)
        if changes is None:
            batch = self._learning_undo.pop(token, None)
            if batch is None or time.monotonic() - batch[0] >= 600:
                return False
            changes = batch[1]
        restorable = [item for item in changes if self.learning_snapshot(item["after"]["word"]) == item["after"]]
        if len(restorable) != len(changes) and any(item["after"]["row"] is None for item in changes):
            return False
        with self._conn:
            for item in restorable:
                after = item["after"]
                key = replacement_key(after["word"])
                self._conn.execute("DELETE FROM dictionary WHERE word = ?", (after["word"],))
                self._conn.execute("DELETE FROM dictionary_evidence WHERE word_key = ?", (key,))
                self._conn.execute("DELETE FROM dismissed_suggestions WHERE word = ? COLLATE NOCASE", (after["word"],))
            for item in restorable:
                before = item["before"]
                entry = before["row"]
                if entry and self._conn.execute("SELECT 1 FROM dictionary WHERE id = ?", (entry["id"],)).fetchone():
                    entry = {**entry, "id": None}
                for table, rows in (
                    ("dictionary", [entry] if entry else []),
                    ("dictionary_evidence", before["evidence"]),
                    ("dismissed_suggestions", before["dismissed"]),
                ):
                    for row in rows:
                        columns = ",".join(row)
                        placeholders = ",".join("?" for _ in row)
                        self._conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(row.values()))
        return bool(restorable)

    def _evidence(self, word_key: str, form_key: str) -> sqlite3.Row | None:
        return self._conn.execute(
            "SELECT form, count, status FROM dictionary_evidence"
            " WHERE word_key = ? AND form_key = ?",
            (word_key, form_key),
        ).fetchone()

    def _set_evidence(
        self, word_key: str, form_key: str, form: str, count: int, status: str
    ) -> None:
        self._conn.execute(
            "INSERT INTO dictionary_evidence (word_key, form_key, form, count, status,"
            " updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(word_key, form_key) DO UPDATE SET form = excluded.form,"
            " count = excluded.count, status = excluded.status,"
            " updated_at_ms = excluded.updated_at_ms",
            (word_key, form_key, form, count, status, self._now_ms()),
        )

    def _form_owners(self, entries: Sequence[Entry]) -> dict[str, str]:
        owners: dict[str, str] = {}
        for entry in entries:
            for form in entry.misheard:
                owners.setdefault(replacement_key(form), replacement_key(entry.word))
        rows = self._conn.execute(
            "SELECT word_key, form_key FROM dictionary_evidence WHERE status = ?", (_PENDING,)
        )
        for row in rows:
            owners.setdefault(row["form_key"], row["word_key"])
        return owners

    def _withdraw(self, entry: Entry, form_key: str) -> None:
        kept = [form for form in entry.misheard if replacement_key(form) != form_key]
        with self._conn:
            if kept != entry.misheard:
                self._conn.execute(
                    "UPDATE dictionary SET misheard = ? WHERE id = ?",
                    (json.dumps(kept, ensure_ascii=False), entry.id),
                )
            self._conn.execute(
                "UPDATE dictionary_evidence SET status = ?, updated_at_ms = ?"
                " WHERE word_key = ? AND form_key = ?",
                (_BLOCKED, self._now_ms(), replacement_key(entry.word), form_key),
            )

    def hint_words(self) -> list[str]:
        entries = sorted(self.list(), key=lambda entry: entry.source == "learned")
        return [entry.word for entry in entries]

    def hint_forms(self) -> list[tuple[str, str]]:
        entries = self.list()
        words = {replacement_key(entry.word): entry.word for entry in entries}
        known = {replacement_key(form) for entry in entries for form in entry.misheard}
        rows = self._conn.execute(
            "SELECT word_key, form_key, form FROM dictionary_evidence WHERE status = ?"
            " ORDER BY updated_at_ms DESC, rowid DESC",
            (_PENDING,),
        )
        hints = [
            (row["form"], words[row["word_key"]])
            for row in rows
            if row["word_key"] in words and row["form_key"] not in known
        ]
        return _rules(entries) + hints

    def replacements(self) -> list[tuple[str, str]]:
        return _rules(self.list())

    def dismissed(self) -> set[str]:
        rows = self._conn.execute("SELECT word FROM dismissed_suggestions")
        return {row["word"] for row in rows}
