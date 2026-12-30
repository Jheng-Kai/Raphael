from ..agent import delegate as delegation
from ..agent.tools import ToolResult
from ..services.attachment_store import turn_scope


def _own_piece(self, source, identifier):
    child = self._store.get(identifier) if type(identifier) is int else None
    if child is None or child.mode != "delegate" or child.member_id != source.member_id:
        return None
    origin = self._history.get(child.source_turn_id or 0)
    return child if origin is not None and origin.conversation_id == source.conversation_id else None


def collected(self, source, arguments):
    child = _own_piece(self, source, arguments["collect"]) if len(arguments) == 1 else None
    if child is None:
        return None
    if child.state in ("queued", "running", "waiting"):
        return delegation.handed({"state": "running"})
    result = {"goal": child.text[:200], "status": delegation.status_of(child.state, child.reason, timed_out=False),
              "summary": "" if child.state == "cancelled" else child.full_report[:delegation.SUMMARY_MAX]}
    return ToolResult(delegation.DELEGATE_TASK, True, delegation.results_text([result]), untrusted=True)


async def tell(self, source, arguments):
    identifier, words = arguments.get("task_id"), arguments["message"]
    if (set(arguments) != {"task_id", "message"} or not isinstance(words, str) or not 0 < len(words.strip()) <= delegation.GOAL_MAX
            or (child := _own_piece(self, source, identifier)) is None or (run := self._runs.get(child.id)) is None):
        return None
    if await self._steer_run(run, delegation.TOLD + words.strip(), harness_note=True):
        return delegation.handed({"task_id": identifier, "state": "running"})


async def finish(self, source, parent, ids, pieces, default, *, chat=None):
    results = []
    try:
        timed_out = await self._wait_for_delegates(ids, parent, chat=chat)
        attachments = {}
        for index, (identifier, piece) in enumerate(zip(ids, pieces), 1):
            child = self._store.get(identifier)
            stats = self._delegate_stats.get(identifier, {})
            ended = child.finished_at_ms or self._now_ms()
            results.append(delegation.result_for(
                index, piece, status=delegation.status_of(child.state, child.reason, timed_out=identifier in timed_out),
                summary="" if child.state == "cancelled" else child.full_report, reason=child.reason,
                files=stats.get("files", []), model=child.model_ref or default, tokens=stats.get("tokens", 0),
                cost_usd=child.cost_usd, model_calls=child.model_calls, tool_calls=child.tool_calls,
                duration_ms=max(0, ended - (child.started_at_ms or child.created_at_ms))))
            if child.state == "done" and (files := stats.get("attachments")):
                results[-1]["attachments"] = files
                attachments.update((file["id"], file) for file in files)
        if attachments:
            with self._metrics_conn:
                current = self._history.get(source.id)
                if current is not None and current.session_id == source.session_id and current.status != "withdrawn":
                    self._attachment_store.share(attachments.values(), turn_scope(chat) if chat else f"turn:{source.id}")
                else:
                    for result in results:
                        result.pop("attachments", None)
        if parent is not None and (run := self._runs.get(parent.id)) is not None:
            run.spent_by_children += sum(item["cost_usd"] for item in results)
    finally:
        for identifier in ids:
            self._delegate_stats.pop(identifier, None)
    data = delegation.results_text(results)
    return data if chat else ToolResult(delegation.DELEGATE_TASK, True, data, untrusted=True)
