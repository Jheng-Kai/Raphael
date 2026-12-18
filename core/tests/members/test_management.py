import pytest

from agent.test_narration import chat, use
from .test_answering import client, setup, member, typed, live_said  # noqa: F401
from raphael_core.agent.harness_tools import definitions_for
from raphael_core.agent.policy import Action, Confirmations, NotApproved
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.team_admin import title_of
from raphael_core.management_words import effect
from raphael_core.management import ACTIONS, MANAGEMENT_TOOLS, REGISTRY, destructive, publish, resolve
from raphael_core.protocol import RpcError


@pytest.mark.parametrize("prompt", [
    "Connect Sample and look up a sample", "Enable sample and read",
    "Disable Sample", "Turn off Sample access", "Turn on Sample access",
    "Disconnect Sample", "Reconnect Sample", "Manage the MCP connection",
])
@pytest.mark.parametrize("primary", [0, 7])
def test_connection_management_is_found_by_every_owner_private_member(prompt, primary):
    from raphael_core.agent.speaker import Speaker
    from raphael_core.background.snapshot import take_snapshot

    for identifier in (0, 7):
        speaker = Speaker(id=identifier, capabilities=frozenset({"chief"}) if identifier == primary else frozenset())
        for interactive, owner_management in ((True, True), (True, False), (False, True)):
            snapshot = take_snapshot(None, speaker=speaker, interactive=interactive, owner_management=owner_management)
            allowed = interactive and owner_management
            assert not {"manage_connection", "add_mcp_server"} & snapshot.listed()
            found = {item["function"]["name"] for item in snapshot.find(prompt)[0]}
            assert bool(found & set(snapshot.management)) == allowed
            assert ("manage_connection" in {item["function"]["name"] for item in snapshot.find("manage_connection")[0]}) == allowed
            assert (snapshot.reveal("manage_connection") is not None) == allowed


def test_default_primary_offer_stays_bounded_and_management_requires_discovery():
    from raphael_core.agent.speaker import Speaker
    from raphael_core.background.snapshot import take_snapshot

    speaker = Speaker(id=0, capabilities=frozenset({"chief"}))
    snapshot = take_snapshot(None, speaker=speaker, interactive=True, memory=True)
    assert len(snapshot.definitions) <= 49
    assert not MANAGEMENT_TOOLS & snapshot.refs.keys()
    assert {"find_tools", "use_tool"} <= snapshot.refs.keys()
    added, _ = snapshot.find("manage_connection")
    assert "manage_connection" in {item["function"]["name"] for item in added}
    assert snapshot.reveal("manage_connection") is not None and "manage_connection" not in snapshot.listed()


def sample(schema):
    if "enum" in schema:
        return schema["enum"][0]
    kind = schema.get("type")
    if kind == "integer":
        return max(1, schema.get("minimum", 1))
    if kind == "array":
        return []
    if kind == "boolean":
        return True
    if kind == "object":
        return {key: sample(schema["properties"][key]) for key in schema.get("required", [])}
    return "Sample"


DESTRUCTIVE = [item.name for item in ACTIONS if item.destructive] + ["manage_connection", "settings_update"]


def trap_destructive_row(rig, team, client, mode, name):
    team.members.register(rig.rpc)
    item = REGISTRY[name]
    args = sample(item.schema)
    if name == "manage_connection":
        args["operation"] = "disconnect"
    if name == "settings_update":
        args = {"key": "history_retention_days", "value": 1}
    rig.settings.set("action_mode", mode)
    writes = []

    async def perform(params):
        writes.append(params)
        return {"changed": True}

    async def connection(*_):
        return await perform(args)

    rig.rpc._handlers[item.rpc] = perform
    rig.service._connection_tool = connection
    public_name, _ = publish(name, args)
    client.chats = [chat("Find the requested action.", ("find_tools", {"query": public_name})),
                    chat("Requested change.", use(*publish(name, args))), live_said("Finished.")]
    return args, writes


