import base64
import json
import os

import pytest

from raphael_core import work_area
from raphael_core.brain.settings import SettingsStore
from raphael_core.agent.gate import ToolGate
from raphael_core.agent.policy import Action, Tier
from raphael_core.computer import files_guest
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import GUEST, SHARED, LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore

from .test_file_tools import GuestRuntime
from .test_vm import Bridge, EmptyHub, container


@pytest.fixture
async def computer(tmp_path, conn):
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    project = tmp_path / "project"
    project.mkdir()
    settings.set("project_folders", [str(project)])
    runtime = GuestRuntime(tmp_path / "guest")
    vm = LocalVm(tmp_path / "data", settings=settings, runner=runtime, clock=lambda: 0)
    target = await vm.seat()
    [(guest, _)] = target.projects
    runtime.folders[guest] = project
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path / "attachments"), bridge=Bridge)
    await hub.prepare()
    return hub, runtime, settings, project, guest


@pytest.fixture
async def two_projects(tmp_path, conn):
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    first, second = tmp_path / "first", tmp_path / "second"
    for folder in (first, second):
        folder.mkdir()
    settings.set("project_folders", [str(first), str(second)])
    runtime = GuestRuntime(tmp_path / "guest")
    vm = LocalVm(tmp_path / "data", settings=settings, runner=runtime, clock=lambda: 0)
    target = await vm.seat()
    guests = {source: guest for guest, source in target.projects}
    for source, guest in guests.items():
        runtime.folders[guest] = source
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path / "attachments"), bridge=Bridge)
    await hub.prepare()
    return hub, runtime, settings, (first, second), (guests[first], guests[second])


def key_of(hub, name):
    return next(tool.key for tool in hub.offered() if tool.name == name)


async def call(hub, name, approver, **arguments):
    with vm_scope(("turn", 0, 1), turn_id=7):
        return await hub.call(key_of(hub, name), arguments, approver=approver)


def tiers(hub, *paths, name="write_file"):
    return [hub.tier_for_call(key_of(hub, name), {"path": path, "content": "x"}) for path in paths]


async def test_with_no_project_chosen_the_computers_own_folder_and_the_team_are_the_work_folder(computer):
    hub, runtime, settings, project, guest = computer
    assert tiers(hub, f"{GUEST}/a.txt", "a.txt", f"{SHARED}/a.txt", "/tmp/a.txt", "/home/cua/elsewhere/a.txt") == [Tier.T0] * 5
    assert tiers(hub, f"{guest}/a.txt", f"{guest}/sub/../a.txt") == [Tier.T0] * 2
    assert not hub.firm_for_call(key_of(hub, "write_file"), {"path": f"{guest}/a.txt", "content": "x"})
    assert not hub.firm_for_call(key_of(hub, "write_file"), {"path": "a.txt", "content": "x"})


async def test_with_a_project_chosen_the_project_alone_is_the_work_folder_and_the_rest_of_the_computer_is_free(computer):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    assert tiers(hub, f"{guest}/a.txt", "a.txt", "sub/a.txt", "/tmp/a.txt", "/home/cua/elsewhere/a.txt") == [Tier.T0] * 5
    assert tiers(hub, f"{GUEST}/a.txt", f"{SHARED}/a.txt", "~/workspace/a.txt", f"{guest}/../../workspace/a.txt") == [Tier.T3] * 4
    assert tiers(hub, f"{GUEST}/a.txt", name="edit_file") == [Tier.T3]
    assert tiers(hub, f"{GUEST}/a.txt", name="read_file") == [Tier.T0]


async def test_a_write_onto_the_pc_outside_the_work_folder_is_refused_without_a_yes_and_made_with_one(computer):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    refused = await call(hub, "write_file", "auto", path=f"{GUEST}/a.txt", content="x")
    assert refused.kind == "approval_required" and not (runtime.folders[GUEST] / "a.txt").exists()
    made = await call(hub, "write_file", "user", path=f"{GUEST}/a.txt", content="x")
    assert made.ok and (runtime.folders[GUEST] / "a.txt").read_text() == "x"
    inside = await call(hub, "write_file", "auto", path="b.txt", content="y")
    assert inside.ok and (project / "b.txt").read_text() == "y"
    requests = [json.loads(kwargs["input"]) for args, kwargs in runtime.calls if kwargs.get("input")]
    held = [request for request in requests if request["action"] == "write"]
    assert len(held) == 1 and "allowed" not in held[0] and held[0]["path"] == f"{GUEST}/a.txt"


async def test_the_card_of_a_computers_write_names_where_it_lands(computer):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    assert hub.landing(key_of(hub, "write_file"), {"path": f"{guest}/../../workspace/a.txt"}, 0) == {"path": f"{GUEST}/a.txt"}
    assert hub.landing(key_of(hub, "write_file"), {"path": "a.txt"}, 0) == {"path": f"{guest}/a.txt"}
    assert hub.landing(key_of(hub, "read_file"), {"path": "a.txt"}, 0) is None


