from pathlib import Path
import json

import httpx
import pytest

from agent.test_narration import chat
from agent.test_tools import nominatim
from raphael_core.agent.cli.loop import CliLoop
from cli_signin_kit import command as signed_cli
from raphael_core.agent.cli.discovery import CliBrains
from raphael_core.agent.cli.drivers import Driver, Event
from raphael_core.agent.harness_tools import REMOVE_KEY
from raphael_core.agent.policy import Tier
from raphael_core.agent.speaker import Speaker
from raphael_core.agent.team import TEAM_TOOLS
from raphael_core.background.snapshot import BUILTIN, FIND_MAX, take_snapshot
from raphael_core.brain.clis import CLIS
from raphael_core.management import DEFINITIONS, MANAGEMENT_TOOLS
from raphael_core.worker.loop import Outcome
from .test_answering import client, setup, typed, live_said  # noqa: F401


def snapshot(**kwargs):
    return take_snapshot(None, speaker=Speaker(capabilities=frozenset({"chief"})),
                         team=TEAM_TOOLS, memory=True, interactive=True, max_tier=Tier.T3, **kwargs)


def found_names(offered, query):
    return [item["function"]["name"] for item in offered.find(query)[0]]


def test_shopping_delivery_and_places_fit_a_small_discovery_result():
    from raphael_core.worker.guards import MIN_RESULT_CHARS
    offered = snapshot()
    for query in ("places", "order tracking", "delivery", "product", "shipment"):
        found, lines = offered.find(query)
        assert "show_items" in {f["function"]["name"] for f in found}, query
        assert len("\n".join(lines)) <= MIN_RESULT_CHARS, query


def test_travel_discovery_fits_a_small_result_with_all_four_item_schemas():
    from raphael_core.worker.guards import MIN_RESULT_CHARS
    offered = snapshot()
    for query in ("show_trip", "flights", "hotels", "cars", "events"):
        found, lines = offered.find(query)
        trip = next(item["function"] for item in found if item["function"]["name"] == "show_trip")
        assert len(trip["parameters"]["properties"]["items"]["items"]["anyOf"]) == 4
        assert len("\n".join(lines)) <= MIN_RESULT_CHARS, query


