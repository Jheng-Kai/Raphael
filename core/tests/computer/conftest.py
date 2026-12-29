import os

import pytest


@pytest.fixture(autouse=True)
def the_working_folder_gains_nothing():
    def entries():
        with os.scandir(os.getcwd()) as scan:
            return {entry.name for entry in scan}

    before = entries()
    yield
    gained = sorted(entries() - before)
    assert not gained, f"The test left {gained} in the working folder {os.getcwd()}: its paths belong under tmp_path"
