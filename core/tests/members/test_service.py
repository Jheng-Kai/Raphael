import base64
import json
import logging

import pytest

from raphael_core.agent.history import AgentHistory
from raphael_core.protocol import INVALID_PARAMS, RpcError
from second_conversation import another_conversation

PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 32
WEBP = b"RIFF\x10\0\0\0WEBPVP8 " + b"\0" * 16
METHODS = {
    "members.list", "members.create", "members.update", "members.delete", "members.set_avatar", "members.set_cover", "members.picture",
    "members.read", "members.viewing", "members.tool_choices",
    "groups.create", "groups.update", "groups.delete",
    "routines.list", "routines.create", "routines.update", "routines.delete", "routines.template",
}  # fmt: skip


async def refused(rig, method, params):
    with pytest.raises(RpcError) as caught:
        await rig.call(method, params)
    assert caught.value.code == INVALID_PARAMS
    return (caught.value.data or {}).get("kind")


def test_the_methods_of_the_members_are_registered(rig):
    assert METHODS <= set(rig.rpc.methods())


async def test_raphael_is_first_in_the_list_in_the_language_asked(rig):
    listed = await rig.call("members.list", {"ui_language": "en"})
    assert listed["groups"] == []
    (raphael,) = listed["members"]
    main = rig.conn.execute("SELECT id FROM conversations WHERE member_id=0 AND kind='standard'").fetchone()[0]
    assert raphael == {
        "blurb": "", "reply_style": "full", "raphael": True,
        "notify": False, "pinned": False, "hidden": False, "draft_first": True,
        "id": 0, "name": "Raphael", "role": "", "personality": "", "instructions": "", "avatar": "", "group_id": None,
        "model": "", "tools": None, "position": -1, "created": 0, "unread": False, "unread_from": None,
        "main_conversation_id": main, "unread_threads": [], "waiting_cards": [], "unfinished": [],
        "unread_kind": None, "waiting": False, "activity": "idle", "activity_label": "", "preview": "", "last_at": None, "chief": False,
    }  # fmt: skip
    rig.language = "ja"
    assert (await rig.call("members.list"))["members"][0]["name"] == "ラファエル"


async def test_raphael_has_the_same_persistent_draft_preference_as_members(rig):
    from raphael_core.brain.settings import SettingsStore

    assert rig.service.speaker(0).draft_first
    saved = await rig.call("members.update", {"id": 0, "draft_first": False})
    assert saved["member"]["draft_first"] is False
    assert rig.service.speaker(0).draft_first is False
    assert SettingsStore(rig.conn).get("raphael_draft_first") is False
    assert (await rig.call("members.list"))["members"][0]["draft_first"] is False
    for invalid in (0, "false", None):
        with pytest.raises(RpcError):
            await rig.call("members.update", {"id": 0, "draft_first": invalid})
    with pytest.raises(RpcError):
        await rig.call("members.update", {"id": False, "draft_first": False})
    await rig.call("members.update", {"id": 0, "draft_first": True})
    assert rig.service.speaker(0).draft_first


async def test_primary_coordination_keeps_the_real_role(rig):
    member = rig.service.store.create_member(name="Writer", role="Writer", model="owner/model")
    await rig.call("members.set_primary", {"id": member.id})
    snapshot = rig.service.team_context(0, "en")
    primary = next(item for item in snapshot["members"] if item["id"] == member.id)
    assert primary["role"] == "Writer" and primary["coordination_duty"] == "primary_contact"
    assert rig.service.speaker(member.id).model == "owner/model"
    assert not rig.service.speaker(0).has_no_job


async def test_raphaels_look_is_the_first_blue_slime_whatever_picture_the_shell_holds(rig):
    folder = rig.local / "avatar"
    folder.mkdir(parents=True)
    (folder / "picture").write_bytes(PNG)
    (folder / "picture.json").write_text(json.dumps({"mime": "image/png", "crop": {"x": 0.5, "y": 0.4, "zoom": 1.5}}))
    raphael = (await rig.call("members.list"))["members"][0]
    assert not {"avatar_rev", "avatar_crop", "avatar_url"} & set(raphael) and raphael["avatar"] == ""
    assert await rig.call("members.picture", {"id": 0, "kind": "avatar"}) == {"rev": None, "url": None}

