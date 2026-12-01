"""Owner-managed metadata and transient import previews; private values stay in the OS vault."""

from raphael_core.ui_words import ui_word, with_ui_words
import asyncio
import csv
import io
import json
import logging
import re
import time
import uuid

from .logins import LoginVault, origin, redactable_program_key
from ..integrations.vault import SecretTooLong
from ..protocol import invalid_params


FIELDS = {"login": ("username", "password"), "contact": ("name", "address", "phone", "email"),
          "card": ("name", "number", "expiry", "cvc")}
logger = logging.getLogger(__name__)

# A key the owner pasted on a card for a program in a member's computer: the entry's label is the environment
# variable's name, its hint what the key is for, and the value is its one private field. It is made only by
# `put_key` (the card), never by the generic `put`, and is read only by `key_values` (a command's environment).
KEY_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
# Names a command's program or the shell itself reads for something else; a key is never given under one of them.
KEY_REFUSED = frozenset(("PATH", "HOME", "USER", "LOGNAME", "SHELL", "SH", "PWD", "OLDPWD", "TZ", "LANG", "TERM", "IFS", "ENV",
                         "PS1", "PS4", "DISPLAY", "XAUTHORITY", "TMPDIR"))
KEY_REFUSED_PREFIXES = ("LD_", "DYLD_", "BASH", "VNC_", "RAPHAEL_", "CUA_")
# A key the owner marked as no secret (#281), kept in the entry's origin column, which a key leaves empty otherwise.
PLAIN = "plain"


# The last word of a variable that names no secret: a user name, an e-mail, a site. A member asks the owner for such a
# value in the conversation and passes it to its program itself; the vault and its cards are for secrets only (#281).
NOT_SECRET_WORDS = frozenset(("USER", "USERNAME", "LOGIN", "EMAIL", "MAIL", "ACCOUNT", "ORG", "ORGANIZATION",
                              "WORKSPACE", "TENANT", "REGION", "PROJECT", "SITE", "DOMAIN"))


def no_secret_name(name):
    """Whether `name` is a variable for a value that is no secret (JIRA_USERNAME, SMTP_USER, JIRA_EMAIL, ATLASSIAN_SITE)."""
    return isinstance(name, str) and name.upper().rsplit("_", 1)[-1] in NOT_SECRET_WORDS


def key_name_ok(name):
    if not isinstance(name, str) or KEY_NAME.fullmatch(name) is None:
        return False
    upper = name.upper()
    return upper not in KEY_REFUSED and not upper.startswith(KEY_REFUSED_PREFIXES)


