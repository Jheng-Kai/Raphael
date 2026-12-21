import hashlib
import json
import os
import random
import time

import pytest

from raphael_core.computer import checkpoints, vm_tools
from raphael_core.computer.checkpoints import CheckpointStore
from raphael_core.computer.vm import GUEST, VmError
from raphael_core.computer.vm_tools import VmTools, vm_scope
from raphael_core.services.attachment_store import AttachmentStore
from .test_checkpoints import in_the_computer
from .test_vm import desktop, Bridge, EmptyHub

NAMES = ("a", "b", "c", "d")


class Computer:
    def __init__(self, vm, tmp_path, seed):
        self.vm, self.path, self.dice = vm, tmp_path, random.Random(seed)
        self.root = tmp_path / f"work-{seed}"
        self.root.mkdir()
        self.archive = tmp_path / f"archive-{seed}"
        self.authors, self.restorers, self.story, self.job_ends = {}, {}, [], {}
        self.number, self.failing, self.working, self.turn = 0, False, {}, 0
        vm.checkpoint, vm.execute = self.checkpoint, self.execute

    async def open(self):
        self.hub = VmTools(EmptyHub(), self.vm, attachments=AttachmentStore(self.path), bridge=Bridge)
        self.hub.scope_busy = lambda scope: scope in self.working.values()
        await self.hub.prepare()
        self.tools = {item.name: item.key for item in self.hub.offered()}

    async def checkpoint(self, target, action, **given):
        if action == "begin" and self.failing:
            raise VmError("checkpoint_timeout")
        store = CheckpointStore(self.archive, [self.root], **{name: given.pop(name) for name in ("ago", "jobs", "mixed") if name in given})
        if store.ago:
            store._ensure()
            store.ended = {run: [[int(at * 1e9) for at in span] for span in self.hub.worked[target.state_key][run]] for run in store.ago}
        if action == "begin":
            others = {*given.pop("others", ()), *self.job_ends} - {given["run"]}
            self.begun = given["run"]
            return store.begin(**given, others=sorted(others))
        if "paths" in given:
            given["paths"] = [str(self.root / os.path.basename(path)) for path in given["paths"]]
        given["shown"] = {str(self.root / os.path.basename(path)): digest for path, digest in given.pop("shown", {}).items()}
        if action == "list":
            return store.list(member=given["member"], compact=True)
        return store.restore(given["id"], **{name: value for name, value in given.items() if name != "id"})

    async def execute(self, target, command, timeout=60, *, background=False, run=None, **_):
        if background:
            self.job_ends[run] = self.author
            return {"job": "0" * 12, "log": "", "exit_file": ""}
        self.act(self.author)
        return {"exit_code": 0, "output": "", "truncated": False}

    def act(self, author):
        name, kind = self.dice.choice(NAMES), self.dice.choice(("write", "write", "write", "remove", "copy"))
        file = self.root / name
        self.number += 1
        if kind == "remove":
            file.unlink(missing_ok=True)
        else:
            text = f"{author} {self.number}"
            staged = self.root.parent / "staged"
            staged.write_text(text)
            if kind == "copy":
                os.utime(staged, (time.time() - 86_400,) * 2)
            os.replace(staged, file)
            self.authors[text] = author
        self.story.append((author, kind, name))

    async def use(self, who, name="vm_exec", **arguments):
        self.author = who
        scope = self.working[who]
        with vm_scope(scope, turn_id=scope[2] if scope[0] == "turn" else 0):
            return await self.hub.call(self.tools[name], arguments or {"command": "echo x > a"}, approver="auto")

    def start(self):
        self.turn += 1
        who = self.dice.choice((f"turn-{self.turn}", f"task-{self.dice.randint(1, 3)}"))
        self.working[who] = ("turn", 0, self.turn) if who.startswith("turn") else ("task", int(who[5:]))
        return who

    def contents(self):
        return {path.name: path.read_text() for path in self.root.iterdir()}

    async def undo(self, who):
        listed = await self.use(who, "file_history", action="list")
        assert listed.ok, (listed.kind, listed.text)
        records = json.loads(listed.text)
        if not records:
            return
        chosen = self.dice.choice(records)
        source = json.loads((self.archive / (chosen["id"] + ".json")).read_text())["run"].partition(".")[0]
        paths = {"paths": [f"{GUEST}/{file['path'].rpartition('/')[2]}" for file in chosen["files"] if self.dice.random() < 0.6]}
        before = self.contents()
        done = await self.use(who, "file_history", action="restore", checkpoint=chosen["id"],
                              **(paths if paths["paths"] and self.dice.random() < 0.5 else {}))
        after = self.contents()
        self.story.append((who, "undo", source, done.kind or done.text))
        for name in NAMES:
            if before.get(name) == after.get(name):
                continue
            if name in before:
                kept_for = {self.authors[before[name]], *self.restorers.get(before[name], ())}
                assert source in kept_for, (name, before[name], source)
                assert self.recoverable(name, before[name]), ("gone for good", name, before[name])
            if name in after:
                self.restorers.setdefault(after[name], set()).add(who)

    def recoverable(self, name, text):
        digest = hashlib.sha256(text.encode()).hexdigest()
        kept = any((json.loads(path.read_text())["manifest"].get(str(self.root / name)) or {}).get("digest") == digest
                   for path in self.archive.glob("*.json"))
        return kept and (self.archive / "objects" / digest).is_file()

    async def live(self, steps):
        await self.open()
        for name in NAMES[:2]:
            (self.root / name).write_text(f"owner {name}")
            self.authors[f"owner {name}"] = "owner"
        for _ in range(steps):
            self.failing = self.dice.random() < 0.1
            checkpoints.MAX_FILES = 2 if self.dice.random() < 0.1 else 10_000
            checkpoints.MAX_ARCHIVE_BYTES = 40 if self.dice.random() < 0.15 else 1_000_000
            what = self.dice.choice(("start", "work", "work", "work", "end", "owner", "owner", "undo", "undo", "job", "job ends", "restart"))
            self.story.append((what, self.failing, checkpoints.MAX_FILES, checkpoints.MAX_ARCHIVE_BYTES))
            if what == "start" or not self.working and what in ("work", "undo", "job"):
                self.start()
            if what == "work":
                assert (await self.use(self.dice.choice(sorted(self.working)))).ok
            elif what == "undo":
                await self.undo(self.dice.choice(sorted(self.working)))
            elif what == "job":
                assert (await self.use(self.dice.choice(sorted(self.working)), command="sleep 9; echo x > a", background=True)).ok
            elif what == "job ends" and self.job_ends:
                run = self.dice.choice(sorted(self.job_ends))
                self.act(self.job_ends.pop(run))
            elif what == "end" and self.working:
                del self.working[self.dice.choice(sorted(self.working))]
            elif what == "owner":
                time.sleep(0.01)
                self.act("owner")
                time.sleep(0.01)
            elif what == "restart":
                self.working.clear()
                await self.open()


@in_the_computer
@pytest.mark.parametrize("seed", range(int(os.environ.get("SEEDS", "30"))))
async def test_an_undo_never_takes_away_what_another_wrote_nor_leaves_itself_without_a_way_back(desktop, tmp_path, monkeypatch, seed):
    for name in ("MAX_FILES", "MAX_ARCHIVE_BYTES"):
        monkeypatch.setattr(checkpoints, name, getattr(checkpoints, name))
    monkeypatch.setattr(checkpoints, "MAX_CHECKPOINTS", 6)
    monkeypatch.setattr(checkpoints, "START_SLACK", 0)
    monkeypatch.setattr(checkpoints, "END_SLACK", 0)
    monkeypatch.setattr(vm_tools, "SPAN_GAP_S", 0)
    computer = Computer(desktop[0], tmp_path, seed)
    try:
        await computer.live(60)
    except AssertionError as error:
        raise AssertionError("\n".join(map(str, computer.story[-40:]))) from error
