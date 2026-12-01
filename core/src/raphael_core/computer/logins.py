"""Vault references for private page filling."""

# Adapted from third-party code under Apache-2.0, with changes; see core/packaging/licenses/NOTICES.md.
import hashlib
import json
import re
from urllib.parse import urlsplit


PLACEHOLDER = "[private]"
# A long value cut by a limit leaves its head at the end of a text, or its tail at the start of the next one.
EDGE_VALUE, EDGE_PART = 12, 6
PROGRAM_KEY_REDACT_MIN = 4
ANYWHERE_MIN = 6
CREDENTIAL_FIELDS = frozenset({"password", "value", "number", "cvc"})


def redactable_program_key(value):
    """Program keys of three characters or fewer are valid but would match ordinary text if scrubbed."""
    return isinstance(value, str) and len(value) >= PROGRAM_KEY_REDACT_MIN


def _standing_alone(representation):
    return re.compile("(?<![A-Za-z0-9])" + re.escape(representation) + "(?![A-Za-z0-9])")


def redact_values(values, text):
    """`text` with every one of `values` replaced by a placeholder, whole or cut at either end of the text. A value shorter
    than `ANYWHERE_MIN` is replaced only where it stands alone, never inside a longer word or number."""
    for value in sorted(values, key=len, reverse=True):
        for representation in {value, json.dumps(value)[1:-1], json.dumps(value, ensure_ascii=False)[1:-1]}:
            if len(value) >= ANYWHERE_MIN:
                text = text.replace(representation, PLACEHOLDER)
            else:
                text = _standing_alone(representation).sub(PLACEHOLDER, text)
        if len(value) >= EDGE_VALUE:
            for size in range(len(value) - 1, EDGE_PART - 1, -1):
                if text.endswith(value[:size]):
                    text = text[:-size] + PLACEHOLDER
                    break
            for size in range(len(value) - 1, EDGE_PART - 1, -1):
                if text.startswith(value[-size:]):
                    text = PLACEHOLDER + text[size:]
                    break
    return text


def origin(site):
    try:
        url = urlsplit(site)
        if url.scheme != "https" or not url.hostname or url.username or url.password or url.port not in (None, 443):
            raise ValueError()
        return "https://" + url.hostname.encode("idna").decode().lower()
    except (TypeError, UnicodeError, ValueError):
        raise ValueError("https_origin_required") from None


class LoginVault:
    def __init__(self, vault, *, conn=None):
        self.vault, self.conn = vault, conn
        self.values = {}
        self.credential_values = set()

    def reference(self, member, site):
        identifier = hashlib.sha256(f"{member}:{origin(site)}".encode()).hexdigest()
        self.values.setdefault(member, set())
        return identifier

    def save(self, reference, value, *, member=None, site=None):
        if member is not None and reference != self.reference(member, site):
            raise ValueError("wrong_login")
        try:
            data = json.loads(value)
            if set(data) != {"username", "password"} or any(not isinstance(data[key], str) or not data[key] or len(data[key]) > 400 for key in data):
                raise ValueError()
        except (ValueError, TypeError):
            raise ValueError("invalid_login") from None
        self.vault.set("computer-login:" + reference, value)
        if self.conn is not None and member is not None:
            with self.conn:
                self.conn.execute("INSERT OR REPLACE INTO computer_logins(member_id, origin, reference) VALUES (?, ?, ?)",
                                  (member, origin(site), reference))

    def references(self, member=None):
        if self.conn is None:
            return []
        return self.conn.execute("SELECT member_id, origin, reference FROM computer_logins" +
                                 (" WHERE member_id=?" if member is not None else ""),
                                 (member,) if member is not None else ()).fetchall()

    def load(self, member, site, reference):
        if reference != self.reference(member, site):
            raise ValueError("wrong_login")
        value = self.vault.get("computer-login:" + reference)
        if not value:
            raise ValueError("login_missing")
        try:
            data = json.loads(value)
            if set(data) != {"username", "password"} or any(not isinstance(data[key], str) or not data[key] for key in data):
                raise ValueError()
        except (TypeError, ValueError):
            raise ValueError("invalid_login") from None
        self.values.setdefault(member, set()).update(data.values())
        self.remember_credentials(data)
        return data

    def remember_credentials(self, values):
        self.credential_values.update(value for field, value in values.items()
                                      if field in CREDENTIAL_FIELDS and redactable_program_key(value))

    def redact(self, member, text):
        return redact_values(self.values.get(member, ()), text)

    def redact_credentials(self, text):
        return redact_values(self.credential_values, text)