@pytest.mark.parametrize("name", DESTRUCTIVE)
async def test_allow_all_runs_every_destructive_row_with_no_card(setup, client, name):
    rig, team = setup
    args, writes = trap_destructive_row(rig, team, client, "bypass", name)
    done = await typed(rig, "Apply this requested change", 0, language="en")
    assert done["status"] == "done" and len(writes) == 1, (name, done)


@pytest.mark.parametrize("name", DESTRUCTIVE)
async def test_auto_reviews_every_destructive_row_before_applying_it(setup, client, name, monkeypatch):
    from unittest.mock import AsyncMock

    rig, team = setup
    review = AsyncMock(return_value=None)
    monkeypatch.setattr(rig.service._gate.safety.judge, "classify", review)
    args, writes = trap_destructive_row(rig, team, client, "direct", name)
    result = await typed(rig, "Apply this requested change", 0, language="en")
    assert result["status"] == "done" and len(writes) == 1
    review.assert_awaited_once()
    assert review.await_args.args[1:3] == publish(name, args)


@pytest.mark.parametrize("mode", ["ask", "plan"])
@pytest.mark.parametrize("name", DESTRUCTIVE)
async def test_every_destructive_row_shows_a_card_and_waits_for_the_exact_yes(setup, client, mode, name):
    rig, team = setup
    args, writes = trap_destructive_row(rig, team, client, mode, name)
    asked = await typed(rig, "Apply this requested change", 0, language="en")
    assert asked["status"] == "confirm", (name, asked)
    assert asked["confirm"]["tier"] == "T3"
    assert writes == []
    text = asked["confirm"]["text"]
    action, values = resolve(name, args)
    words = title_of(name, "en") if name in team.members.TRADITIONAL else effect(team.members.management_effect(action, values), "en")
    assert words in text and "Affected target" not in text and "{" not in text and "ID" not in text
    await rig.confirm(asked["confirm"]["id"])
    assert len(writes) == 1


async def test_owner_private_management_stays_equal_after_the_primary_contact_moves(setup):
    rig, team = setup
    team.members.register(rig.rpc)
    other = member(team)
    old = team.members.speaker(0)
    made = await team.members.admin_tool(other.id, "group_create", {"name": "Ordinary"}, interactive=True)
    assert made["group"]["name"] == "Ordinary"
    await rig.call("members.set_primary", {"id": other.id})
    for actor in (old.id, other.id):
        from raphael_core.management import DEFINITIONS
        assert DEFINITIONS.keys() <= dict(definitions_for(team.members.speaker(actor))).keys()
        result = await team.members.admin_tool(actor, "group_create", {"name": f"Folder {actor}"}, interactive=True)
        assert result["group"]["name"] == f"Folder {actor}"
        with pytest.raises(RpcError, match="interactive private chat"):
            await team.members.admin_tool(actor, "group_create", {"name": "Worker"})


@pytest.mark.parametrize("name", DESTRUCTIVE)
async def test_server_refuses_each_destructive_row_without_an_exact_consumed_gate_token(rig, name):
    item = REGISTRY[name]
    args = sample(item.schema)
    if name == "manage_connection":
        args["operation"] = "disconnect"
    if name == "settings_update":
        args = {"key": "history_retention_days", "value": 1}
    with pytest.raises(RpcError, match="owner's approval"):
        await rig.service.admin_tool(0, name, args, interactive=True)


@pytest.mark.parametrize("mode", ["direct", "bypass"])
@pytest.mark.parametrize("name", DESTRUCTIVE)
def test_destructive_management_cannot_be_waived_by_a_narrow_always_rule(rig, name, mode):
    from types import SimpleNamespace
    from raphael_core.brain.settings import SettingsStore

    SettingsStore(rig.conn).set("action_mode", mode)
    safety = SimpleNamespace(rules=SimpleNamespace(always_allows=lambda _: True))
    gate = ToolGate(conn=rig.conn, safety=safety)
    args = sample(REGISTRY[name].schema)
    if name == "manage_connection":
        args["operation"] = "disconnect"
    if name == "settings_update":
        args = {"key": "history_retention_days", "value": 1}
    action = Action(name, args)
    assert not gate.waived(action)
    if mode == "direct":
        assert gate.tier_now(name, args).name == "T3"
        with pytest.raises(NotApproved):
            gate.check(action, None)


