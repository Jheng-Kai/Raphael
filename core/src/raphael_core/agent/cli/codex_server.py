import asyncio
import base64
import json
from contextlib import asynccontextmanager
from pathlib import Path

from .process import Child

CLIENT = {"name": "raphael", "version": "0.2.0"}


class UnknownMethod(ValueError):
    pass


@asynccontextmanager
async def owner_server(command, environ, *, seconds=8, child_type=Child, login=None):
    child = child_type([*command, "app-server"], environ=environ, **({"login": login} if login else {}))
    sequence = 0

    async def request(method, params):
        nonlocal sequence
        sequence += 1
        await child.send({"jsonrpc": "2.0", "id": sequence, "method": method, "params": params})
        for _ in range(100):
            line = await child.process.stdout.readline()
            if not line or len(line) > 1_000_000:
                break
            packet = json.loads(line)
            if not isinstance(packet, dict) or packet.get("method") or packet.get("id") != sequence:
                continue
            if isinstance(error := packet.get("error"), dict) and error.get("code") == -32601:
                raise UnknownMethod(method)
            if "error" not in packet and isinstance(packet.get("result"), dict):
                return packet["result"]
            break
        raise ValueError("cli_request_unavailable")

    try:
        async with asyncio.timeout(seconds):
            await child.start()
            await request("initialize", {"clientInfo": CLIENT, "capabilities": {}})
            await child.send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
            yield request
    finally:
        await child.kill()


def folder(home, environ):
    return Path(environ.get("CODEX_HOME") or Path(home) / ".codex")


def account_id(token):
    try:
        body = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        account = claims["https://api.openai.com/auth"]["chatgpt_account_id"]
        return account if isinstance(account, str) and account else ""
    except (IndexError, KeyError, TypeError, ValueError):
        return ""


def file_login(path):
    from .signin import Login
    try:
        record = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return Login(False)
    if not isinstance(record, dict):
        raise ValueError("invalid_codex_auth")
    tokens = record.get("tokens")
    if isinstance(tokens, dict) and isinstance(access := tokens.get("access_token"), str) and access:
        account = account_id(access) or tokens.get("account_id")
        if isinstance(account, str) and account:
            return Login(True, token=access, account=account)
        raise ValueError("invalid_codex_auth")
    key = record.get("OPENAI_API_KEY")
    return Login(True, token=key, paid=True) if isinstance(key, str) and key else Login(False)


async def auth_status(command, environ, home, *, refresh=False, login=None):
    from .signin import Login
    async with owner_server(command, environ, login=login) as ask:
        try:
            result = await ask("getAuthStatus", {"includeToken": True, "refreshToken": refresh})
        except UnknownMethod:
            return await asyncio.to_thread(file_login, folder(home, environ) / "auth.json")
    if "authMethod" in result and result["authMethod"] is None:
        return Login(False)
    token = result.get("authToken")
    if isinstance(token, str) and token:
        if result.get("authMethod") == "apikey":
            return Login(True, login.variable if login else "", token, paid=True)
        if result.get("authMethod") == "chatgpt" and (account := account_id(token)):
            return Login(True, token=token, account=account)
    return Login(None)


def credentials(login):
    if login.paid:
        return {"type": "apiKey", "apiKey": login.token}
    return {"type": "chatgptAuthTokens", **account_tokens(login)}


def account_tokens(login):
    return {"accessToken": login.token, "chatgptAccountId": login.account}


async def limits(home, environ, model):
    from ...brain.catalog import context_window
    from ...brain.windows import catalog, family_window
    from .models import read_settings

    config = await asyncio.to_thread(read_settings, folder(home, environ) / "config.toml", toml=True)
    profiles = config.get("profiles")
    selected = environ.get("CODEX_PROFILE") or config.get("profile")
    profile = profiles.get(selected) if isinstance(profiles, dict) and isinstance(selected, str) else None
    sources = (profile, config) if isinstance(profile, dict) else (config,)
    if not model or model == "cli:codex":
        model = next((row["model"] for row in sources if isinstance(row.get("model"), str)), None)
    reference = f"cli:codex:{model}" if model and not model.startswith("cli:") else model
    ceiling = context_window(catalog(), reference) or family_window(reference)
    result = {}
    for key in ("model_context_window", "model_auto_compact_token_limit"):
        for source in sources:
            value = source.get(key)
            if type(value) is int and 0 < value < 2**63:
                result[key] = min(value, ceiling) if ceiling else value
                if key == "model_context_window":
                    ceiling = result[key]
                break
    return result


async def refresh(driver, params):
    if not driver.login or not driver.login.account or params.get("previousAccountId") not in (None, driver.login.account):
        return None
    try:
        login = await auth_status(driver.command, driver.environ, driver.home, refresh=True)
    except (ValueError, OSError, TimeoutError, EOFError):
        return None
    if login.account != driver.login.account:
        return None
    driver._diagnostic_secrets.append(login.token)
    driver.login = login
    if driver.signins:
        driver.signins.refreshed("codex", login)
    return account_tokens(login)
