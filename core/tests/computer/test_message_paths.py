import os
from types import SimpleNamespace

import pytest

from raphael_core.computer.viewer import DesktopViewer
from raphael_core.protocol import RpcError


@pytest.fixture
def paths(tmp_path):
    root = tmp_path.resolve()
    workspace, output, granted, other, team = (
        root / name for name in ("workspace", "output", "allowed", "allowed-other", "team"))
    for folder in (workspace, output, granted, other, team):
        folder.mkdir()
        (folder / "report.md").write_text("report", encoding="utf-8")
    settings = {"project_folders": [str(output), str(granted)]}
    target = SimpleNamespace(workspace=workspace, shared=team, remote="", projects=(("/home/cua/projects/allowed", granted),))
    vm = SimpleNamespace(target=lambda member: target, settings=settings, local_folders=lambda member: (workspace, team))
    viewer = DesktopViewer(vm, member_exists=lambda member: member in (1, 2))
    return viewer, target, settings, output, granted, other


async def test_only_existing_grants_become_links_and_open(paths):
    viewer, target, settings, output, granted, other = paths
    allowed = [str(granted / "report.md"), str(output / "report.md"), str(target.workspace / "report.md"),
               str(target.shared / "report.md"), "/home/cua/workspace/report.md", "/home/cua/team/report.md", "/home/cua/projects/allowed/report.md"]
    if os.name == "nt":
        allowed += [granted.as_posix() + "/report.md", "/" + output.as_posix() + "/report.md"]
    refused = [str(other / "report.md"), str(other), "/outside/report.md", "report.md", "https://example.com/report.md"]
    assert await viewer.message_paths({"member_id": 1, "paths": [*allowed, *refused]}) == {"allowed": allowed}
    for path in allowed:
        assert (await viewer.team_file({"member_id": 1, "path": path}))["reads"] is True
    for path in refused:
        with pytest.raises(RpcError, match="file unavailable"):
            await viewer.team_file({"member_id": 1, "path": path})
    settings["project_folders"] = [str(output)]
    target.projects = ()
    with pytest.raises(RpcError, match="file unavailable"):
        await viewer.team_file({"member_id": 1, "path": str(granted / "report.md")})


async def test_escape_is_refused_and_missing_path_reports_unavailable(paths):
    viewer, target, _, output, granted, other = paths
    paths_to_check = [str(granted / ".." / other.name / "report.md"), "/home/cua/workspace/../outside.md"]
    missing = str(output / "gone.md")
    assert await viewer.message_paths({"member_id": 1, "paths": [*paths_to_check, missing]}) == {"allowed": [missing]}
    for path in [*paths_to_check, missing]:
        with pytest.raises(RpcError, match="file unavailable"):
            await viewer.team_file({"member_id": 1, "path": path})
    target.remote = "mac-mini"
    assert await viewer.message_paths({"member_id": 1, "paths": ["/home/cua/workspace/report.md", missing]}) == {"allowed": [missing]}


async def test_symlink_escape_is_refused_and_checked_again_at_press(paths):
    viewer, _, _, _, granted, other = paths
    link = granted / "report-link.md"
    try:
        link.symlink_to(granted / "report.md")
    except (NotImplementedError, OSError):
        pytest.skip("Creating a symbolic link requires filesystem support")
    path = str(link)
    assert await viewer.message_paths({"member_id": 1, "paths": [path]}) == {"allowed": [path]}
    assert (await viewer.team_file({"member_id": 1, "path": path}))["path"] == str(granted / "report.md")
    assert (await viewer.file_view({"member_id": 1, "path": path}))["kind"] == "markdown"
    link.unlink()
    link.symlink_to(other / "report.md")
    for method in (viewer.file_view, viewer.file_path):
        with pytest.raises(RpcError):
            await method({"member_id": 1, "path": path})
    assert await viewer.message_paths({"member_id": 1, "paths": [path]}) == {"allowed": []}
    with pytest.raises(RpcError, match="file unavailable"):
        await viewer.team_file({"member_id": 1, "path": path})


