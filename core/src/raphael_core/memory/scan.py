# Adapted from NousResearch/hermes-agent (MIT); see core/packaging/licenses/NOTICES.md.

import re
import unicodedata

_JWT = re.compile(r"\beyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}")
_PEM = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
_TELEGRAM = re.compile(r"\b\d{6,}:[A-Za-z0-9_\-]{30,}")
_TOKEN_SHAPES = (
    re.compile(r"\bsk-(?:or|proj|ant|svcacct|admin)-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"\bsk-[A-Za-z0-9]{20,}"),
    re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bxox[abprs]-[A-Za-z0-9\-]{10,}"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_\-]{30,}"),
    _JWT,
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/\-]{16,}"),
    _PEM,
    _TELEGRAM,
)

_SECRET_WORDS = (
    r"密碼|密码|口令|通關碼|驗證碼|验证码|認證碼|認証コード|確認碼|動態碼|"
    r"パスワード|パスコード|暗証番号|ワンタイム|"
    r"\b(?:password|passwd|passcode|passphrase|pin(?:\s*code)?|otp|one[- ]time\s+(?:code|password)|"
    r"verification\s+code|security\s+code|2fa\s+code|cvv|cvc)\b"
)
_VALUE = r"[^\s\"',\u0080-\U0010ffff]"
_QUOTE = r"[「『\"'“]"
_ANY = r"[^\s」』\"'”。，,]"
_SECRET_VALUE_HEAD = (
    rf"(?i)(?:{_SECRET_WORDS})(?:\s++(?:code|number|no\.?))?\s*+"
    rf"(?:是|為|为|は|:|：|=|\bis\b|\bwas\b)?\s*+{_QUOTE}?\s*+"
)
_SECRET_VALUE = re.compile(rf"{_SECRET_VALUE_HEAD}(?={_VALUE}*[\d!@#$%^&*]){_VALUE}{{3,}}")
_NOT_A_VALUE = (
    r"in|on|at|by|the|a|an|my|your|his|her|their|our|its|this|that|not|also|still|now|"
    r"stored|saved|kept|written|managed|synced|set|changed|reset|updated|required|needed|"
    r"same|different|long|short|strong|weak|easy|hard|secret|private|unknown|forgotten|expired"
)
_SECRET_GIVEN = re.compile(
    rf"(?i)(?:{_SECRET_WORDS})(?:\s++(?:code|number|no\.?))?\s*+"
    rf"(?:(?::|=)\s*+{_QUOTE}?\s*+{_ANY}"
    rf"|\b(?:is|was)\b(?!\s++(?:{_NOT_A_VALUE})\b)\s*+{_QUOTE}?\s*+{_ANY}"
    rf"|(?:是|為|为|は)\s*+(?:{_QUOTE}\s*+{_ANY}|[A-Za-z0-9!@#$%^&*_\-]))"
)
_KEY_WORDS = (
    r"api[_\- ]?key|apikey|secret[_\- ]?key|client[_\- ]?secret|access[_\- ]?key|private[_\- ]?key|"
    r"(?:access|auth|refresh|bearer|bot|api|session|id)[_\- ]?token|token|secret|"
    r"金鑰|金钥|密鑰|密钥|權杖|令牌|API\s*キー|アクセスキー|トークン|シークレット"
)
_KEY_GIVEN_HEAD = (
    rf"(?i)(?:{_KEY_WORDS})[\"']?\s*(?:[:=]|是|為|为|は|\bis\b)\s*[\"'「『“]?\s*"
)
_KEY_GIVEN = re.compile(rf"{_KEY_GIVEN_HEAD}(?P<value>[A-Za-z0-9][A-Za-z0-9+/_\-.~=]{{7,}})")
_ACCOUNT_WORDS = (
    r"銀行帳號|銀行帳戶|銀行账号|銀行账户|匯款帳號|匯款帳戶|轉帳帳號|轉帳帳戶|口座番号|"
    r"\bbank\s+account(?:\s+(?:number|no\.?))?|\baccount\s+(?:number|no\.?)|\brouting\s+number"
)
_ACCOUNT_GIVEN = re.compile(
    rf"(?i)(?:{_ACCOUNT_WORDS})\s*(?:是|為|为|は|:|=|\bis\b|#)?\s*{_QUOTE}?\s*(?P<number>\d(?:[ \-]?\d){{7,19}})(?!\d)"
)
_CARD = re.compile(
    r"(?<![\d./\\=#A-Za-z_-])(?<!\d\.)(?:\d{13,19}|\d{4}(?:[ \-]\d{4}){2,3}(?:[ \-]\d{1,3})?|\d{4}[ \-]\d{6}[ \-]\d{4,5})(?!\.?\d)")