@pytest.mark.parametrize("mode", ["direct", "ask", "plan"])
async def test_a_write_onto_the_pc_outside_the_work_folder_is_asked_by_the_door_in_every_mode_but_allow_all(computer, conn, mode):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    settings.set("action_mode", mode)
    gate = ToolGate(hub, conn=conn)
    key = key_of(hub, "write_file")
    outside = {"path": f"{GUEST}/a.txt", "content": "x"}
    assert gate.needs_confirmation(key, outside) and gate.firm_confirmation(key, outside)
    with vm_scope(("turn", 0, 1), turn_id=7):
        refused = await gate.call_plugin(key, outside)
    assert not refused.ok and not (runtime.folders[GUEST] / "a.txt").exists()


async def test_allow_all_writes_onto_the_pc_outside_the_work_folder_with_no_card(computer, conn):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    settings.set("action_mode", "bypass")
    gate = ToolGate(hub, conn=conn)
    key = key_of(hub, "write_file")
    outside, inside = {"path": f"{GUEST}/a.txt", "content": "x"}, {"path": "b.txt", "content": "y"}
    assert not gate.needs_confirmation(key, outside) and not gate.firm_confirmation(key, outside)
    with vm_scope(("turn", 0, 1), turn_id=7):
        made = await gate.call_plugin(key, outside)
        near = await gate.call_plugin(key, inside)
    assert made.ok and (runtime.folders[GUEST] / "a.txt").read_text() == "x"
    assert near.ok and (project / "b.txt").read_text() == "y"
    requests = [json.loads(kwargs["input"]) for args, kwargs in runtime.calls if kwargs.get("input")]
    held = [request for request in requests if request["action"] == "write"]
    assert held and all("allowed" not in request for request in held)


async def test_allow_all_asks_nothing_of_the_host_computers_outside_writes(tmp_path, conn):
    settings = SettingsStore(conn)
    project = tmp_path / "project"
    project.mkdir()
    settings.set("project_folders", [str(project)])
    settings.set("member_work_folder", {"1": str(project)})
    vm = LocalVm(tmp_path / "data", settings=settings)
    hub = VmTools(EmptyHub(), vm, attachments=None, conn=conn)
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    key = next(tool.key for tool in hub.host_computer.offered(1) if tool.name == "write_file")
    outside = {"path": str(tmp_path / "other.txt"), "content": "x"}
    gate = ToolGate(hub, conn=conn)
    with vm_scope(("turn", 1, 2), turn_id=1):
        for mode in ("direct", "ask", "plan"):
            settings.set("action_mode", mode)
            assert gate.needs_confirmation(key, outside) and gate.firm_confirmation(key, outside), mode
        settings.set("action_mode", "bypass")
        assert not gate.needs_confirmation(key, outside) and not gate.firm_confirmation(key, outside)
        assert gate._door(Action(key, outside), None) == "user"


def test_the_helper_holds_an_unasked_write_to_the_work_folder_even_through_a_link_made_in_the_computer(tmp_path):
    from agent.test_owner_files import _link_folder
    workspace, team, elsewhere = tmp_path / "workspace", tmp_path / "team", tmp_path / "elsewhere"
    for folder in (workspace, team, elsewhere):
        folder.mkdir()
    _link_folder(elsewhere / "door", team)
    request = {"action": "write", "path": str(elsewhere / "door" / "a.txt"), "expected": "absent", "data": base64.b64encode(b"x").decode(),
               "roots": [str(workspace), str(team)]}
    assert not files_guest.confined({**request, "allowed": [str(workspace)]})
    assert files_guest.handle({**request, "allowed": [str(workspace)]}) == {"error": "outside"} and not (team / "a.txt").exists()
    assert files_guest.confined({**request, "allowed": [str(workspace), str(team)]}) and files_guest.confined(request)
    assert files_guest.confined({**request, "path": str(elsewhere / "plain.txt"), "allowed": [str(workspace)]})


async def test_an_outside_write_the_computer_finds_through_a_link_is_not_made_and_says_so(computer, monkeypatch):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    monkeypatch.setattr(files_guest, "confined", lambda request: False)
    refused = await call(hub, "write_file", "auto", path="a.txt", content="x")
    assert not refused.ok and refused.kind == "outside_work_area" and not (project / "a.txt").exists()


async def test_a_refused_project_the_computer_finds_through_a_link_is_not_made_and_says_so(computer, monkeypatch):
    hub, runtime, settings, project, guest = computer
    settings.set("member_work_folder", {"0": str(project)})
    monkeypatch.setattr(files_guest, "refusing", lambda request: True)
    refused = await call(hub, "write_file", "user", path=f"{GUEST}/a.txt", content="x")
    assert not refused.ok and refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text
    assert not (runtime.folders[GUEST] / "a.txt").exists()