def _scope(row):
    members = json.loads(row["members"])
    return "all" if members == "all" else frozenset(members)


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
        self._clean_duplicate_keys()

    def entries(self, member=None):
        rows = []
        for row in self.conn.execute("SELECT * FROM vault_entries ORDER BY label,id"):
            members = json.loads(row["members"])
            if member is None or members == "all" or member in members:
                rows.append({key: row[key] for key in ("id", "kind", "label", "hint", "origin")} | {"members": members})
        return rows

    def _keys(self, name=None):
        # Key saves append rows. The id is random, so insertion order is the order of rotation.
        query = "SELECT * FROM vault_entries WHERE kind='key'"
        if name is None:
            return self.conn.execute(query + " ORDER BY rowid DESC").fetchall()
        return self.conn.execute(query + " AND label=? ORDER BY rowid DESC", (name,)).fetchall()

    def key_entry(self, member, name):
        """The newest saved key of this name the member is allowed to use."""
        return next((row for row in self._keys(name) if (scope := _scope(row)) == "all" or member in scope), None)

    def has_key(self, member, name):
        row = self.key_entry(member, name)
        return row is not None and self.vault.has(row["credential"])

    def _clean_duplicate_keys(self):
        seen = set()
        removed = failed = 0
        for row in self._keys():
            group = row["label"], _scope(row)
            if group not in seen:
                seen.add(group)
                continue
            try:
                self.remove(row["id"])
                removed += 1
            except Exception:
                # Keep the metadata so the next startup can retry deleting the credential.
                failed += 1
        if removed or failed:
            logger.info("Duplicate vault keys removed: %d; pending retry: %d", removed, failed)

    def private_key_entry(self, member, name):
        if not key_name_ok(name):
            raise ValueError("invalid_key")
        current = self.key_entry(member, name)
        return current if current is not None and _scope(current) == {member} else None

    def remove_member_key(self, member, name, *, expected):
        """Delete the approved private key and older copies of its scope."""
        current = self.private_key_entry(member, name)
        if current is None or current["id"] != expected:
            return False
        # Keep the newest until last so an interrupted deletion cannot expose an older copy.
        for row in reversed(self._keys(name)):
            if _scope(row) == {member}:
                self.remove(row["id"])
        return True

    def put_key(self, member, name, purpose, value, *, secret=True):
        """Keep the key `name` of this member (a new value replaces the old one) in the OS vault; `purpose` is the
        short line the owner reads beside it. The value is available to programs even when it is too short to scrub.
        Secret values of four characters or more are registered for scrubbing immediately. Values the owner marked
        as no secret (`secret=False`) are kept and passed to programs without registering them for scrubbing (#281)."""
        if not key_name_ok(name) or not isinstance(purpose, str) or len(purpose) > 240 or "\n" in purpose or "\r" in purpose:
            raise ValueError("invalid_key")
        if not isinstance(value, str) or not value or value != value.strip() or any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
            raise ValueError("invalid_key")
        values = {"value": value}
        identifier = uuid.uuid4().hex
        credential = "computer-entry:" + identifier
        encoded = json.dumps(values, ensure_ascii=False)
        if len(encoded.encode("utf-16-le")) > 2000:
            raise SecretTooLong("The key is longer than the Credential Manager can hold")
        current = self.key_entry(member, name)
        members = current["members"] if current is not None else json.dumps([member])
        scope = _scope(current) if current is not None else {member}
        old = [row["id"] for row in self._keys(name) if _scope(row) == scope]
        self.vault.set(credential, encoded)
        try:
            with self.conn:
                self.conn.execute("INSERT INTO vault_entries VALUES (?,?,?,?,?,?,?)",
                                  (identifier, "key", name, purpose.strip(), "" if secret else PLAIN, members, credential))
        except Exception:
            self.vault.delete(credential)
            raise
        # Register the value for every member already reading from a shared computer.
        if secret and redactable_program_key(value):
            for holder in {member, *self.values}:
                self.remember(holder, values)
        for stale in reversed(old):
            self.remove(stale)
        return identifier

    def key_values(self, member, names):
        """(the values of the saved keys `names`, the names that are not saved or cannot be read). Nothing of a value is
        said but to the caller, which hands it to one process's environment."""
        found, missing = {}, []
        for name in dict.fromkeys(names):
            row = self.key_entry(member, name) if key_name_ok(name) else None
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

    def choices(self, member):
        return [{key: row[key] for key in ("id", "kind", "label", "hint")} for row in self.entries(member)]

    def put(self, params):
        kind, label, hint = params.get("kind"), params.get("label"), params.get("hint", "")
        members, values = params.get("members", "all"), params.get("values")
        if (kind not in FIELDS or not isinstance(label, str) or not label.strip() or len(label) > 200
                or not isinstance(hint, str) or len(hint) > 240 or "\n" in hint or "\r" in hint
                or not (members == "all" or isinstance(members, list) and members
                        and all(type(m) is int and m >= 0 for m in members))):
            raise ValueError("invalid_entry")
        if members != "all" and any(m != 0 and not self.conn.execute("SELECT 1 FROM members WHERE id=?", (m,)).fetchone() for m in members):
            raise ValueError("invalid_members")
        if not isinstance(values, dict) or set(values) != set(FIELDS[kind]) or any(not isinstance(v, str) or len(v) > 400 for v in values.values()):
            raise ValueError("invalid_values")
        if kind == "login" and not all(values.values()) or kind != "login" and not any(values.values()):
            raise ValueError("empty_values")
        site = origin(params.get("origin")) if kind == "login" else ""
        identifier = uuid.uuid4().hex
        credential = "computer-entry:" + identifier
        # Bound the encoded blob before any write to Windows Credential Manager.
        encoded = json.dumps(values, ensure_ascii=False)
        if len(encoded.encode("utf-16-le")) > 2000:
            raise ValueError("entry_too_large")
        self.vault.set(credential, encoded)
        try:
            with self.conn:
                self.conn.execute("INSERT INTO vault_entries VALUES (?,?,?,?,?,?,?)",
                                  (identifier, kind, label.strip(), hint.strip(), site, json.dumps(members), credential))
        except Exception:
            self.vault.delete(credential)
            raise
        # Existing readers may already have seen this computer; protect all later reads immediately.
        for member in list(self.values):
            self.remember(member, values)
        return identifier

    def remember(self, member, values):
        self.values.setdefault(member, set()).update(v for v in values.values() if v)
        self.remember_credentials(values)

    def plan_values(self, identifier, values, *, exact=False):
        """Check a change of the private values of one entry and return what `apply_values` writes, or None when the change
        names no new value. A field given as a non-empty string replaces that field; an empty string or a field left out
        keeps the current value. With `exact`, `values` is the entry's complete new set: every field of the kind is
        given, an empty string clears that field, and the result is checked as a new entry is. Nothing is written
        here, and no error carries a value."""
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
        if len(encoded.encode("utf-16-le")) > 2000:
            raise SecretTooLong("The value is longer than the Credential Manager can hold")
        # A key marked as no secret is never registered for scrubbing; a short secret key is kept but never scrubbed.
        scrub = row["origin"] != PLAIN and (kind != "key" or redactable_program_key(merged["value"]))
        return {"credential": row["credential"], "previous": raw, "encoded": encoded, "values": merged, "scrub": scrub}

    def reveal(self, identifier):
        """The entry's current private values, for the owner's Settings to show behind an eye (R-VAULT-07). Only the
        owner's RPC calls this: nothing reaches a model, no reader is told to scrub them, and no error carries a value."""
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
        """Write a checked change under the entry's own credential name."""
        self.vault.set(plan["credential"], plan["encoded"])

    def revert_values(self, plan):
        try:
            self.vault.set(plan["credential"], plan["previous"])
        except Exception:
            logger.warning("A vault value could not be restored after a failed update")

    def scrub_values(self, plan):
        """Existing readers may already have seen this computer; protect all later reads immediately. Values that were
        registered before stay registered, which only hides more."""
        if plan["scrub"]:
            for holder in list(self.values):
                self.remember(holder, plan["values"])

    def entry(self, member, reference, kind):
        row = self.conn.execute("SELECT * FROM vault_entries WHERE id=? AND kind=?", (reference, kind)).fetchone()
        if row is None:
            raise ValueError("entry_missing")
        members = json.loads(row["members"])
        if members != "all" and member not in members:
            raise ValueError("entry_denied")
        raw = self.vault.get(row["credential"])
        values = json.loads(raw) if raw else None
        if not isinstance(values, dict) or set(values) != set(FIELDS[kind]) or any(not isinstance(v, str) for v in values.values()):
            raise ValueError("invalid_entry")
        self.remember(member, values)
        return row, values

    def preload(self, member):
        # Shared desktop output can show any saved entry, including another member's data.
        for row in self.conn.execute("SELECT kind,credential FROM vault_entries WHERE origin IS NOT ?", (PLAIN,)):
            try:
                raw = self.vault.get(row["credential"])
                if raw:
                    values = json.loads(raw)
                    if row["kind"] != "key" or redactable_program_key(values.get("value")):
                        self.remember(member, values)
            except Exception:
                continue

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
                self.conn.execute("INSERT OR IGNORE INTO vault_entries VALUES (?,?,?,?,?,?,?)",
                                  (reference, "login", origin(site), "", origin(site), json.dumps([member]), "computer-login:" + reference))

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
        # A single owner preview replaces the previous one; no source bytes or filename are stored.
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
                self.remove(p.get("id"))
                return {"removed": True}
            except Exception:
                raise invalid_params("vault_entry") from None
        async def update(p):
            row = next((r for r in self.entries() if r["id"] == p.get("id")), None)
            label, hint, members = p.get("label"), p.get("hint", ""), p.get("members")
            # `values` (owner only: this RPC is never a model tool) changes private values; it may come alone or with the metadata.
            plan, metadata = None, True
            if p.get("values") is not None:
                try:
                    # `exact`: `values` is the entry's complete new set, so an emptied field is cleared; otherwise a subset is merged.
                    if not isinstance(p.get("exact", False), bool):
                        raise ValueError("invalid_values")
                    plan = self.plan_values(p.get("id"), p["values"], exact=p.get("exact", False))
                except Exception:
                    raise invalid_params("vault_values") from None
                metadata = any(key in p for key in ("label", "hint", "members"))
            if metadata:
                if row and row["kind"] == "key" and not key_name_ok(label):
                    raise invalid_params("vault_metadata")
                if (not row or not isinstance(label, str) or not label.strip() or len(label) > 200
                        or not isinstance(hint, str) or len(hint) > 240 or "\n" in hint or "\r" in hint
                        or not (members == "all" or isinstance(members, list) and members
                                and all(type(m) is int and m >= 0 and (m == 0 or self.conn.execute("SELECT 1 FROM members WHERE id=?", (m,)).fetchone()) for m in members))):
                    raise invalid_params("vault_metadata")
            # Everything is checked before the first write; a failed write of the values changes nothing.
            if plan:
                try:
                    self.apply_values(plan)
                except Exception:
                    raise invalid_params("vault_values") from None
            if metadata:
                try:
                    with self.conn:
                        self.conn.execute("UPDATE vault_entries SET label=?,hint=?,members=? WHERE id=?",
                                          (label.strip(), hint.strip(), json.dumps(members), row["id"]))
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
            # Partial OS failures report counts only, never echoing CSV values or exception text.
            for index in dict.fromkeys(selected):
                try:
                    self.put(preview[1][index] | {"members": p.get("members", "all")})
                    saved += 1
                except Exception:
                    break
            return {"saved": saved, "remaining": len(set(selected)) - saved}
        for name, handler in {"list": listing, "add": write, "update": update, "reveal": reveal, "remove": remove, "preview": preview,
                              "cancel": cancel, "import": confirm}.items():
            router.register("vault." + name, handler)
