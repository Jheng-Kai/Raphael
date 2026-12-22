import copy
import logging
import math
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager

from ..brain.meter import Usage, billing_of
from ..brain.spend import SpendTracker
from ..brain.windows import known_window
from ..worker.makeup import scaled

logger = logging.getLogger(__name__)

PURPOSE = "agent"


class Ledger:
    def __init__(self, spend: SpendTracker, purpose: str = PURPOSE, *, store: bool = True) -> None:
        self._spend = spend
        self._purpose = purpose
        self._store = store
        self.total = 0.0
        self.model: str | None = None
        self.calls: list[dict] = []
        self.job: str | None = None
        self.member_id: int | None = None
        self.conversation_id: int | None = None
        self.turn_id: int | None = None
        self.task_id: int | None = None
        self.window_of: Callable[[str | None], int | None] = known_window
        self.affordable: Callable[[float], bool] | None = None
        self._counted_requests: set[str] = set()

    def work(self) -> dict:
        return {"conversation_id": self.conversation_id, "turn_id": self.turn_id or None, "task_id": self.task_id}

    @contextmanager
    def filed_apart(self) -> Iterator["Ledger"]:
        apart, before = copy.copy(self), self.total
        if (outer := self.affordable) is not None:
            apart.affordable = lambda pending=0.0: outer(pending + apart.total - before)
        try:
            yield apart
        finally:
            self.total += apart.total - before

    def _window(self, model: str | None, window: int | None) -> int | None:
        if window is None:
            try:
                window = self.window_of(model)
            except Exception as exc:
                logger.warning("Could not read the model's context window: %s", type(exc).__name__)
                return None
        return window if type(window) is int and window > 0 else None

    def begin(self, model: str, estimate_usd: float, retry_of: str | None = None, *, job: str | None = None,
              window: int | None = None) -> str | None:
        billing = billing_of(model)
        if billing != "api":
            return None
        try:
            return self._spend.begin(purpose=self._purpose, model=model, cost_usd=estimate_usd,
                                     job=job or self.job, billing=billing, member_id=self.member_id, retry_of=retry_of,
                                     context_window=self._window(model, window), **self.work())
        except Exception as exc:
            logger.warning("Could not note a provider request before sending it: %s", type(exc).__name__)
            return None

    def sent(self, request_id: str | None) -> None:
        if request_id is not None:
            try:
                self._spend.sent(request_id)
            except Exception as exc:
                logger.warning("Could not mark a provider request as sent: %s", type(exc).__name__)

    def request(self, model: str, estimate_usd: float, retry_of: str | None = None, *, job: str | None = None,
                window: int | None = None) -> "Request":
        return Request(self, model, estimate_usd, retry_of, job=job, window=window)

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
        window: int | None = None,
        prompt: dict | None = None,
        grain: str = "request",
    ) -> None:
        if usage is not None:
            prompt_tokens, completion_tokens = usage.prompt, usage.output
        if not (math.isfinite(cost_usd) and cost_usd >= 0):
            logger.warning("A cost the spend cannot take was counted as nothing: ValueError")
            return
        split = usage or Usage(input=prompt_tokens, output=completion_tokens)
        if request_id is None or request_id not in self._counted_requests:
            if request_id is not None:
                self._counted_requests.add(request_id)
            self.total += cost_usd
            self.calls.append({"model": model or "", "at_ms": self._spend._now_ms(), "ms": max(0, int(ms)),
                               "tokens": max(0, prompt_tokens) + max(0, completion_tokens),
                               "input": split.input, "cache_read": split.cache_read, "cache_write": split.cache_write,
                               "cache_write_long": split.cache_write_long, "output": split.output,
                               "reasoning": split.reasoning, "cost_usd": cost_usd, "outcome": outcome})
            if billing_source == "subscription":
                self.calls[-1].update(cost_usd=None, billing_source="subscription")
            if model and job != "safety":
                self.model = model
        if not self._store:
            return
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
                context_window=self._window(model, window),
                makeup=scaled(prompt, prompt_tokens),
                grain=grain,
                **self.work(),
            )
        except Exception as exc:
            logger.warning("Could not record what the assistant spent: %s", type(exc).__name__)


class Request:
    def __init__(self, ledger: Ledger, model: str, estimate_usd: float, retry_of: str | None = None, *,
                 job: str | None = None, window: int | None = None) -> None:
        self._ledger, self._model, self._estimate_usd, self._retry_of = ledger, model, estimate_usd, retry_of
        self._job, self._window = job, window
        self.request_id = ledger.begin(model, estimate_usd, retry_of, job=job, window=window)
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

    def _fields(self, fields: dict) -> dict:
        return {"job": self._job, "window": self._window, **fields}

    def cut(self, stop_reason: str = "cut", **fields) -> None:
        if self.in_flight:
            self.in_flight = False
            self._ledger.add(model=self._model, cost_usd=self._estimate_usd, request_id=self.request_id,
                             estimated=True, stop_reason=stop_reason, duration_ms=self._ran_ms(),
                             retry_of=self._retry_of, **self._fields(fields))

    def failed(self, error: BaseException, *, lost: bool = False) -> str | None:
        if lost or getattr(error, "began", False):
            self.cut()
            return self.request_id
        self.refused()
        return None

    def paid(self, **fields) -> None:
        self.in_flight = False
        self._ledger.add(request_id=self.request_id, duration_ms=self._ran_ms(), retry_of=self._retry_of,
                         **self._fields(fields))
