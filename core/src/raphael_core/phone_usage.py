import math

from .phone_views import pick


def window(row):
    status = row.get("status") or ("rejected" if row.get("remaining_percent") == 0 else "allowed")
    return {**pick(row, "period remaining_percent resets_at updated_at_ms"), "status": status}


def brain(row):
    result = {**pick(row, "id name source"), "windows": [window(item) for item in row["windows"]]}
    if isinstance(row.get("credits"), dict):
        result["credits"] = pick(row["credits"], "has_credits unlimited balance")
    return result


def money(value):
    return value if type(value) in (int, float) and math.isfinite(value) else None


def openrouter(key):
    if not key or key["state"] == "no_key":
        return None
    usage = key.get("usage") or {}
    monthly = money(usage.get("monthly"))
    if monthly is not None and not (key["state"] == "error" and key.get("error") == "auth"):
        limit, left = money(usage.get("limit")), money(usage.get("limit_remaining"))
        return {"state": "spend", "monthly_usd": monthly,
                "limit_usd": limit if limit is not None and limit > 0 else None,
                "remaining_usd": None if left is None else max(0, left)}
    return None if key["state"] == "unknown" else {"state": "unreadable"}


async def allowances(app, params):
    read = await app.call("usage.allowances", {"refresh": params.get("refresh", False)})
    result = {"brains": [brain(row) for row in read["brains"]],
              "quotas": [pick(row, "provider reset_at_ms") for row in read["quotas"]]}
    try:
        block = openrouter((await app.call("status.get", {})).get("openrouter"))
    except Exception:
        block = None
    if block:
        result["openrouter"] = block
    return result
