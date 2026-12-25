from .test_checkpoint_revision import hub_with
from .test_vm import desktop


async def undo_after_other_work(desktop, tmp_path, other_work):
    _, calls, busy, use_tool = await hub_with(desktop, tmp_path, lambda action, given: None)
    first, second = ("task", 3), ("task", 4)
    busy.add(first)
    assert (await use_tool(first, 0)).ok
    if other_work:
        busy.add(second)
        assert (await use_tool(second, 0)).ok
    assert (await use_tool(first, 0)).ok
    return [given["run"] for _, given in calls if given.get("run")]


async def test_work_that_goes_on_after_a_colleague_began_gets_its_own_restore_point(desktop, tmp_path):
    runs = await undo_after_other_work(desktop, tmp_path, True)
    assert runs == ["task-3", "task-4", "task-3.2"]


async def test_work_alone_keeps_one_restore_point(desktop, tmp_path):
    assert await undo_after_other_work(desktop, tmp_path, False) == ["task-3"]


async def test_alternating_jobs_record_each_change_of_writer_but_not_a_read(desktop, tmp_path):
    _, calls, busy, use = await hub_with(desktop, tmp_path, lambda action, given: None)
    first, second = ("task", 1), ("task", 2)
    busy.update((first, second))
    for owner in (first, second, first, first, second):
        assert (await use(owner, 0)).ok
        assert (await use(first, 0, command="pwd")).ok
    assert [(given["run"], given.get("others")) for _, given in calls] == [
        ("task-1", None), ("task-2", ["task-1"]), ("task-1.2", ["task-2"]), ("task-2.2", ["task-1.2"])]
