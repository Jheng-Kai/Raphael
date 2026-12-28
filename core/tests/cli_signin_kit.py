import base64
import json
import os
import sys
import runpy
from pathlib import Path


def command(folder, name, source="stored"):
    state = folder / (name + ".source")
    state.write_text(str(source), encoding="utf-8")
    return [sys.executable, str(Path(__file__).resolve()), name, str(state)]


def scripted(path, name, *extra):
    return [*command(path.parent, name), "--script", str(path), str(len(extra)), *extra]


def access(account="test-account", signature="synthetic-access"):
    body = json.dumps({"https://api.openai.com/auth": {"chatgpt_account_id": account}}).encode()
    return "header." + base64.urlsafe_b64encode(body).decode().rstrip("=") + "." + signature


def reply(packet, result):
    print(json.dumps({"jsonrpc": "2.0", "id": packet["id"], "result": result}), flush=True)


def calls(folder, name):
    return (folder / (name + ".calls")).read_text(encoding="utf-8").splitlines()


def claude_status(args):
    if "auth" in args:
        assert args == ("--setting-sources", "", "auth", "status", "--json"), "unknown option"
        return args[2:]
    return args


def main(name, path, *args):
    if args[:1] == ("--script",):
        _, script, count, *args = args
        extra, args = args[:int(count)], tuple(args[int(count):])
        args = claude_status(args) if name == "claude" else args
        if args[:2] not in (("auth", "status"), ("login", "--status")) and args != ("app-server",):
            sys.argv = [script, *extra, *args]
            runpy.run_path(script, run_name="__main__")
            return
    elif name == "claude":
        args = claude_status(args)
    state = Path(path)
    source = state.read_text(encoding="utf-8")
    tokens = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY", "CURSOR_API_KEY",
              "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")
    keys = [key for key in tokens if key in os.environ]
    assert len(keys) <= 1
    key = keys[0] if keys else "stored"
    value = os.environ.get(key)
    allowed = source == key and (not value or value.startswith("synthetic-")) or source == "api" and not keys

    def record(action):
        with state.with_suffix(".calls").open("a", encoding="utf-8") as log:
            log.write(action + " " + key + "\n")

    if args == ("--version",):
        print("synthetic 1.0")
        return
    if source == "unclear":
        record("unclear")
        print("{}")
        return
    if name == "codex":
        member = "--strict-config" in args
        if member:
            assert 'cli_auth_credentials_store="ephemeral"' in args
            assert not (Path(os.environ["CODEX_HOME"]) / "auth.json").exists()
            assert not keys
            limits = {key: int(value) for arg in args if arg.startswith(("model_context_window=", "model_auto_compact_token_limit="))
                      for key, value in [arg.split("=", 1)]}
            state.with_suffix(".limits").write_text(json.dumps(limits))
        def current_access():
            renewed = "refresh stored" in calls(state.parent, name)
            return access(signature="renewed") if renewed else access()

        ready = False
        for line in sys.stdin:
            packet = json.loads(line)
            method, params = packet.get("method"), packet.get("params", {})
            if method == "initialize":
                if member:
                    assert params["capabilities"]["experimentalApi"]
                reply(packet, {})
            elif method == "getAuthStatus":
                assert not member and params["includeToken"]
                record("refresh" if params["refreshToken"] else "probe")
                if source == "old":
                    print(json.dumps({"id": packet["id"], "error": {"code": -32601}}), flush=True)
                    continue
                paid = source == "api" or value
                token = value or "synthetic-paid" if paid else current_access()
                reply(packet, {"authMethod": ("apikey" if paid else "chatgpt") if allowed else None,
                               "authToken": token if allowed else None})
            elif method == "account/login/start":
                assert member and params == ({"type": "apiKey", "apiKey": "synthetic-paid"} if source in ("api", "OPENAI_API_KEY", "CODEX_API_KEY")
                                             else {"type": "chatgptAuthTokens", "accessToken": current_access(), "chatgptAccountId": "test-account"})
                ready = True
                reply(packet, {})
            elif method in ("thread/start", "thread/resume"):
                assert ready
                reply(packet, {"thread": {"id": "test-thread"}})
            elif method == "turn/start":
                record("turn")
                if source == "stored":
                    print(json.dumps({"id": "renew", "method": "account/chatgptAuthTokens/refresh",
                                      "params": {"previousAccountId": "test-account"}}), flush=True)
                    continue
                break
            elif packet.get("id") == "renew":
                assert packet["result"] == {"accessToken": access(signature="renewed"), "chatgptAccountId": "test-account"}
                break
            elif method == "model/list":
                reply(packet, {"data": []})
        else:
            return
        print(json.dumps({"method": "item/completed", "params": {"item": {"type": "agentMessage", "text": "Done"}}}))
        print(json.dumps({"method": "turn/completed", "params": {"turn": {"status": "completed"}}}))
        return
    if name == "copilot":
        if (state.parent / "moved" / "config.json").exists():
            home = Path(os.environ["COPILOT_HOME"])
            if keys:
                assert not (home / "config.json").exists()
            else:
                assert (home / "config.json").samefile(state.parent / "moved" / "config.json")
            assert not (home / "mcp-config.json").exists()
            assert Path(os.environ["HOME"]) != state.parent
        for line in sys.stdin:
            packet = json.loads(line)
            if packet["method"] == "initialize":
                reply(packet, {"protocolVersion": 1})
            elif packet["method"] == "session/new":
                record("turn" if packet["params"]["mcpServers"] else "probe")
                if not allowed:
                    print(json.dumps({"id": packet["id"], "error": {"code": -32000, "message": "Authentication required"}}))
                    return
                reply(packet, {"sessionId": "test", "models": {"currentModelId": "example", "availableModels": [
                    {"modelId": "example", "name": "Example"}]}})
            elif packet["method"] == "session/prompt":
                print(json.dumps({"method": "session/update", "params": {"sessionId": "test", "update": {
                    "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Done"}}}}))
                reply(packet, {"stopReason": "end_turn"})
                return
        return
    if name == "claude":
        if args == ("auth", "status", "--json"):
            record("probe")
            print(json.dumps({"loggedIn": allowed, "authMethod": "api_key" if source in ("api", "ANTHROPIC_API_KEY") else "oauth_token"}))
            return
        assert args[args.index("--setting-sources") + 1] == ""
    if name == "gemini" and args == ("login", "--status"):
        record("probe")
        print("Signed in as example (Google OAuth)." if allowed else "not signed in")
        sys.exit(0 if allowed else 1)
    if name == "cursor" and args == ("status", "--format", "json"):
        record("probe")
        print(json.dumps({"status": "authenticated" if allowed else "unauthenticated", "isAuthenticated": allowed}))
        return
    if name == "cursor" and (state.parent / ".cursor" / "auth.json").is_file():
        profile = Path(os.environ["HOME"])
        assert (profile / ".cursor" / "auth.json").samefile(state.parent / ".cursor" / "auth.json")
        assert not (profile / ".agents").exists()
        state.with_suffix(".profile").write_text(str(profile))
    assert allowed
    if name == "claude":
        packet = json.loads(sys.stdin.readline() or "{}")
        if packet.get("type") == "control_request" and packet["request"]["subtype"] == "get_usage":
            record("usage")
            print(json.dumps({"type": "control_response", "response": {"subtype": "success", "response": {
                "rate_limits_available": True, "rate_limits": {
                    "five_hour": {"utilization": 27, "resets_at": "2026-12-28T14:30:00+00:00"},
                    "seven_day": {"utilization": 2.5, "resets_at": None}, "seven_day_opus": None}}}}), flush=True)
            return
    record("usage" if name == "gemini" and args[-1] == "usage" else "turn")
    if name == "gemini":
        personal = state.parent / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
        if personal.exists():
            private = Path(next(arg.split("=", 1)[1] for arg in args if arg.startswith("--gemini_dir=")))
            assert (private / "antigravity-cli" / personal.name).samefile(personal)
        if args[-1] == "usage":
            print("Gemini Models\tWeekly Limit Remaining\t79%\t2027-01-03T00:08:32Z\nGemini Models\tFive Hour Limit Remaining\t100%\t\n"
                  "Claude and GPT models\tWeekly Limit Remaining\t4%\t2027-01-02T00:00:00Z")
            return
        sys.stdin.readline()
        print(json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "Done"}}))
    else:
        print(json.dumps({"type": "result", "subtype": "success", "result": "Done", "is_error": False}))


if __name__ == "__main__":
    main(*sys.argv[1:])
