import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from raphael_core.brain.settings import SettingsStore
from raphael_core.computer import dataset_runtime, datasets
from raphael_core.computer.host_computer import HostComputerTools
from raphael_core.computer.vm import GUEST, LocalVm
from raphael_core.computer.vm_tools import BROWSER_OPEN, VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore
from .test_file_tools import GuestRuntime
from .test_seat_tools import seat_tools, call
from .test_seat_wiring import shared_vm
from .test_vm import Bridge, EmptyHub, container


def test_member_folders_isolate_databases_locks_imports_and_charts_but_keep_venv_common(tmp_path):
    root = tmp_path
    first = dataset_runtime.data_folder({'member_key': 'a' * 16}, root)
    second = dataset_runtime.data_folder({'member_key': 'b' * 16}, root)
    assert first == root / '.raphael-data/members' / ('a' * 16)
    assert second != first
    (first / 'sales.duckdb').write_bytes(b'first')
    (second / 'sales.duckdb').write_bytes(b'second')
    picture = dataset_runtime.chart(first, ['label', 'value'], [('one', 1)])
    assert str(first) in picture and not list(second.glob('chart-*'))
    assert dataset_runtime.data_folder({}, root) == root / '.raphael-data'
    command = datasets.command_for({'action': 'list', 'dataset': 'sales', 'member_key': 'a' * 16})
    assert "env=folder/" in command and 'install.lock' in command


@pytest.mark.parametrize('key', ['', 'A' * 16, 'a' * 15, '../other', None, 123])
def test_runtime_refuses_invalid_core_keys(tmp_path, key):
    with pytest.raises(ValueError, match='member key'):
        dataset_runtime.data_folder({'member_key': key}, tmp_path)


@pytest.mark.parametrize('part', ['members', 'member'])
def test_runtime_refuses_symbolic_member_folders_even_if_they_point_inside(tmp_path, monkeypatch, part):
    expected = tmp_path / '.raphael-data/members'
    if part == 'member':
        expected /= 'a' * 16
    original = Path.is_symlink
    monkeypatch.setattr(Path, 'is_symlink', lambda path: path == expected or original(path))
    with pytest.raises(ValueError, match='path refused'):
        dataset_runtime.data_folder({'member_key': 'a' * 16}, tmp_path)


async def test_member_cannot_supply_the_core_key_and_attachment_uses_the_core_folder(tmp_path, monkeypatch):
    from raphael_core.services.attachments import Attachment
    store = AttachmentStore(tmp_path)
    file = store.save(Attachment('a.csv', 'text/csv', b'n\n1\n'))
    sent, encoded = [], []
    monkeypatch.setattr(datasets, 'command_for', lambda args: encoded.append(args) or 'runtime')
    async def execute(name, args):
        sent.append((name, args))
        return SimpleNamespace(ok=True, text=json.dumps({'exit_code': 0, 'output': '{}'}))
    args = {'action': 'import', 'dataset': 'sales', 'sources': ['attachment:' + file.stored_id]}
    refused = await datasets.run_dataset({**args, 'member_key': 'b' * 16}, execute, store, member_key='a' * 16)
    assert refused.kind == 'bad_arguments' and not sent
    assert (await datasets.run_dataset(args, execute, store, member_key='a' * 16)).ok
    assert encoded[0]['member_key'] == 'a' * 16
    assert encoded[0]['sources'][0].startswith('.raphael-data/members/' + 'a' * 16 + '/imports/')
    assert 'is_symlink' in sent[0][1]['command']
    encoded.clear()
    assert (await datasets.run_dataset({'action': 'list', 'dataset': 'sales'}, execute)).ok
    assert 'member_key' not in encoded[0]