async def test_a_redirected_grant_is_refused(paths):
    viewer, _, settings, _, _, other = paths
    redirected = other.with_name("redirected")
    try:
        redirected.symlink_to(other, target_is_directory=True)
    except (NotImplementedError, OSError):
        pytest.skip("Creating a symbolic link requires filesystem support")
    settings["project_folders"] = [str(redirected)]
    path = str(redirected / "report.md")
    assert await viewer.message_paths({"member_id": 1, "paths": [path]}) == {"allowed": []}
    with pytest.raises(RpcError, match="file unavailable"):
        await viewer.team_file({"member_id": 1, "path": path})


async def test_folders_scripts_and_executables_are_only_revealed(paths):
    viewer, _, _, _, granted, _ = paths
    folder = granted / "folder.md"
    folder.mkdir()
    program = granted / "program.exe"
    script = granted / "script.sh"
    for path in (program, script):
        path.touch()
    for path in (folder, program, script):
        assert await viewer.team_file({"member_id": 1, "path": str(path)}) == {"path": str(path), "reads": False}


async def test_a_message_path_reads_the_attachment_view_and_never_returns_a_local_path(paths):
    viewer, target, _, _, granted, _ = paths
    source = granted / "code.py"
    source.write_text("print('hello')\n", encoding="utf-8")
    view = await viewer.file_view({"member_id": 1, "path": "/home/cua/projects/allowed/code.py"})
    assert view["kind"] == "code" and view["name"] == "code.py"
    assert view["text"] == "print('hello')\n" and view["reveal"] and not view["external"]
    assert "path" not in view
    for path in ("/home/cua/team/report.md", "member-file:1:workspace:report.md"):
        item = await viewer.file_view({"path": path})
        assert item == {"kind": "markdown", "size": 6, "name": "report.md", "external": True}
        expected = target.workspace if path.startswith("member-file") else target.shared
        grant = await viewer.file_path({"path": path})
        assert grant["path"] == str(expected / "report.md")
        info = (expected / "report.md").stat()
        assert (grant["size"], grant["modified"]) == (info.st_size, info.st_mtime_ns)
        if os.name == "posix":
            assert (grant["device"], grant["inode"]) == (info.st_dev, info.st_ino)


async def test_a_document_read_rechecks_the_grant_and_refuses_folders_missing_files_and_escapes(paths):
    viewer, target, settings, _, granted, other = paths
    target.projects = ()
    request = {"member_id": 1, "path": str(granted / "report.md")}
    assert (await viewer.file_view(request))["kind"] == "markdown"
    settings["project_folders"] = []
    with pytest.raises(RpcError):
        await viewer.file_path(request)
    for name in (other / "report.md", target.workspace / "missing.md"):
        for method in (viewer.file_view, viewer.file_path):
            with pytest.raises(RpcError):
                await method({"member_id": 1, "path": str(name)})
    directory = {"member_id": 1, "path": str(target.workspace)}
    assert await viewer.file_view(directory) == {"kind": "external"}
    with pytest.raises(RpcError):
        await viewer.file_path(directory)
    for name in ("code.py", "program.exe", "data.zip", "photo.png.gz"):
        path = target.workspace / name
        path.write_bytes(b"sample")
        with pytest.raises(RpcError):
            await viewer.file_path({"member_id": 1, "path": str(path)})
        if name != "code.py":
            assert await viewer.file_view({"member_id": 1, "path": str(path)}) == {"kind": "external"}


async def test_a_picture_and_a_sandboxed_document_use_the_same_approved_task_handle(paths):
    viewer, target, *_ = paths
    files = {9: target.workspace / "photo.png", 10: target.workspace / "notes.html"}
    for file in files.values():
        file.write_bytes(b"content")
    viewer.task_artifact = lambda task, evidence: files.get(evidence) if task == 5 else None
    for key, kind in ((9, "image"), (10, "html")):
        request = {"path": f"task-artifact:5:{key}"}
        item = await viewer.file_view(request)
        assert item["kind"] == kind and item["size"] == 7 and "path" not in item and "text" not in item
        if key == 9:
            assert item["mime"] == "image/png"
        assert (await viewer.file_path(request))["path"] == str(files[key])
        files.pop(key)
        with pytest.raises(RpcError):
            await viewer.file_path(request)