async def test_a_member_is_made_listed_changed_and_deleted(rig, caplog):
    caplog.set_level(logging.DEBUG)
    group = (await rig.call("groups.create", {"name": "工作"}))["group"]
    made = await rig.call(
        "members.create",
        {"name": "小行程", "role": "管行程", "instructions": "PRIVATE-INSTRUCTIONS", "group_id": group["id"]},
    )
    member = made["member"]
    assert made["routine_offer"] is None
    assert {k: member[k] for k in ("name", "role", "instructions", "group_id", "tools", "unread")} == {
        "name": "小行程", "role": "管行程", "instructions": "PRIVATE-INSTRUCTIONS",
        "group_id": group["id"], "tools": None, "unread": False,
    }  # fmt: skip
    listed = await rig.call("members.list")
    assert [m["id"] for m in listed["members"]] == [0, member["id"]]
    assert listed["groups"] == [{"id": group["id"], "name": "工作", "position": 0, "sources": []}]
    changed = (await rig.call("members.update", {"id": member["id"], "role": "秘書", "tools": ["web_search"]}))["member"]
    assert (changed["role"], changed["tools"]) == ("秘書", ["web_search"])
    assert await rig.call("members.delete", {"id": member["id"]}) == {"deleted": True}
    assert rig.background.forgotten == [member["id"]]
    assert [m["id"] for m in (await rig.call("members.list"))["members"]] == [0]
    for secret in ("小行程", "管行程", "PRIVATE-INSTRUCTIONS", "秘書"):
        assert secret not in caplog.text


async def test_words_changed_since_they_were_read_are_not_overwritten(rig):
    made = await rig.call("members.create", {"name": "Moss", "instructions": "first"})
    for member_id, before in ((made["member"]["id"], "first"), (0, "")):

        async def words(member_id=member_id):
            listed = (await rig.call("members.list"))["members"]
            return next(item["instructions"] for item in listed if item["id"] == member_id)

        ours = {"id": member_id, "instructions": "ours", "expected": {"instructions": before}}
        await rig.call("members.update", {"id": member_id, "instructions": "theirs"})
        with pytest.raises(RpcError, match="the member changed; read it again before writing"):
            await rig.call("members.update", ours)
        assert await words() == "theirs"
        await rig.call("members.update", {**ours, "expected": {"instructions": "theirs"}})
        assert await words() == "ours"
        await rig.call("members.update", ours)
        for invalid in ("first", {"role": "x"}):
            with pytest.raises(RpcError, match="expected"):
                await rig.call("members.update", {**ours, "expected": invalid})


async def test_what_cannot_be_is_refused_with_the_field_named(rig):
    assert await refused(rig, "members.create", {"name": ""}) == "name"
    assert await refused(rig, "members.create", {"name": "拉斐爾"}) == "taken"
    assert await refused(rig, "members.create", {"name": "a", "avatar": "file:x.png"}) == "avatar"
    assert await refused(rig, "members.update", {"id": 0, "role": "x"}) == "raphael"
    assert await refused(rig, "members.delete", {"id": 0}) == "raphael"
    assert await refused(rig, "members.update", {"id": 42, "role": "x"}) == "not_found"
    assert await refused(rig, "groups.update", {"id": 42, "name": "x"}) == "not_found"


async def test_a_member_of_a_group_with_places_to_look_is_offered_a_morning_routine(rig):
    group = (await rig.call("groups.create", {"name": "專案"}))["group"]
    sources = [{"kind": "github", "ref": "octo/repo"}, {"kind": "notion", "ref": "0123456789abcdef0123456789abcdef"}]
    updated = (await rig.call("groups.update", {"id": group["id"], "sources": sources}))["group"]
    assert updated["sources"] == sources
    made = await rig.call("members.create", {"name": "小進度", "group_id": group["id"]})
    offer = made["routine_offer"]
    assert offer["title"] == "每天早上的進度"
    assert offer["schedule"] == {"kind": "daily", "time": "09:00"}
    assert "GitHub：octo/repo" in offer["prompt"] and "Notion：0123456789abcdef0123456789abcdef" in offer["prompt"]
    assert (await rig.call("routines.list", {"member_id": made["member"]["id"]}))["routines"] == []
    english = await rig.call("routines.template", {"member_id": made["member"]["id"], "ui_language": "en"})
    assert english["offer"]["title"] == "Morning progress"
    assert (await rig.call("routines.template", {"member_id": 0}))["offer"] is None


