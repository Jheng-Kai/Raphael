import asyncio
import base64

from .agent.speaker import BUILTIN_TOOL_IDS
from .phone_lines import name
from .phone_views import pick
from .protocol import invalid_params
from .services.attachments import MAX_IMAGE_BYTES


def routine_view(row):
    return pick(row, "id member_id title prompt schedule enabled last_run next_run last_failed last_found_nothing")


async def routines(app, method, params):
    if method == "routines.update" and "schedule" in params:
        existing = app.members.store.routine(params["id"])
        if existing and existing.when:
            raise invalid_params("change an event trigger on the computer")
    reply = await app.call(method, params)
    if method == "routines.list":
        return {"routines": [routine_view(row) for row in reply["routines"]]}
    if method == "routines.run":
        if reply.get("status") == "refused":
            return {"status": "refused", "reason_key": "agent.reason.error"}
        return pick(reply, "run_id turn_id")
    return {"routine": routine_view(reply["routine"])}


async def capabilities(app, member_id):
    speaker = app.members.speaker(member_id)
    if speaker is None:
        raise invalid_params("no such member")
    skills = await app.members.enabled_skill_summaries_async(member_id)
    commands = app.members.capabilities.commands(member_id)
    apps = []
    for item in app.members.team_context(member_id)["apps"]:
        if item.get("state") != "ready" or not (label := name(item.get("name"))):
            continue
        aliases = [word for alias in (item.get("aliases") or ()) if (word := name(alias))]
        apps.append({"name": label, "aliases": aliases[:16]})
    return {"commands": [pick(command, "name description") for command in commands],
            "instructions": speaker.instructions, "skills": [pick(skill, "name description slash_name user_invocable") for skill in skills],
            "apps": apps,
            "tools": sorted(set(BUILTIN_TOOL_IDS).union(speaker.tools or ()))}


async def edit_member(app, method, params):
    if method == "members.set_avatar":
        key = params["stored_id"]
        with app._conn:
            app.attachment_store.claim_inputs([key], "owner")
            path = app.attachment_store.owned_path(key, "owner")
            meta = app.attachment_store._metadata(path)
            if not meta["mime"].startswith("image/") or path.stat().st_size > MAX_IMAGE_BYTES:
                raise invalid_params("invalid member picture")
        data = await asyncio.to_thread(lambda: base64.b64encode(path.read_bytes()).decode("ascii"))
        params = {"id": params["id"], "name": meta["name"], "mime": meta["mime"], "data": data}
    reply = await app.call(method, params)
    return {"member": pick(reply["member"], "id name role avatar avatar_rev pinned hidden")}
