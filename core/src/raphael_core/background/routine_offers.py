import json
import os
import re
from uuid import uuid4

from ..agent.offer_words import DISCLOSURE
from ..services.offer_client import SERVICES
from ..agent.actions import sentence
from ..agent.effects import replay_arguments
from ..memory.scan import find_secret
from ..worker.tool_results import ResultClass
from ..agent.policy import Action, Confirmations, Pending, Tier, action_digest
from ..agent.gate import protected_edit
from ..agent.permissions import message_content, plain_words
from ..agent.safety import DENY, call_scopes
from ..computer.local_tools import command_scope, member_context, run_context, owner_file_tool, unsafe_command, secret_command
from ..computer.on_screen import launches_on_screen
from ..services import PAGE_READS, WEB_ACTIONS, page_urls
from ..protocol import invalid_params
from ..ui_languages import normalize_language
from .routine_words import LOCAL_ACTIONS
from .snapshot import BUILTIN, MCP

LIFETIME = 86_400_000


def local_words(language):
    return LOCAL_ACTIONS[normalize_language(language)]


def revision(conn, task):
    row = conn.execute("SELECT r.id,r.member_id,r.title,r.prompt,r.schedule,r.when_json,r.precheck_hash,r.created_at_ms,x.id"
                       " FROM routines r JOIN routine_runs x ON r.id=x.routine_id WHERE r.enabled AND r.id=?"
                       " AND r.member_id=? AND x.turn_id=? AND x.id=(SELECT max(id) FROM routine_runs WHERE routine_id=r.id)",
                       (task.routine_id, task.member_id, task.turn_id)).fetchone()
    return action_digest("routine", dict(row)) if row else None


def connection(gate, key, args, item, display):
    from ..integrations.config import descriptor_fingerprint

    hub = gate.plugins
    usable = getattr(hub, "_usable", None)
    if not usable or not (pair := usable(key)):
        return None
    server, tool = pair
    if not (pin := (server.tool_pins or {}).get(tool.name)) or not pin.matches(tool):
        return None
    identity = [server.id, server.url, server.command, server.args, descriptor_fingerprint(tool), tool.fingerprint,
                str(pin)]
    label = tool.title or ""
    destructive = False
    app, fingerprint, cold = server.name, "", False
    if server.managed_by:
        links = hub.connections_of_call(key, args)
        if len(links) != 1 or len(links[0]) != 1 or args.get("session_id"):
            return None
        entry = hub.managed.store.connectors.get(next(iter(links[0])))
        if not entry or not entry.enabled or entry.status != "ACTIVE":
            return None
        active = [a for a in entry.accounts if a.get("status") == "ACTIVE"]
        if len(active) != 1 or not active[0].get("id"):
            return None
        if not isinstance(args.get("tools"), list) or len(args["tools"]) != 1:
            return None
        slug = args["tools"][0]["tool_slug"]
        if re.search(r"(?:^|_)(?:PAY|PAYMENT|PURCHASE|CHARGE|TRANSFER|CHECKOUT|BUY|SUBSCRIBE|PAYOUT|REFUND|SECRET|PASSWORD)(?:_|$)", slug):
            return None
        definition = hub.managed._execution_tool(entry, slug)
        names = hub.managed.execution_names(slug)
        if not names:
            return None
        cold = display and entry.id not in hub.managed._tool_catalog
        if cold:
            destructive = item.get("press_only", False)
            app, label, fingerprint = item["service"], item["summary"], item["fingerprint"]
        elif definition:
            destructive = "destructiveHint" in definition.get("tags", [])
            app, label = names
            fingerprint = action_digest(slug, definition)
            if active[0].get("label"):
                app += " · " + active[0]["label"]
        else:
            return None
        identity.extend([entry.id, active[0]["id"], active[0].get("label"), fingerprint])
    elif (server.auth != "none" or server.headers or server.header_refs or server.env
          or server.command or tool.read_only_hint is not True):
        return None
    if not label or label == tool.name or not server.managed_by and not gate.reads_only(server.name, tool.name, args):
        return None
    return identity, app, label, fingerprint, cold, destructive