async def test_deleting_a_group_moves_its_members_to_no_group(rig):
    group = (await rig.call("groups.create", {"name": "g"}))["group"]
    member = (await rig.call("members.create", {"name": "A", "group_id": group["id"]}))["member"]
    assert await rig.call("groups.delete", {"id": group["id"]}) == {"deleted": True}
    assert (await rig.call("members.list"))["members"][1]["group_id"] is None
    assert member["group_id"] == group["id"]


async def test_a_picture_of_the_owners_is_copied_in_and_shown_and_the_old_one_goes(rig):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    data = base64.b64encode(PNG).decode()
    shown = (await rig.call("members.set_avatar", {"id": member["id"], "name": "C:/Users/me/a.png", "mime": "image/png", "data": data}))["member"]
    assert shown["avatar"].startswith(f"file:{member['id']}-") and shown["avatar"].endswith(".png")
    assert "avatar_url" not in shown and shown["avatar_rev"]
    assert await rig.call("members.picture", {"id": member["id"], "kind": "avatar"}) == {"rev": shown["avatar_rev"], "url": f"data:image/png;base64,{data}"}
    assert (await rig.call("members.list"))["members"][1]["avatar_rev"] == shown["avatar_rev"]
    folder = rig.local / "avatars" / "members"
    (first,) = folder.iterdir()
    assert first.read_bytes() == PNG and "Users" not in first.name
    again = (await rig.call("members.set_avatar", {"id": member["id"], "name": "b.webp", "mime": "image/webp", "data": base64.b64encode(WEBP).decode()}))["member"]
    assert [p.name for p in folder.iterdir()] == [again["avatar"].removeprefix("file:")]
    await rig.call("members.update", {"id": member["id"], "avatar": ""})
    assert list(folder.iterdir()) == []


@pytest.mark.parametrize(
    ("mime", "data", "kind"),
    [
        ("image/png", base64.b64encode(b"<svg/>").decode(), "type"),
        ("application/pdf", base64.b64encode(b"%PDF-1.7").decode(), "type"),
        ("image/png", "not base64!", "data"),
        ("image/png", "", "size"),
    ],
)
async def test_what_is_not_a_picture_is_refused(rig, mime, data, kind):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    assert await refused(rig, "members.set_avatar", {"id": member["id"], "name": "x", "mime": mime, "data": data}) == kind


async def test_a_picture_from_an_older_build_has_no_url_left(rig):
    folder = rig.local / "avatars" / "presets"
    folder.mkdir(parents=True)
    (folder / "old.png").write_bytes(PNG)
    member = (await rig.call("members.create", {"name": "A", "avatar": "preset:old"}))["member"]
    assert "avatar_url" not in member and "avatar_rev" not in member
    assert await rig.call("members.picture", {"id": member["id"], "kind": "avatar"}) == {"rev": None, "url": None}


async def test_unread_from_keeps_the_first_unseen_turn_until_read(rig, conn):
    member = (await rig.call("members.create", {"name": "Sample reader"}))["member"]["id"]
    history = AgentHistory(conn)

    def arrive(member_id=member, source="app"):
        turn_id = history.add(session_id="sample", question="Sample question", route="answer",
                              prefix="", text="Sample reply", status="done", source=source, member_id=member_id)
        rig.service.turn_arrived(turn_id)
        return turn_id

    async def listed(member_id=member):
        return next(m for m in (await rig.call("members.list"))["members"] if m["id"] == member_id)

    await rig.call("members.viewing", {"id": member})
    arrive()
    assert (await listed())["unread_from"] is None
    assert (await listed(0))["unread_from"] is None
    await rig.call("members.viewing", {"id": None})
    first = arrive()
    arrive()
    rig.service.turn_arrived(first)
    assert (await listed())["unread_from"] == first
    assert (await listed())["unread"] is True
    await rig.call("members.read", {"id": member})
    assert (await listed())["unread_from"] is None
    assert (await listed())["unread"] is False
    assert (await listed(0))["unread"] is False
    said = arrive(0, "voice")
    assert (await listed(0))["unread_from"] == said
    await rig.call("members.read", {"id": 0})
    next_first = arrive()
    assert (await listed())["unread_from"] == next_first
    first_chief = arrive(0)
    arrive(0, "voice")
    assert (await listed(0))["unread_from"] == first_chief