async def test_the_host_computers_writes_are_asked_about_through_the_one_hub_and_name_where_they_land(tmp_path, conn):
    settings = SettingsStore(conn)
    project = tmp_path / "project"
    project.mkdir()
    settings.set("project_folders", [str(project)])
    settings.set("member_work_folder", {"1": str(project)})
    vm = LocalVm(tmp_path / "data", settings=settings)
    hub = VmTools(EmptyHub(), vm, attachments=None, conn=conn)
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    key = next(tool.key for tool in hub.host_computer.offered(1) if tool.name == "write_file")
    own = hub.host_computer.folders(1)[0]
    with vm_scope(("turn", 1, 2), turn_id=1):
        assert hub.firm_for_call(key, {"path": str(own / "a.txt"), "content": "x"})
        assert not hub.firm_for_call(key, {"path": str(project / "a.txt"), "content": "x"})
        assert hub.landing(key, {"path": "sub/../a.txt", "content": "x"}, 1) == {"path": str(project / "a.txt")}
    assert hub.landing(key, {"path": "../x.txt"}, 1) == {"path": str(project.parent / "x.txt")}


def _link_folder(link, target):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


def guest_writes(runtime):
    return [json.loads(kwargs["input"]) for args, kwargs in runtime.calls if kwargs.get("input")
            if json.loads(kwargs["input"])["action"] == "write"]