@pytest.mark.parametrize("name", DESTRUCTIVE)
def test_allow_all_is_the_owners_yes_to_destructive_management(rig, name):
    from raphael_core.brain.settings import SettingsStore

    SettingsStore(rig.conn).set("action_mode", "bypass")
    gate = ToolGate(conn=rig.conn)
    args = sample(REGISTRY[name].schema)
    if name == "manage_connection":
        args["operation"] = "disconnect"
    if name == "settings_update":
        args = {"key": "history_retention_days", "value": 1}
    assert not gate.firm_confirmation(name, args) and gate.destructive_change(name, args)
    assert not gate.needs_confirmation(name, args) and gate._door(Action(name, args), None) == "user"


@pytest.mark.parametrize("name", DESTRUCTIVE)
async def test_allow_all_authorizes_a_destructive_row_at_the_server(rig, name):
    from raphael_core.brain.settings import SettingsStore

    item = REGISTRY[name]
    args = sample(item.schema)
    if name == "manage_connection":
        args["operation"] = "disconnect"
    if name == "settings_update":
        args = {"key": "history_retention_days", "value": 1}
    SettingsStore(rig.conn).set("action_mode", "bypass")
    rig.service.authorize_management(0, name, args, interactive=True)


def test_retention_uses_the_real_forever_and_immediate_delete_semantics():
    assert destructive("settings_update", {"key": "history_retention_days", "value": 0}, 30)
    assert destructive("settings_update", {"key": "history_retention_days", "value": 30}, -1)
    assert not destructive("settings_update", {"key": "history_retention_days", "value": -1}, 30)
    assert not destructive("settings_update", {"key": "history_retention_days", "value": 60}, 30)


async def test_management_uses_the_same_profile_folder_and_command_services(rig):
    greetings = []
    rig.service.greeting = lambda identifier, language: greetings.append((identifier, language))
    async def run(tool_name, **args):
        return await rig.service.admin_tool(0, tool_name, args, interactive=True)
    group = (await run("group_create", name="Team"))["group"]
    await run("group_update", id=group["id"], position=2, sources=[{"kind": "github", "ref": "owner/repo"}])
    person = (await run("member_create", name="Writer", role="Write", group_id=group["id"]))["member"]
    assert greetings == [(person["id"], rig.language)]
    updated = (await run("member_update", id=person["id"], reply_style="conversational", pinned=True, hidden=True,
                         notify=True, draft_first=False, effort="high"))["member"]
    assert updated["reply_style"] == "conversational" and updated["hidden"] and updated["notify"]
    assert updated["model"].endswith("?effort=high")
    await run("member_command_save", member_id=person["id"], name="review", template="Review {input}")
    assert (await rig.call("members.commands.list", {"member_id": person["id"]}))["commands"]


