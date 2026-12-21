import os
import sys
from pathlib import Path

import pytest

SNAPSHOTS = Path(__file__).parent / "fixtures" / "prompt-snapshots"
WRITE = "RAPHAEL_WRITE_PROMPT_SNAPSHOTS"
COMMAND = "uv run python tests/prompt_snapshots.py"


def writing() -> bool:
    return os.environ.get(WRITE) == "1"


def main() -> int:
    os.environ[WRITE] = "1"
    return pytest.main(["-q", "-p", "no:cacheprovider", str(Path(__file__).with_name("test_prompt_snapshots.py"))])


if __name__ == "__main__":
    sys.exit(main())
