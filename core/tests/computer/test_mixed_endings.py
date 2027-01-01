from .test_file_tools import computer, use, written


async def mixed_edit(computer, text, old, new):
    hub, runtime = computer
    path = await written(hub, runtime, "mixed.txt", text)
    result = await use(hub, "edit_file", path="mixed.txt", old_string=old, new_string=new)
    return result.ok, result.kind, path.read_bytes()


async def test_an_edit_across_two_kinds_of_line_end_is_made(computer):
    assert await mixed_edit(computer, "one\r\ntwo\nthree\n", "one\ntwo\n", "ONE\nTWO\n") == (True, None, b"ONE\r\nTWO\nthree\n")


async def test_an_edit_across_one_kind_is_made(computer):
    assert await mixed_edit(computer, "one\r\ntwo\r\nthree\n", "one\ntwo\n", "ONE\nTWO\n") == (True, None, b"ONE\r\nTWO\r\nthree\n")


async def test_matches_with_different_endings_need_replace_all_and_keep_their_own_bytes(computer):
    hub, runtime = computer
    path = await written(hub, runtime, "both.txt", "one\r\ntwo\none\ntwo\r\n")
    edit = {"path": "both.txt", "old_string": "one\ntwo\n", "new_string": "A\nB\n"}
    assert (await use(hub, "edit_file", **edit)).kind == "string_not_unique"
    answer = await use(hub, "edit_file", **edit, replace_all=True)
    assert answer.ok and "2 occurrences" in answer.text
    assert path.read_bytes() == b"A\r\nB\nA\nB\r\n"


async def test_an_inserted_line_uses_the_nearby_ending(computer):
    assert await mixed_edit(computer, "one\r\ntwo\n", "one", "one\nmore") == (True, None, b"one\r\nmore\r\ntwo\n")
