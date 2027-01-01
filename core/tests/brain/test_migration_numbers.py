import ast
from pathlib import Path

from raphael_core.brain import db, later_migrations

NEVER_SHIPPED = frozenset({65, 66, 105, 106})


def _defined_numbers() -> list[int]:
    nodes = [node for module in (db, later_migrations) for node in ast.walk(ast.parse(Path(module.__file__).read_text(encoding="utf-8")))]
    numbers: list[int] = []
    for node in nodes:
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "_MIGRATIONS":
            assert isinstance(node.value, ast.Dict)
            numbers.extend(key.value for key in node.value.keys if isinstance(key, ast.Constant))
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "LATER_MIGRATIONS":
                    assert isinstance(node.value, ast.Dict)
                    numbers.extend(key.value for key in node.value.keys if isinstance(key, ast.Constant))
                if (
                    isinstance(target, ast.Subscript)
                    and isinstance(target.value, ast.Name)
                    and target.value.id == "_MIGRATIONS"
                    and isinstance(target.slice, ast.Constant)
                ):
                    numbers.append(target.slice.value)
    return numbers


def test_each_migration_number_is_defined_once_so_none_is_silently_replaced():
    numbers = _defined_numbers()
    assert numbers
    assert sorted({n for n in numbers if numbers.count(n) > 1}) == []


def test_migration_numbers_run_without_a_gap_so_an_upgraded_install_runs_every_one():
    numbers = set(_defined_numbers())
    assert numbers == set(db._MIGRATIONS)
    assert not numbers & NEVER_SHIPPED
    assert numbers | NEVER_SHIPPED == set(range(1, max(numbers) + 1))
