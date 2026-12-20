from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import csv
import io
import json
import logging
import re
import time
import uuid

from .logins import LoginVault, origin, redact_values, redactable_program_key
from ..protocol import invalid_params


FIELDS = {"login": ("username", "password"), "contact": ("name", "address", "phone", "email"),
          "card": ("name", "number", "expiry", "cvc")}
logger = logging.getLogger(__name__)

KEY_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
KEYS_SCHEMA = {"type": "array", "items": {"type": "string", "pattern": f"^{KEY_NAME.pattern}$"}, "maxItems": 8}
KEY_REFUSED = frozenset(("PATH", "HOME", "USER", "LOGNAME", "SHELL", "SH", "PWD", "OLDPWD", "TZ", "LANG", "TERM", "IFS", "ENV",
                         "PS1", "PS4", "DISPLAY", "XAUTHORITY", "TMPDIR"))
KEY_REFUSED_PREFIXES = ("LD_", "DYLD_", "BASH", "VNC_", "RAPHAEL_", "CUA_")
PLAIN = "plain"


NOT_SECRET_WORDS = frozenset(("USER", "USERNAME", "LOGIN", "EMAIL", "MAIL", "ACCOUNT", "ORG", "ORGANIZATION",
                              "WORKSPACE", "TENANT", "REGION", "PROJECT", "SITE", "DOMAIN"))


def no_secret_name(name):
    return isinstance(name, str) and name.upper().rsplit("_", 1)[-1] in NOT_SECRET_WORDS


def missing_key_text(names):
    return (f"No saved key named {', '.join(names)}. Call request_secret with key and purpose, then end the turn. "
            "Once saved, retry with keys in local_exec (vm_exec only on the Docker computer).")


def key_name_ok(name):
    if not isinstance(name, str) or KEY_NAME.fullmatch(name) is None:
        return False
    upper = name.upper()
    return upper not in KEY_REFUSED and not upper.startswith(KEY_REFUSED_PREFIXES)


def payment_question(arguments, language):
    label, site, amount = (str(arguments.get(key, "")) for key in ("label", "site", "amount"))
    return with_ui_words({"zh-TW": f"允許使用「{label}」在 {site} 填入付款資料？金額：{amount or '頁面未顯示'}。最後付款由你完成。",
            "ja": f"{site} で「{label}」を入力しますか？金額：{amount or '表示なし'}。最後の支払いはあなたが行います。", "en": f"Allow {label} to fill payment details at {site}? Amount: {amount or 'not shown'}. You complete the final payment."}, lambda _ui_language: ui_word('Allow {p0} to fill payment details at {p1}? Amount: {p2}. You complete the final payment.', _ui_language).format(p0=label, p1=site, p2=amount or ui_word('not shown', _ui_language))).get(language,
            f"Allow {label} to fill payment details at {site}? Amount: {amount or 'not shown'}. You complete the final payment.")


