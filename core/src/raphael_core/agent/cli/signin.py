import asyncio
import hashlib
import json
import os
import threading
from dataclasses import dataclass, field, replace

from ...brain.clis import CLI
from ...failures import Failure, Missing
from .models import read_settings
from .process import API_KEYS, Child, subscription_env

TTL = 30
CLAUDE_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN"
HOMES = {"claude": "CLAUDE_CONFIG_DIR", "codex": "CODEX_HOME", "copilot": "COPILOT_HOME"}
TOKEN_KEYS = {"claude": (CLAUDE_TOKEN, *CLI["claude"].keys), "codex": ("CODEX_API_KEY", *CLI["codex"].keys),
              "copilot": CLI["copilot"].keys, "cursor": ("CURSOR_API_KEY",)}


def initial_profile():
    try:
        profile = json.loads(os.environ.pop("RAPHAEL_CLI_SECRETS", "{}"))
    except ValueError:
        return {}
    return profile if isinstance(profile, dict) else {}


PROFILE = initial_profile()


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def scoped(environ, name):
    return {key: value for key, value in subscription_env(environ).items()
            if key not in HOMES.values() or HOMES.get(name) == key}


def hidden(environ):
    return [value for key, value in environ.items() if value and (key.upper() in API_KEYS or
            key.upper() in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY") and "@" in value)]


@dataclass(frozen=True, repr=False)
class Login:
    signed: bool | None
    variable: str = ""
    token: str = ""
    paid: bool = False
    account: str = ""
    legacy: bool = False
    models: list | None = field(default=None, compare=False)

    def variables(self):
        return {self.variable: self.token} if self.variable and self.token else {}

    def fingerprint(self):
        return digest(self.token) if self.token else "stored"


def record_call(ledger, login, *, model, usage=None, **fields):
    cost = 0
    if login and login.paid:
        from ...brain.usage import plan_equivalent
        from ...brain.windows import price_of
        fields["billing_source"] = "api"
        if usage:
            cost = usage.reported_cost
            if cost is None:
                cost = plan_equivalent(price_of(model), usage.prompt, usage.output, usage.cache_read,
                                       usage.cache_write, usage.cache_write_long, None)
                fields["estimated"] = True
    ledger.add(model=model, cost_usd=cost or 0, usage=usage, **fields)


async def output(command, environ, login=None, *, timeout=8):
    child = Child(command, environ=environ, login=login)
    try:
        async with asyncio.timeout(timeout):
            await child.start()
            child.process.stdin.close()
            try:
                await child.process.stdout.readexactly(65537)
                raise ValueError("invalid_status")
            except asyncio.IncompleteReadError as end:
                raw = end.partial
            code = await child.process.wait()
            await child._stderr
            return code, raw.decode("utf-8-sig", errors="replace"), (child.stderr_tail or b"").decode("utf-8", errors="replace")
    finally:
        await child.kill()


class SignIns:
    def __init__(self, brains):
        self.brains = brains
        self._locks = {name: threading.Lock() for name in CLI}
        self._cache = {}
        self._answers = {}
        self._choices = {name: brains.settings.cli_access(name) if hasattr(brains.settings, "cli_access") else {} for name in CLI}

    def tokens(self, name):
        values = {key: self.brains.environ.get(key) for key in TOKEN_KEYS.get(name, ())}
        if name == "claude" and not values[CLAUDE_TOKEN]:
            env = read_settings(self.brains._claude_folder() / "settings.json").get("env")
            if isinstance(env, dict):
                values[CLAUDE_TOKEN] = env.get(CLAUDE_TOKEN)
        return {key: token for key, token in values.items() if self.accepts(name, token)}

    def accepts(self, name, token):
        return (isinstance(token, str) and token.strip() and "\0" not in token
                and digest(token) not in self._choices[name].get("ignored", ()))

    def stamp(self, name):
        cached = self._cache.get(name)
        return cached[0][1] if cached else None

    def current(self, name):
        return self._answers.get(name, Login(None))

    def permitted(self, name):
        selected = self.current(name)
        return not selected.paid or self._choices[name].get("paid") == selected.fingerprint()

    def remember(self, name, *, connected, rejected=()):
        choices = self._choices[name]
        if rejected:
            choices["ignored"] = sorted(set(choices.get("ignored", ())) | set(rejected))
        selected = self.current(name)
        if connected and selected.paid:
            choices["paid"] = selected.fingerprint()
        else:
            choices.pop("paid", None)
        if hasattr(self.brains.settings, "save_cli_access"):
            self.brains.settings.save_cli_access(name, choices)

    def expire(self, name, *, forget=False):
        self._cache.pop(name, None)
        if forget:
            self._answers.pop(name, None)

    def read(self, brain):
        name = brain.id
        with self._locks[name]:
            generation = self.brains._discovery_generation.get(name, 0)
            command = self.brains.discovered_command(name)
            if not command:
                return False
            tokens = self.tokens(name)
            stamp = self.brains._credential_stamp(name, fresh=False, tokens=tokens)
            cached = self._cache.get(name)
            if cached and cached[0] == (command, stamp) and self.brains._clock() < cached[1]:
                return self.current(name).signed
            try:
                answer = asyncio.run(brain.probe(self.brains, command, scoped(self.brains.environ, name), tokens))
            except (OSError, ValueError, TypeError, AttributeError, EOFError, TimeoutError):
                answer = Login(None)
            if generation != self.brains._discovery_generation.get(name, 0):
                return None
            if answer.signed is not None or name not in self._answers:
                self._answers[name] = answer
            self._cache[name] = ((command, stamp), self.brains._clock() + (TTL if answer.signed is not None else 3))
            return self.current(name).signed

    def refreshed(self, name, login):
        if self.current(name).account == login.account:
            self._answers[name] = replace(login, models=self.current(name).models)


def login_failure(brains, name):
    if hasattr(brains, "signins") and not brains.disconnected(name):
        if brains.signins.current(name).signed is None:
            return Failure("unknown", "CLI sign-in could not be checked")
        if not brains.signins.permitted(name):
            return Failure("unknown", "CLI connection required", missing=Missing(f"cli:{name}", "provider", "off", "models"))
    return Failure("auth_expired", "CLI is not signed in", cause="signed_out")


async def run_login(brains, name, command):
    if not hasattr(brains, "signins"):
        return Login(True) if brains.available(name, command=command) else None
    if brains.disconnected(name):
        return None
    signed = await asyncio.to_thread(brains.logged_in, name)
    if brains.available(name, command=command, logged_in=signed):
        return brains.signins.current(name)
    return None
