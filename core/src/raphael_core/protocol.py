import json
from typing import Any

PROTOCOL_VERSION = 1

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

NOT_CONFIGURED = 1001
BUDGET_EXCEEDED = 1002
BUSY = 1003
NO_MICROPHONE = 1004
NOT_FOUND = 1005
NO_LOCAL_MODEL = 1006
NEWER_DATABASE = 1007
DATABASE_RECOVERY = 1008
WORKER_STOPPED = 1100


class RpcError(Exception):
    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(code, message, data)
        self.code = code
        self.message = message
        self.data = data

    def __str__(self) -> str:
        return f"[{self.code}] {self.message}"


def invalid_params(message: str) -> RpcError:
    return RpcError(INVALID_PARAMS, f"Invalid params: {message}")


def request(id: int | str, method: str, params: dict | None) -> dict:
    msg: dict[str, Any] = {"jsonrpc": "2.0", "id": id, "method": method}
    if params is not None:
        msg["params"] = params
    return msg


def notification(method: str, params: dict) -> dict:
    return {"jsonrpc": "2.0", "method": method, "params": params}


def response(id: int | str | None, result: Any) -> dict:
    return {"jsonrpc": "2.0", "id": id, "result": result}


def error_response(id: int | str | None, err: RpcError) -> dict:
    error: dict[str, Any] = {"code": err.code, "message": err.message}
    if err.data is not None:
        error["data"] = err.data
    return {"jsonrpc": "2.0", "id": id, "error": error}


def _is_valid_id(value: Any) -> bool:
    is_integer = isinstance(value, int) and not isinstance(value, bool)
    return value is None or isinstance(value, str) or is_integer


def peek_id(line: str) -> int | str | None:
    try:
        msg = json.loads(line)
    except (ValueError, RecursionError):
        return None
    value = msg.get("id") if isinstance(msg, dict) else None
    return value if _is_valid_id(value) else None


def parse_message(line: str) -> dict:
    try:
        msg = json.loads(line)
    except (ValueError, RecursionError) as exc:
        raise RpcError(PARSE_ERROR, f"Parse error: {exc}") from exc
    if not isinstance(msg, dict):
        raise RpcError(INVALID_REQUEST, "Invalid Request: a message must be a JSON object")
    if msg.get("jsonrpc") != "2.0":
        raise RpcError(INVALID_REQUEST, 'Invalid Request: "jsonrpc" must be "2.0"')
    if "method" in msg:
        if not isinstance(msg["method"], str):
            raise RpcError(INVALID_REQUEST, 'Invalid Request: "method" must be a string')
    elif "result" not in msg and "error" not in msg:
        raise RpcError(INVALID_REQUEST, 'Invalid Request: expected "method", "result" or "error"')
    if "id" in msg and not _is_valid_id(msg["id"]):
        raise RpcError(INVALID_REQUEST, 'Invalid Request: "id" must be an integer or a string')
    return msg
