from ..agent import delegate as delegation
from ..agent.tools import ToolResult


async def finish(self, source, parent, ids, pieces, timeout, default):
    results = []
    try:
        timed_out = await self._wait_for_delegates(ids, timeout, parent)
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
                    self._attachment_store.share(attachments.values(), f"turn:{source.id}")
                else:
                    for result in results:
                        result.pop("attachments", None)
        if parent is not None and (run := self._runs.get(parent.id)) is not None:
            run.spent_by_children += sum(item["cost_usd"] for item in results)
    finally:
        for identifier in ids:
            self._delegate_stats.pop(identifier, None)
    return ToolResult(delegation.DELEGATE_TASK, True, delegation.results_text(results), untrusted=True)