def local_identity(gate, task, item):
    from .. import work_area
    key, args = item["key"], item["arguments"]
    hub = gate.plugins
    root = os.path.realpath(hub.permission_folder())
    if key == "mcp:local/local_exec":
        command = args.get("command")
        if (not isinstance(command, str) or args.get("keys") or secret_command(args) or unsafe_command(command, False)
                or launches_on_screen(command)
                or gate.command_facts(key, args) & {"protected", "delete", "destructive", "unknown", "pay"}):
            return None
        folder = hub.shell_start(args, task.member_id, os.path.expanduser("~"))
        if not folder or protected_edit(folder):
            return None
        folder = os.path.realpath(folder)
        targets = set()
        projects, outside = hub.shell_reach(args, targets=targets)
        if (projects or any(protected_edit(path) for path in targets) or
                work_area.reach(hub.settings, task.member_id, folder, hub.owner_files.member_folders) == work_area.PROJECT):
            return None
        external = bool(outside) or not work_area.inside(folder, [root])
        if external and (not os.path.isdir(folder) or outside and not targets):
            return None
        identity = [key, folder, root]
        if external:
            identity.append(sorted(targets))
        return identity, external, folder
    if owner_file_tool(key) in ("write_file", "edit_file"):
        path = gate.edit_path(key, args)
        reach = hub.owner_files.reach(args, task.member_id)
        if not path or protected_edit(path) or protected_edit(args.get("path")) or reach not in (work_area.INSIDE, work_area.OUTSIDE):
            return None
        if "file" not in item:
            reads, origin = hub.owner_files.reads, ("task", task.id)
            seen, part = reads.seen(origin, path), reads.part(origin, path)
            if part and part.unread():
                return None
            item["file"] = dict(path=path, seen=seen)
        version = item["file"]
        if path != version["path"] or bool(version["seen"]) != os.path.lexists(path):
            return None
        return [key, version, root], reach == work_area.OUTSIDE or not work_area.inside(path, [root]), None


def binding(gate, task, item, *, display=False):
    with command_scope(member_context(task.member_id)):
        return scoped_binding(gate, task, item, display)


def scoped_binding(gate, task, item, display):
    key, args = item["key"], item["arguments"]
    local = key == "mcp:local/local_exec" or owner_file_tool(key)
    destructive = external = False
    folder = None
    tier = gate.tier_now(key, args)
    if (tier is None or gate.data_floor.access(key, args) is not None
            or gate.firm_confirmation(key, args) and not (local and gate.outside_work_folder(key, args))
            or gate.destructive_change(key, args) or gate.refused_for_call(key, args)):
        return None
    if item["kind"] == BUILTIN and key in WEB_ACTIONS:
        identity, app, fingerprint = key, item["server"], ""
        if key in DISCLOSURE:
            app, label = SERVICES[key][2], DISCLOSURE[key][task.language]
        else:
            label = sentence(key, args, task.language)[0]
    elif local:
        if tier not in (Tier.T2, Tier.T3) or not (bound := local_identity(gate, task, item)):
            return None
        identity, external, folder = bound
        if tier == Tier.T3 and (not external or gate.permission(key, args) != "card"):
            return None
        app, fingerprint = "", ""
        label = local_words(task.language)[0 if owner_file_tool(key) else 1]
        if not owner_file_tool(key):
            label = plain_words(args.get("description")) or label
    elif item["kind"] == MCP and (linked := connection(gate, key, args, item, display)):
        identity, app, label, fingerprint, cold, destructive = linked
        if cold:
            tier = Tier[item["tier"]]
    else:
        return None
    press_only = external or destructive or tier >= Tier.T3
    scopes = gate.scopes(key, args) if item["kind"] == BUILTIN or local else call_scopes(key, args)
    standing = bool(not press_only and gate._safety and (key in DISCLOSURE or gate.ask_first) and not item["rule"]
                    and (scopes if local else gate.can_stand(key, args)))
    stamp = action_digest(key, dict(args=args, tier=tier.name, task=task.id, member=task.member_id,
                          turn=task.turn_id, routine=item["revision"], id=item["id"], connection=identity,
                          app=app, label=label, scopes=scopes, press=press_only, standing=standing, mode=gate._settings.get("action_mode")))
    return dict(digest=stamp, action_digest=action_digest(key, args), tier=tier.name, service=app, summary=label, fingerprint=fingerprint,
                 always=standing, press_only=press_only, **({"folder": folder} if folder else {}))


