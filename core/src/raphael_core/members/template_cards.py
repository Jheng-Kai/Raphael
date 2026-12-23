import asyncio
import json
import secrets

from ..protocol import invalid_params
from .templates import checked, description
from .template_author import write
from .member_catalog import export_files
from . import share_link

LEFT_OUT = {"local": "it uses a file on this computer, which has to be in one of your skills first", "private": "it holds private details"}


class TemplateCards:
    def __init__(self, service):
        self.service = service
        self.conn = service._conn

    def register(self, router):
        router.register("members.template_card", self.review)
        router.register("members.template_card_export", self.save)
        router.register("members.template_card_publish", self.publish)
        router.register("members.template_card_share", self.share)
        router.register("members.template_card_unshare", self.unshare)

    def _row(self, params):
        identifier = params.get("id")
        if not isinstance(identifier, str):
            raise invalid_params("id must name a template card")
        row = self.conn.execute("SELECT c.* FROM member_template_cards c JOIN agent_turns t ON t.id=c.turn_id WHERE c.id=?", (identifier,)).fetchone()
        if row is None:
            raise invalid_params("id must name a template card")
        return row

    def _changed(self, row):
        if self.service._notify:
            self.service._notify("agent.turn", {"turn_id": row["turn_id"], "member_id": row["member_id"]})

    async def show(self, turn_id, member_id, text, *, ledger=None):
        text = description(text)
        member = self.service.store.member(member_id)
        turn = self.service._history.get(turn_id)
        if not member_id or member is None or turn is None or turn.member_id != member_id or turn.scope != "private":
            raise invalid_params("Only a member's own conversation can share its template")
        def current():
            latest = self.service._history.get(turn_id)
            task = asyncio.current_task()
            if task and task.cancelling():
                raise asyncio.CancelledError
            if (self.service.store.member(member_id) is None or latest is None
                    or latest.status not in ("queued", "running")):
                raise invalid_params("The member conversation is no longer running")
        value, warnings, left_out = await write(self.service, member_id, text, ledger=ledger, current=current)
        identifier = secrets.token_hex(8)
        with self.conn:
            self.conn.execute("INSERT INTO member_template_cards (id,turn_id,member_id,template,findings,avatar,state) VALUES (?,?,?,?,?,?,'draft')",
                              (identifier, turn_id, member_id, json.dumps(value, ensure_ascii=False), json.dumps(warnings + left_out), member.avatar))
        self._changed(self._row({"id": identifier}))
        without = "".join(f" {json.dumps(item['name'], ensure_ascii=False)} was left out: {LEFT_OUT[item['kind']]}." for item in left_out)
        return {"id": identifier, "text": "Your template card is shown in this conversation. The owner can review, save or publish this snapshot."
                                          f"{without} End with one short sentence."}

    async def review(self, params):
        row = self._row(params)
        return {"template": json.loads(row["template"]), "findings": self._found(row)["findings"]}

    def _found(self, row):
        found = json.loads(row["findings"])
        return {"findings": [item for item in found if "name" not in item], "left_out": [item for item in found if "name" in item]}

    def _safe(self, row):
        if any(item["kind"] == "secret" for item in json.loads(row["findings"])):
            raise invalid_params("Remove private credentials from the member recipe first")
        return checked(json.loads(row["template"]))

    async def save(self, params):
        row = self._row(params)
        value = self._safe(row)
        if params.get("saved") is not True:
            return {"text": json.dumps(value, ensure_ascii=False, indent=2) + "\n"}
        with self.conn:
            self.conn.execute("UPDATE member_template_cards SET state='saved' WHERE id=?", (row["id"],))
        self._changed(row)
        return {"saved": True}

    async def publish(self, params):
        from .member_catalog import handle
        row = self._row(params)
        value = self._safe(row)
        result = await handle(self.service, {"action": "publish", "template": value})
        with self.conn:
            self.conn.execute("UPDATE member_template_cards SET state='published',url=? WHERE id=?", (result["url"], row["id"]))
        self._changed(row)
        return result

    async def share(self, params):
        row = self._row(params)
        value = self._safe(row)
        if row["link"]:
            return {"share_url": row["link"]}
        try:
            url = share_link.address()
        except ValueError as error:
            raise invalid_params(str(error)) from None
        if not url:
            raise invalid_params("Sharing by link is not set up")
        try:
            link, token = await share_link.create(value, url=url, transport=getattr(self.service, "_share_transport", None))
        except ValueError as error:
            raise invalid_params(str(error)) from None
        with self.conn:
            self.conn.execute("UPDATE member_template_cards SET link=?, link_token=? WHERE id=?", (link, token, row["id"]))
        self._changed(row)
        return {"share_url": link}

    async def unshare(self, params):
        row = self._row(params)
        if not row["link"]:
            return {}
        try:
            await share_link.remove(row["link"], row["link_token"], url=share_link.address() or row["link"].rsplit("/s/", 1)[0],
                                    transport=getattr(self.service, "_share_transport", None))
        except ValueError as error:
            raise invalid_params(str(error)) from None
        with self.conn:
            self.conn.execute("UPDATE member_template_cards SET link=NULL, link_token=NULL WHERE id=?", (row["id"],))
        self._changed(row)
        return {}

    def views(self, ids):
        from ..brain.db import rows_for_turns
        result = {}
        try:
            shareable = bool(share_link.address())
        except ValueError:
            shareable = False
        for row in rows_for_turns(self.conn, "member_template_cards", ids):
            value = json.loads(row["template"])
            result.setdefault(row["turn_id"], []).append({"id": row["id"], "state": row["state"], "name": value["name"], "avatar": row["avatar"],
                "description": value.get("description", ""), "skills": len(value["skills"]),
                "routines": [{key: routine[key] for key in ("title", "schedule", "when")} for routine in value["routines"]],
                "connections": value["connections"], **self._found(row), **({"url": row["url"]} if row["url"] else {}),
                "shareable": shareable, **({"share_url": row["link"]} if row["link"] else {}),
                **(self._prepared(value) if row["state"] == "published" else {})})
        return result

    def _prepared(self, value):
        _, _, folder = export_files(self.service, checked(value))
        return {"folder": str(folder), "folder_id": folder.name}