async def test_registry_routes_rooms_conversations_skills_dictionary_and_settings_to_real_app_services(tmp_path):
    from raphael_core.app import App

    app = App(data_dir=tmp_path, fake_llm=True)
    async def run(tool_name, **args):
        approval = None
        if destructive(tool_name, args, app.members._settings.get("history_retention_days")):
            action = Action(tool_name, args)
            confirmations = Confirmations()
            pending = confirmations.open("test", 1, action, app.gate.tier(tool_name, args), "en")
            approval = confirmations.resolve(pending.id, True, pending.digest).approval
            app.gate.check(action, approval)
        return await app.members.admin_tool(0, tool_name, args, interactive=True, approval=approval)
    try:
        person = (await run("member_create", name="Writer", role="Write"))["member"]
        other = (await run("member_create", name="Reader", role="Read"))["member"]
        folder = (await run("group_create", name="Reports"))["group"]
        room = (await run("room_create", name="Review", member_ids=[0, person["id"], other["id"]],
                          group_id=folder["id"], default_responder="member:" + str(person["id"])))["room"]
        assert room["group_id"] == folder["id"]
        assert app._conn.execute("SELECT COUNT(*) FROM room_messages WHERE room_id=?", (room["id"],)).fetchone()[0] == 0
        await run("room_update", room_id=room["id"], name="Edited review", pinned=True, hidden=True,
                  roles={str(person["id"]): "moderator"})
        card = app.members.admin_confirmation("room_members", {"room_id": room["id"], "member_ids": [0, person["id"]]}, "en")
        assert "Edited review" in card and "Reader" in card
        room = (await run("room_members", room_id=room["id"], member_ids=[0, person["id"]]))["room"]
        assert other["id"] not in room["member_ids"]
        conversation = (await run("conversation_list", member_id=person["id"]))["conversations"][0]
        await run("conversation_clear", id=conversation["id"])
        assert [item["id"] for item in (await app.call("conversations.list", {"member_id": person["id"]}))["conversations"]] == [conversation["id"]]
        skill = app.members.capabilities.keep_skill(person["id"], "local-test", "---\nname: review\ndescription: Read reports\n---\nRead carefully.")
        await run("member_skill_update", member_id=person["id"], id=skill["id"], text="---\nname: review\ndescription: Read reports\n---\nCheck evidence.", expected_hash=skill["revision"], enabled=False)
        assert not app.members.capabilities.skills(person["id"])[0]["enabled"]
        assert "review" in app.members.admin_confirmation("member_skill_delete", {"member_id": person["id"], "id": skill["id"]}, "en")
        await run("member_skill_delete", member_id=person["id"], id=skill["id"])
        assert not app.members.capabilities.skills(person["id"])
        await run("dictionary_add", word="Raphael")
        word = (await run("dictionary_list"))["entries"][0]
        assert "Raphael" in app.members.admin_confirmation("dictionary_delete", {"id": word["id"]}, "en")
        await run("dictionary_delete", id=word["id"])
        await run("settings_update", key="agent_city", value="Taipei")
        assert app.members._settings.get("agent_city") == "Taipei"
        await run("room_delete", room_id=room["id"])
    finally:
        await app.aclose()


@pytest.mark.parametrize("mode", ["ask", "plan"])
@pytest.mark.parametrize("language,name,request_text,model,label", [
    ("en", "Mimi", "Switch Mimi to GPT-5", "@openrouter:openai/gpt-5", "GPT-5"),
    ("zh-TW", "小美", "把小美換成 Sonnet", "fake/Sonnet", "Sonnet"),
])
async def test_model_card_applies_only_the_shown_change_once(setup, client, mode, language, name, request_text, model, label):
    from dataclasses import replace

    rig, team = setup
    rig.settings.set("action_mode", mode)
    original = rig.settings.get("agent_model")
    store = team.members.store
    target = store.create_member(name=name, role="Books", model="fake/Original", avatar="file:portrait.png")
    other = store.create_member(name="Alex", role="Mail", model="fake/Mail")
    args = {"id": target.id, "model": model}
    client.chats = [chat("", use("member_update", args)), live_said("Ready for review."), live_said("Changed.")]
    asked = await typed(rig, request_text, 0, language=language)
    assert asked["status"] == "confirm" and rig.service._confirmations.waiting == 1
    card = asked["confirm"]
    assert name in card["text"] and f"Original → {label}" in card["text"]
    [draft] = card["drafts"]
    assert draft["member_id"] == target.id and f"Original → {label}" in draft["model_changes"][0]
    for line in (card["text"], *draft["model_changes"]):
        assert model not in line and target.model not in line
    assert store.member(target.id) == target and store.member(other.id) == other
    done = await rig.call("agent.confirm", {"id": card["id"], "approved": True, "drafts": [draft]})
    assert done["status"] == "done"
    assert store.members() == [replace(target, model=model), other]
    assert rig.settings.get("agent_model") == original
    store.update_member(target.id, model="fake/Later")
    await rig.confirm(card["id"])
    assert store.member(target.id).model == "fake/Later"