async def test_shared_tool_adds_stable_key_after_schema_validation(seat_tools, monkeypatch):
    hub, vm, _ = seat_tools
    execute = AsyncMock(return_value=SimpleNamespace(ok=True, blocks=[], text='{}'))
    monkeypatch.setattr(datasets, 'run_dataset', execute)
    for member in (1, 2):
        await call(hub, member, 'dataset', {'action': 'list', 'dataset': 'sales'})
        assert execute.call_args.kwargs['member_key'] == vm.key_for('', member)
        tool = next(t for t in hub.offered_for(member) if t.name == 'dataset')
        assert hub.schemas[tool.key] == datasets.SCHEMA


def test_runtime_queries_lists_locks_and_charts_follow_member_folder_with_injected_database(tmp_path, monkeypatch):
    import sqlite3
    import sys
    locks = []
    class Database:
        def __init__(self, path):
            self.connection = sqlite3.connect(path)
        def execute(self, sql):
            if sql.startswith('SET '):
                return None
            if sql == 'SHOW TABLES':
                sql = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            return self.connection.execute(sql)
        def extract_statements(self, sql):
            return [SimpleNamespace(type='StatementType.SELECT')]
        def close(self):
            self.connection.close()
    monkeypatch.setitem(sys.modules, 'duckdb', SimpleNamespace(connect=lambda path, **kwargs: Database(path)))
    monkeypatch.setitem(sys.modules, 'fcntl', SimpleNamespace(LOCK_EX=1, flock=lambda fd, mode: locks.append(fd.name)))
    for key, value in [('a' * 16, 11), ('b' * 16, 22)]:
        folder = dataset_runtime.data_folder({'member_key': key}, tmp_path)
        with sqlite3.connect(folder / 'sales.duckdb') as conn:
            conn.execute('CREATE TABLE only_' + key + '(n INTEGER)')
            conn.execute('INSERT INTO only_' + key + ' VALUES (?)', (value,))
        args = {'member_key': key, 'dataset': 'sales', 'action': 'query', 'sql': 'SELECT n FROM only_' + key}
        assert dataset_runtime.execute(args, tmp_path)['rows'] == [(value,)]
        assert dataset_runtime.execute({**args, 'action': 'list'}, tmp_path)['rows'] == [('only_' + key,)]
        result = dataset_runtime.execute({**args, 'action': 'chart', 'sql': "SELECT 'one',n FROM only_" + key}, tmp_path)
        assert Path(result['chart_path']).parent == folder
        assert locks[-1] == str(folder / 'sales.lock')


@pytest.mark.parametrize("mode", ["shared", "per-bot"])
async def test_a_dataset_chart_reaches_the_conversation_with_its_original_path(shared_vm, tmp_path, conn, monkeypatch, mode):
    vm, runtime = shared_vm
    vm.settings.set("computer_vm_mode", mode)
    target = await vm.seat(1)
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    await hub.prepare(1)
    root = tmp_path / "guest"
    root.mkdir()
    folder = dataset_runtime.data_folder({"member_key": target.key} if mode == "shared" else {}, root)
    drawn = Path(dataset_runtime.chart(folder, ["month", "sales"], [("一 月", 10)]))
    inside = GUEST + "/" + drawn.relative_to(root.resolve()).as_posix()
    monkeypatch.setattr(vm, "execute", AsyncMock(return_value={"exit_code": 0, "output": json.dumps({"chart_path": inside})}))

    async def read(target, path, *, limit):
        return (root / Path(path).relative_to(GUEST)).read_bytes()

    monkeypatch.setattr(vm, "read_file", read)
    try:
        result = await call(hub, 1, "dataset", {"action": "chart", "dataset": "sales", "sql": "SELECT month, sales FROM data"})
        assert result.ok, result.text
        attachment = json.loads(result.text)["attachment"]
        assert attachment["name"] == drawn.name
        assert hub.attachments.path(attachment["id"]).read_bytes() == drawn.read_bytes()
        assert await hub.attachments.original_place({"id": attachment["id"]}) == {"member": 1, "path": inside}
    finally:
        await hub.aclose()


