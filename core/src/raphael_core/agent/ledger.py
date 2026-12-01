import logging
import math
import time

from ..brain.meter import Usage, billing_of
from ..brain.spend import SpendTracker

logger = logging.getLogger(__name__)

PURPOSE = "agent"


class Ledger:
    def __init__(self, spend: SpendTracker, purpose: str = PURPOSE) -> None:
        self._spend = spend
        self._purpose = purpose
        self.total = 0.0
        self.model: str | None = None
        self.calls: list[dict] = []
        self.job: str | None = None
        self.member_id: int | None = None
        self._counted_requests: set[str] = set()

    def begin(self, model: str, estimate_usd: float, retry_of: str | None = None) -> str | None:
        billing = billing_of(model)
        if billing != "api":
            return None
        try:
            return self._spend.begin(purpose=self._purpose, model=model, cost_usd=estimate_usd,
                                     job=self.job, billing=billing, member_id=self.member_id, retry_of=retry_of)
        except Exception as exc:
            logger.warning("Could not note a provider request before sending it: %s", type(exc).__name__)
            return None

    def sent(self, request_id: str | None) -> None:
        if request_id is not None:
            try:
                self._spend.sent(request_id)
            except Exception as exc:
                logger.warning("Could not mark a provider request as sent: %s", type(exc).__name__)

    def request(self, model: str, estimate_usd: float, retry_of: str | None = None) -> "Request":
        return Request(self, model, estimate_usd, retry_of)

    def discard(self, request_id: str | None) -> None:
        if request_id is not None:
            try:
                self._spend.discard(request_id)
            except Exception as exc:
                logger.warning("Could not discard a refused provider request: %s", type(exc).__name__)

    def include_media(self, billing: dict) -> None:
        cost = billing.get("cost_usd")
        self.total += cost if isinstance(cost, (int, float)) and math.isfinite(cost) and cost >= 0 else 0
        self.calls.append({"model": billing["model"], "at_ms": self._spend._now_ms(), "ms": 0,
                           "tokens": 0, "cost_usd": cost or 0, "outcome": "ok" if cost is not None else "cost_unknown"})
        if billing.get("billing_source") == "subscription":
            self.calls[-1].update(cost_usd=None, outcome="subscription", billing_source="subscription")

    def add(
        self,
        *,
        model: str | None,
        cost_usd: float,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        ms: int = 0,
        outcome: str = "ok",
        billing_source: str | None = None,
        usage: Usage | None = None,
        job: str | None = None,
        member_id: int | None = None,
        request_id: str | None = None,
        estimated: bool = False,
        stop_reason: str | None = None,
        duration_ms: int | None = None,
        retry_of: str | None = None,
    ) -> None:
        if usage is not None:
            prompt_tokens, completion_tokens = usage.prompt, usage.output
        if not (math.isfinite(cost_usd) and cost_usd >= 0):
            logger.warning("A cost the spend cannot take was counted as nothing: ValueError")
            return
        if request_id is None or request_id not in self._counted_requests:
            if request_id is not None:
                self._counted_requests.add(request_id)
            self.total += cost_usd
            self.calls.append({"model": model or "", "at_ms": self._spend._now_ms(), "ms": max(0, int(ms)),
                               "tokens": max(0, prompt_tokens) + max(0, completion_tokens),
                               "cost_usd": cost_usd, "outcome": outcome})
            if billing_source == "subscription":
                self.calls[-1].update(cost_usd=None, billing_source="subscription")
            if model:
                self.model = model
        try:
            self._spend.record(
                purpose=self._purpose,
                model=model,
                cost_usd=cost_usd,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                usage=usage,
                job=job or self.job,
                billing=billing_source or billing_of(model),
                member_id=member_id if member_id is not None else self.member_id,
                request_id=request_id,
                estimated=estimated,
                stop_reason=stop_reason,
                duration_ms=duration_ms,
                retry_of=retry_of,
            )
        except Exception as exc:
            logger.warning("Could not record what the assistant spent: %s", type(exc).__name__)


class Request:
    def __init__(self, ledger: Ledger, model: str, estimate_usd: float, retry_of: str | None = None) -> None:
        self._ledger, self._model, self._estimate_usd, self._retry_of = ledger, model, estimate_usd, retry_of
        self.request_id = ledger.begin(model, estimate_usd, retry_of)
        self.in_flight = False

    def sent(self) -> None:
        self.in_flight = True
        self._sent_at = time.perf_counter()
        self._ledger.sent(self.request_id)

    def refused(self) -> None:
        self.in_flight = False
        self._ledger.discard(self.request_id)

    def _ran_ms(self) -> int:
        return int((time.perf_counter() - self._sent_at) * 1000)

    def cut(self, stop_reason: str = "cut", **fields) -> None:
        if self.in_flight:
            self.in_flight = False
            self._ledger.add(model=self._model, cost_usd=self._estimate_usd, request_id=self.request_id,
                             estimated=True, stop_reason=stop_reason, duration_ms=self._ran_ms(),
                             retry_of=self._retry_of, **fields)

    def paid(self, **fields) -> None:
        self.in_flight = False
        self._ledger.add(request_id=self.request_id, duration_ms=self._ran_ms(), retry_of=self._retry_of, **fields)
