import asyncio
import base64
import json

import pytest

from raphael_core.integrations.config import ConfigStore, ServerConfig
from raphael_core.integrations.icons import MAX_ENCODED_ICON, MAX_ICON_BYTES
from raphael_core.integrations.inventory import public_app
from raphael_core.integrations.service import IntegrationsService
from raphael_core.members.service import MembersService
from raphael_core.protocol import INVALID_PARAMS, RpcError
from raphael_core.router import Router


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0YsAAAAASUVORK5CYII=")
SVG = b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>'
DRAFT = {"name": "Notes", "transport": "stdio", "command": "uvx"}


def encoded(raw):
    return base64.b64encode(raw).decode("ascii")


def data_url(mime, raw):
    return f"data:{mime};base64,{encoded(raw)}"


@pytest.fixture
def open_rpc(conn, tmp_path, vault, connector):
    def open_rpc():
        hub = IntegrationsService(conn, tmp_path, vault, connector=connector)
        router = Router()
        hub.register(router)
        MembersService(conn, tmp_path, background=None, connections=hub.connections).register(router)
        return router
    return open_rpc


async def add_server(rpc, **fields):
    return (await rpc.call("integrations.add", {**DRAFT, **fields}))["server"]["id"]


async def listed(rpc, method, key, identifier):
    return next(row for row in (await rpc.call(method))[key] if row["id"] == identifier)


@pytest.mark.parametrize(("mime", "raw"), [
    ("image/png", PNG),
    ("image/jpeg", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00"),
    ("image/webp", b"RIFF\x04\x00\x00\x00WEBP"),
    ("image/gif", b"GIF89a\x01\x00\x01\x00"),
    ("image/svg+xml", SVG),
    ("image/svg+xml", b"<svg/>"),
    ("image/svg+xml", b"<svg><style>/* Fill */ .icon { fill: url(#paint) }</style><use href='#shape'/><path style='fill:url(\"#paint\")'/></svg>"),
    ("image/svg+xml", b"<svg><image href='data:image/png;base64,AA=='/></svg>"),
])
async def test_icon_uses_the_image_type_from_its_bytes(open_rpc, mime, raw):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    changed = await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(raw)})
    assert changed["server"]["icon_image"] == data_url(mime, raw)


async def test_icon_is_per_server_and_projected_in_connection_listings(open_rpc):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    other = await add_server(rpc, name="Calendar")
    image = data_url("image/png", PNG)
    assert "icon_image" not in await listed(rpc, "toolsets.list", "groups", identifier)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    assert (await listed(rpc, "toolsets.list", "groups", identifier))["icon_image"] == image
    assert (await listed(rpc, "integrations.inventory", "apps", identifier))["icon_image"] == image
    choice = await listed(rpc, "members.tool_choices", "connections", identifier)
    assert choice["icon_image"] == choice["logo"] == image
    assert "icon_image" not in await listed(rpc, "toolsets.list", "groups", other)
    assert "icon_image" not in await listed(rpc, "integrations.inventory", "apps", other)
    assert {"icon_image", "logo"}.isdisjoint(await listed(rpc, "members.tool_choices", "connections", other))


async def test_icon_survives_server_edits_and_reloads_and_clear_removes_the_file(open_rpc, tmp_path, vault):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(SVG)})
    [icon] = list((tmp_path / "integration-icons").iterdir())
    assert identifier in icon.name and icon.read_bytes() == SVG
    config = (tmp_path / "integrations.json").read_text(encoding="utf-8")
    assert encoded(SVG) not in config and "<svg" not in config and vault.names() == []
    rpc = open_rpc()
    image = data_url("image/svg+xml", SVG)
    assert (await listed(rpc, "toolsets.list", "groups", identifier))["icon_image"] == image
    updated = await rpc.call("integrations.update", {**DRAFT, "id": identifier, "name": "New Notes"})
    assert updated["server"]["icon_image"] == image
    for _ in range(2):
        cleared = await rpc.call("integrations.set_icon", {"id": identifier, "clear": True})
        assert cleared["server"]["id"] == identifier and "icon_image" not in cleared["server"]
    assert not icon.exists()
    assert "icon_image" not in await listed(open_rpc(), "toolsets.list", "groups", identifier)


@pytest.mark.parametrize(("value", "message"), [
    ("invalid base64!", "base64"),
    (encoded(PNG + b"\x00" * (256 * 1024 + 1 - len(PNG))), "256"),
    (encoded(PNG + b"\x00" * (256 * 1024 + 3 - len(PNG))), "256"),
    (encoded(b"%PDF-1.0"), "PNG"),
    (encoded(b"<svgx/>"), "SVG"),
    (encoded(b"<root><svg/></root>"), "SVG"),
    (encoded(b"<svg>"), "SVG"),
    (encoded(b'<!DOCTYPE svg [<!ENTITY name "expanded">]><svg>&name;</svg>'), "SVG"),
], ids=["base64", "one_byte_over", "three_bytes_over", "pdf", "lookalike_root", "nested_svg", "malformed_xml", "doctype"])
async def test_icon_rejects_bad_input_and_keeps_the_current_image(open_rpc, value, message):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    with pytest.raises(RpcError, match=message) as caught:
        await rpc.call("integrations.set_icon", {"id": identifier, "image": value})
    assert caught.value.code == INVALID_PARAMS
    assert (await listed(rpc, "toolsets.list", "groups", identifier))["icon_image"] == data_url("image/png", PNG)


