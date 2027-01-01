import asyncio
import re
from urllib.parse import urlsplit

from .backend_http import bearer, json_request, need_key, request
from .common import ServiceError

SERVICES = {"image": ("fal", "krea", "deepinfra", "meta-ai"), "video": ("fal", "deepinfra", "openrouter")}
BASES = {"deepinfra": "https://api.deepinfra.com/v1/openai", "meta-ai": "https://api.meta.ai/v1", "openrouter": "https://openrouter.ai/api/v1"}
KREA_PATHS = {"krea-3": "krea-3", "krea-2-medium": "krea-2/medium", "krea-2-large": "krea-2/large",
              "krea-2-medium-turbo": "krea-2/medium-turbo"}


def selected(kind, reference):
    if not isinstance(reference, str) or not reference.startswith("@service:"):
        return None
    value = reference.removeprefix("@service:")
    service, _, model = value.partition("/")
    if service not in SERVICES.get(kind, ()) or not re.fullmatch(r"[A-Za-z0-9_-]+(?:[./-][A-Za-z0-9_-]+)*", model) or len(model) > 200:
        raise ServiceError("not_configured", service=service)
    if service == "krea" and model not in KREA_PATHS:
        raise ServiceError("not_configured", service=service)
    return service, model


def choice(kind, reference):
    route = selected(kind, reference)
    if route is None:
        return None
    return {"reference": reference, "id": route[1], "provider": route[0], "media": [kind],
            "image_input": False, "generation_only": True}


def _job(value, service):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", value):
        raise ServiceError("bad_response", service=service)
    return value


def _fal_url(value, job):
    try:
        url = urlsplit(value)
        if url.scheme != "https" or url.netloc != "queue.fal.run" or not re.fullmatch(r"/[A-Za-z0-9_/-]+", url.path) or f"/requests/{job}" not in url.path or url.query or url.fragment:
            raise ValueError
    except (TypeError, ValueError):
        raise ServiceError("bad_response", service="fal") from None
    return value


async def retry_read(read, interval):
    for attempt in range(5):
        try:
            return await read()
        except ServiceError as error:
            status = getattr(error, "status", None)
            if error.kind == "http_error" and status is not None and status not in (408, 425) and status < 500:
                raise ServiceError("bad_response", service=error.service) from None
            if attempt == 4 or error.kind not in ("network", "timeout", "rate_limit", "http_error"):
                raise
            delay = max(interval * 2**attempt, getattr(error, "retry_after", 0))
        await asyncio.sleep(delay)


async def job_get(http, service, url, headers, interval, *, content_limit=None):
    if content_limit is None:
        return await retry_read(lambda: json_request(http, service, "GET", url, headers=headers), interval)
    raw, _ = await retry_read(lambda: request(http, service, "GET", url, headers=headers,
                                             limit=content_limit, timeout=120), interval)
    return raw


async def _cancel(http, service, method, url, headers):
    try:
        async with asyncio.timeout(5):
            await request(http, service, method, url, headers=headers, timeout=5)
    except Exception:
        pass


async def generate(kind, service, model, prompt, *, http, key, asset, raw_asset, charge, progress=None, poll_seconds=1, square=False):
    headers = bearer(service, key)
    if service == "fal":
        headers = {"Authorization": f"Key {need_key(service, key)}"}
        data = await json_request(http, service, "POST", "https://queue.fal.run/" + model, headers=headers,
            json={"prompt": prompt, **({"num_images": 1, "image_size": "square_hd"} if square else {})})
        charge(data)
        job = _job(data.get("request_id"), service)
        status_url = _fal_url(data.get("status_url"), job)
        result_url = _fal_url(data.get("response_url"), job)
        cancel_url = _fal_url(data.get("cancel_url") or result_url + "/cancel", job)
        try:
            for _ in range(900):
                data = await job_get(http, service, status_url, headers, poll_seconds)
                status = data.get("status")
                if progress:
                    progress({"status": status})
                if status == "COMPLETED":
                    result = await job_get(http, service, result_url, headers, poll_seconds)
                    charge(result)
                    value = result.get("video") if kind == "video" else (result.get("images") or [result.get("image")])[0]
                    if not isinstance(value, dict) or not isinstance(value.get("url"), str):
                        raise ServiceError("bad_response", service=service)
                    return await asset(value["url"], kind)
                if status not in ("IN_QUEUE", "IN_PROGRESS"):
                    raise ServiceError("remote_job", service=service)
                await asyncio.sleep(poll_seconds)
            raise ServiceError("timeout", service=service)
        except asyncio.CancelledError:
            await _cancel(http, service, "PUT", cancel_url, headers)
            raise
    if service == "krea":
        data = await json_request(http, service, "POST", "https://api.krea.ai/generate/image/krea/" + KREA_PATHS[model],
            headers=headers, json={"prompt": prompt, "aspect_ratio": "1:1"})
        charge(data)
        job = _job(data.get("job_id"), service)
        for _ in range(900):
            data = await job_get(http, service, "https://api.krea.ai/jobs/" + job, headers, poll_seconds)
            charge(data)
            status = data.get("status")
            if progress:
                progress({"status": status})
            if status == "completed":
                result = data.get("result")
                if not isinstance(result, dict):
                    raise ServiceError("bad_response", service=service)
                urls = result.get("urls") or [result.get("url")]
                if not isinstance(urls, list) or not urls or not isinstance(urls[0], str):
                    raise ServiceError("bad_response", service=service)
                return await asset(urls[0], kind)
            if status in ("failed", "cancelled"):
                raise ServiceError("remote_job", service=service)
            await asyncio.sleep(poll_seconds)
        raise ServiceError("timeout", service=service)
    base = BASES[service]
    if kind == "image":
        data = await json_request(http, service, "POST", base + "/images/generations", headers=headers,
            json={"model": model, "prompt": prompt, "n": 1, **({"size": "1024x1024"} if square else {})}, limit=72 * 1024 * 1024, timeout=120)
        charge(data)
        try:
            result = data["data"][0]
            if result.get("b64_json"):
                import base64
                from .attachments import sniff_ok
                raw = base64.b64decode(result["b64_json"], validate=True)
                mime = next(m for m in ("image/png", "image/jpeg", "image/webp") if sniff_ok(m, raw))
                return raw_asset(raw, mime, kind)
            return await asset(result["url"], kind)
        except (KeyError, IndexError, TypeError, ValueError, StopIteration):
            raise ServiceError("bad_response", service=service) from None
    data = await json_request(http, service, "POST", base + "/videos", headers=headers,
        **({"json": {"model": model, "prompt": prompt}} if service == "openrouter" else
           {"files": {"model": (None, model), "prompt": (None, prompt)}}))
    charge(data)
    job = _job(data.get("id"), service)
    try:
        for _ in range(900):
            status = data.get("status")
            if progress:
                progress({"status": status, "progress": data.get("progress")})
            if status in ("completed", "succeeded"):
                raw = await job_get(http, service, base + "/videos/" + job + "/content", headers, poll_seconds,
                                    content_limit=50 * 1024 * 1024)
                return raw_asset(raw, "video/mp4", kind)
            if status in ("failed", "error", "cancelled", "canceled", "expired"):
                raise ServiceError("remote_job", service=service)
            await asyncio.sleep(poll_seconds)
            data = await job_get(http, service, base + "/videos/" + job, headers, poll_seconds)
            charge(data)
        raise ServiceError("timeout", service=service)
    except asyncio.CancelledError:
        await _cancel(http, service, "DELETE", base + "/videos/" + job, headers)
        raise