async def test_only_the_members_own_chart_skips_workspace_translation(seat_tools):
    hub, vm, _ = seat_tools
    target = vm.target(1)
    folder = f".raphael-data/members/{target.key}"
    other = f".raphael-data/members/{vm.target(2).key}"
    for relative in ("資料 表.csv", f"{folder}/sales.duckdb", f"{other}/chart-sales.svg", f"{folder}/imports/chart-sales.svg"):
        assert hub.member_file_path(target, f"{GUEST}/{relative}", 1) == f"{vm.guest_workspace(target)}/{relative}"


class ImportDatabase:
    def __init__(self):
        self.opened = []

    def execute(self, sql, given=()):
        if "read_csv" in sql or "read_parquet" in sql:
            self.opened.append(Path(given[0]).read_text(encoding="utf-8"))
        return SimpleNamespace(fetchone=lambda: (len(self.opened),), fetchall=lambda: [], description=[])


@pytest.mark.parametrize("mode,stale,host", [
    ("shared", True, False), ("shared", False, False), ("shared", True, True), ("per-bot", False, False),
])
async def test_a_dataset_reads_the_file_the_member_wrote(shared_vm, tmp_path, conn, monkeypatch, mode, stale, host):
    vm, _ = shared_vm
    vm.settings.set("computer_vm_mode", mode)
    runtime = GuestRuntime(tmp_path / "guest")
    vm.run = runtime
    target = await vm.seat(1)
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    await hub.prepare(1)
    root = target.workspace
    runtime.folders[GUEST] = root
    root.mkdir(parents=True, exist_ok=True)
    name = "銷售 資料/月 報.csv"
    if stale:
        (root / name).parent.mkdir()
        (root / name).write_text("total\n10\n", encoding="utf-8")
    encoded = []
    monkeypatch.setattr(datasets, "command_for", lambda args: encoded.append(args) or "runtime")
    monkeypatch.setattr(vm, "execute", AsyncMock(return_value={"exit_code": 0, "output": "{}"}))
    try:
        writer = next(t for t in hub.offered_for(1) if t.name == "write_file" and (t.key in hub.host_computer.routes) == host)
        with vm_scope(("turn", 1, 1), turn_id=1):
            written = await hub.call(writer.key, {"path": name, "content": "total\n100\n"}, approver="auto")
        assert written.ok, written.text
        sources = [name, f"{GUEST}/{name}", f"{vm.guest_workspace(target)}/{name}"]
        result = await call(hub, 1, "dataset", {"action": "import", "dataset": "sales", "sources": sources})
        assert result.ok, result.text
        database = ImportDatabase()
        dataset_runtime.import_files(database, encoded[0], root, dataset_runtime.data_folder(encoded[0], root))
        assert database.opened == ["total\n100\n"] * 3
    finally:
        await hub.aclose()


@pytest.mark.parametrize("mode", ["shared", "per-bot"])
async def test_project_imports_keep_workspace_and_attachment_sources(tmp_path, conn, monkeypatch, mode):
    import shlex
    from raphael_core.services.attachments import Attachment

    settings = SettingsStore(conn)
    settings.set("computer_vm_mode", mode)
    runtime = GuestRuntime(tmp_path / "guest")
    root = runtime.folders[GUEST].resolve()
    project = root.parent / "projects" / "季度 計畫"
    project.mkdir(parents=True)
    settings.set("project_folders", [str(project)])
    settings.set("member_work_folder", {"1": str(project)})
    vm = LocalVm(tmp_path / "data", settings=settings, conn=conn, runner=runtime)
    target = await vm.seat(1)
    [(guest, _)] = target.projects
    runtime.folders[guest] = project
    runtime.raw = container(vm, target, runtime)
    hub = VmTools(EmptyHub(), vm, attachments=AttachmentStore(tmp_path), bridge=Bridge)
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    await hub.prepare(1)
    name = "月 報.csv"
    workspace = Path(runtime.host(vm.guest_workspace(target)))
    workspace.mkdir(parents=True, exist_ok=True)
    (workspace / name).write_text("n\n10\n", encoding="utf-8")
    (project / name).write_text("n\n20\n", encoding="utf-8")
    saved = hub.attachments.save(Attachment(name, "text/csv", b"n\n30\n"))
    encoded = []
    monkeypatch.setattr(datasets, "command_for", lambda args: encoded.append(args) or "runtime")

    async def execute(target, command, timeout, **kwargs):
        if command != "runtime":
            script = shlex.split(command)[2].replace(repr(GUEST), repr(str(root)))
            exec(script, {})
        return {"exit_code": 0, "output": "{}"}

    monkeypatch.setattr(vm, "execute", execute)
    try:
        sources = [name, f"{guest}/{name}", f"{GUEST}/{name}", "attachment:" + saved.stored_id]
        result = await call(hub, 1, "dataset", {"action": "import", "dataset": "sales", "sources": sources})
        assert result.ok, result.text
        args, = encoded
        args["sources"] = [runtime.host(s) if s.startswith("/") else s for s in args["sources"]]
        database = ImportDatabase()
        folder = dataset_runtime.data_folder(args, root)
        with monkeypatch.context() as guest_process:
            guest_process.chdir(project)
            dataset_runtime.import_files(database, args, root, folder)
            assert database.opened == ["n\n20\n", "n\n20\n", "n\n10\n", "n\n30\n"]
            guest_process.chdir(workspace)
            with pytest.raises(ValueError):
                dataset_runtime.import_files(ImportDatabase(), args, root, folder)
    finally:
        await hub.aclose()