@pytest.mark.parametrize("raw", [
    b"<svg><script/></svg>",
    b"<svg xmlns:test='urn:test'><test:foreignObject/></svg>",
    b"<svg xmlns:test='urn:test' test:onload=''/>",
    b"<svg><image href='image.png'/></svg>",
    b"<svg xmlns:xlink='http://www.w3.org/1999/xlink'><use xlink:href='shape.svg#shape'/></svg>",
    b"<svg xml:base='assets/'><use href='#shape'/></svg>",
    b"<?xml-stylesheet href='theme.css'?><svg/>",
    b"<svg><?xml-stylesheet href='theme.css'?></svg>",
    b"<svg><style>@import 'theme.css';</style></svg>",
    b"<svg><style>.icon { fill: URL('paint.svg#paint') }</style></svg>",
    b"<svg><path style='fill:url(paint.svg#paint)'/></svg>",
], ids=["script", "foreign_object", "event_attribute", "href", "xlink_href", "xml_base", "stylesheet_prolog", "stylesheet_child",
        "css_import", "css_style_element", "css_style_attribute"])
async def test_icon_rejects_active_svg_content_and_keeps_the_current_image(open_rpc, raw):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    with pytest.raises(RpcError, match="SVG") as caught:
        await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(raw)})
    assert caught.value.code == INVALID_PARAMS
    assert (await listed(open_rpc(), "toolsets.list", "groups", identifier))["icon_image"] == data_url("image/png", PNG)


@pytest.mark.parametrize("fields", [
    {"image": encoded(SVG), "clear": True},
    {},
    {"clear": False},
    {"image": ""},
    {"image": 42},
], ids=["both", "neither", "false_clear", "empty", "non_string"])
async def test_icon_rejects_invalid_upload_or_clear_arguments(open_rpc, fields):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    with pytest.raises(RpcError) as caught:
        await rpc.call("integrations.set_icon", {"id": identifier, **fields})
    assert caught.value.code == INVALID_PARAMS
    assert (await listed(open_rpc(), "toolsets.list", "groups", identifier))["icon_image"] == data_url("image/png", PNG)


@pytest.mark.parametrize("fields", [
    {"catalog_id": "github"},
    {"auth": "oauth"},
    {"managed_by": "composio"},
    {"managed_by": "google"},
], ids=["catalog", "auth", "composio", "google"])
async def test_icon_rejects_ineligible_servers_by_exact_id(conn, tmp_path, vault, connector, fields):
    hub = IntegrationsService(conn, tmp_path, vault, connector=connector)
    rpc = Router()
    hub.register(rpc)
    server = ServerConfig("restricted", "Restricted", "http", url="https://example.invalid/mcp", **fields)
    hub._config.add(server)
    hub._config.set_icon(server, PNG)
    with pytest.raises(RpcError) as caught:
        await rpc.call("integrations.set_icon", {"id": server.id, "clear": True})
    assert caught.value.code == INVALID_PARAMS
    assert server.has_icon and hub._config.icon_path(server).read_bytes() == PNG


async def test_icon_waits_for_a_server_edit_and_keeps_both_changes(conn, tmp_path, vault, connector):
    hub = IntegrationsService(conn, tmp_path, vault, connector=connector)
    rpc = Router()
    hub.register(rpc)
    identifier = await add_server(rpc)
    lock = hub._locks.setdefault(identifier, asyncio.Lock())
    async with lock:
        edit = asyncio.create_task(rpc.call("integrations.update", {**DRAFT, "id": identifier, "name": "Renamed"}))
        await asyncio.sleep(0)
        upload = asyncio.create_task(rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)}))
        await asyncio.sleep(0)
        waited = not upload.done()
    edited, uploaded = await asyncio.gather(edit, upload)
    assert waited and "icon_image" not in edited["server"]
    assert uploaded["server"]["name"] == "Renamed"
    assert uploaded["server"]["icon_image"] == data_url("image/png", PNG)
    assert ConfigStore(tmp_path).get(identifier).has_icon