async def test_reading_one_conversation_leaves_the_other_conversations_news(rig, conn):
    from raphael_core.agent.conversations import Conversations

    conversations = Conversations(conn)
    main, other = conversations.main(), another_conversation(conn)
    history = AgentHistory(conn)

    def arrive(conversation):
        turn = history.add(session_id="sample", question="Question", route="answer", prefix="", text="Reply",
                           status="done", source="app", member_id=0, conversation_id=conversation)
        rig.service.turn_arrived(turn)
        return turn

    async def unread_threads():
        return (await rig.call("members.list"))["members"][0]["unread_threads"]

    first, second = arrive(main), arrive(other)
    assert await unread_threads() == [
        {"conversation_id": other, "from": second, "kind": "message"},
        {"conversation_id": main, "from": first, "kind": "message"},
    ]
    await rig.call("members.viewing", {"id": 0, "conversation_id": main})
    arrive(main)
    assert await unread_threads() == [{"conversation_id": other, "from": second, "kind": "message"}]
    await rig.call("members.read", {"id": 0, "conversation_id": other})
    assert await unread_threads() == []
    third = arrive(other)
    assert await unread_threads() == [{"conversation_id": other, "from": third, "kind": "message"}]


async def test_a_turn_in_a_thread_that_is_not_on_screen_is_unread_until_it_is_read(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    history = AgentHistory(conn)

    def turn(member_id, source="app"):
        turn_id = history.add(
            session_id="s", question="q", route="chat", prefix="", text="好的，已經整理好了。", status="done",
            source=source, member_id=member_id,
        )  # fmt: skip
        rig.service.turn_arrived(turn_id)

    await rig.call("members.viewing", {"id": member["id"]})
    turn(member["id"])
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert not listed[member["id"]]["unread"] and not listed[0]["unread"]
    assert listed[member["id"]]["preview"] == "好的，已經整理好了。"
    await rig.call("members.viewing", {"id": None})
    turn(member["id"], source="routine")
    turn(0, source="telegram")
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member["id"]]["unread"] and listed[0]["unread"]
    await rig.call("members.read", {"id": member["id"]})
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert not listed[member["id"]]["unread"] and listed[0]["unread"]


async def test_the_column_shows_what_the_member_last_said_once_it_spoke_after_the_question(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]["id"]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s", question="我沒有要商業化沒有關係", route="chat", prefix="", text="", status="running",
                          member_id=member)

    async def line():
        listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
        viewed = rig.service.view_of(rig.service.store.member(member))
        assert viewed["preview"] == listed[member]["preview"]
        return listed[member]["preview"]

    assert await line() == "我沒有要商業化沒有關係"
    history.add_message(turn_id, "thinking", "planning")
    history.add_message(turn_id, "event", json.dumps({"type": "computer", "action": "woken"}))
    assert await line() == "我沒有要商業化沒有關係"
    history.add_message(turn_id, "progress", "電腦恢復正常，v12 的工作資料夾也還在。")
    assert await line() == "電腦恢復正常，v12 的工作資料夾也還在。"
    history.add_message(turn_id, "reply", "onetake 下載好了。")
    history.add_message(turn_id, "progress", "   ")
    assert await line() == "onetake 下載好了。"
    history.publish_terminal(turn_id, prefix="", text="準備齊了。", detail=None, status="done", cost_usd=0, replies=[], model=None)
    assert await line() == "準備齊了。"
    woken = history.add(session_id="s", question="", route="worker", prefix="", text="", status="running", source="alarm", member_id=member)
    assert await line() == "準備齊了。"
    history.publish_terminal(woken, prefix="", text="比較如下：\n\n| 方案 |   費用 |\n|---|---|\n| A | 10 |", detail=None, status="done", cost_usd=0, replies=[], model=None)
    assert await line() == "比較如下：\n| 方案 | 費用 |\n|---|---|\n| A | 10 |"