def test_default_primary_offer_fits_the_measured_pre_unit_budget():
    offered = snapshot()
    assert len(offered.definitions) == 40
    assert offered.definitions == snapshot(turned_off={"map"}).definitions
    assert not set(offered.refs) & MANAGEMENT_TOOLS
    assert set(offered.management) == set(DEFINITIONS) | {REMOVE_KEY}
    assert {"find_tools", "use_tool"} <= set(offered.refs)


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_a_member_finds_and_calls_show_items_without_listing_it(setup, client, monkeypatch, brain):
    rig, team = setup
    member = team.members.store.create_member(name="Writer", role="Writer", model="")
    query = {"query": "compare shopping products"}
    item = {"title": "Linen bag", "price": 30, "currency": "USD", "store": "Loom", "url": "https://example.org/bag"}
    use = {"name": "show_items", "arguments": {"kind": "products", "items": [item]}}
    assert snapshot().definitions == snapshot(turned_off={"show_items"}).definitions
    if brain == "api":
        client.chats = [chat("", ("find_tools", query)), chat("", ("use_tool", use)), live_said("Ready.")]
    else:
        rig.settings.set("agent_model", "cli:codex:test")
        observed = []
        async def work(loop):
            before = json.dumps(loop.tools)
            found = await loop._tool("find", "find_tools", query)
            used = await loop._tool("draw", "use_tool", use)
            observed.append((before, found, used, json.dumps(loop.tools), loop.catalog_changed))
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    assert (await typed(rig, "Compare bags.", member.id, language="en"))["status"] == "done"
    if brain == "cli":
        [(before, found, used, after, changed)] = observed
        assert '"name": "show_items"' not in before and before == after and not changed
        assert found.ok and '"name": "show_items"' in found.content
        assert used.ok and "```products" in used.content and "Linen bag" in used.content
    else:
        first, second, last = client.chat_calls[:3]
        assert "show_items" not in {item["function"]["name"] for item in first["tools"]}
        assert first["tools"] == second["tools"] == last["tools"]
        assert '"name": "show_items"' in second["messages"][-1]["content"]
        assert "```products" in last["messages"][-1]["content"] and "Linen bag" in last["messages"][-1]["content"]


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_a_member_finds_and_calls_show_trip_without_listing_it(setup, client, monkeypatch, brain):
    rig, team = setup
    member = team.members.store.create_member(name="Writer", role="Writer", model="")
    query = {"query": "show concert tickets and events"}
    delivered = []
    event = {"type": "concert", "title": "Nightfall", "venue": "Harbor", "start": "2027-01-02T17:00Z"}
    use = {"name": "show_trip", "arguments": {"kind": "events", "items": [event]}}
    if brain == "api":
        def show(**kwargs):
            assert '"name": "show_trip"' in kwargs["messages"][-1]["content"]
            return chat("", ("use_tool", use))
        client.chats = [chat("", ("find_tools", query)), show, live_said("Ready.")]
    else:
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            before = json.dumps(loop.tools)
            assert "show_trip" not in {item["function"]["name"] for item in loop.tools}
            found = await loop._tool("find", "find_tools", query)
            assert found.ok and '"name": "show_trip"' in found.content
            used = await loop._tool("draw", "use_tool", use)
            delivered.append(used.content)
            assert used.ok and "```events" in used.content and "Nightfall" in used.content
            assert json.dumps(loop.tools) == before and not loop.catalog_changed
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    assert (await typed(rig, "Show the concert.", member.id, language="en"))["status"] == "done"
    if brain == "api":
        first, second, last = client.chat_calls
        assert "show_trip" not in {item["function"]["name"] for item in first["tools"]}
        assert first["tools"] == second["tools"] == last["tools"]
        delivered.append(last["messages"][-1]["content"])
    assert len(delivered) == 1 and "```events" in delivered[0] and "Nightfall" in delivered[0]


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_a_member_finds_and_calls_map_without_listing_it(setup, client, monkeypatch, nominatim, brain):
    rig, team = setup
    member = team.members.store.create_member(name="Writer", role="Writer", model="")
    monkeypatch.setattr(rig.service, "_tools", nominatim.tools(client))
    query = {"query": "show places on a map"}
    use = {"name": "map", "arguments": {"title": "Stops", "places": [{"label": "Park", "query": "park"}]}}
    if brain == "api":
        def draw(**kwargs):
            assert not nominatim.requests
            assert '"name": "map"' in kwargs["messages"][-1]["content"]
            return chat("", ("use_tool", use))
        client.chats = [chat("", ("find_tools", query)), draw, live_said("Ready.")]
    else:
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            before = json.dumps(loop.tools)
            assert "map" not in {item["function"]["name"] for item in loop.tools}
            found = await loop._tool("find", "find_tools", query)
            assert found.ok and '"name": "map"' in found.content and not nominatim.requests
            used = await loop._tool("draw", "use_tool", use)
            assert used.ok and "```map" in used.content and "West Park" in used.content
            assert json.dumps(loop.tools) == before and not loop.catalog_changed
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    assert (await typed(rig, "Compare these places on a map.", member.id, language="en"))["status"] == "done"
    if brain == "api":
        first, second, last = client.chat_calls
        assert "map" not in {item["function"]["name"] for item in first["tools"]}
        assert first["tools"] == second["tools"] == last["tools"]
        assert "```map" in last["messages"][-1]["content"] and "West Park" in last["messages"][-1]["content"]
    [request] = nominatim.requests
    assert request.headers["Accept-Language"] == "en"


@pytest.mark.parametrize("primary", [False, True])
@pytest.mark.parametrize("interactive", [False, True])
def test_shared_slack_discovery_never_grants_owner_management(primary, interactive):
    speaker = Speaker(id=2, capabilities=frozenset({"chief"}) if primary else frozenset())
    offered = take_snapshot(None, speaker=speaker, interactive=interactive)
    assert "slack_draft" not in offered.refs and "slack_draft" in offered.work
    assert found_names(offered, "slack_draft") == ["slack_draft"]
    assert "slack_draft" not in offered.refs, "finding a tool does not list it"
    assert offered.reveal("slack_draft").kind == BUILTIN
    assert not offered.listed() & {"slack_draft"}
    assert not offered.refs.keys() & MANAGEMENT_TOOLS
    assert bool(offered.management) == interactive
    assert ("manage_connection" in offered.management) == interactive


