import json
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from raphael_core import stdio_server
from raphael_core.app import App
from raphael_core.connectors.secret_cards import MOVES
from raphael_core.integrations.vault import MemoryVault
from raphael_core.phone_views import turn_view
from raphael_core.protocol import RpcError


CONTRACT = Path(__file__).resolve().parents[2] / "app/src-tauri/link/contract"


def sample(name):
    return json.loads((CONTRACT / (name + ".json")).read_text(encoding="utf-8"))


@pytest.fixture
async def phone(tmp_path):
    app = App(data_dir=tmp_path / "data", memory_dir=tmp_path / "memory", fake_llm=True)
    app.login_vault.vault = MemoryVault()
    app.secret_cards.resume = AsyncMock(return_value=SimpleNamespace(ok=True))

    async def call(method, **params):
        return await app.call("remote.call", {"peer": "example", "method": method, "params": params})

    try:
        yield app, call
    finally:
        await app.aclose()


def add_turn(app, **fields):
    values = dict(session_id="ferry", source="app", question="Draw the route", route="answer", prefix="",
                  text="Choose a map.", status="done")
    return app.agent._history.add(**dict(values, **fields))


def place(app, key):
    turn = app.agent.turn(key)
    return dict(turn_id=key, member_id=turn.member_id, conversation_id=turn.conversation_id, language="en")


def map_key(app, key):
    return app.secret_cards.show_key(**place(app, key), name="MAP_TILES_API_KEY", purpose="Draw the ferry route")


def with_id(result, identifier):
    return {**result, "secret": dict(result["secret"], id=identifier)}


async def test_secret_cards_keep_the_window_order_and_only_display_fields(phone):
    app, call = phone
    key = add_turn(app)
    cards = app.secret_cards
    args = place(app, key)
    map_key(app, key)
    cards.show_login(**args, site="https://ferry.example/start")
    for server, kind, name, slot in [("telegram", "messaging", "Telegram", "bot_token"),
                                     ("internal", "env", "Ferry Maps", "MAP_TILES_API_KEY"),
                                     ("composio:maps", "composio", "Composio", "API key")]:
        cards.store.open(**args, server_id=server, kind=kind, name=name, secret=slot)
    history = await call("agent.history.list", member_id=0)
    shown = history["turns"][0]["cards"]
    expected, = [row["result"]["turns"][0]["cards"] for row in sample("agent.history.list")["examples"]
                 if row["result"]["turns"][0].get("cards", [{}])[0].get("secret")]
    assert shown == [with_id(row, card.id) for row, card in zip(expected, cards.cards_of(key), strict=True)]
    assert "internal" not in json.dumps(history)
    for state in MOVES:
        raw = dict(cards.cards_of(key)[0].view(), state=state, error="unexpected", name="/private/hidden",
                   purpose="hidden/folder", resumed=state == "resumed")
        turn = dict(id=key, scope="exchange", source="member", peer_id=8, question="Map?", route="exchange",
                    status="done", text="", messages=[], secrets=[raw], created_at_ms=123)
        view = turn_view(turn)["cards"][0]
        assert view["open_computer"]
        assert view["secret"] == dict(id=raw["id"], kind="key", name="", purpose="", state=state, resumed=state == "resumed")
    for name in ("https://ferry.example/login", "http://ferry.example", "https://user@ferry.example", "https://ferry.example?x"):
        turn["secrets"] = [dict(cards.cards_of(key)[1].view(), name=name)]
        assert "secret" not in turn_view(turn)["cards"][0]


async def test_phone_save_keeps_the_value_only_in_the_vault_and_retries_once(phone, monkeypatch, caplog, capsys, tmp_path):
    app, call = phone
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(stdio_server, "SLOW_REQUEST_S", 0)
    turn = add_turn(app)
    key = map_key(app, turn)
    vault = app.login_vault.vault
    marker = "ferry-vault-marker-48961"
    answers = []
    events = []

    async def save():
        async def requests():
            yield json.dumps(dict(jsonrpc="2.0", id=1, method="remote.call",
                                  params=dict(peer="example", method="secrets.save", params=dict(id=key.id, value=marker))))

        messages = []
        await stdio_server.serve(app, requests(), lambda line: messages.append(json.loads(line)))
        await app.secret_cards.idle()
        events.extend(row for row in messages if "method" in row)
        answer, = [row for row in messages if "id" in row]
        answers.append(answer)
        return answer

    async def failure(params):
        raise RuntimeError(params["value"])

    with monkeypatch.context() as patch:
        patch.setattr(app.secret_cards, "_save_locked", failure)
        assert "error" in await save()
    with monkeypatch.context() as patch:
        patch.setattr(vault, "set", Mock(side_effect=RuntimeError(marker)))
        failed = (await save())["result"]
        assert failed == with_id(sample("secrets.save")["examples"][1]["result"], key.id)
    write = Mock(wraps=vault.set)
    monkeypatch.setattr(vault, "set", write)
    saved = (await save())["result"]
    assert saved == with_id(sample("secrets.save")["result"], key.id)
    replay = (await save())["result"]
    assert replay == with_id(sample("secrets.save")["examples"][2]["result"], key.id)
    assert write.call_count == 1 and marker in vault.get(vault.names()[0])
    app.secret_cards.resume.assert_awaited_once_with(turn, 1)
    assert any(event["method"] == "agent.turn" for event in events)
    assert "Slow JSON-RPC method=remote.call" in caplog.text
    history = await call("agent.history.list", member_id=0)
    assert marker not in json.dumps([answers, events, history]) + caplog.text + str(capsys.readouterr())
    assert marker not in "\n".join(app._conn.iterdump())
    assert all(marker.encode() not in path.read_bytes() for path in tmp_path.rglob("*") if path.is_file())