async def test_the_column_shows_the_last_of_several_messages_once_the_work_ends(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]["id"]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s", question="Run three steps", route="answer", prefix="", text="", status="running", member_id=member)
    history.add_message(turn_id, "reply", "Starting now.")
    history.add_message(turn_id, "reply", "All three are done.")
    history.publish_terminal(turn_id, prefix="", text="Starting now.\n\nAll three are done.", detail=None, status="done", cost_usd=0, replies=[], model=None)
    listed = next(m for m in (await rig.call("members.list"))["members"] if m["id"] == member)
    assert rig.service.view_of(rig.service.store.member(member))["preview"] == listed["preview"] == "All three are done."


async def test_the_column_never_shows_the_apps_own_line_for_work_cut_by_closing(rig, conn):
    from raphael_core.agent.interruption import CLOSED
    member = (await rig.call("members.create", {"name": "A"}))["member"]["id"]
    history = AgentHistory(conn)
    turn_id = history.add(session_id="s", question="Run three steps", route="answer", prefix="", text="", status="running", member_id=member)

    async def line():
        return next(m for m in (await rig.call("members.list"))["members"] if m["id"] == member)["preview"]

    with conn:
        conn.execute("UPDATE agent_turns SET status='expired', failure=?, text='Interrupted after 0 tool calls.' WHERE id=?", (CLOSED, turn_id))
    assert await line() == "Run three steps"
    history.add_message(turn_id, "reply", "Starting now.")
    assert await line() == "Starting now."


async def test_the_column_shows_the_answer_to_a_message_added_to_running_work(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]["id"]
    history = AgentHistory(conn)
    host = history.add(session_id="s", question="Run three steps", route="answer", prefix="", text="", status="running", member_id=member)
    added = history.add(session_id="s", question="End with done", route="owner_input", prefix="", text="", status="done", member_id=member)
    with conn:
        conn.execute("INSERT INTO agent_inbox(turn_id,request_id,member_id,conversation_id,seq,state,outcome,steered_into,payload_json,created_at_ms)"
                     " SELECT ?,'added',member_id,conversation_id,1,'terminal','steered',?,'{}',0 FROM agent_turns WHERE id=?", (added, host, host))
    assert rig.service.view_of(rig.service.store.member(member))["preview"] == "End with done"
    history.publish_terminal(host, prefix="", text="done", detail=None, status="done", cost_usd=0, replies=[], model=None)
    listed = next(m for m in (await rig.call("members.list"))["members"] if m["id"] == member)
    for viewed in (rig.service.view_of(rig.service.store.member(member)), listed):
        assert viewed["preview"] == "done" and viewed["last_at"] == history.get(added).created_at_ms


async def test_an_unseen_members_voice_reply_is_unread_because_it_is_text_only(rig, conn):
    member = (await rig.call("members.create", {"name": "Voice recipient"}))["member"]
    await rig.call("members.viewing", {"id": 0})
    turn_id = AgentHistory(conn).add(
        session_id="voice", question="Question", route="answer", prefix="", text="Answer",
        status="done", source="voice", member_id=member["id"],
    )
    rig.service.turn_arrived(turn_id)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member["id"]]["unread"]