class VaultEntries(LoginVault):
    def __init__(self, vault, *, conn):
        super().__init__(vault, conn=conn)
        self.previews = {}
        self.preview_timer = None
        self.credentials_loaded, self.loaded = False, set()
        self._clean_duplicate_keys()

    def entries(self):
        return [{key: row[key] for key in ("id", "kind", "label", "hint", "origin")}
                for row in self.conn.execute("SELECT * FROM vault_entries ORDER BY label,id")]

    def _keys(self, name=None):
        query = "SELECT * FROM vault_entries WHERE kind='key'"
        if name is None:
            return self.conn.execute(query + " ORDER BY rowid DESC").fetchall()
        return self.conn.execute(query + " AND label=? ORDER BY rowid DESC", (name,)).fetchall()

    def key_entry(self, name):
        return next(iter(self._keys(name)), None) if key_name_ok(name) else None

    def has_key(self, name):
        row = self.key_entry(name)
        return row is not None and self.vault.has(row["credential"])

    def _clean_duplicate_keys(self):
        seen = set()
        removed = failed = 0
        for row in self._keys():
            if row["label"] not in seen:
                seen.add(row["label"])
                continue
            try:
                self.remove(row["id"])
                removed += 1
            except Exception:
                failed += 1
        if removed or failed:
            logger.info("Duplicate vault keys removed: %d; pending retry: %d", removed, failed)

    def _remove_older_keys(self, name, expected):
        rows = self._keys(name) if key_name_ok(name) else []
        if not rows or rows[0]["id"] != expected:
            return False
        for row in reversed(rows[1:]):
            self.remove(row["id"])
        return True

    def remove_key(self, name, *, expected):
        if not self._remove_older_keys(name, expected):
            return False
        self.remove(expected)
        return True

    def put_key(self, member, name, purpose, value, *, secret=True):
        if not key_name_ok(name) or not isinstance(purpose, str) or len(purpose) > 240 or "\n" in purpose or "\r" in purpose:
            raise ValueError("invalid_key")
        if not isinstance(value, str) or not value or value != value.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
            raise ValueError("invalid_key")
        values = {"value": value}
        identifier = uuid.uuid4().hex
        credential = "computer-entry:" + identifier
        encoded = json.dumps(values, ensure_ascii=False)
        old = [row["id"] for row in self._keys(name)]
        self.vault.set(credential, encoded)
        try:
            with self.conn:
                self.conn.execute("INSERT INTO vault_entries(id,kind,label,hint,origin,credential) VALUES (?,?,?,?,?,?)",
                                  (identifier, "key", name, purpose.strip(), "" if secret else PLAIN, credential))
        except Exception:
            self.vault.delete(credential)
            raise
        if secret and redactable_program_key(value):
            for holder in {member, *self.values}:
                self.remember(holder, values)
        for stale in reversed(old):
            self.remove(stale)
        return identifier

    def key_values(self, member, names):
        found, missing = {}, []
        for name in dict.fromkeys(names):
            row = self.key_entry(name)
            try:
                values = json.loads(self.vault.get(row["credential"]) or "null") if row else None
            except (TypeError, ValueError):
                values = None
            if not isinstance(values, dict) or not isinstance(values.get("value"), str) or not values["value"]:
                missing.append(name)
                continue
            if row["origin"] != PLAIN and redactable_program_key(values["value"]):
                self.remember(member, values)
            found[name] = values["value"]
        return found, missing

    def choices(self):
        return [{key: row[key] for key in ("id", "kind", "label", "hint")} for row in self.entries()]

    def put(self, params):
        kind, label, hint = params.get("kind"), params.get("label"), params.get("hint", "")
        values = params.get("values")
        if (kind not in FIELDS or not isinstance(label, str) or not label.strip() or len(label) > 200
                or not isinstance(hint, str) or len(hint) > 240 or "\n" in hint or "\r" in hint):
            raise ValueError("invalid_entry")
        if not isinstance(values, dict) or set(values) != set(FIELDS[kind]) or any(not isinstance(v, str) or len(v) > 400 for v in values.values()):
            raise ValueError("invalid_values")
        if kind == "login" and not all(values.values()) or kind != "login" and not any(values.values()):
            raise ValueError("empty_values")
        site = origin(params.get("origin")) if kind == "login" else ""
        identifier = uuid.uuid4().hex
        credential = "computer-entry:" + identifier
        encoded = json.dumps(values, ensure_ascii=False)
        if len(encoded.encode("utf-16-le")) > 2000:
            raise ValueError("entry_too_large")
        self.vault.set(credential, encoded)
        try:
            with self.conn:
                self.conn.execute("INSERT INTO vault_entries(id,kind,label,hint,origin,credential) VALUES (?,?,?,?,?,?)",
                                  (identifier, kind, label.strip(), hint.strip(), site, credential))
        except Exception:
            self.vault.delete(credential)
            raise
        self.remember_credentials(values)
        for member in list(self.values):
            self.remember(member, values)
        return identifier

    def remember(self, member, values):
        self.values.setdefault(member, set()).update(v for v in values.values() if v)
        self.remember_credentials(values)

    def plan_values(self, identifier, values, *, exact=False):
        row = self.conn.execute("SELECT kind,origin,credential FROM vault_entries WHERE id=?", (identifier,)).fetchone()
        if row is None:
            raise ValueError("entry_missing")
        kind = row["kind"]
        fields = ("value",) if kind == "key" else FIELDS.get(kind)
        if (fields is None or not isinstance(values, dict) or not set(values) <= set(fields)
                or any(not isinstance(v, str) for v in values.values()) or exact and set(values) != set(fields)):
            raise ValueError("invalid_values")
        given = dict(values) if exact else {field: v for field, v in values.items() if v}
        if not given:
            return None
        if kind == "key":
            value = given["value"]
            if exact and not value or value != value.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
                raise ValueError("invalid_key")
        elif any(len(v) > 400 for v in given.values()):
            raise ValueError("invalid_values")
        raw = self.vault.get(row["credential"])
        try:
            current = json.loads(raw) if raw else None
        except (TypeError, ValueError):
            current = None
        if not isinstance(current, dict) or set(current) != set(fields) or any(not isinstance(v, str) for v in current.values()):
            raise ValueError("invalid_entry")
        merged = current | given
        if kind == "login" and not all(merged.values()) or kind not in ("login", "key") and not any(merged.values()):
            raise ValueError("empty_values")
        encoded = json.dumps(merged, ensure_ascii=False)
        if kind != "key" and len(encoded.encode("utf-16-le")) > 2000:
            raise ValueError("entry_too_large")
        scrub = row["origin"] != PLAIN and (kind != "key" or redactable_program_key(merged["value"]))
        return {"credential": row["credential"], "previous": raw, "encoded": encoded, "values": merged, "scrub": scrub}

    def reveal(self, identifier):
        row = self.conn.execute("SELECT kind,credential FROM vault_entries WHERE id=?", (identifier,)).fetchone()
        if row is None:
            raise ValueError("entry_missing")
        fields = ("value",) if row["kind"] == "key" else FIELDS.get(row["kind"])
        raw = self.vault.get(row["credential"])
        try:
            values = json.loads(raw) if raw else None
        except (TypeError, ValueError):
            values = None
        if fields is None or not isinstance(values, dict) or set(values) != set(fields) or any(not isinstance(v, str) for v in values.values()):
            raise ValueError("invalid_entry")
        return {field: values[field] for field in fields}

    def apply_values(self, plan):
        self.vault.set(plan["credential"], plan["encoded"])

    def revert_values(self, plan):
        try:
            self.vault.set(plan["credential"], plan["previous"])
        except Exception:
            logger.warning("A vault value could not be restored after a failed update")

    def scrub_values(self, plan):
        if plan["scrub"]:
            self.remember_credentials(plan["values"])
            for holder in list(self.values):
                self.remember(holder, plan["values"])

    def entry(self, member, reference, kind):
        row = self.conn.execute("SELECT * FROM vault_entries WHERE id=? AND kind=?", (reference, kind)).fetchone()
        if row is None:
            raise ValueError("entry_missing")
        raw = self.vault.get(row["credential"])
        values = json.loads(raw) if raw else None
        if not isinstance(values, dict) or set(values) != set(FIELDS[kind]) or any(not isinstance(v, str) for v in values.values()):
            raise ValueError("invalid_entry")
        self.remember(member, values)
        return row, values

    def preload(self, member):
        loaded = True
        if member is not None:
            self.values.setdefault(member, set())
        for row in self.conn.execute("SELECT kind,credential FROM vault_entries WHERE origin IS NOT ?", (PLAIN,)):
            try:
                raw = self.vault.get(row["credential"])
                if not raw:
                    continue
                values = json.loads(raw)
                if row["kind"] != "key" or redactable_program_key(values.get("value")):
                    if member is None:
                        self.remember_credentials(values)
                    else:
                        self.remember(member, values)
            except Exception:
                loaded = False
        self.credentials_loaded = loaded
        (self.loaded.add if loaded else self.loaded.discard)(member)

    def prepare_credential_redaction(self):
        if not self.credentials_loaded:
            self.preload(None)

    def withholding(self):
        for _ in range(2):
            self.prepare_credential_redaction()
        values = frozenset(self.credential_values)
        return lambda text: redact_values(values, text) if values else text

    def load(self, member, site, reference):
        row = self.conn.execute("SELECT origin FROM vault_entries WHERE id=?", (reference,)).fetchone()
        if row is None:
            return super().load(member, site, reference)
        row, values = self.entry(member, reference, "login")
        if row["origin"] != origin(site):
            raise ValueError("wrong_login")
        return values

    def save(self, reference, value, *, member=None, site=None):
        super().save(reference, value, member=member, site=site)
        if member is not None:
            with self.conn:
                self.conn.execute("INSERT OR IGNORE INTO vault_entries(id,kind,label,hint,origin,credential) VALUES (?,?,?,?,?,?)",
                                  (reference, "login", origin(site), "", origin(site), "computer-login:" + reference))

    def remove(self, identifier):
        row = self.conn.execute("SELECT credential FROM vault_entries WHERE id=?", (identifier,)).fetchone()
        if row:
            self.vault.delete(row[0])
            with self.conn:
                self.conn.execute("DELETE FROM vault_entries WHERE id=?", (identifier,))
                self.conn.execute("DELETE FROM computer_logins WHERE reference=?", (identifier,))

    def preview(self, text):
        self.previews = {k: v for k, v in self.previews.items() if v[0] > time.monotonic()}
        if not isinstance(text, str) or len(text) > 2_000_000:
            raise ValueError("invalid_csv")
        reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
        normalize = lambda key: key.casefold().replace(" ", "").replace("_", "")
        headers = {normalize(key) for key in reader.fieldnames or ()}
        if not ({"username", "password"} <= headers and headers & {"url", "website"}):
            raise ValueError("unsupported_csv")
        candidates, rejected = [], 0
        for index, row in enumerate(reader):
            if index >= 2000:
                raise ValueError("too_many_entries")
            try:
                row = {normalize(key): value for key, value in row.items() if key}
                site = origin(row.get("url") or row.get("website"))
                label = (row.get("name") or row.get("title") or site)[:200]
                values = {"username": row.get("username") or "", "password": row.get("password") or ""}
                if not all(values.values()) or any(len(v) > 400 for v in values.values()):
                    raise ValueError()
                candidates.append({"label": label, "origin": site, "kind": "login", "values": values})
            except (ValueError, TypeError):
                rejected += 1
        token = uuid.uuid4().hex
        self.previews = {token: (time.monotonic() + 600, candidates)}
        if self.preview_timer:
            self.preview_timer.cancel()
        try:
            self.preview_timer = asyncio.get_running_loop().call_later(600, lambda: self.previews.pop(token, None))
        except RuntimeError:
            self.preview_timer = None
        return {"token": token, "entries": [{"id": i, "label": r["label"], "origin": r["origin"]} for i, r in enumerate(candidates)], "rejected": rejected}

    def register(self, router):
        async def listing(p):
            return {"entries": self.entries()}
        async def write(p):
            try:
                identifier = self.put(p)
                return {"id": identifier}
            except Exception:
                raise invalid_params("vault_entry") from None
        async def remove(p):
            try:
                identifier = p.get("id")
                key = self.conn.execute("SELECT label FROM vault_entries WHERE id=? AND kind='key'", (identifier,)).fetchone()
                if key:
                    self._remove_older_keys(key["label"], identifier)
                self.remove(identifier)
                return {"removed": True}
            except Exception:
                raise invalid_params("vault_entry") from None
        async def update(p):
            row = next((r for r in self.entries() if r["id"] == p.get("id")), None)
            label, hint = p.get("label"), p.get("hint", "")
            plan, metadata = None, True
            if p.get("values") is not None:
                try:
                    if not isinstance(p.get("exact", False), bool):
                        raise ValueError("invalid_values")
                    plan = self.plan_values(p.get("id"), p["values"], exact=p.get("exact", False))
                except Exception:
                    raise invalid_params("vault_values") from None
                metadata = any(key in p for key in ("label", "hint"))
            if metadata:
                if row and row["kind"] == "key":
                    if not key_name_ok(label) or (label != row["label"] and self.key_entry(label) is not None):
                        raise invalid_params("vault_metadata")
                if (not row or not isinstance(label, str) or not label.strip() or len(label) > 200
                        or not isinstance(hint, str) or len(hint) > 240 or "\n" in hint or "\r" in hint):
                    raise invalid_params("vault_metadata")
            if plan:
                try:
                    self.apply_values(plan)
                except Exception:
                    raise invalid_params("vault_values") from None
            if metadata:
                try:
                    if row["kind"] == "key" and row["label"] != label:
                        self._remove_older_keys(row["label"], row["id"])
                    with self.conn:
                        self.conn.execute("UPDATE vault_entries SET label=?,hint=? WHERE id=?",
                                          (label.strip(), hint.strip(), row["id"]))
                except Exception:
                    if plan:
                        self.revert_values(plan)
                    raise invalid_params("vault_metadata") from None
            if plan:
                self.scrub_values(plan)
            return {"updated": True}
        async def reveal(p):
            try:
                return {"values": self.reveal(p.get("id"))}
            except Exception:
                raise invalid_params("vault_values") from None
        async def preview(p):
            try:
                return self.preview(p.get("csv"))
            except Exception:
                raise invalid_params("vault_csv") from None
        async def cancel(p):
            self.previews.pop(p.get("token"), None)
            return {"cancelled": True}
        async def confirm(p):
            preview = self.previews.pop(p.get("token"), None)
            selected = p.get("ids")
            if not preview or preview[0] <= time.monotonic() or not isinstance(selected, list) or not all(type(i) is int and 0 <= i < len(preview[1]) for i in selected):
                raise invalid_params("vault_preview")
            saved = 0
            for index in dict.fromkeys(selected):
                try:
                    self.put(preview[1][index])
                    saved += 1
                except Exception:
                    break
            return {"saved": saved, "remaining": len(set(selected)) - saved}
        for name, handler in {"list": listing, "add": write, "update": update, "reveal": reveal, "remove": remove, "preview": preview,
                              "cancel": cancel, "import": confirm}.items():
            router.register("vault." + name, handler)
