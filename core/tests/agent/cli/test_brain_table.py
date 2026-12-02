import re
from pathlib import Path

from raphael_core.agent.cli.brains import BRAINS
from raphael_core.brain.clis import CLI_IDS


def test_every_cli_row_has_its_own_module_and_the_app_lists_the_same_clis():
    assert list(BRAINS) == list(CLI_IDS)
    assert all(BRAINS[name].id == name and BRAINS[name].executable for name in CLI_IDS)
    listed = (Path(__file__).resolve().parents[4] / "app/src/main/cli-list.ts").read_text(encoding="utf-8")
    assert re.findall(r'\bid: "([a-z]+)"', listed) == list(CLI_IDS)