@pytest.mark.parametrize("brain", ["api", "cli"])
@pytest.mark.parametrize("primary", [False, True])
async def test_production_turn_discovers_shared_work_without_management(setup, client, monkeypatch, brain, primary):
    rig, team = setup
    writer = team.members.store.create_member(name="Writer", role="Writer", model="")
    member_id = 0 if primary else writer.id
    if brain == "api":
        def discover(**kwargs):
            assert "slack_draft" not in {item["function"]["name"] for item in kwargs["tools"]}
            return chat("Find the work tool.", ("find_tools", {"query": "slack_draft"}))
        def ready(**kwargs):
            names = {item["function"]["name"] for item in kwargs["tools"]}
            assert "slack_draft" not in names and not names & MANAGEMENT_TOOLS
            assert '"name": "slack_draft"' in kwargs["messages"][-1]["content"]
            return live_said("Ready.")
        client.chats = [discover, ready]
    else:
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            before = [item["function"]["name"] for item in loop.tools]
            assert "slack_draft" not in before
            found = await loop._tool("find", "find_tools", {"query": "slack_draft"})
            assert found.ok and '"name": "slack_draft"' in found.content
            assert [item["function"]["name"] for item in loop.tools] == before and not loop.catalog_changed
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    assert (await typed(rig, "Explain your abilities.", member_id, language="en"))["status"] == "done"


@pytest.mark.parametrize("name", [*DEFINITIONS, REMOVE_KEY])
def test_every_management_tool_can_be_discovered_by_name_without_plugins(name):
    offered = snapshot()
    before = json.dumps(offered.definitions)
    added, lines = offered.find(name)
    assert [item["function"]["name"] for item in added] == [name]
    assert len(added) <= FIND_MAX and lines
    assert offered.reveal(name).kind == BUILTIN
    assert json.dumps(offered.definitions) == before, "finding or calling a tool never lists it"


@pytest.mark.parametrize("name", ["group_delete", "room_manage", "member_update"])
def test_explicit_tool_search_cannot_change_the_default_list(name):
    offered = snapshot()
    before = offered.listed()
    assert found_names(offered, name) == [name]
    assert offered.listed() == before and not before & MANAGEMENT_TOOLS


def test_management_cannot_be_discovered_outside_the_owner_private_chat():
    for offered in (snapshot(owner_management=False),
                    take_snapshot(None, speaker=Speaker(capabilities=frozenset({"chief"})))):
        assert not offered.management
        assert not set(offered.refs) & MANAGEMENT_TOOLS
        assert not offered.find("group_delete")[0]
        assert offered.reveal("group_delete") is None
        assert not offered.find(REMOVE_KEY)[0]
        assert offered.reveal(REMOVE_KEY) is None


@pytest.mark.parametrize("brain,budget", [("api", 13570), ("cli", 12790)])
async def test_default_production_prompt_stays_below_the_measured_pre_unit_budget(setup, client, tmp_path, monkeypatch, brain, budget):
    from raphael_core.memory.terms import estimate_tokens

    data = tmp_path / "data"
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(data))
    rig, team = setup
    team.members.store.create_member(name="Writer", role="Writer", model="")
    captured = []
    if brain == "cli":
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            captured.append((loop.system, loop.tools, loop.user))
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    else:
        client.chats = [live_said("Ready.")]
    assert (await typed(rig, "Explain your abilities.", 0, language="en"))["status"] == "done"
    if brain == "api":
        call = client.chat_calls[0]
        captured.append((call["messages"][0]["content"], call["tools"], call["messages"][-1]["content"]))
    system, tools, user = captured[0]
    from raphael_core.agent.team_admin import LEADERSHIP
    assert LEADERSHIP in system and LEADERSHIP not in user
    catalog = snapshot().catalog()
    for guidance in (system, catalog["member_update"]["function"]["description"], catalog["settings_update"]["function"]["description"]):
        assert "never to recover from a failure" in guidance
        assert "Tell the owner what failed" in guidance
    assert len(tools) == 40
    [send] = [item["function"] for item in tools if item["function"]["name"] == "send_message"]
    assert "show_options" in send["parameters"]["required"]
    assert not any(item["function"]["name"] == "next_step" for item in tools)
    for name in ("find_tools", "use_tool", "member_create", "create_member"):
        assert name not in system, name
    for folder, word in ((str(data), "DATA"), (str(Path.home()), "HOME")):
        for form in (json.dumps(folder)[1:-1], folder):
            system = system.replace(form, word)
    assert estimate_tokens(system + json.dumps(tools, ensure_ascii=False, separators=(",", ":"))) <= budget


