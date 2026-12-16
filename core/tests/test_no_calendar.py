from types import SimpleNamespace

import pytest

from raphael_core.agent.harness_tools import DEFINITIONS
from raphael_core.app import App


@pytest.fixture
async def app(tmp_path):
    made = App(data_dir=tmp_path, fake_llm=True, load_kit=lambda: SimpleNamespace())
    yield made
    await made.aclose()


async def test_the_app_keeps_no_calendar_of_its_own(app):
    assert [name for name in app.methods() if name.startswith(("calendar.", "home."))] == []
    assert {"calendar_list", "calendar_add", "calendar_update", "calendar_delete"}.isdisjoint(DEFINITIONS)