def capture(run, ref, args, alias, rule, reason=""):
    from ..agent.card_facts import card_facts
    task = run._store.get(run.task_id)
    if (not task or not task.routine_id or not task.turn_id or ref.kind not in (MCP, BUILTIN)
            or not (stamp := revision(run._store._conn, task))):
        return False
    try:
        text = json.dumps(args, ensure_ascii=False, allow_nan=False)
        saved = json.loads(text)
    except (TypeError, ValueError):
        return False
    if saved != args or find_secret(text) or replay_arguments(args) is None:
        return False
    item = dict(key=ref.key, arguments=saved, kind=ref.kind, server=ref.server, name=ref.name, alias=alias,
                id=uuid4().hex, revision=stamp, state="pending", rule=rule)
    if ref.key in PAGE_READS:
        urls = page_urls(ref.key, args)
        if not urls or not all(run.seen_urls.seen(url) for url in urls):
            return False
    bound = binding(run._gate, task, item)
    if not bound:
        return False
    if not any(old["key"] == ref.key and old["arguments"] == args for old in run.offers):
        with command_scope(member_context(task.member_id)):
            facts = card_facts(ref.key, saved, gate=run._gate, language=task.language, tool=ref,
                               reason=reason, folder=bound.get("folder"))
        run.offers.append({**item, **bound, "facts": facts})
    return True


def publish(service, task, run):
    if not run or not run.offers:
        return
    expires = service._now_ms() + LIFETIME
    rows = [dict(item, expires_at_ms=expires) for item in run.offers]
    service._metrics_conn.execute("UPDATE worker_tasks SET schedule_provenance="
                                  "json_set(schedule_provenance,'$.offers',json(?)) WHERE id=?", (json.dumps(rows), task.id))


def valid(service, task, item, *, display=False):
    if (service._now_ms() >= item["expires_at_ms"] or not task.routine_id
            or revision(service._metrics_conn, task) != item["revision"]
            or not service._member_allows(task.member_id, item["key"], item["arguments"])):
        return False
    bound = binding(service._gate, task, item, display=display)
    return bool(bound and all(item.get(key) == value for key, value in bound.items()))


def offers(task):
    return json.loads(task.schedule_provenance).get("offers", [])