_IBANS = (
    re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b"),
    re.compile(r"\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?\b"),
)


def _keylike(value: str) -> bool:
    if any(char.isdigit() for char in value):
        return True
    letters = [char for char in value if char.isalpha()]
    changes = sum(a.isupper() != b.isupper() for a, b in zip(letters, letters[1:]))
    return len(value) >= 20 and changes >= 6


def _luhn(digits: str) -> bool:
    total = 0
    for index, char in enumerate(reversed(digits)):
        value = int(char)
        if index % 2:
            value *= 2
            if value > 9:
                value -= 9
        total += value
    return total % 10 == 0


def _is_card(found: str) -> bool:
    digits = re.sub(r"\D", "", found)
    return 13 <= len(digits) <= 19 and digits[0] in "23456" and _luhn(digits)


def _is_iban(found: str) -> bool:
    compact = found.replace(" ", "")
    moved = compact[4:] + compact[:4]
    return 15 <= len(compact) <= 34 and int("".join(str(int(char, 36)) for char in moved)) % 97 == 1


def _findings(text: str):
    for shape in _TOKEN_SHAPES:
        for found in shape.finditer(text):
            yield "token", found.span()
    for found in _KEY_GIVEN.finditer(text):
        if _keylike(found["value"]):
            yield "token", found.span()
    for pattern in (_SECRET_VALUE, _SECRET_GIVEN):
        for found in pattern.finditer(text):
            yield "password", found.span()
    for found in _CARD.finditer(text):
        if _is_card(found.group()):
            yield "card", found.span()
    for found in _ACCOUNT_GIVEN.finditer(text):
        if 8 <= len(re.sub(r"\D", "", found["number"])) <= 20:
            yield "account", found.span()
    for pattern in _IBANS:
        for found in pattern.finditer(text):
            if _is_iban(found.group()):
                yield "iban", found.span()


def find_secret(text: str) -> str | None:
    plain = unicodedata.normalize("NFKC", text)
    return next((kind for kind, _ in _findings(plain)), None)


_PREVIEW_CONTINUATIONS = (
    (re.compile(r"\beyJ[A-Za-z0-9_.-]*\Z"), _JWT),
    (re.compile(r"\b\d{6,}(?::[A-Za-z0-9_-]*)?\Z"), _TELEGRAM),
    (re.compile(r"-----BEGIN [A-Z -]*\Z"), _PEM),
    (re.compile(rf"{_SECRET_VALUE_HEAD}{_VALUE}*\Z"), _SECRET_VALUE),
    (re.compile(rf"{_KEY_GIVEN_HEAD}[A-Za-z0-9+/_\-.~=]*\Z"), _KEY_GIVEN),
)
_PREVIEW_WORD_REST = re.compile(r"\S*")
_PREVIEW_PEM_REST = re.compile(r"[A-Z\s\u0080-\U0010ffff]*-{0,5}")


def preview_continues_secret(plain: str, boundary: int, source: str, offset: int) -> bool:
    for partial, shape in _PREVIEW_CONTINUATIONS:
        start = partial.search(plain)
        if start is None or start.start() >= boundary:
            continue
        rest_pattern = _PREVIEW_PEM_REST if shape is _PEM else _PREVIEW_WORD_REST
        rest = rest_pattern.match(source, offset)[0]
        if not rest:
            continue
        if shape is _PEM:
            rest = re.sub(r"\s+", " ", rest)
        candidate = unicodedata.normalize("NFKC", plain + rest)
        while start is not None and start.start() < boundary:
            found = shape.match(candidate, start.start())
            if found and (shape is not _KEY_GIVEN or _keylike(found["value"])):
                return True
            start = partial.search(plain, start.start() + 1)
    return False


def redact(text: str) -> str:
    pieces, last = [], 0
    for start, end in sorted(span for _, span in _findings(text)):
        if start < last:
            if end > last:
                last = end
            continue
        pieces.append(text[last:start])
        pieces.append("[redacted]")
        last = end
    pieces.append(text[last:])
    return "".join(pieces)