@pytest.mark.parametrize("brain", ["api", "cli"])
@pytest.mark.parametrize("change", ["folder", "room", "model"])
async def test_owner_request_is_carried_out_by_use_tool_with_the_list_unchanged(setup, client, tmp_path, monkeypatch, brain, change):
    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "bypass")
    writer = team.members.store.create_member(name="Writer", role="Write", model="")
    folder = (await rig.call("groups.create", {"name": "Reports"}))["group"]
    if change == "folder":
        text, name, args = "Delete the folder Reports", "group_delete", {"id": folder["id"]}
        check = lambda: team.members.store.group(folder["id"]) is None
    elif change == "room":
        from raphael_core.members.rooms import RoomsService
        rooms = RoomsService(rig.conn, members=team.members, background=rig.service._background,
                             now_ms=rig.wall)
        rooms.register(rig.rpc)
        room = (await rig.call("rooms.create", {"name": "Review", "member_ids": [0, writer.id]}))["room"]
        text, name = "Rename the group chat Review to Planning", "room_manage"
        args = {"action": "room_update", "arguments": {"room_id": room["id"], "name": "Planning"}}
        check = lambda: rig.conn.execute("SELECT name FROM rooms WHERE id=?", (room["id"],)).fetchone()[0] == "Planning"
    else:
        text, name, args = "Change Writer's model to fake/other", "member_update", {"id": writer.id, "model": "fake/other"}
        check = lambda: team.members.store.member(writer.id).model == "fake/other"
    offered = []
    if brain == "api":
        def choose(**kwargs):
            names = {item["function"]["name"] for item in kwargs["tools"]}
            offered.append(names)
            assert name not in names and "use_tool" in names
            return chat("Apply the owner's request.", ("use_tool", {"name": name, "arguments": args}))
        def finish(**kwargs):
            offered.append({item["function"]["name"] for item in kwargs["tools"]})
            return live_said("Finished.")
        client.chats = [choose, finish]
    else:
        rig.service._cli_brains = CliBrains(home=tmp_path, environ={}, commands={"codex": signed_cli(tmp_path, "codex")})
        rig.settings.set("agent_model", "cli:codex:test")
        async def run(driver, *, endpoint, token, **kwargs):
            async with httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, trust_env=False) as http:
                async def rpc(method, params):
                    response = await http.post(endpoint, json={"jsonrpc": "2.0", "id": method, "method": method, "params": params})
                    return response.json()["result"]
                names = {tool["name"] for tool in (await rpc("tools/list", {}))["tools"]}
                offered.append(names)
                assert name not in names and "use_tool" in names
                if not check():
                    assert not (await rpc("tools/call", {"name": "use_tool", "arguments": {"name": name, "arguments": args}}))["isError"]
            yield Event("final", "Finished.")
        monkeypatch.setattr(Driver, "run", run)
    result = await typed(rig, text, 0, language="en")
    assert result["status"] == "done" and check()
    assert offered and all(names == offered[0] for names in offered)


@pytest.mark.parametrize("text", ["I need a helper for bookkeeping", "我想找人幫忙記帳"])
async def test_bookkeeping_help_can_be_proposed_without_area_words(setup, client, text):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    client.chats = [chat("", ("find_tools", {"query": "member_create"})),
                    chat("", ("use_tool", {"name": "member_create", "arguments": {"name": "Mimi", "role": "Bookkeeping"}})),
                    live_said("Ready for review.")]
    asked = await typed(rig, text, 0)
    prompt = client.chat_calls[0]["messages"][0]["content"]
    assert "create and change members" in prompt and "collect every requested change" in prompt
    assert "member_create" in client.chat_calls[1]["messages"][-1]["content"]
    [draft] = asked["confirm"]["drafts"]
    assert (draft["name"], draft["role"]) == ("Mimi", "Bookkeeping")
    assert not team.members.store.members()
    await rig.confirm(asked["confirm"]["id"], False)