def views(service, tasks):
    result = {}
    for task in tasks.values():
        for item in offers(task):
            state = item["state"]
            if state == "pending" and not valid(service, task, item, display=True):
                state = "expired"
            card = {k: item[k] for k in ("id", "digest", "always", "service", "expires_at_ms", "summary")}
            if item.get("facts"):
                card["facts"] = item["facts"]
            args = item["arguments"]
            if item.get("folder"):
                detail = item["folder"] + "\n" + args["command"]
            elif item.get("file"):
                path = item["file"]["path"]
                if "content" in args:
                    detail = path + "\n" + args["content"]
                else:
                    before = "- " + args["old_string"].replace("\n", "\n- ")
                    after = "+ " + args["new_string"].replace("\n", "\n+ ")
                    if args.get("replace_all"):
                        path += "\n" + local_words(task.language)[3]
                    detail = "\n".join((path, before, after))
            elif item["kind"] == MCP:
                from ..connectors.service import META_EXECUTE
                target = args
                if item["name"] == META_EXECUTE and "tools" in args:
                    call = args["tools"][0]
                    message, target = message_content(call["tool_slug"], call["arguments"])
                    if message:
                        card["message"] = message
                detail = "\n".join(f"{key}: {value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)}"
                                   for key, value in target.items())
            else:
                detail = "\n".join(page_urls("read_offers", args)) if item["key"] == "read_offers" else args.get("query") or args.get("url")
            if item.get("continuation") and service._metrics_conn.execute(
                    "SELECT 1 FROM tool_effects WHERE turn_id=? AND call_id=? AND state='outcome_unknown'",
                    (item["continuation"], item["id"])).fetchone():
                card["explain"] = uncertain(task.language)
            result.setdefault(task.turn_id, []).append(dict(card, state=state, kind="tool", source="routine",
                tool=item["name"] if item["kind"] == BUILTIN or not item["service"] else "", reason=detail, task_id=task.id,
                save_failed=item.get("save_failed", False)))
    return result


def candidates(agent, member, conversation):
    from ..agent.typed_permission import Candidate
    service = agent._background
    rows = agent._conn.execute("SELECT w.id FROM worker_tasks w JOIN agent_turns t ON w.turn_id=t.id "
                               "WHERE w.member_id=? AND t.conversation_id=? AND t.scope='private' AND w.routine_id IS NOT NULL"
                               " AND json_type(w.schedule_provenance,'$.offers')='array'", (member, conversation))
    for row in rows:
        task = service._store.get(row[0])
        for item in offers(task):
            if item["state"] != "pending" or not valid(service, task, item, display=True):
                continue
            action = Action(item["key"], item["arguments"])
            created = agent._clock() - (service._now_ms() + LIFETIME - item["expires_at_ms"]) / 1000
            p = Pending(item["id"], task.session_id, task.turn_id, action, Tier[item["tier"]], task.language, created, action.digest)
            yield Candidate(p.id, task.turn_id, "routine", p, item["digest"], task.id, press_only=item["press_only"])


def replace(service, task, item):
    data = json.loads(task.schedule_provenance)
    data["offers"] = [item if old["id"] == item["id"] else old for old in data["offers"]]
    if not service._metrics_conn.execute("UPDATE worker_tasks SET schedule_provenance=? WHERE id=? AND schedule_provenance=?",
                                         (json.dumps(data), task.id, task.schedule_provenance)).rowcount:
        raise invalid_params("The permission has changed")


def decide(service, task_id, identifier, digest, choice):
    task = service._store.get(task_id) if type(task_id) is int else None
    item = next((row for row in offers(task) if row["id"] == identifier), None) if task else None
    if (not item or item["digest"] != digest or item["state"] != "pending" or not valid(service, task, item, display=True)
            or choice not in ("allow", "always", "deny") or (choice == "always" and not item["always"])):
        raise invalid_params("Use the current permission card")
    original = service._history.get(task.turn_id)
    if not original or original.member_id != task.member_id or original.scope != "private":
        raise invalid_params("The report is no longer available")
    if choice == "deny":
        with service._metrics_conn:
            replace(service, task, dict(item, state="denied"))
        service._gate.record_unrun(item["key"], outcome="denied", task_id=task_id)
        return None

    def prepare():
        turn = service._history.add(session_id=task.session_id, member_id=task.member_id,
            conversation_id=original.conversation_id, question="", route="worker", prefix="", text="",
            source_turn_id=task.turn_id, source="worker", status="running", in_transaction=True)
        replace(service, task, dict(item, state="allowed", standing=choice == "always", continuation=turn))
        return turn

    return service.submit(session_id=task.session_id, text=task.text, language=task.language, model=task.model_ref,
                          member_id=task.member_id, origin_routine_id=task.routine_id, prepare_routine_turn=prepare,
                          approved_row=[task.id, identifier])


