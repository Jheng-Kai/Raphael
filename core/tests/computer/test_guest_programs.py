import ast
import re
from pathlib import Path

from raphael_core.computer import vm

CORE = Path(__file__).resolve().parents[2]
COMPUTER = CORE / "src" / "raphael_core" / "computer"


def computer_collect():
    spec = ast.parse((CORE / "packaging" / "raphael-core.spec").read_text(encoding="utf-8"))
    collect = next(node for node in ast.walk(spec) if isinstance(node, ast.Call)
                   and isinstance(node.func, ast.Name) and node.func.id == "collect_data_files"
                   and node.args and ast.literal_eval(node.args[0]) == "raphael_core.computer")
    return {keyword.arg: ast.literal_eval(keyword.value) for keyword in collect.keywords}


def test_every_program_the_core_runs_inside_a_computer_ships_in_the_build_and_is_checked_there(capsys):
    sources = {path.name: path.read_text(encoding="utf-8") for path in COMPUTER.glob("*.py")}
    sent = {name for text in sources.values() for name in re.findall(r"inspect\.getsource\((\w+)\)", text)}
    assert sent == set(vm.GUEST_PROGRAMS)
    assert not [name for name, text in sources.items() if re.search(r"__file__\)\.read_(?:text|bytes)", text)]
    options = computer_collect()
    assert options.get("include_py_files") is True
    assert {f"{name}.py" for name in vm.GUEST_PROGRAMS} <= set(options["includes"])
    assert vm.guest_programs_check() == 0 and "guest programs ok" in capsys.readouterr().out
