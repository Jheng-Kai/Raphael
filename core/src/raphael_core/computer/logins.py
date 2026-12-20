# Adapted from milind-soni/OpenMausBot (Apache-2.0).

import hashlib
import json
import re
from urllib.parse import urlsplit

from ..failures import redact_text_fields
from .vm import JOB_LOG_GAP


PLACEHOLDER = "[private]"
EDGE_VALUE, EDGE_PART = 12, 6
PROGRAM_KEY_REDACT_MIN = 4
ANYWHERE_MIN = 6
CREDENTIAL_FIELDS = frozenset({"password", "value", "number", "cvc"})


def redactable_program_key(value):
    return isinstance(value, str) and len(value) >= PROGRAM_KEY_REDACT_MIN


def _standing_alone(representation):
    return re.compile("(?<![A-Za-z0-9])" + re.escape(representation) + "(?![A-Za-z0-9])")


def _representations(value):
    return {value, json.dumps(value)[1:-1], json.dumps(value, ensure_ascii=False)[1:-1]}


def redaction_boundary(values, text):
    forms = {form: len(value) < ANYWHERE_MIN for value in values for form in _representations(value)}
    width = max(map(len, forms)) + 1
    end = len(text) - width
    if end <= 0:
        return 0
    nearby = text[max(0, end - width):]
    if not any(form in nearby for form in forms):
        return end
    pattern = "|".join(re.escape(form) for form in sorted(forms, key=len, reverse=True))
    last_long_end = 0
    for match in re.finditer(pattern, text):
        if match.start() > end:
            break
        short = forms[match.group()]
        if not short:
            last_long_end = match.end()
        if match.end() >= end:
            return max(last_long_end, match.start() - 1)
    return end


_JOB_LOG_GAP = re.compile(r"(?:\\n|\n)(?: *\d+(?:\\t|\t))?" + re.escape(JOB_LOG_GAP).replace(r"\{size\}", r"\d+") + r"(?:\\n|\n)(?: *\d+(?:\\t|\t))?")


def redact_values(values, text, *, edges=True):
    if edges and (gap := _JOB_LOG_GAP.search(text)):
        return redact_values(values, text[:gap.start()]) + gap.group() + redact_values(values, text[gap.end():])
    for value in sorted(values, key=len, reverse=True):
        for representation in _representations(value):
            if len(value) >= ANYWHERE_MIN:
                text = text.replace(representation, PLACEHOLDER)
            else:
                text = _standing_alone(representation).sub(PLACEHOLDER, text)
            if not edges or len(value) < EDGE_VALUE or len(text) < EDGE_PART:
                continue
            start = text.find(representation[:EDGE_PART], max(0, len(text) - len(representation) + 1))
            while start != -1:
                if representation.startswith(text[start:]):
                    text = text[:start] + PLACEHOLDER
                    break
                start = text.find(representation[:EDGE_PART], start + 1)
            start = representation.find(text[:EDGE_PART], 1)
            while 0 < start <= len(representation) - EDGE_PART:
                if text.startswith(representation[start:]):
                    text = PLACEHOLDER + text[len(representation) - start:]
                    break
                start = representation.find(text[:EDGE_PART], start + 1)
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
        self.remember_credentials(data)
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

    def redact_credentials(self, value):
        if not self.credential_values:
            return value
        return redact_text_fields(value, lambda text: redact_values(self.credential_values, text))
