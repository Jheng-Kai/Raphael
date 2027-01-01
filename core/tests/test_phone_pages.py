import asyncio
import base64
import json
from pathlib import Path

import pytest

from raphael_core.app import App
from raphael_core.protocol import RpcError

CONTRACT = Path(__file__).resolve().parents[2] / "app/src-tauri/link/contract"
HTML = "<h1>Ferry fares</h1><input id=seats>"


def sample(name):
    return json.loads((CONTRACT / (name + ".json")).read_text(encoding="utf-8"))


@pytest.fixture
async def phone(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)

    async def call(method, **params):
        return await app.call("remote.call", {"peer": "example", "connection": None, "method": method, "params": params})

    try:
        yield app, call
    finally:
        await app.aclose()


def add_turn(app, **fields):
    values = dict(session_id="visible", source="app", question="Show the fares", route="answer", prefix="",
                  text="Here they are.", status="done", conversation_id=app.agent.conversations.main())
    return app.agent._history.add(**dict(values, **fields))


def add_page(app, turn_id, **fields):
    turn = app.agent.turn(turn_id)
    values = dict(turn_id=turn_id, member_id=turn.member_id, conversation_id=turn.conversation_id,
                  title="Ferry fares", html=HTML)
    return app.agent.pages.store.write(**dict(values, **fields))


async def html_of(call, page_id, **params):
    reply = await call("pages.read", id=page_id, theme="light", **params)
    data = base64.b64decode(reply["data"])
    assert reply["size"] == len(data)
    return reply, data.decode("utf-8")


async def test_a_page_is_read_as_the_frame_gets_it_with_its_policy_and_kept_state(phone, tmp_path):
    app, call = phone
    page = add_page(app, add_turn(app))
    assert await call("pages.state", id=page["id"], state={"fields": {"#seats": "2"}}) == sample("pages.state")["result"]
    reply, text = await html_of(call, page["id"])
    assert reply.keys() == sample("pages.read")["result"].keys()
    assert (reply["kind"], reply["title"], reply["rev"], reply["offset"], reply["mime"]) == ("page", "Ferry fares", 1, 0, "text/html")
    assert text.startswith('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')
    assert "default-src &#x27;none&#x27;" in text and "sandbox" not in text.split("<title>")[0]
    assert "window.__raphaelState" in text and "#seats" in text and "raphaelPage" in text and text.endswith(HTML)
    assert str(tmp_path) not in text and "127.0.0.1" not in text
    ranged = await call("pages.read", id=page["id"], theme="light", offset=4, length=8)
    assert (ranged["size"], ranged["offset"], ranged["rev"]) == (reply["size"], 4, 1)
    assert base64.b64decode(ranged["data"]) == text.encode()[4:12]
    dark = await call("pages.read", id=page["id"], theme="dark")
    assert "data-theme','dark'" in base64.b64decode(dark["data"]).decode()
    for bad in ({"offset": reply["size"] + 1}, {"length": 0}, {"offset": -1}):
        with pytest.raises(RpcError):
            await call("pages.read", id=page["id"], theme="light", **bad)
    changes = []
    app.set_notifier(lambda method, params: changes.append((method, params)))
    updated = app.agent.pages.store.update(page["id"], "<p>New fares</p>")
    app.agent.pages.changed(updated)
    turn = app.agent.turn(page["turn_id"])
    told = next(params for method, params in changes if method == "agent.turn")
    assert (told["turn_id"], told["conversation_id"]) == (turn.id, turn.conversation_id)
    assert (await call("pages.read", id=page["id"], theme="light"))["rev"] == 2


async def test_a_report_comes_with_only_the_people_it_names(phone):
    app, call = phone
    named = (await app.call("members.create", {"name": "Mira", "avatar": "slime:color:lavender"}))["member"]["id"]
    await app.call("members.create", {"name": "Kai"})
    report = sample("pages.read")["examples"][1]["result"]["report"]
    report = json.loads(json.dumps(report).replace('"member_id": 7', f'"member_id": {named}'))
    report["sections"].append({"kind": "team", "nodes": [{"id": "a", "member_id": 0}, {"id": "b", "member_id": 9999}], "edges": []})
    page = add_page(app, add_turn(app), tool_input={"report": report})
    reply = await call("pages.read", id=page["id"], theme="light")
    assert reply.keys() == sample("pages.read")["examples"][1]["result"].keys()
    assert reply["kind"] == "report" and reply["report"] == report
    first = (await app.call("members.list", {}))["members"]
    raphael = next(row["name"] for row in first if row["id"] == 0)
    assert reply["people"] == [{"id": named, "name": "Mira", "colour": "#905AFB"},
                               {"id": 0, "name": raphael, "colour": "#3DB5FF"}]
    with pytest.raises(RpcError):
        await call("pages.state", id=page["id"], state={"custom": 1})