@pytest.mark.parametrize("kind", ["progress", "thinking", "step", "reply"])
@pytest.mark.parametrize("answer", ["reply", "media", "done"])
async def test_a_member_that_is_thinking_is_not_news_until_it_has_sent_something(rig, conn, kind, answer):
    from raphael_core.agent.steps import Step

    member = (await rig.call("members.create", {"name": "Thinker"}))["member"]["id"]
    history = AgentHistory(conn)
    await rig.call("members.viewing", {"id": None})
    running = history.add(session_id="s", question="q", route="answer", prefix="", text="", status="running", source="app", member_id=member)
    rig.service.turn_arrived(running)
    rig.service.turn_arrived(running)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member]["unread"] is False and listed[member]["unread_kind"] is None
    if kind == "step":
        history.add_steps(running, [Step(kind="tool", tool="web_search", server="Raphael", outcome="ok", ms=10)])
    else:
        history.add_message(running, kind, " \t\n" if kind == "reply" else "Looking it up")
    rig.service.turn_arrived(running)
    assert not {m["id"]: m for m in (await rig.call("members.list"))["members"]}[member]["unread"]
    if answer == "done":
        history.resolve(running, prefix="", text="", status="done")
    elif answer == "media":
        media = {"attachment": {"id": "a" * 32 + ".pdf", "name": "plan.pdf", "mime": "application/pdf"}}
        history.add_message(running, answer, json.dumps(media))
    else:
        history.add_message(running, answer, "First answer")
    rig.service.turn_arrived(running)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member]["unread"] is True and listed[member]["unread_kind"] == "message"


async def test_a_routine_that_starts_is_not_news_and_one_that_ends_is_done(rig, conn):
    member = (await rig.call("members.create", {"name": "Runner"}))["member"]["id"]
    history = AgentHistory(conn)
    await rig.call("members.viewing", {"id": None})
    turn = history.add(session_id="routine:1", question="Morning", route="routine", prefix="", text="", status="running", source="routine", member_id=member)
    rig.service.turn_arrived(turn)
    assert not {m["id"]: m for m in (await rig.call("members.list"))["members"]}[member]["unread"]
    history.resolve(turn, prefix="", text="Done", status="done")
    rig.service.turn_arrived(turn)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member]["unread"] is True and listed[member]["unread_kind"] == "done"
    await rig.call("members.read", {"id": member})
    assert {m["id"]: m for m in (await rig.call("members.list"))["members"]}[member]["unread_kind"] is None


async def test_a_failed_turn_is_failed_news_and_a_reply_after_it_does_not_hide_it(rig, conn):
    member = (await rig.call("members.create", {"name": "Failing"}))["member"]["id"]
    history = AgentHistory(conn)
    await rig.call("members.viewing", {"id": None})
    bad = history.add(session_id="s", question="q", route="answer", prefix="", text="It broke", status="error", source="app", member_id=member)
    rig.service.turn_arrived(bad)
    good = history.add(session_id="s", question="q", route="answer", prefix="", text="Fine", status="done", source="app", member_id=member)
    rig.service.turn_arrived(good)
    listed = {m["id"]: m for m in (await rig.call("members.list"))["members"]}
    assert listed[member]["unread_from"] == bad and listed[member]["unread_kind"] == "failed"
    await rig.call("members.unread", {"id": 0})
    assert {m["id"]: m for m in (await rig.call("members.list"))["members"]}[0]["unread_kind"] == "message"


def test_unread_kind_ranks_failed_over_done_over_message():
    from raphael_core.members.service import unread_kind

    assert unread_kind([]) == "message"
    assert unread_kind([("done", "app", 0, None)]) == "message"
    assert unread_kind([("done", "app", 0, "done")]) == "done"
    assert unread_kind([("done", "app", 1, None)]) == "done"
    assert unread_kind([("done", "routine", 0, None)]) == "done"
    assert unread_kind([("error", "app", 0, None)]) == "failed"
    assert unread_kind([("done", "app", 0, "limit")]) == "failed"
    assert unread_kind([("expired", "app", 0, None), ("done", "routine", 0, None)]) == "failed"
    assert unread_kind([("denied", "app", 0, None), ("cancelled", "app", 0, None)]) == "message"