async def test_a_chosen_project_is_written_on_the_pc_and_the_computers_own_helper_never_writes_it(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    made = await call(hub, "write_file", "auto", path=f"{first_guest}/sub/a.txt", content="x")
    assert made.ok and (first / "sub" / "a.txt").read_text() == "x"
    read = await call(hub, "read_file", "auto", path=f"{first_guest}/sub/a.txt")
    assert read.ok
    edited = await call(hub, "edit_file", "auto", path=f"{first_guest}/sub/a.txt", old_string="x", new_string="y")
    assert edited.ok and (first / "sub" / "a.txt").read_text() == "y"
    assert guest_writes(runtime) == []


async def test_a_project_the_member_did_not_choose_is_never_written_with_or_without_a_yes(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    assert tiers(hub, f"{first_guest}/a.txt") == [Tier.T0]
    assert tiers(hub, f"{second_guest}/a.txt", f"{second_guest}/sub/../a.txt") == [Tier.T0] * 2
    assert not hub.firm_for_call(key_of(hub, "write_file"), {"path": f"{second_guest}/a.txt", "content": "x"})
    for approver in ("auto", "user"):
        refused = await call(hub, "write_file", approver, path=f"{second_guest}/a.txt", content="x")
        assert refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text and not (second / "a.txt").exists()
        edit_refused = await call(hub, "edit_file", approver, path=f"{second_guest}/a.txt", old_string="", new_string="x")
        assert edit_refused.kind == "forbidden" and not (second / "a.txt").exists()
    assert guest_writes(runtime) == []


async def test_with_no_project_chosen_every_project_is_refused(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    assert tiers(hub, f"{first_guest}/a.txt", f"{second_guest}/a.txt") == [Tier.T0] * 2
    for guest, folder in ((first_guest, first), (second_guest, second)):
        for approver in ("auto", "user"):
            refused = await call(hub, "write_file", approver, path=f"{guest}/a.txt", content="x")
            assert refused.kind == "forbidden" and not (folder / "a.txt").exists()
    assert (await call(hub, "write_file", "auto", path="a.txt", content="x")).ok


async def test_a_project_taken_off_the_list_leaves_the_member_choosing_nothing(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    assert (await call(hub, "write_file", "auto", path=f"{first_guest}/a.txt", content="x")).ok
    assert (await call(hub, "write_file", "user", path=f"{second_guest}/a.txt", content="x")).kind == "forbidden"
    settings.set("project_folders", [str(second)])
    assert settings.get("member_work_folder") == {}
    assert (await call(hub, "write_file", "user", path=f"{second_guest}/a.txt", content="x")).kind == "forbidden"
    assert not (second / "a.txt").exists()


async def test_a_link_inside_a_project_is_never_followed_by_a_write_on_the_pc(two_projects, tmp_path):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    _link_folder(first / "door", second)
    refused = await call(hub, "write_file", "auto", path=f"{first_guest}/door/a.txt", content="x")
    assert not refused.ok and not (second / "a.txt").exists()
    assert not (await call(hub, "write_file", "user", path=f"{first_guest}/door/a.txt", content="x")).ok
    assert not (second / "a.txt").exists()


@pytest.mark.parametrize("mode", ["direct", "ask", "plan", "bypass"])
async def test_the_door_never_asks_about_a_project_the_member_did_not_choose_and_the_tool_refuses_it_outside_allow_all(two_projects, conn, mode):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", mode)
    key = key_of(hub, "write_file")
    other = {"path": f"{second_guest}/a.txt", "content": "x"}
    gate = ToolGate(hub, conn=conn)
    assert not gate.needs_confirmation(key, other) and not gate.firm_confirmation(key, other)
    with vm_scope(("turn", 0, 1), turn_id=7):
        refused = await gate.call_plugin(key, other)
        action = Action(key, {"path": f"{first_guest}/a.txt", "content": "y"})
        near = await gate.call_plugin(key, action.args)
        if mode == "ask":
            from agent.test_gate import approval_for
            assert not near.ok and not (first / "a.txt").exists()
            near = await gate.call_plugin(key, action.args, action=action, approval=approval_for(action))
    if mode == "bypass":
        assert refused.ok and (second / "a.txt").read_text() == "x"
    else:
        assert refused.kind == "forbidden" and not (second / "a.txt").exists()
    assert near.ok and (first / "a.txt").read_text() == "y"


def _files(*folders):
    return sorted(str(path.relative_to(folder)) for folder in folders for path in folder.rglob("*") if path.is_file())


async def test_a_name_the_computer_reads_as_plain_letters_cannot_take_a_project_write_out_of_the_project(two_projects, tmp_path):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    (first / "sub").mkdir()
    nt = os.name == "nt"
    for name in (rf"sub\..\..\{second.name}\a.txt",
                 r"sub\..\..\a.txt",
                 r"\\host\share\a.txt",
                 r"C:\a.txt", "C:a.txt",
                 "a.txt:stream", "a.txt::$DATA", r"sub:x\a.txt",
                 "a.txt.", "sub./a.txt", "sub /a.txt", ".. /a.txt", "..../a.txt"):
        refused = await call(hub, "write_file", "auto", path=f"{first_guest}/{name}", content="x")
        assert not refused.ok or not nt, name
        assert _files(second) == [] and not (tmp_path / "a.txt").exists(), name
        if nt:
            assert _files(first) == [], name
    assert guest_writes(runtime) == []


async def test_a_dot_dot_or_an_absolute_path_is_the_owners_yes_and_never_a_write_below_the_project(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    for path in (f"{first_guest}/../{second_guest.rsplit('/', 1)[1]}/a.txt", f"{second_guest}/a.txt", "/etc/a.txt"):
        refused = await call(hub, "write_file", "auto", path=path, content="x")
        assert not refused.ok and _files(first, second) == [], path
    for relative in ("../a.txt", "sub/../../a.txt", "./a.txt", ""):
        answer = LocalVm.project_write({"action": "write", "path": f"{first_guest}/{relative}", "data": "eA==", "expected": "absent"},
                                       first, relative)
        assert "error" in answer and _files(first, second) == [], relative


async def test_a_project_write_is_refused_when_its_real_place_is_not_below_the_project(two_projects, tmp_path, monkeypatch):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    real = os.path.realpath

    def moved(path, *args, **kwargs):
        path = real(path, *args, **kwargs)
        return str(second / "a.txt") if path.endswith("a.txt") and path.startswith(str(first)) else path
    monkeypatch.setattr(os.path, "realpath", moved)
    request = {"action": "write", "path": f"{first_guest}/a.txt", "data": "eA==", "expected": "absent"}
    assert LocalVm.project_write(request, first, "a.txt") == {"error": "outside"}
    assert _files(first, second) == []


class Chosen:
    def __init__(self, text):
        self.text = text

    def __str__(self):
        return self.text


def _watch_the_host_root(monkeypatch, system):
    seen = {"real": [], "helper": []}
    monkeypatch.setattr(files_guest.os, "name", system)
    monkeypatch.setattr(os.path, "realpath", lambda path, *args, **kwargs: seen["real"].append(str(path)) or str(path))
    monkeypatch.setattr(files_guest, "handle", lambda request: seen["helper"].append(request) or {"ok": True})
    return seen


def test_a_project_folder_whose_name_holds_a_backslash_is_the_host_root_as_it_is(monkeypatch):
    seen = _watch_the_host_root(monkeypatch, "posix")
    request = {"action": "write", "path": "/home/cua/projects/p/x.txt", "data": "eA==", "expected": "absent"}
    assert LocalVm.project_write(request, Chosen("/work/a\\b"), "x.txt") == {"ok": True}
    assert seen["real"][0] == "/work/a\\b"
    [handed] = seen["helper"]
    assert handed["roots"] == ["/work/a\\b"] and handed["path"] == "/work/a\\b/x.txt"


@pytest.mark.skipif(os.name == "nt", reason="a backslash is a separator on Windows")
async def test_a_write_under_a_folder_with_a_backslash_in_its_name_stays_in_that_folder(two_projects, tmp_path):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    plain = tmp_path / "a" / "b"
    plain.mkdir(parents=True)
    odd = tmp_path / "a\\b"
    odd.mkdir()
    answer = LocalVm.project_write({"action": "write", "path": f"{first_guest}/x.txt", "data": "eA==", "expected": "absent"},
                                   odd, "x.txt")
    assert "error" not in answer and (odd / "x.txt").read_bytes() == b"x"
    assert _files(plain, first, second) == []


def test_a_drive_root_chosen_as_a_project_stays_the_drive_root(monkeypatch):
    seen = _watch_the_host_root(monkeypatch, "nt")
    request = {"action": "write", "path": "/home/cua/projects/d/x.txt", "data": "eA==", "expected": "absent"}
    assert LocalVm.project_write(request, Chosen("D:\\"), "sub/x.txt") == {"ok": True}
    assert seen["real"][0] == "D:/"
    [handed] = seen["helper"]
    assert handed["roots"] == ["D:/"] and handed["path"] == "D:/sub/x.txt"
    seen["helper"].clear()
    assert LocalVm.project_write(request, Chosen("D:\\work\\p"), "x.txt") == {"ok": True}
    assert seen["helper"][0]["roots"] == ["D:/work/p"] and seen["helper"][0]["path"] == "D:/work/p/x.txt"


@pytest.fixture
async def nested_projects(tmp_path, conn):
    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", "per-bot")
    outer, third = tmp_path / "outer", tmp_path / "third"
    inner = outer / "sub" / "inner"
    for folder in (inner, third):
        folder.mkdir(parents=True)
    settings.set("project_folders", [str(outer), str(inner), str(third)])
    runtime = GuestRuntime(tmp_path / "guest")
    vm = LocalVm(tmp_path / "data", settings=settings, runner=runtime, clock=lambda: 0)
    target = await vm.seat()
    guests = {source: guest for guest, source in target.projects}
    for source, guest in guests.items():
        runtime.folders[guest] = source
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path / "attachments"), bridge=Bridge)
    await hub.prepare()
    return hub, runtime, settings, (outer, inner, third), (guests[outer], guests[inner], guests[third])


async def test_a_project_inside_the_chosen_one_is_written_through_either_mount_and_the_one_that_holds_it_is_not(nested_projects):
    hub, runtime, settings, (outer, inner, third), (outer_guest, inner_guest, third_guest) = nested_projects
    settings.set("member_work_folder", {"0": str(outer)})
    assert tiers(hub, f"{outer_guest}/a.txt", f"{inner_guest}/a.txt", f"{outer_guest}/sub/inner/b.txt") == [Tier.T0] * 3
    for path, folder in ((f"{outer_guest}/a.txt", outer / "a.txt"), (f"{inner_guest}/a.txt", inner / "a.txt"),
                         (f"{outer_guest}/sub/inner/b.txt", inner / "b.txt")):
        assert (await call(hub, "write_file", "auto", path=path, content="x")).ok and folder.read_text() == "x", path
    assert (await call(hub, "write_file", "user", path=f"{third_guest}/a.txt", content="x")).kind == "forbidden"
    settings.set("member_work_folder", {"0": str(inner)})
    for path in (f"{outer_guest}/a.txt", f"{outer_guest}/sub/a.txt", f"{third_guest}/a.txt"):
        for approver in ("auto", "user"):
            assert (await call(hub, "write_file", approver, path=path, content="y")).kind == "forbidden", path
    assert (await call(hub, "write_file", "auto", path=f"{outer_guest}/sub/inner/c.txt", content="y")).ok
    assert (inner / "c.txt").read_text() == "y" and not (outer / "sub" / "a.txt").exists()
    assert (outer / "a.txt").read_text() == "x"
    assert guest_writes(runtime) == []


async def test_a_download_into_an_unchosen_project_is_refused_and_nothing_asks_for_it(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    key = key_of(hub, "browser_download")
    target = hub.vm.mounted_target(hub.vm.target(0))
    other = {"destination_root": f"{second_guest}/downloads", "ref": "p0:1", "target_id": "t1", "tab_id": "t1"}
    own = {"destination_root": f"{first_guest}/downloads", "ref": "p0:1", "target_id": "t1", "tab_id": "t1"}
    assert hub.guest_reach("browser_download", other, 0, target) == "project"
    assert hub.guest_reach("browser_download", own, 0, target) is None
    assert not hub.firm_for_call(key, other) and not hub.firm_for_call(key, own)
    assert hub.guest_reach("browser_download", {**other, "destination_root": f"{first_guest}/../{second_guest.rsplit('/', 1)[1]}"},
                           0, target) == "project"
    for approver in ("auto", "user"):
        refused = await call(hub, "browser_download", approver, **other)
        assert refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text


async def test_with_no_project_chosen_a_download_into_any_project_is_refused(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    target = hub.vm.mounted_target(hub.vm.target(0))
    for guest in (first_guest, second_guest):
        assert hub.guest_reach("browser_download", {"destination_root": guest, "ref": "p0:1", "target_id": "t1", "tab_id": "t1"}, 0, target) == "project"


def test_a_link_made_inside_the_computer_never_leads_a_write_into_a_refused_project_whatever_was_said(tmp_path):
    from agent.test_owner_files import _link_folder
    workspace, project, elsewhere = tmp_path / "workspace", tmp_path / "project", tmp_path / "elsewhere"
    for folder in (workspace, project, elsewhere):
        folder.mkdir()
    _link_folder(elsewhere / "door", project)
    request = {"action": "write", "path": str(elsewhere / "door" / "a.txt"), "expected": "absent", "data": base64.b64encode(b"x").decode(),
               "roots": [str(workspace), str(project)]}
    assert files_guest.confined(request) and not files_guest.refusing(request)
    assert files_guest.handle({**request, "refused": [str(project)]}) == {"error": "unchosen"} and not (project / "a.txt").exists()
    assert files_guest.refusing({**request, "refused": [str(project)]}) and not files_guest.refusing(request)
    assert not files_guest.refusing({**request, "refused": [str(project)], "path": str(workspace / "a.txt")})
    assert not files_guest.refusing({**request, "refused": [str(project)], "allowed": [str(workspace)], "path": str(workspace / "a.txt")})


async def test_the_helper_is_told_which_mounts_are_refused_on_every_write_and_is_not_asked_to_write_a_project(two_projects):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", "bypass")
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/b.txt", content="y")).ok
    held = guest_writes(runtime)
    assert held and all(not request.get("refused") for request in held), held
    settings.set("action_mode", "direct")
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/d.txt", content="y")).ok
    assert guest_writes(runtime)[-1]["refused"] == [second_guest]
    settings.set("member_work_folder", {})
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/c.txt", content="y")).ok
    assert sorted(guest_writes(runtime)[-1]["refused"]) == sorted([first_guest, second_guest])


async def test_a_project_inside_the_team_folder_or_the_own_workspace_is_refused_through_their_mounts(computer, conn):
    hub, runtime, settings, project, guest = computer
    target = hub.vm.mounted_target(hub.vm.target(0))
    in_team, in_workspace = target.shared / "inner", hub.vm.member_workspace(target) / "inner"
    for folder in (in_team, in_workspace):
        folder.mkdir(parents=True)
    settings.set("project_folders", [str(project), str(in_team), str(in_workspace)])
    settings.set("member_work_folder", {"0": str(project)})
    key = key_of(hub, "write_file")
    for path in (f"{SHARED}/inner/a.txt", f"{GUEST}/inner/a.txt", f"{SHARED}/inner/sub/../a.txt"):
        arguments = {"path": path, "content": "x"}
        assert hub.guest_reach("write_file", arguments, 0, target) == "project", path
        assert hub.tier_for_call(key, arguments) == Tier.T0 and not hub.firm_for_call(key, arguments), path
        assert hub.refused_for_call(key, arguments) == work_area.UNCHOSEN_WORDS, path
        for approver in ("auto", "user"):
            refused = await call(hub, "write_file", approver, path=path, content="x")
            assert refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text, path
    assert tiers(hub, f"{SHARED}/a.txt", f"{GUEST}/a.txt") == [Tier.T3] * 2
    settings.set("action_mode", "bypass")
    gate = ToolGate(hub, conn=conn)
    with vm_scope(("turn", 0, 1), turn_id=7):
        for path in (f"{SHARED}/inner/b.txt", f"{GUEST}/inner/b.txt"):
            assert (await gate.call_plugin(key, {"path": path, "content": "x"})).ok, path
    assert len([request for request in guest_writes(runtime) if "inner" in request["path"]]) == 2


async def test_with_no_project_chosen_a_project_inside_the_team_folder_is_inside_the_work_folder(computer):
    hub, runtime, settings, project, guest = computer
    target = hub.vm.mounted_target(hub.vm.target(0))
    in_team = target.shared / "inner"
    in_team.mkdir(parents=True)
    settings.set("project_folders", [str(project), str(in_team)])
    assert hub.guest_reach("write_file", {"path": f"{SHARED}/inner/a.txt", "content": "x"}, 0, target) is None
    assert (await call(hub, "write_file", "auto", path=f"{SHARED}/inner/a.txt", content="x")).ok


@pytest.mark.parametrize("mode", ["direct", "bypass"])
async def test_a_choice_changed_while_the_computer_starts_decides_the_write_and_not_the_choice_it_was_asked_under(two_projects, monkeypatch, mode):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", mode)
    changed = []

    async def starting(*arguments, **keywords):
        settings.set("member_work_folder", {"0": str(second)})
        changed.append(True)

    monkeypatch.setattr(hub, "_checkpoint", starting)
    refused = await call(hub, "write_file", "user", path=f"{first_guest}/a.txt", content="x")
    if mode == "bypass":
        assert changed and refused.ok and (first / "a.txt").read_text() == "x"
    else:
        assert changed and refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text
        assert not (first / "a.txt").exists() and guest_writes(runtime) == []
    (first / "plan.txt").write_text("old", encoding="utf-8")
    settings.set("member_work_folder", {"0": str(first)})
    assert (await call(hub, "read_file", "auto", path=f"{first_guest}/plan.txt")).ok
    edited = await call(hub, "edit_file", "user", path=f"{first_guest}/plan.txt", old_string="old", new_string="new")
    if mode == "bypass":
        assert edited.ok and (first / "plan.txt").read_text(encoding="utf-8") == "new"
    else:
        assert edited.kind == "forbidden" and (first / "plan.txt").read_text(encoding="utf-8") == "old"


async def test_a_choice_changed_while_the_computer_starts_asks_again_when_the_place_is_now_outside(two_projects, monkeypatch):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects

    async def starting(*arguments, **keywords):
        settings.set("member_work_folder", {"0": str(second)})

    monkeypatch.setattr(hub, "_checkpoint", starting)
    refused = await call(hub, "write_file", "auto", path=f"{GUEST}/b.txt", content="x")
    assert refused.kind == "approval_required" and not (runtime.folders[GUEST] / "b.txt").exists()


async def test_the_audit_of_a_refused_project_write_in_the_computer_is_blocked_and_not_an_error(two_projects, conn, monkeypatch):
    from raphael_core.integrations.audit import AuditLog
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    hub.audit = AuditLog(conn)
    settings.set("member_work_folder", {"0": str(first)})
    assert (await call(hub, "write_file", "user", path=f"{second_guest}/a.txt", content="x")).kind == "forbidden"
    monkeypatch.setattr(files_guest, "refusing", lambda request: True)
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/b.txt", content="x")).kind == "forbidden"
    rows = conn.execute("SELECT outcome FROM tool_audit WHERE server='computer' AND tool='write_file'").fetchall()
    assert [row[0] for row in rows] == ["blocked", "blocked"]


async def test_the_helper_is_told_the_refused_projects_inside_the_workspace_and_the_team_folder_as_guest_paths(computer):
    hub, runtime, settings, project, guest = computer
    target = hub.vm.mounted_target(hub.vm.target(0))
    in_team, in_workspace = target.shared / "inner", hub.vm.member_workspace(target) / "deep" / "inner"
    for folder in (in_team, in_workspace):
        folder.mkdir(parents=True)
    settings.set("project_folders", [str(project), str(in_team), str(in_workspace)])
    settings.set("member_work_folder", {"0": str(project)})
    refused, inside = hub.guest_unchosen(target, 0)
    assert f"{SHARED}/inner" in refused and f"{GUEST}/deep/inner" in refused
    settings.set("action_mode", "bypass")
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/b.txt", content="y")).ok
    assert not guest_writes(runtime)[-1].get("refused")
    settings.set("action_mode", "direct")
    assert (await call(hub, "write_file", "user", path=f"{GUEST}/c.txt", content="y")).ok
    assert {f"{SHARED}/inner", f"{GUEST}/deep/inner"} <= set(guest_writes(runtime)[-1]["refused"])
    settings.set("member_work_folder", {})
    refused, inside = hub.guest_unchosen(target, 0)
    assert f"{SHARED}/inner" not in refused and f"{GUEST}/deep/inner" not in refused and guest in refused


@pytest.mark.parametrize("mode", ["direct", "bypass"])
async def test_a_choice_changed_while_the_place_is_prepared_on_the_pc_decides_the_write(two_projects, monkeypatch, mode):
    import asyncio
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", mode)
    thread, changed = asyncio.to_thread, []

    async def to_thread(function, *arguments, **keywords):
        result = await thread(function, *arguments, **keywords)
        if getattr(function, "__name__", "") in ("project_ready", "project_write") and not changed:
            changed.append(True)
            settings.set("member_work_folder", {"0": str(second)})
        return result

    monkeypatch.setattr(asyncio, "to_thread", to_thread)
    refused = await call(hub, "write_file", "user", path=f"{first_guest}/a.txt", content="x")
    if mode == "bypass":
        assert changed and refused.ok and (first / "a.txt").read_text() == "x"
        return
    assert changed and refused.kind == "forbidden" and work_area.UNCHOSEN_WORDS in refused.text
    assert not (first / "a.txt").exists()


@pytest.mark.parametrize("mode", ["direct", "bypass"])
async def test_a_refused_write_makes_no_checkpoint(two_projects, monkeypatch, mode):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", mode)
    started, checkpoints = hub._started, []

    async def starting(*arguments, **keywords):
        settings.set("member_work_folder", {"0": str(second)})
        return await started(*arguments, **keywords)

    async def checkpoint(*arguments, **keywords):
        checkpoints.append(arguments)

    monkeypatch.setattr(hub, "_started", starting)
    monkeypatch.setattr(hub, "_checkpoint", checkpoint)
    refused = await call(hub, "write_file", "user", path=f"{first_guest}/a.txt", content="x")
    if mode == "bypass":
        assert refused.ok and checkpoints and (first / "a.txt").read_text() == "x"
        return
    assert refused.kind == "forbidden" and checkpoints == [] and not (first / "a.txt").exists()


async def test_a_chosen_project_inside_an_unchosen_one_is_written_through_the_team_mount_and_its_siblings_are_not(computer):
    from agent.test_owner_files import _link_folder
    hub, runtime, settings, project, guest = computer
    target = hub.vm.mounted_target(hub.vm.target(0))
    parent = target.shared / "parent"
    for folder in (parent / "chosen", parent / "sibling"):
        folder.mkdir(parents=True)
    settings.set("project_folders", [str(project), str(parent), str(parent / "chosen")])
    settings.set("member_work_folder", {"0": str(parent / "chosen")})
    made = await call(hub, "write_file", "auto", path=f"{SHARED}/parent/chosen/note.txt", content="x")
    assert made.ok and (runtime.folders[SHARED] / "parent" / "chosen" / "note.txt").read_text() == "x"
    for approver in ("auto", "user"):
        assert (await call(hub, "write_file", approver, path=f"{SHARED}/parent/sibling/x.txt", content="x")).kind == "forbidden"
    sibling = runtime.folders[SHARED] / "parent" / "sibling"
    sibling.mkdir(parents=True, exist_ok=True)
    _link_folder(runtime.folders[SHARED] / "parent" / "chosen" / "door", sibling)
    through = await call(hub, "write_file", "user", path=f"{SHARED}/parent/chosen/door/x.txt", content="x")
    assert not through.ok and not (sibling / "x.txt").exists()


async def test_a_mount_that_lies_inside_an_unchosen_project_is_refused_to_the_helper_unless_the_work_folder_is_there(computer):
    hub, runtime, settings, project, guest = computer
    target = hub.vm.mounted_target(hub.vm.target(0))
    above = target.shared.parent
    assert not os.path.commonpath([str(above), str(project)]) == str(above)
    settings.set("project_folders", [str(project), str(above)])
    settings.set("member_work_folder", {"0": str(project)})
    refused, inside = hub.guest_unchosen(target, 0)
    assert SHARED in refused and SHARED not in inside
    for approver in ("auto", "user"):
        assert (await call(hub, "write_file", approver, path=f"{SHARED}/x.txt", content="x")).kind == "forbidden"
    settings.set("member_work_folder", {})
    refused, inside = hub.guest_unchosen(target, 0)
    assert SHARED in refused and SHARED in inside
    assert (await call(hub, "write_file", "auto", path=f"{SHARED}/x.txt", content="x")).ok


def test_the_helper_refuses_a_link_into_an_unchosen_project_but_never_a_place_inside_the_work_folder(tmp_path):
    from agent.test_owner_files import _link_folder
    team = tmp_path / "team"
    chosen, sibling = team / "parent" / "chosen", team / "parent" / "sibling"
    for folder in (chosen, sibling):
        folder.mkdir(parents=True)
    _link_folder(chosen / "door", sibling)
    request = {"action": "write", "expected": "absent", "data": base64.b64encode(b"x").decode(), "roots": [str(team)],
               "refused": [str(team / "parent")], "inside": [str(chosen)]}
    assert not files_guest.refusing({**request, "path": str(chosen / "note.txt")})
    assert files_guest.refusing({**request, "path": str(sibling / "x.txt")})
    assert files_guest.refusing({**request, "path": str(chosen / "door" / "x.txt")})
    assert files_guest.refusing({**request, "path": str(team / "parent" / "x.txt")})
    assert not files_guest.refusing({**request, "path": str(team / "elsewhere.txt")})
    assert not files_guest.refusing({k: v for k, v in request.items() if k != "refused"} | {"path": str(sibling / "x.txt")})


@pytest.mark.parametrize("mode", ["direct", "ask", "plan", "bypass"])
async def test_the_computer_refuses_credential_writes_and_catastrophic_shell_deletes(computer, mode):
    hub, runtime, settings, project, guest = computer
    settings.set("action_mode", mode)
    for name, arguments, phrase in (("write_file", {"path": "~/.ssh/config", "content": "x"}, "sign-in"),
                                     ("vm_exec", {"command": "echo x > ~/.aws/credentials"}, "sign-in"),
                                     ("vm_exec", {"command": "rm -rf /"}, "delete")):
        words = hub.refused_for_call(key_of(hub, name), arguments)
        assert words and phrase in words
        result = await call(hub, name, "user", **arguments)
        assert result.kind == "forbidden" and result.text == words
    assert not guest_writes(runtime)


async def test_allow_all_keeps_raphael_data_protected_on_an_unchosen_mount(two_projects, monkeypatch):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", "bypass")
    monkeypatch.setenv("RAPHAEL_DATA_DIR", str(second))
    path = f"{second_guest}/settings.json"
    for name, arguments in (("write_file", {"path": path, "content": "x"}), ("vm_exec", {"command": f"echo x > {path}"})):
        words = hub.refused_for_call(key_of(hub, name), arguments)
        assert words and "Raphael" in words
        result = await call(hub, name, "user", **arguments)
        assert not result.ok and result.text == words
    assert not (second / "settings.json").exists()


def test_only_edits_to_mounted_folders_count_as_pc_file_edits(two_projects, conn):
    hub, runtime, settings, (first, second), (first_guest, second_guest) = two_projects
    settings.set("member_work_folder", {"0": str(first)})
    settings.set("action_mode", "bypass")
    gate = ToolGate(hub, conn=conn)
    key = key_of(hub, "write_file")
    for path in ("note.txt", f"{first_guest}/note.txt", f"{second_guest}/note.txt"):
        assert gate.edit_path(key, {"path": path, "content": "data"}) is not None
    assert gate.edit_path(key, {"path": "/tmp/note.txt", "content": "data"}) is None
    assert gate.edit_path(key_of(hub, "vm_exec"), {"command": "echo data > /tmp/note.txt"}) is None