async def test_only_a_page_the_phone_can_see_is_read_or_kept(phone):
    app, call = phone
    shown = add_page(app, add_turn(app))
    hidden = [add_page(app, add_turn(app, source="side", session_id="side")),
              add_page(app, add_turn(app, source="panel", session_id="panel")),
              add_page(app, add_turn(app, status="withdrawn", session_id="gone")),
              add_page(app, add_turn(app), source="mcp", server="tools", tool="board")]
    for page in hidden:
        for method, params in (("pages.read", {"theme": "light"}), ("pages.state", {"state": {"custom": 1}})):
            with pytest.raises(RpcError, match="unavailable page"):
                await call(method, id=page["id"], **params)
        assert app.agent.pages.store.state(page["id"]) is None
    with pytest.raises(RpcError) as gone:
        await call("pages.read", id="x" * 32, theme="light")
    assert gone.value.data == {"kind": "page_gone"}
    for state in ({"custom": "x" * (64 * 1024)}, {"other": 1}, "text"):
        with pytest.raises(RpcError):
            await call("pages.state", id=shown["id"], state=state)
    with app._conn:
        app._conn.execute("UPDATE pages SET version=1 WHERE id=?", (shown["id"],))
    assert (await call("pages.read", id=shown["id"], theme="light"))["kind"] == "page"


async def test_cards_and_the_library_tell_which_page_opens(phone):
    app, call = phone
    turn = add_turn(app)
    page = add_page(app, turn)
    plugin = add_page(app, turn, title="Board", source="mcp", server="tools", tool="board")
    reference = {"id": page["id"], "rev": 1, "kind": "page"}
    view = (await call("agent.history.list", member_id=0, conversation_id=app.agent.conversations.main()))["turns"][-1]
    cards = view.get("cards") or view["deferred"]["cards"]
    assert [card.get("page") for card in cards] == [reference, None]
    assert all(card["title_key"] == "page.kind" and card["open_computer"] for card in cards)
    assert (await call("members.library", member_id=0))["files"] == []
    listed = await call("members.library", member_id=0, pages=True)
    item, = listed["files"]
    expected = sample("members.library")["examples"][-1]["result"]["files"][0]
    assert item.keys() == expected.keys()
    assert item == {"id": page["id"], "name": "Ferry fares", "kind": "page", "at_ms": page["created_at_ms"],
                    "turn_id": turn, "conversation_id": app.agent.turn(turn).conversation_id, "page": reference}
    assert plugin["id"] not in json.dumps(listed)
    assert page["id"] not in json.dumps(await call("messages.search", query="Ferry fares"))


async def test_a_page_shown_in_a_group_opens_from_the_room(phone):
    app, call = phone
    ids = [app.members.primary_id()]
    ids.append((await app.call("members.create", {"name": "Mira"}))["member"]["id"])
    room = (await call("rooms.create", **dict(sample("rooms.create")["params"], member_ids=ids)))["room"]["id"]
    thread = app.rooms._thread(app.rooms._room({"room_id": room}))
    turn = add_turn(app, scope="room", source="room", route="room", room_id=room, thread_id=thread,
                    member_id=ids[1], conversation_id=None, session_id="room")
    page = add_page(app, turn)
    with pytest.raises(RpcError):
        await call("pages.read", id=page["id"], theme="light")
    with app._conn:
        app._conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,request_id,turn_id,attachments) "
                          "VALUES(?,?,?,?,?,?,?,'[]')", (room, thread, ids[1], "Here are the fares.", 1, "fares", turn))
    assert (await call("pages.read", id=page["id"], theme="light"))["title"] == "Ferry fares"
    message = (await call("rooms.messages", room_id=room))["messages"][-1]
    assert [card["page"] for card in message["cards"]] == [{"id": page["id"], "rev": 1, "kind": "page"}]


async def test_a_side_chat_page_opens_with_its_side_chat(phone):
    app, call = phone
    conversation = app.agent.conversations.main()
    place = dict(member_id=0, conversation_id=conversation)
    asked = await call("agent.history.side.ask", question="Where is the ferry?", request_id="one", **place)
    chat = asked["chat_id"]
    for _ in range(500):
        read = await call("agent.history.side.read", chat_id=chat, **place)
        if read["messages"][-1]["state"] != "running":
            break
        await asyncio.sleep(0.01)
    page = add_page(app, read["messages"][-1]["turn_id"])
    with pytest.raises(RpcError):
        await call("pages.read", id=page["id"], theme="light")
    assert (await call("pages.read", id=page["id"], theme="light", chat_id=chat, **place))["kind"] == "page"
    item = (await call("agent.history.side.read", chat_id=chat, **place))["messages"][-1]
    assert [card["page"]["id"] for card in item["cards"]] == [page["id"]]
    assert await call("pages.state", id=page["id"], state={"custom": 2}, chat_id=chat, **place) == {"kept": True}
