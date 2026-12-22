import pytest

from raphael_core.computer import checkpoints
from raphael_core.computer.checkpoints import SNIFF_BYTES, CheckpointStore, text_content


@pytest.fixture
def change(tmp_path, monkeypatch):
    monkeypatch.setattr(checkpoints, "END_SLACK", 0)
    work = tmp_path / "workspace"
    work.mkdir()

    def made(before, after):
        file = work / "report.md"
        file.write_bytes(before)
        store = CheckpointStore(tmp_path / "archive", [work])
        ticket = store.begin(member=2, turn=7, run="turn-7")
        file.write_bytes(after)
        [listed] = store.list(member=2)[0]["files"]
        shown = store.show(ticket, path=str(file), member=2)
        return (listed["added"], listed["removed"]), shown["is_text"], shown["diff"]

    return made


@pytest.mark.parametrize("start", ["", "a", "ab"], ids=["cut after two bytes", "cut after one byte", "not cut"])
@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16"])
def test_a_change_of_a_long_chinese_document_is_shown_wherever_its_first_part_is_cut(change, start, encoding):
    text = start + "中" * 3000 + "\n第二段\n"
    assert len(text.encode("utf-8")) > SNIFF_BYTES
    counted, is_text, diff = change(text.encode(encoding), text.replace("第二段", "新的一段").encode(encoding))
    assert (counted, is_text) == ((1, 1), True) and "-第二段" in diff and "+新的一段" in diff


@pytest.mark.parametrize("encoding", ["utf-8", "utf-16"])
def test_a_character_of_two_units_at_the_cut_is_no_reason_to_hide_the_change(change, encoding):
    text = "a" + "😀" * 3000 + "\nold\n"
    assert change(text.encode(encoding), text.replace("old", "new").encode(encoding))[0] == (1, 1)


@pytest.mark.parametrize("content", ["中".encode("big5") * 5000, "中".encode()[:2], b"text \0 and more", b"\xff\xfe\x00"], ids=["another encoding", "a broken end", "a zero byte", "half a unit"])
def test_what_is_no_whole_text_is_still_not_shown_as_one(change, content):
    assert text_content(content) is None
    assert change(content, content + b" more")[1:] == (False, "")