@pytest.mark.parametrize("brain", ["api", "cli"])
async def test_generic_turn_can_find_and_execute_management_in_the_same_turn(setup, client, monkeypatch, brain):
    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "bypass")
    guidance = "collect every requested change before your final reply"
    if brain == "api":
        def discover(**kwargs):
            assert guidance in kwargs["messages"][0]["content"] and guidance not in kwargs["messages"][-1]["content"]
            names = {item["function"]["name"] for item in kwargs["tools"]}
            assert "find_tools" in names and "group_create" not in names
            return chat("Find the action.", ("find_tools", {"query": "create a folder"}))
        def create(**kwargs):
            assert "group_create" not in {item["function"]["name"] for item in kwargs["tools"]}
            return chat("Create the folder.", ("use_tool", {"name": "group_create", "arguments": {"name": "Discovered"}}))
        client.chats = [discover, create, live_said("Finished.")]
    else:
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            assert guidance in loop.system and guidance not in loop.user
            assert "group_create" not in {item["function"]["name"] for item in loop.tools}
            found = await loop._tool("find", "find_tools", {"query": "create a folder"})
            assert found.ok and "group_create" not in {item["function"]["name"] for item in loop.tools}
            assert (await loop._tool("create", "use_tool", {"name": "group_create", "arguments": {"name": "Discovered"}})).ok
            loop._queue.put_nowait(Outcome("done", final="Finished."))
        monkeypatch.setattr(CliLoop, "_work", work)
    assert (await typed(rig, "Do the change we discussed", 0, language="en"))["status"] == "done"
    assert team.members.store.group_by_name("Discovered")


def test_every_answer_form_has_a_route_from_the_shared_offer():
    from raphael_core.agent.self_check import DOCTRINE
    from raphael_core.answer_forms import FORM_KIND
    offered = snapshot()
    description = next(item["function"]["description"] for item in offered.definitions if item["function"]["name"] == "find_tools")
    routes = {
        "places on a map": ("map", ["map"]),
        "flights": ("search_flights", ["flights"]), "cars": ("show_trip", ["cars"]),
        "hotels": ("search_hotels", ["hotels"]), "events": ("show_trip", ["events"]),
        "a delivery": ("show_items", ["shipment", "products", "places"]),
        "stock prices": ("stock_quote", ["stock"]), "scores": ("sports_scores", ["scores"]),
        "spending": ("finance_card", ["holdings", "balances", "transactions", "spending"]),
    }
    kinds = FORM_KIND.pattern.split(")")[0][1:].split("|")
    reached = {kind for kind in kinds if "```" + kind in DOCTRINE}
    for query, (name, forms) in routes.items():
        assert query in description and found_names(offered, query)[0] == name
        schema = json.dumps(offered.find(query)[0][0])
        for form in forms:
            assert form in schema
            reached.add(form)
    from raphael_core.agent.chat_messages import RULES
    from raphael_core.worker.tool_guardrails import CARD_GUIDE
    for kind in ("products", "flights", "hotels"):
        tool = found_names(offered, kind)[0]
        assert tool == ("read_offers" if kind == "products" else "search_" + kind) and tool in CARD_GUIDE
    assert "shopping" in RULES
    assert reached == set(kinds)
    assert found_names(offered, "deliveries")[0] == "show_items"


@pytest.mark.parametrize("brain", ["api", *(cli.id for cli in CLIS)])
async def test_every_brain_can_find_and_run_offer_searches_without_expanding_the_default_list(setup, client, conn, monkeypatch, brain):
    from services.test_offers import URL, site
    rig, team = setup
    requests = []
    tools = site(conn, requests)
    monkeypatch.setattr(rig.service, "_tools", tools)
    member = team.members.store.create_member(name="Writer", role="Writer", model="")
    kinds = {"flights": "search_flights", "hotels": "search_hotels", "products": "read_offers"}
    use = {"name": "read_offers", "arguments": {"urls": [URL]}}
    replies = []
    if brain == "api":
        client.chats = [chat("", ("find_tools", {"query": kind})) for kind in kinds] + [chat("", ("use_tool", use)), live_said("Ready.")]
    else:
        rig.settings.set("agent_model", f"cli:{brain}:test")
        async def work(loop):
            for kind in kinds:
                assert kinds[kind] not in {item["function"]["name"] for item in loop.tools}
                replies.append((await loop._tool(kind, "find_tools", {"query": kind})).content)
            replies.append((await loop._tool("query", "use_tool", use)).content)
            loop._queue.put_nowait(Outcome("done", final="Ready."))
        monkeypatch.setattr(CliLoop, "_work", work)
    asked = await typed(rig, f"Find a hat at {URL}", member.id, language="en")
    assert asked["status"] == "done"
    if brain == "api":
        assert not {item["function"]["name"] for item in client.chat_calls[0]["tools"]} & set(kinds.values())
        replies = [call["messages"][-1]["content"] for call in client.chat_calls[1:]]
    for i, kind in enumerate(kinds):
        assert kinds[kind] in replies[i]
    assert len(requests) == 1 and "Loom" in replies[-1] and "card_use" in replies[-1]
