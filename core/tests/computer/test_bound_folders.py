import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from raphael_core.computer import vm
from raphael_core.computer.vm import bound_folder


@pytest.mark.parametrize(("system", "mode"), [("nt", None), ("posix", 0o700)])
def test_a_bound_folder_is_never_made_closed_on_windows(monkeypatch, tmp_path, system, mode):
    made = []
    real = Path.mkdir
    monkeypatch.setattr(vm, "os", SimpleNamespace(name=system))
    monkeypatch.setattr(Path, "mkdir", lambda self, *args, **kwargs: (made.append(kwargs.get("mode")), real(self, parents=True, exist_ok=True)))
    bound_folder(tmp_path / "team")
    assert made == [mode] and (tmp_path / "team").is_dir()


def test_what_is_already_in_a_folder_stays(tmp_path):
    folder = tmp_path / "team"
    folder.mkdir()
    (folder / "plan.md").write_text("# Plan", encoding="utf8")
    bound_folder(folder)
    assert (folder / "plan.md").read_text(encoding="utf8") == "# Plan"