async def test_icon_checks_the_current_server_after_waiting_for_its_lock(conn, tmp_path, vault, connector):
    hub = IntegrationsService(conn, tmp_path, vault, connector=connector)
    rpc = Router()
    hub.register(rpc)
    identifier = await add_server(rpc)
    async with hub._locks.setdefault(identifier, asyncio.Lock()):
        upload = asyncio.create_task(rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)}))
        await asyncio.sleep(0)
        server = hub._config.get(identifier)
        server.managed_by = "google"
        hub._config.save()
    with pytest.raises(RpcError) as caught:
        await upload
    assert caught.value.code == INVALID_PARAMS
    assert not server.has_icon and not hub._config.icon_path(server).exists()


async def test_icon_accepts_the_byte_limit_and_rejects_an_unknown_id(open_rpc):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    raw = PNG + b"\x00" * (256 * 1024 - len(PNG))
    assert (await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(raw)}))["server"]["icon_image"]
    with pytest.raises(RpcError, match="No connection has this id") as caught:
        await rpc.call("integrations.set_icon", {"id": "missing", "clear": True})
    assert caught.value.code == INVALID_PARAMS


async def test_disconnect_removes_the_icon_file(open_rpc, tmp_path):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    await rpc.call("integrations.set_icon", {"id": identifier, "image": encoded(PNG)})
    [icon] = list((tmp_path / "integration-icons").iterdir())
    assert (await rpc.call("integrations.disconnect", {"id": identifier}))["removed"]
    assert not icon.exists() and (await open_rpc().call("toolsets.list"))["groups"] == []


@pytest.mark.parametrize("method, fields", [("set_icon", {"clear": True}), ("disconnect", {})])
async def test_icon_cleanup_removes_leftover_file_without_a_saved_flag(open_rpc, tmp_path, method, fields):
    rpc = open_rpc()
    identifier = await add_server(rpc)
    store = ConfigStore(tmp_path)
    server = store.get(identifier)
    assert not server.has_icon
    icon = store.icon_path(server)
    icon.parent.mkdir(exist_ok=True)
    icon.write_bytes(PNG)
    await rpc.call(f"integrations.{method}", {"id": identifier, **fields})
    assert not icon.exists()


def test_failed_server_removal_restores_the_server_and_keeps_its_icon(tmp_path, monkeypatch):
    store = ConfigStore(tmp_path)
    server = ServerConfig("first", "First", "stdio", command="uvx")
    other = ServerConfig("second", "Second", "stdio", command="uvx")
    store.add(server)
    store.add(other)
    store.set_icon(server, PNG)

    def fail_save():
        raise OSError("Save failed")

    monkeypatch.setattr(store, "save", fail_save)
    with pytest.raises(OSError, match="Save failed"):
        store.remove(server.id)
    assert store.servers() == [server, other]
    assert store.icon_path(server).read_bytes() == PNG
    assert ConfigStore(tmp_path).get(server.id).has_icon


@pytest.mark.parametrize("image", [
    42,
    [data_url("image/png", PNG)],
    "https://example.invalid/logo.png",
    "data:text/plain;base64,AA==",
    "data:image/png;base64,",
    "data:image/png;base64,AA==\n",
    "data:image/png;base64,A A==",
    "data:image/png;base64," + "A" * (MAX_ENCODED_ICON + 4),
], ids=["number", "list", "regular_url", "wrong_mime", "empty", "trailing_line", "space", "oversized"])
def test_inventory_drops_invalid_icon_images(image):
    assert "icon_image" not in public_app({"id": "custom", "name": "Notes", "enabled": True, "icon_image": image})


def test_inventory_keeps_an_icon_at_the_encoded_size_limit():
    raw = PNG + b"\0" * (MAX_ICON_BYTES - len(PNG))
    image = data_url("image/png", raw)
    assert public_app({"id": "custom", "name": "Notes", "enabled": True, "icon_image": image})["icon_image"] == image


async def test_imported_servers_do_not_take_icons(open_rpc, tmp_path, vault):
    rpc = open_rpc()
    preview = await rpc.call("integrations.preview", {"text": json.dumps({"mcpServers": {"Notes": {
        "command": "uvx", "icon_image": data_url("image/png", PNG), "icon": encoded(PNG), "has_icon": True,
    }}})})
    [candidate] = preview["candidates"]
    assert "icon_image" not in candidate
    await rpc.call("integrations.import", {"ids": [candidate["id"]]})
    [server] = (await rpc.call("toolsets.list"))["groups"]
    assert "icon_image" not in server and "logo" not in server
    assert not (tmp_path / "integration-icons").exists() and vault.names() == []


async def test_an_edit_without_a_result_size_limit_keeps_the_saved_limit(open_rpc):
    rpc = open_rpc()
    identifier = await add_server(rpc, result_size_limit=2500)
    updated = await rpc.call("integrations.update", {**DRAFT, "id": identifier, "name": "Renamed"})
    assert updated["server"]["result_size_limit"] == 2500
    assert (await listed(open_rpc(), "toolsets.list", "groups", identifier))["result_size_limit"] == 2500
