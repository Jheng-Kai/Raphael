from raphael_core.agent.history import AgentHistory
from raphael_core.connectors.apps import SERVER_APPS
from raphael_core.connectors.cards import ConnectorCards
from raphael_core.connectors.service import ConnectorsService

from .test_service import add, rpc, service, stdio, tools_of, turn_off  # noqa: F401


async def off_tools(rpc, server_id):
    return {tool["name"] for tool in await tools_of(rpc, server_id) if not tool["enabled"]}


async def test_a_tool_the_owner_turned_off_stays_off_after_a_refresh(rpc, service, servers, calls):
    server_id = await add(rpc, servers)
    await turn_off(rpc, server_id, "wipe")
    await rpc.call("integrations.refresh", {"id": server_id})
    assert await off_tools(rpc, server_id) == {"wipe"}
    result = await service.call(f"mcp:{server_id}/wipe", {}, approver="auto")
    assert result.kind == "blocked" and calls == []


async def test_a_tool_the_owner_turned_off_stays_off_when_the_server_is_renamed(rpc, service, servers, calls):
    server_id = await add(rpc, servers)
    await turn_off(rpc, server_id, "wipe")
    servers.by_name["My notes"] = servers.by_name["Notes"]
    await rpc.call("integrations.update", stdio("My notes", id=server_id, env=[{"name": "API_KEY", "value": ""}]))
    result = await service.call(f"mcp:{server_id}/wipe", {}, approver="auto")
    assert calls == [], "the tool the owner turned off was run"
    assert result.kind == "blocked"
    assert await off_tools(rpc, server_id) == {"wipe"}


async def test_a_workflow_the_owner_turned_off_stays_off_when_n8n_is_signed_in_again(rpc, service, servers, calls, conn, tmp_path, vault):
    cards = ConnectorCards(conn, rpc, ConnectorsService(tmp_path, vault, service))
    cards.register(rpc)
    servers.add("n8n")

    async def sign_in(token, reconnect):
        turn = AgentHistory(conn).add(session_id=token, question="Connect n8n", route="answer", prefix="", text="", status="done",
                                      source="app", member_id=0)
        card = cards.show(turn_id=turn, member_id=0, conversation_id=None, app=SERVER_APPS["n8n"], language="en", reconnect=reconnect)
        fields = {"url": "https://flows.example.invalid/mcp", "token": token}
        await rpc.call("integrations.card_connect", {"id": card.id, "fields": fields})
        await cards.idle()
        assert cards.store.get(card.id).state == "connected"

    try:
        await sign_in("first-token", False)
        [server] = service._config.servers()
        await turn_off(rpc, server.id, "wipe")
        assert await off_tools(rpc, server.id) == {"wipe"}
        await sign_in("second-token", True)
        assert await off_tools(rpc, server.id) == {"wipe"}, "signing in again turned the workflow back on"
    finally:
        await cards.aclose()