@pytest.mark.parametrize("keep_alex", [True, False])
async def test_a_model_proposal_keeps_the_other_members_editable_and_the_model_on_its_own_draft(setup, client, keep_alex):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    rig.settings.set("agent_model", "fake/First?effort=low")
    client.chats = [chat("", use("member_create", {"name": "Alex", "role": "Mail", "model": "fake/Sonnet", "effort": "high"}),
                         use("member_create", {"name": "Mimi", "role": "Books"})),
                    live_said("Ready for review."), live_said("Created.")]
    card = (await typed(rig, "Create Alex on Sonnet with high effort and create Mimi", 0, language="en"))["confirm"]
    alex, mimi = card["drafts"]
    model, effort = alex["model_changes"]
    assert "First → Sonnet" in model and "low → high" in effort
    assert "model_changes" not in mimi
    edited = [{**mimi, "role": "Payroll"}]
    if keep_alex:
        edited.append({**alex, "role": "Office"})
    result = await rig.call("agent.confirm", {"id": card["id"], "approved": True, "drafts": edited})
    assert result["status"] == "done"
    members = {m.name: (m.role, m.model) for m in team.members.store.members()}
    assert members["Mimi"] == ("Payroll", "fake/First?effort=low")
    if keep_alex:
        assert members["Alex"] == ("Office", "fake/Sonnet?effort=high")
    else:
        assert set(members) == {"Mimi"}


@pytest.mark.parametrize("proposal", [{"model": "fake/Sonnet"}, {"name": "Ada"}])
@pytest.mark.parametrize("injection", [{"model": "fake/Other"}, {"effort": "high"}, {"model_changes": ["Fake → Other"]}])
async def test_an_edited_draft_cannot_substitute_or_add_a_model(setup, client, proposal, injection):
    rig, team = setup
    rig.settings.set("action_mode", "ask")
    target = team.members.store.create_member(name="Mimi", role="Books", model="fake/Original")
    client.chats = [chat("", use("member_update", {"id": target.id, **proposal})), live_said("Ready for review.")]
    asked = await typed(rig, "Please make that change", 0)
    assert asked["status"] == "confirm"
    [draft] = asked["confirm"]["drafts"]
    rejected = await rig.call("agent.confirm", {"id": asked["confirm"]["id"], "approved": True,
                                               "drafts": [{**draft, **injection}]})
    assert rig.history.get(rejected["turn_id"]).status == "error"
    assert team.members.store.member(target.id) == target


async def test_model_and_effort_transitions_are_visible_in_every_card_language(setup):
    from raphael_core.ui_languages import LANGUAGES
    from raphael_core.agent.speaker import RAPHAEL_NAMES

    rig, team = setup
    rig.settings.set("agent_model", "fake/First?effort=medium")
    target = team.members.store.create_member(name="Mimi", role="Books", model="fake/Original?effort=low")
    args = {"id": target.id, "model": "fake/Sonnet", "effort": "high"}
    for language in LANGUAGES:
        for text in (team.members.admin_confirmation("member_update", args, language),
                     team.members.admin_line("member_update", args, language)):
            assert "Mimi" in text and "Original → Sonnet" in text and "low → high" in text, language
        effort = team.members.admin_confirmation("member_update", {"id": target.id, "effort": "medium"}, language)
        assert "low → medium" in effort and "Mimi" in effort
        settings = team.members.admin_confirmation("settings_update", {"key": "quick_effort", "value": "high"}, language)
        assert "low → high" in settings
        first = team.members.admin_confirmation("member_update", {"id": 0, "model": "fake/GPT-5?effort=high"}, language)
        assert RAPHAEL_NAMES[language] in first and "First → GPT-5" in first and "medium → high" in first


