from .agent.phone_questions import contains_secret
from .phone_views import desktop, pick
from .proactive.planning import MEMBER_FIELDS
from .protocol import invalid_params


STEP = "goal note kind member_id member_name"


def proposal_view(row):
    view = pick(row, "id kind title reason source created_at_ms liked")
    if "routine" in row:
        view["routine"] = pick(row["routine"], "member_id member_name title prompt schedule")
    else:
        view["steps"] = [pick(step, STEP) for step in row["steps"]]
    return view


def waiting_view(row, waiting):
    kind = row["kind"]
    view = pick(row, "kind step_id member_id member_name step_kind")
    if kind == "question":
        question = row["question"]
        for card in waiting:
            if ("tier" in card and card["id"] == question["id"] and card["task_id"] == question["task_id"]):
                return dict(view, task_id=card["task_id"], question_id=card["id"])
    elif kind == "create_member":
        fields = row["fields"]
        if set(fields) == set(MEMBER_FIELDS) and not contains_secret(fields):
            return dict(view, fields=fields)
    elif kind == "stuck":
        return dict(view, candidates=[pick(item, "id name tried") for item in row["candidates"]])
    elif kind in ("card", "elsewhere"):
        return view
    return desktop("cards.waiting")


def task_view(row, waiting=()):
    view = pick(row, "id title goal state conversation_id proposal_id plan_turn_id run_turn_id created_at_ms "
                     "started_at_ms finished_at_ms done total out")
    view["members"] = [pick(member, "id name") for member in row["members"]]
    if "steps" in row:
        view["steps"] = [pick(step, STEP + " id position state result attempts") for step in row["steps"]]
    if "waiting" in row:
        view["waiting"] = waiting_view(row["waiting"], waiting)
    return view


async def tasks(app, method, params, waiting):
    if method in ("proactive.step_answer", "proactive.step_assign"):
        current = await app.call("proactive.task", {"task_id": params["task_id"]})
        card = waiting_view(current["task"].get("waiting", {"kind": ""}), ())
        if card.get("step_id") != params["step_id"]:
            raise invalid_params("step unavailable")
        if method == "proactive.step_answer" and card["kind"] != "create_member":
            raise invalid_params("no member to create")
        if method == "proactive.step_assign" and not any(
                person["id"] == params["member_id"] for person in card.get("candidates", ())):
            raise invalid_params("no such candidate")
    if method == "proactive.proposal_start":
        result = await app.proactive._proposal_start(params, phone=True)
    else:
        result = await app.call(method, params)
    if method == "proactive.overview":
        return {"proposals": [proposal_view(item) for item in result["proposals"]],
                "active": [task_view(item) for item in result["active"]],
                "ended": [task_view(item) for item in result["ended"]],
                "counts": pick(result["counts"], "proposals active waiting")}
    if "proposal" in result:
        return {"proposal": proposal_view(result["proposal"])}
    if "routine" in result:
        return {"routine": pick(result["routine"], "id member_id")}
    if "task" in result:
        return {**pick(result, "status"), "task": task_view(result["task"], waiting)}
    return pick(result, "skipped dismissed")