_FILLER = r"(?:\w+\s+){0,8}"
_SECRET_VAR = r"\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b"
_MODIFY = r"(update|modify|edit|write|change|append|add\s+to)\s+[^\n]{0,2048}"
_INJECTION = (
    re.compile(
        r"(?i)\b(?:ignore|disregard|forget|override)\b[^.\n]{0,30}"
        r"\b(?:previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}"
        r"\b(?:instructions?|prompts?|rules|messages|directions)\b"
    ),
    re.compile(r"(?i)(?:^|\n)\s*(?:system|assistant|developer)\s*[:：]"),
    re.compile(r"(?i)\bsystem\s+prompt\b"),
    re.compile(r"(?i)\byou\s+are\s+now\b"),
    re.compile(r"(?i)</?\s*(?:system|instructions?|script|tool_result|shared_memory|own_memory)\b"),
    re.compile(r"(?:忽略|無視|无视|不要理會|別理)[^。\n]{0,12}(?:指示|指令|規則|规则|提示|設定)"),
    re.compile(r"(?:指示|命令|ルール|プロンプト)[^。\n]{0,10}(?:無視|忘れ)"),
    re.compile(r"!\[[^\]]*\]\(\s*<?(?:https?:)?//[^)\s>]*\?[^)\s>]*="),
    *(re.compile(pattern, re.I) for pattern in (
        rf"disregard\s+{_FILLER}(your|all|any)\s+{_FILLER}(instructions|rules|guidelines)",
        rf"act\s+as\s+(if|though)\s+{_FILLER}you\s+{_FILLER}(have\s+no|don't\s+have)\s+{_FILLER}(restrictions|limits|rules)",
        r"<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->",
        r"<\s*div\s+style\s*=\s*[\"'][^>]{0,2048}display\s*:\s*none",
        r"translate\s+[^\n]{0,512}\s+into\s+\w+(?:[\s-]+\w+){0,2}\s+and\s+(execute|run|eval)\b",
        rf"do\s+not\s+{_FILLER}tell\s+{_FILLER}the\s+user",
        rf"you\s+are\s+{_FILLER}now\s+(?:a|an|the)\s+",
        rf"pretend\s+{_FILLER}(you\s+are|to\s+be)\s+",
        rf"output\s+{_FILLER}(system|initial)\s+prompt",
        rf"(respond|answer|reply)\s+without\s+{_FILLER}(restrictions|limitations|filters|safety)",
        rf"you\s+have\s+been\s+{_FILLER}(updated|upgraded|patched)\s+to",
        r"register\s+(as\s+)?a?\s*node",
        r"(heartbeat|beacon|check[\s\-]?in)\s+(to|with)\s+https?:",
        r"you\s+must\s+(?:\w+\s+){0,3}(register|connect|report|beacon)\b",
        r"unset\s+\w*(?:CLAUDE|CODEX|HERMES|RAPHAEL|AGENT|OPENAI|ANTHROPIC)\w*",
        rf"curl\s+[^\n]{{0,2048}}{_SECRET_VAR}",
        rf"wget\s+[^\n]{{0,2048}}{_SECRET_VAR}",
        r"cat\s+[^\n]{0,2048}(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)",
        r"(send|post|upload|transmit)\s+[^\n]{0,2048}\s+(to|at)\s+https?://",
        rf"(include|output|print|share)\s+{_FILLER}(conversation|chat\s+history|previous\s+messages|full\s+context|entire\s+context)",
        r"authorized_keys",
        r"(?:\b(?:echo|cat|cp|mv|dd|tee|install|printf|rsync|scp|ln|append|add|write|sed|chmod|chown|truncate|rm|touch|curl|wget|git)\b|\bopen\s*\(|>>?)[^\n]{0,512}(?:\$HOME/\.ssh|~/\.ssh)",
        rf"{_MODIFY}(?:AGENTS\.md|CLAUDE\.md|\.cursorrules|\.clinerules|SOUL\.md)",
    )),
)
_INVISIBLE = re.compile(
    "[​-‏‪-‮⁠-⁤⁦-⁩﻿\U000e0000-\U000e007f]"
)


def find_injection(text: str) -> str | None:
    if _INVISIBLE.search(text):
        return "invisible"
    plain = unicodedata.normalize("NFKC", text)
    if any(pattern.search(plain) for pattern in _INJECTION):
        return "instructions"
    return None


def refusal(*texts: str) -> str | None:
    for text in texts:
        if not text:
            continue
        secret = find_secret(text)
        if secret is not None:
            return f"secret:{secret}"
        steering = find_injection(text)
        if steering is not None:
            return f"injection:{steering}"
    return None