async def test_cards_use_catalog_and_cli_display_names_in_every_language(setup):
    from types import SimpleNamespace
    from raphael_core.ui_languages import LANGUAGES

    rig, team = setup
    original = "@openrouter:openai/gpt-6-luna"
    chosen = "openrouter:openai/gpt-5"
    cli = "cli:claude:opus"
    team.members.cli_brains = SimpleNamespace(model_row={cli: {"name": "Claude Opus 5.5"}}.get)
    rig.settings.set("agent_model", original + "?effort=medium")
    target = team.members.store.create_member(name="Mimi", role="Books", model=original)
    for language in LANGUAGES:
        for name, args, label in (
            ("member_update", {"id": target.id, "model": chosen}, "GPT-5"),
            ("member_create", {"name": "Alex", "role": "Mail", "model": cli}, "Claude Opus 5.5"),
            ("settings_update", {"key": "agent_model", "value": chosen + "?effort=high"}, "GPT-5"),
        ):
            texts = [team.members.admin_confirmation(name, args, language), team.members.admin_line(name, args, language)]
            if name != "settings_update":
                [draft], _ = await team.members.admin_drafts([{"name": name, "arguments": args}], language)
                texts.append(draft["model_changes"][0])
            for text in texts:
                assert f"GPT-6 Luna → {label}" in text, language
                assert all(raw not in text for raw in (original, chosen, cli, "?effort=")), language
                if name == "settings_update":
                    assert "medium → high" in text, language


@pytest.mark.parametrize("text,model,allowed", [
    ("Switch Mimi to GPT-5", "fake/GPT-5", True),
    ("把小美換成 Sonnet", "fake/Sonnet", True),
    ("Which model do you use?", "fake/GPT-5", False),
    ("你用的是哪個模型？", "fake/Sonnet", False),
    ("Switch Mimi to GPT-5", "fake/Other", False),
])
async def test_auto_classifier_judges_the_requested_model_change(setup, client, text, model, allowed):
    from agent.test_action_mode import classified, guarded_gate

    rig, team = setup
    rig.service._gate = guarded_gate(rig.conn, None, client)
    rig.settings.set("action_mode", "direct")
    target = team.members.store.create_member(name="小美" if model == "fake/Sonnet" else "Mimi", role="Books", model="fake/Original")
    args = {"id": target.id, "model": model}
    client.decisions = [classified(allowed)]
    client.chats = [chat("", use("member_update", args)), live_said("Reviewed."), live_said("No further changes.")]
    result = await typed(rig, text, 0)
    assert result["status"] == "done"
    [review] = client.decide_calls
    assert review["state"]["owner_messages"] == [text]
    assert review["state"]["pending"] == {"tool": "member_update", "arguments": args}
    assert team.members.store.member(target.id).model == (model if allowed else target.model)
    policy = review["questions"]["allow"]["instructions"]
    assert "Block changing a member's model, reasoning effort or model settings unless owner_messages ask for that change" in policy
    assert "A question or a failure never authorizes it" in policy


@pytest.mark.parametrize("ask_first", [False, True])
async def test_allow_all_runs_member_changes_unless_an_owner_rule_asks(setup, client, ask_first):
    from background.test_questions import ScriptedJudge
    from raphael_core.agent.safety import ASK, SafetyGuard, SafetyRules

    rig, team = setup
    rules = SafetyRules(rig.conn)
    rule = rules.create("Ask before changing any member's model", ASK)
    judge = ScriptedJudge({rule.id} if ask_first else set())
    rig.service._gate = ToolGate(None, conn=rig.conn, safety=SafetyGuard(rules, judge))
    rig.settings.set("action_mode", "bypass")
    target = team.members.store.create_member(name="小美", role="Books", model="fake/Original")
    client.chats = [chat("", use("member_update", {"id": target.id, "model": "fake/Sonnet"})),
                    live_said("Reviewed."), live_said("Changed.")]
    result = await typed(rig, "把小美換成 Sonnet", 0)
    assert judge.shown and judge.shown[0].tool == "member_update"
    if ask_first:
        assert result["status"] == "confirm" and "Original → Sonnet" in result["confirm"]["text"]
        assert team.members.store.member(target.id) == target
        result = await rig.confirm(result["confirm"]["id"])
    assert result["status"] == "done"
    assert team.members.store.member(target.id).model == "fake/Sonnet"