async def test_login_guide_and_retry_use_the_same_card_as_the_window(phone, monkeypatch):
    app, call = phone
    turn = add_turn(app, scope="exchange", route="exchange", source="member", peer_id=8)
    ref, (card,) = app.secret_cards.show_login(**place(app, turn), site="https://ferry.example")
    history = await call("agent.history.list", member_id=0)
    assert history["turns"][0]["cards"][0]["secret"]["id"] == card.id
    assert await call("secrets.guide", id=card.id) == sample("secrets.guide")["result"]
    example = sample("secrets.save")["examples"][0]
    value = example["params"]["value"]
    app.secret_cards.defer_resume = lambda _: True
    assert (await call("secrets.save", id=card.id, value="invalid"))["secret"]["error"] == "invalid"
    saved = await call("secrets.save", id=card.id, value=value)
    assert saved == dict(saved=True, secret=dict(example["result"]["secret"], id=card.id, state="saved"))
    assert app.login_vault.vault.get("computer-login:" + ref) == value
    app.secret_cards.defer_resume = None
    expected = sample("secrets.resume")["result"]
    assert await call("secrets.resume", id=card.id) == dict(expected, secret=dict(saved["secret"], state="resuming"))
    await app.secret_cards.idle()
    assert not (await call("secrets.resume", id=card.id))["resumed"]
    app.secret_cards.resume.assert_awaited_once_with(turn, 1)
    service = app.secret_cards.store.open(**place(app, add_turn(app)), server_id="maps", kind="header",
                                         name="Ferry Maps", secret="Authorization")
    lookup = AsyncMock(return_value={"guide_url": "https://maps.example/guide", "fields": ["private"]})
    monkeypatch.setitem(app._handlers, "connectors.toolkit", lookup)
    assert await call("secrets.guide", id=service.id) == sample("secrets.guide")["examples"][0]["result"]
    lookup.assert_awaited_once_with({"toolkit": "ferrymaps"})
    for url in ("http://maps.example", "https://", "https://a@b.example", None):
        lookup.return_value = {"guide_url": url}
        assert await call("secrets.guide", id=service.id) == {}


async def test_only_visible_secret_cards_accept_phone_actions(phone):
    app, call = phone
    live = add_turn(app)
    key = map_key(app, live)
    connection = app.cards.store.open(**place(app, live), app="gmail", reconnect=False)
    hidden = [add_turn(app, source="panel"), add_turn(app, source="side"), add_turn(app, status="withdrawn"),
              add_turn(app, scope="quarantine"), add_turn(app, source="member", route="exchange"),
              add_turn(app, source="member", route="exchange", peer_id=8, question="", text="")]
    for identifier in [connection.id, "f" * 16, *(map_key(app, turn).id for turn in hidden)]:
        for method in ("secrets.save", "secrets.resume", "secrets.close", "secrets.guide"):
            with pytest.raises(RpcError, match="unavailable secret card"):
                await call(method, id=identifier, **({"value": "test"} if method == "secrets.save" else {}))
    assert app.cards.store.get(connection.id).state == "pending"
    member = (await call("members.create", name="Mira"))["member"]["id"]
    hidden_card = map_key(app, add_turn(app, member_id=member))
    await call("members.update", id=member, hidden=True)
    with pytest.raises(RpcError):
        await call("secrets.close", id=hidden_card.id)
    for value in ("", "a" * 8193, None, {}, True):
        with pytest.raises(RpcError):
            await call("secrets.save", id=key.id, value=value)
    for method in ("secrets.close", "secrets.resume", "secrets.guide"):
        with pytest.raises(RpcError):
            await call(method, id=key.id, value="extra")
    assert await call("secrets.close", id=key.id) == sample("secrets.close")["result"]
    assert not (await call("secrets.close", id=key.id))["closed"]
    assert (await call("secrets.save", id=key.id, value="test"))["secret"]["state"] == "cancelled"
    assert not app.login_vault.vault.names()


async def test_room_and_thread_secret_cards_require_a_listed_message(phone):
    app, call = phone
    ids = [app.members.primary_id(), (await call("members.create", name="Mira"))["member"]["id"]]
    room = (await call("rooms.create", name="Ferry", request_id="ferry", member_ids=ids))["room"]
    thread = app.rooms._thread(room)
    for n in range(2):
        address = dict(room_id=room["id"], thread_id=thread)
        turn = add_turn(app, **address, member_id=ids[1], scope="room", route="room", source="room")
        key = map_key(app, turn)
        with pytest.raises(RpcError):
            await call("secrets.close", id=key.id)
        with app._conn:
            message = app._conn.execute("INSERT INTO room_messages(room_id,thread_id,member_id,text,created,request_id,turn_id) "
                                        "VALUES(?,?,?,'Map',1,?,?)", (room["id"], thread, ids[1], str(n), turn)).lastrowid
        page = await call("rooms.messages", **address)
        assert page["messages"][-1]["cards"][0]["secret"]["id"] == key.id
        assert (await call("secrets.close", id=key.id))["closed"]
        if n == 0:
            thread = (await call("rooms.thread_open", room_id=room["id"], message_id=message))["thread_id"]
