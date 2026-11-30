from dataclasses import replace

from raphael_core.agent.policy import Tier
from raphael_core.agent.speaker import RAPHAEL
from raphael_core.agent.team import ANSWER_WORK, FOUND_TEAM_TOOLS, TEAM_TIER, TEAM_TOOLS, team_tool, team_tools_for, worker_definition
from raphael_core.background.snapshot import take_snapshot

from .test_handoff import team_of


def test_the_tool_is_one_of_the_team_tools_every_member_finds_but_the_default_prompt_does_not_list():
    assert ANSWER_WORK in TEAM_TOOLS and ANSWER_WORK in FOUND_TEAM_TOOLS
    assert team_tool(ANSWER_WORK).schema == worker_definition(ANSWER_WORK)["function"]["parameters"]
    assert team_tool(ANSWER_WORK).schema["properties"].keys() == {"task_id", "answer"}
    assert team_tool(ANSWER_WORK).schema["additionalProperties"] is False
    writer = replace(RAPHAEL, id=1, name="Writer")
    team = team_of(writer)
    assert ANSWER_WORK in team_tools_for(team, writer, "answer the question that my colleague asked")
    assert ANSWER_WORK not in team_tools_for(team, writer, "what is the weather")
    assert ANSWER_WORK in team_tools_for(team, writer, always=True)
    snapshot = take_snapshot(None, speaker=writer, team=team_tools_for(team, writer, always=True), memory=True, interactive=True,
                             max_tier=Tier.T3)
    assert ANSWER_WORK in snapshot.work and ANSWER_WORK not in snapshot.listed()
    found = [item["function"]["name"] for item in snapshot.find("answer the question of a colleague I handed work to")[0]]
    assert ANSWER_WORK in found
    assert snapshot.reveal(ANSWER_WORK).tier == TEAM_TIER


def test_a_sub_worker_is_offered_no_answering_tool():
    writer = replace(RAPHAEL, id=1, name="Writer")
    snapshot = take_snapshot(None, speaker=writer, team=[], memory=False, child=True, max_tier=Tier.T3)
    assert ANSWER_WORK not in snapshot.work and ANSWER_WORK not in snapshot.listed()