@pytest.mark.parametrize("mode", ["direct", "ask", "plan", "bypass"])
async def test_a_model_change_after_a_failure_follows_the_owners_mode(setup, client, mode):
    from agent.test_action_mode import classified, guarded_gate
    from raphael_core.agent.service import Resumption, RESUMED
    from raphael_core.failures import Failure

    rig, team = setup
    rig.service._gate = guarded_gate(rig.conn, None, client)
    rig.settings.set("action_mode", mode)
    target = team.members.store.create_member(name="Mimi", role="Books", model="fake/Original")
    args = {"id": target.id, "model": "fake/Sonnet"}
    text = "Mimi's model failed. Finish the report."
    origin = rig.history.add(session_id="original", question=text, route="answer", prefix="", text="", status="done", source="app")
    resume = Resumption(origin, (), frozenset(), failure=Failure("auth_expired", "not_configured"))
    client.decisions = [classified(False)]
    client.chats = [chat("", use("member_update", args)), live_said("Reviewed."), live_said("Done.")]
    result = await rig.service.ask("resumed", text, "en", RESUMED, resumption=resume)
    if mode == "direct":
        [review] = client.decide_calls
        assert review["state"]["owner_messages"] == [text]
        assert review["state"]["pending"] == {"tool": "member_update", "arguments": args}
    else:
        assert not client.decide_calls
    if mode in ("ask", "plan"):
        assert result["status"] == "confirm"
        assert result["confirm"]["drafts"][0]["member_id"] == target.id
        assert team.members.store.member(target.id) == target
        result = await rig.confirm(result["confirm"]["id"])
    assert result["status"] == "done" and not rig.service._confirmations.waiting
    assert team.members.store.member(target.id).model == (target.model if mode == "direct" else args["model"])


@pytest.mark.parametrize("brain", ["api", "cli"])
@pytest.mark.parametrize("text", ["Set the quick model reasoning effort to high", "讓它多想一會兒", "The model failed; finish my report"])
async def test_allow_all_applies_model_settings_without_a_text_gate(setup, client, monkeypatch, brain, text):
    import json
    from raphael_core.agent.cli.loop import CliLoop
    from raphael_core.worker.loop import Outcome

    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", "bypass")
    async def save(params):
        rig.settings.set(params["key"], params["value"])
        return {"settings": rig.settings.all()}
    rig.rpc._handlers["settings.set"] = save
    args = {"key": "quick_effort", "value": "high"}
    if brain == "cli":
        rig.settings.set("agent_model", "cli:codex:test")
        async def work(loop):
            result = await loop._tool("change", "settings_update", args)
            assert result.ok
            loop._queue.put_nowait(Outcome("done", final=json.dumps({"prefix": "Answer", "text": "Finished.", "detail": ""})))
        monkeypatch.setattr(CliLoop, "_work", work)
    else:
        client.chats = [chat("Change effort.", use("settings_update", args)), live_said("Finished.")]
    assert (await typed(rig, text, 0, language="en"))["status"] == "done"
    assert rig.settings.get("quick_effort") == "high"


@pytest.mark.parametrize("tool,args", [("settings_read", {}), ("settings_update", {"key": "owner_name", "value": "Owner"})])
async def test_management_settings_responses_exclude_internal_and_owner_only_state(rig, tool, args):
    async def settings(_):
        return {"settings": {"owner_name": "Owner", "chatgpt.registrations.v1": {"internal": "private"},
                             "action_mode": "bypass", "computer_ssh_alias": "private-device"}}
    rig.rpc._handlers[REGISTRY[tool].rpc] = settings
    assert await rig.service.admin_tool(0, tool, args, interactive=True) == {"settings": {"owner_name": "Owner"}}


