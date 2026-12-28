from harness_kit import cli_send
from raphael_core.agent.steps import Step

from .conftest import tool_plan
from .test_plugins import plugins, rig, route  # noqa: F401
from .test_service import make_rig, spoken  # noqa: F401


def tool(name, server="Notes", outcome="ok"):
    return Step(kind="tool", tool=name, server=server, outcome=outcome, ms=7)


def fail(rig, question, *, steps=(), model=None, text="The reply took too long.", conversation_id=None):
    return rig.history.add(
        session_id="failed", question=question, route="answer", prefix="否", text=text, status="error",
        model=model, steps=list(steps), conversation_id=conversation_id or rig.service.conversations.main(0),
    )  # fmt: skip


async def test_try_again_reaches_the_answer_and_the_tool_picking_with_the_request_that_failed(rig, plugins, client):
    await plugins.connect(look="T0", note="T1")
    rig.seed("Which pen is better for notes?", "The fine one.")
    fail(rig, "Collect every receipt into one folder", steps=[tool("look")] * 4 + [tool("note")] * 2)
    route(client)
    client.plans.append(tool_plan())
    client.replies.append(spoken("答", "好。"))
    await rig.ask("can you try that again?", language="en")
    for sent in (client.plan_calls[-1]["user"], client.json_calls[-1]["user"]):
        assert sent.index("Which pen is better") < sent.index("Collect every receipt")
        assert "did not finish" in sent
        assert "note (Notes) x2" in sent and "4 calls only read" in sent
        assert "Raphael: The reply took too long." not in sent
        assert sent.index("Collect every receipt") < sent.index("<question>")


async def test_cross_brain_history_rebuilds_a_legacy_cli_session_once_then_resumes(
    make_rig, client, tmp_path, monkeypatch
):
    from raphael_core.agent.cli import loop as production
    from raphael_core.agent.cli.discovery import CliBrains
    from raphael_core.agent.cli.drivers import Event

    runs = []

    class Driver:
        def __init__(self, *args, **kwargs):
            pass

        async def run(self, **kwargs):
            runs.append(kwargs)
            yield Event("session", "native-2")
            await cli_send(kwargs, "Picking it up again.")
            yield Event("final", "Private.")

        async def interrupt(self):
            pass

    monkeypatch.setattr(production, "Driver", Driver)
    brains = CliBrains(home=tmp_path, environ={}, commands={"codex": ["never-spawn"]})
    monkeypatch.setattr(brains, "available", lambda *args, **kwargs: True)
    brains._models["codex"] = [{"id": "cli:codex:deep", "reasoning_efforts": ["high"]}]
    rig = make_rig(cli_brains=brains)
    formal = rig.service.conversations.main()
    model = "cli:codex:deep?effort=high"
    rig.settings.set("agent_model", model)
    rig.history.add(
        session_id="a", question="Which backup disk should I buy?", route="answer", prefix="答",
        text="Get the 2 TB one.", status="done", model="@chatgpt:gpt-6-sol", conversation_id=formal,
    )  # fmt: skip
    fail(rig, "Move every project note into the new workspace", model="cli:claude:sonnet?effort=high",
         steps=[tool("update-page", "Notion")] * 3 + [tool("fetch", "Notion")] * 6, conversation_id=formal)  # fmt: skip
    rig.service._cli_sessions.put(0, model, "native-1", formal)

    result = await rig.call("agent.ask", {
        "session_id": "c", "text": "can you try that again?", "ui_language": "en", "source": "app",
        "conversation_id": formal,
    })  # fmt: skip

    assert result["text"] == "Picking it up again."
    assert runs[0]["session"] is None
    sent = runs[0]["user"]
    assert sent.index("Which backup disk") < sent.index("Get the 2 TB one.") < sent.index("Move every project note")
    assert sent.index("Move every project note") < sent.index("<question>\ncan you try that again?")
    assert "did not finish" in sent and "update-page (Notion) x3" in sent
    assert "Raphael: The reply took too long." not in sent
    assert rig.service._cli_sessions.get(0, model, formal) == "native-2"
    rig.history.add(
        session_id="intervening", question="SYNTHETIC_NEW_API_QUESTION", route="answer", prefix="Answer",
        text="SYNTHETIC_NEW_API_ANSWER", status="done", model="@chatgpt:gpt-6-sol", conversation_id=formal,
    )
    fail(rig, "SYNTHETIC_NEW_FAILED_REQUEST", model="cli:claude:sonnet?effort=high",
         steps=[tool("update-page", "Notion")] * 2, conversation_id=formal)
    resumed = await rig.call("agent.ask", {
        "session_id": "resumed", "text": "Continue the new failed request", "ui_language": "en", "source": "app",
        "conversation_id": formal,
    })
    assert resumed["text"] == "Picking it up again." and runs[1]["session"] == "native-2"
    sent = runs[1]["user"]
    assert "SYNTHETIC_NEW_API_QUESTION" in sent and "SYNTHETIC_NEW_API_ANSWER" in sent
    assert "SYNTHETIC_NEW_FAILED_REQUEST" in sent and "update-page (Notion) x2" in sent
    assert "did not finish" in sent and "Raphael: The reply took too long." not in sent
    assert "Which backup disk" not in sent and "Move every project note" not in sent