async def test_a_thread_waits_while_a_question_waits_there_or_the_background_says_so(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    other = (await rig.call("members.create", {"name": "B"}))["member"]
    AgentHistory(conn).add(
        session_id="s", question="q", route="answer", prefix="問", text="?", status="confirm",
        member_id=member["id"],
    )  # fmt: skip
    rig.service.add_waiting_source(lambda: [other["id"]])
    rig.service.add_waiting_source(lambda: 1 / 0)
    listed = {m["id"]: m["waiting"] for m in (await rig.call("members.list"))["members"]}
    assert listed == {0: False, member["id"]: True, other["id"]: True}


async def test_the_tool_choices_are_raphaels_own_and_the_connections(rig):
    assert await rig.call("members.tool_choices") == {
        "tools": ["web_search", "web_read", "weather", "map", "local_time"],
        "connections": [{"id": "srv-1", "name": "GitHub", "enabled": True}],
    }


async def test_a_routine_is_made_listed_switched_and_deleted(rig):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    routine = (await rig.call(
        "routines.create",
        {"member_id": member["id"], "title": "晨報", "prompt": "看新聞", "schedule": {"kind": "daily", "time": "09:00"}},
    ))["routine"]  # fmt: skip
    assert routine["next_run"] == rig.wall.now + 60_000
    assert routine["last_run"] is None and routine["enabled"] is True
    assert (await rig.call("routines.list", {"member_id": member["id"]}))["routines"] == [routine]
    off = (await rig.call("routines.update", {"id": routine["id"], "enabled": False}))["routine"]
    assert (off["enabled"], off["next_run"]) == (False, None)
    assert await refused(rig, "routines.create", {"member_id": 42, "title": "t", "prompt": "p", "schedule": {"kind": "every", "hours": 1}}) == "not_found"
    assert await refused(rig, "routines.create", {"member_id": 0, "title": "t", "prompt": "p", "schedule": {"kind": "weekly", "days": [9], "time": "09:00"}}) == "schedule"
    assert await rig.call("routines.delete", {"id": routine["id"]}) == {"deleted": True}


async def test_deleting_a_member_takes_its_conversation_memory_and_routines(rig, conn):
    member = (await rig.call("members.create", {"name": "A"}))["member"]
    member_id = member["id"]
    await rig.call("routines.create", {"member_id": member_id, "title": "t", "prompt": "p", "schedule": {"kind": "every", "hours": 2}})
    history = AgentHistory(conn)
    history.add(session_id="s", question="q", route="chat", prefix="", text="a", status="done", member_id=member_id)
    history.add(session_id="s", question="r", route="exchange", prefix="", text="b", status="done", member_id=0, peer_id=member_id)
    kept = history.add(session_id="s", question="mine", route="chat", prefix="", text="c", status="done")
    rig.memory.own(member_id).edit_document("用條列\n", None)
    folder = rig.memory.homes.home(member_id)
    assert folder.exists()
    await rig.call("members.delete", {"id": member_id})
    assert [t.id for t in history.list(member_id=0)] == [kept]
    assert history.list(member_id=member_id) == []
    assert not folder.exists()
    assert rig.service.store.routines(member_id) == []

async def test_one_update_puts_a_member_in_a_folder_at_a_place_among_all_members_and_numbers_them_again(rig):
    one = (await rig.call("groups.create", {"name": "學習"}))["group"]["id"]
    two = (await rig.call("groups.create", {"name": "工作"}))["group"]["id"]
    ids = []
    for name, group in (("甲", one), ("乙", one), ("丙", one), ("丁", two), ("戊", two), ("己", None)):
        ids.append((await rig.call("members.create", {"name": name, "group_id": group}))["member"]["id"])
    a, b, c, d, e, f = ids

    async def places():
        return {m["id"]: (m["group_id"], m["position"]) for m in (await rig.call("members.list"))["members"] if m["id"] != 0}

    await rig.call("members.update", {"id": a, "position": 1})
    assert await places() == {b: (one, 0), a: (one, 1), c: (one, 2), d: (two, 3), e: (two, 4), f: (None, 5)}
    await rig.call("members.update", {"id": a, "position": 0})
    await rig.call("members.update", {"id": b, "group_id": two, "position": 3})
    assert await places() == {a: (one, 0), c: (one, 1), d: (two, 2), b: (two, 3), e: (two, 4), f: (None, 5)}
    await rig.call("members.update", {"id": f, "group_id": one, "position": 99})
    assert (await places())[f] == (one, 5)
    await rig.call("groups.update", {"id": two, "position": 0})
    listed = await rig.call("members.list")
    assert [(g["id"], g["position"]) for g in listed["groups"]] == [(two, 0), (one, 1)]