async def test_a_member_cannot_choose_the_shared_root_for_an_import():
    execute = AsyncMock()
    request = {"action": "import", "dataset": "sales", "sources": ["sales.csv"], "shared_root": True}
    result = await datasets.run_dataset(request, execute, member_key="a" * 16)
    assert not result.ok and result.kind == "bad_arguments"
    execute.assert_not_awaited()


@pytest.mark.parametrize("source", [
    "../sales.csv", "/etc/sales.csv", "C:\\sales.csv", "https://example.com/sales.csv",
    f"{GUEST}/members/{'b' * 16}/sales.csv", "/home/cua/projects/Other/sales.csv",
])
async def test_a_dataset_refuses_sources_outside_the_work_folders_before_execution(source):
    execute = AsyncMock()
    request = {"action": "import", "dataset": "sales", "sources": [source]}
    result = await datasets.run_dataset(request, execute, member_key="a" * 16, work_folder="/home/cua/projects/Chosen")
    assert not result.ok and result.kind == "bad_arguments"
    execute.assert_not_awaited()


def test_a_missing_member_source_never_uses_the_root_copy_or_a_link_to_it(tmp_path):
    args = {"action": "import", "dataset": "sales", "member_key": "a" * 16, "sources": ["sales.csv"]}
    root = tmp_path.resolve()
    folder = dataset_runtime.data_folder(args, root)
    stale = root / "sales.csv"
    stale.write_text("n\n10\n", encoding="utf-8")
    link = root / "members" / ("a" * 16) / "sales.csv"
    link.parent.mkdir(parents=True)
    with pytest.raises(ValueError, match="Source unavailable"):
        dataset_runtime.import_files(ImportDatabase(), args, root, folder)
    try:
        link.symlink_to(stale)
    except OSError:
        pytest.skip("This host cannot make links")
    with pytest.raises(ValueError, match="Source unavailable"):
        dataset_runtime.import_files(ImportDatabase(), args, root, folder)


async def test_without_docker_a_dataset_does_not_run_on_the_owners_computer(seat_tools, conn, monkeypatch):
    hub, vm, _ = seat_tools
    hub.host_computer = HostComputerTools(vm, conn, BROWSER_OPEN)
    vm.desktop = SimpleNamespace(installed=lambda: False)
    monkeypatch.setattr(vm, "execute", AsyncMock())
    assert "dataset" not in {t.name for t in hub.host_computer.offered(1)}
    result = await call(hub, 1, "dataset", {"action": "import", "dataset": "sales", "sources": ["sales.csv"]})
    assert not result.ok and result.kind == "docker_missing"
    vm.execute.assert_not_awaited()