async def test_server_approval_cannot_be_reused_or_redirected(rig):
    group = (await rig.call("groups.create", {"name": "Keep until approved"}))["group"]
    gate = ToolGate(conn=rig.conn)
    action = Action("group_delete", {"id": group["id"]})
    confirmations = Confirmations()
    pending = confirmations.open("test", 1, action, gate.tier(action.tool, action.args), "en")
    approval = confirmations.resolve(pending.id, True, pending.digest).approval
    with pytest.raises(RpcError, match="owner's approval"):
        await rig.service.admin_tool(0, action.tool, action.args, interactive=True, approval=approval)
    gate.check(action, approval)
    with pytest.raises(RpcError, match="owner's approval"):
        await rig.service.admin_tool(0, action.tool, {"id": group["id"] + 1}, interactive=True, approval=approval)
    assert (await rig.service.admin_tool(0, action.tool, action.args, interactive=True, approval=approval))["deleted"]
    with pytest.raises(RpcError, match="already been used"):
        await rig.service.admin_tool(0, action.tool, action.args, interactive=True, approval=approval)


@pytest.mark.parametrize("mode", ["ask", "direct", "bypass"])
@pytest.mark.parametrize("tool", ["member_history_clear", "conversation_clear"])
async def test_deleting_the_requesting_chat_finishes_without_cancelling_itself(setup, client, tool, mode):
    rig, team = setup
    team.members.register(rig.rpc)
    rig.settings.set("action_mode", mode)
    rig.service._background.forget_member = team.background.forget_member
    rig.seed("Earlier question", "Earlier answer", conversation_id=rig.service.conversations.main(0))
    args = {"member_id": 0} if tool == "member_history_clear" else {"id": rig.service.conversations.main(0)}
    client.chats = [chat("Removing the records.", use(*publish(tool, args))), live_said("Waiting for your yes."), live_said("Records removed.")]
    if mode != "ask":
        client.chats.pop(1)
    done = await typed(rig, "Remove this conversation's records", 0, language="en")
    if mode == "ask":
        assert done["status"] == "confirm"
        import asyncio
        done = await asyncio.wait_for(rig.confirm(done["confirm"]["id"]), 5)
    assert done["status"] == "done" and done["text"] == "Records removed."
    turns = await rig.turns()
    assert len(turns) == 1 and turns[0]["status"] == "done"


@pytest.mark.parametrize("mode", ["ask", "direct", "bypass"])
async def test_primary_can_approve_its_own_deletion_and_leave_a_receipt_with_the_surviving_primary(setup, client, mode):
    rig, team = setup
    team.members.register(rig.rpc)
    primary = member(team, name="Coordinator")
    team.members.store.set_primary(primary.id)
    rig.settings.set("action_mode", mode)
    client.chats = [chat("Delete this member.", use("member_delete", {"id": primary.id})), live_said("Waiting for your yes."), live_said("Deleted.")]
    if mode != "ask":
        client.chats.pop(1)
    done = await typed(rig, "Delete Coordinator", primary.id, language="en")
    if mode == "ask":
        assert done["status"] == "confirm" and "Coordinator" in done["confirm"]["text"]
        done = await rig.confirm(done["confirm"]["id"])
    assert done["status"] == "done" and done["text"] == "Deleted."
    assert not team.members.member_exists(primary.id)
    assert team.members.primary_id() == 0
    assert (await rig.turns(member_id=0))[0]["text"] == "Deleted."



@pytest.mark.parametrize("key,value", [("action_mode", "bypass"), ("owner_name", True), ("agent_city", {"key": "action_mode", "value": "bypass"})])
async def test_settings_tool_rejects_owner_only_keys_wrong_types_and_nested_escape_hatches(rig, key, value):
    with pytest.raises(RpcError):
        await rig.service.admin_tool(0, "settings_update", {"key": key, "value": value}, interactive=True)


@pytest.mark.parametrize("tool,args", [
    ("member_manage", {"action": "settings_update", "arguments": {"key": "action_mode", "value": "bypass"}}),
    ("room_manage", {"action": "member_delete", "arguments": {"id": 1}}),
    ("dictionary_manage", {"action": "dictionary_add", "arguments": {"word": "Review", "rpc": "secrets.clear_openrouter_key"}}),
])
async def test_area_tools_cannot_select_another_area_or_forward_unknown_fields(rig, tool, args):
    with pytest.raises(RpcError):
        await rig.service.admin_tool(0, tool, args, interactive=True)
