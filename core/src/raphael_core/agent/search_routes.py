import asyncio
import logging

from ..computer.local_tools import member_context
from ..protocol import invalid_params
from ..services.common import ServiceError
from .cli.discovery import brain_ref
from .ledger import Ledger
from .tools import searching_model

logger = logging.getLogger(__name__)

TEST_QUERY = "Who founded Wikipedia and when?"
TEST_S = 100.0
TEST_SYSTEM = "You check that web search works. Run exactly one web search, then answer with the single word done."
TEST_USER = f"Search the web for: {TEST_QUERY}"


class SearchRoutes:
    def __init__(self, agent, members):
        self._agent, self._members = agent, members
        self._testing = set()

    def register(self, router):
        router.register("services.test_search", self.test)

    async def _route(self, speaker, model, ledger, order):
        agent = self._agent
        own = agent._tools.searches_itself(model)
        allowed = await self._allowed(speaker.id, ledger)
        if own and allowed == "runs":
            return {"own": brain_ref(model)[0], "service": "", "why": ""}
        api = bool(searching_model(model))
        services = order(api)
        skipped = not api and services[0] == "openrouter"
        why = "refused" if allowed == "refused" else "api_only" if skipped else "asks" if own else ""
        return {"own": "", "service": services[1] if skipped else services[0], "why": why}

    async def _allowed(self, member_id, ledger):
        return await self._agent._gate.search_permission(member_context(member_id), language=self._agent.language, ledger=ledger)

    async def members(self):
        ledger = Ledger(self._agent._spend, store=False)
        orders = {}

        def order(api):
            if api not in orders:
                orders[api] = self._agent._tools.services.search_order(api=api)
            return orders[api]

        people = [self._members.speaker(0), *(member.speaker() for member in self._members.store.members() if not member.hidden)]
        return [{"id": person.id, "name": person.name,
                 **await self._route(person, self._agent._read_settings(person).model, ledger, order)} for person in people]

    async def test(self, params):
        member_id = params.get("member_id")
        if type(member_id) is not int or (speaker := self._members.speaker(member_id)) is None:
            raise invalid_params("member_id must name a member")
        if not self._agent._tools.services.enabled("search"):
            return {"error": "off"}
        if member_id in self._testing:
            return {"error": "busy"}
        self._testing.add(member_id)
        try:
            return await self._try(speaker)
        finally:
            self._testing.discard(member_id)

    async def _try(self, speaker):
        ledger = Ledger(self._agent._spend)
        settings = self._agent._read_settings(speaker)
        model, hub = settings.model, self._agent._tools.services
        route = await self._route(speaker, model, ledger, lambda api: hub.search_order(api=api))
        if route["why"] == "refused":
            return {"error": "refused", "tried": {}}
        if route["service"] == "openrouter" and self._agent._over_budget(settings.limit_usd):
            return {"error": "monthly_budget", "tried": {"openrouter": "monthly_budget"}}
        tried = {}
        if route["own"]:
            if (failure := await self._own(speaker.id, model, ledger)) is None:
                return {"ok": True, "own": route["own"], "service": "", "tried": tried}
            tried[route["own"]] = failure
            if not hub.enabled("search"):
                return {"error": "off"}
            if await self._allowed(speaker.id, ledger) == "refused":
                return {"error": "refused", "tried": {}}
        result = await self._agent._tools.web_search(TEST_QUERY, model, ledger)
        data = result.data or {}
        if result.ok:
            return {"ok": True, "own": "", "service": result.detail, "tried": {**tried, **data.get("tried", {})}}
        return {"error": str(result.error), "tried": {**tried, **data.get("tried", {})}}

    async def _own(self, member_id, model, ledger):
        from ..background.cli import RoomCliSessions
        from ..worker.loop import ToolOutcome
        from .cli.loop import CLI_SILENCE_S, CliLoop

        found = []

        async def allowed():
            return self._agent._tools.searches_itself(model) and await self._allowed(member_id, ledger) == "runs"

        async def refuse(*args):
            return ToolOutcome(False, "no_tools")

        async def searched(event):
            found.append(event["ok"] and bool(event["results"]))

        loop = CliLoop(brains=self._agent._cli_brains, sessions=RoomCliSessions(), member_id=member_id,
                       conversation_id=f"search-test-{member_id}", model=model, ledger=ledger, language="en", plain=True,
                       system=TEST_SYSTEM, user=TEST_USER, tools=[], progress=lambda text: None, thinking=lambda text: None,
                       event=lambda text: None, execute=refuse, resume_session=False, rate_limit_waits=(), stall_s=CLI_SILENCE_S)
        loop.search_itself(searched, allowed)
        try:
            await asyncio.wait_for(loop.run(), TEST_S)
            return None if any(found) else loop.failure or ("no_results" if found else "unavailable")
        except TimeoutError:
            return "timeout"
        except (ServiceError, OSError, ValueError) as error:
            logger.warning("A member's own search could not be tested: %s", type(error).__name__)
            return "error"
        finally:
            await loop.aclose()