async def resume(service, task, run, spec, link):
    from .run import Waiting, result_text
    from ..worker.guards import wrap_untrusted

    old = service._store.get(link[0])
    item = next((i for i in offers(old) if i["id"] == link[1]), None) if old else None
    if not item or item.get("continuation") != task.turn_id or item.get("consumed") or not valid(service, old, item, display=True):
        raise invalid_params("This approval has expired")
    alias, args = item["alias"], item["arguments"]
    ref = run.snapshot.reveal(alias)
    if not ref or ref.key != item["key"] or task.member_id != old.member_id:
        raise invalid_params("This action is no longer available")
    spec["system"] += ("\nContinue the routine from the approved result. Report what it changes. "
                       "Do not repeat previous actions or retry any other skipped calls.")
    spec["user"] += "\n" + wrap_untrusted("previous_report", old.report_text or "", ok=True)

    async def prepare():
        run._check(tool=True, paid=True)
        if item["fingerprint"]:
            await run._guarded(run._gate.plugins.managed.ensure_execution_tools(ref.key, args))
        if not valid(service, old, item):
            raise invalid_params("This approval has changed")
        run.tool_calls += 1
        run.outside_request = True
        if ref.key in PAGE_READS:
            for url in page_urls(ref.key, args):
                run.seen_urls.add(url)
        with command_scope(run_context(run)):
            screening = await run._screen(ref, args, attended=True)
        action = Action(ref.key, args)
        if screening.verdict == DENY or screening.descriptor is not None or not valid(service, old, item):
            raise invalid_params("This action has changed")
        with service._metrics_conn:
            current = service._store.get(old.id)
            if not current or item not in offers(current):
                raise invalid_params("This permission has changed")
            replace(service, current, dict(item, consumed=True))
        if (version := item.get("file")) and version["seen"]:
            run._gate.plugins.owner_files.reads.saw(("task", task.id), version["path"], version["seen"])
        approval = Confirmations.restore_approval(item["id"], action, item["action_digest"])
        waiting = Waiting(alias, ref, args, item["id"], Tier[item["tier"]], screening,
                          recheck=lambda: valid(service, old, item))
        with command_scope(run_context(run)):
            outcome = await run.answer_call(waiting, approval, action, typed=True)
        if outcome.result_class == ResultClass.OUTCOME_UNKNOWN:
            raise Unverified()
        if outcome.ok and item["standing"]:
            current = service._store.get(old.id)
            with command_scope(run_context(run)):
                saved = False
                if screening.switch and valid(service, current, item):
                    if ref.kind == BUILTIN or ref.key == "mcp:local/local_exec":
                        saved = service._gate.remember(ref.key, args, task.language, None, service._gate.scopes(ref.key, args))
                    else:
                        saved = service._gate.always_allow(ref.key, item["service"], item["summary"], task.language, args)
            with service._metrics_conn:
                replace(service, current, dict(item, consumed=True, state="always" if saved else "allowed", save_failed=not saved))
        content = result_text(alias, outcome, run.context_window)
        return service._restore_steers(task.turn_id, [
            {"role": "system", "content": spec["system"]}, {"role": "user", "content": spec["user"]},
            {"role": "assistant", "content": None, "tool_calls": [{"id": item["id"], "type": "function",
             "function": {"name": alias, "arguments": json.dumps(args)}}]},
            {"role": "tool", "tool_call_id": item["id"], "content": content}])

    try:
        await service._carry_approval(task, run, spec, prepare)
    except Unverified:
        service._conclude(task, run, "failed", "", uncertain(task.language), None, "outcome_unknown")


class Unverified(Exception):
    pass


def uncertain(language):
    from ..ui_languages import normalize_language
    from .routine_words import UNVERIFIED
    return UNVERIFIED[normalize_language(language)]
