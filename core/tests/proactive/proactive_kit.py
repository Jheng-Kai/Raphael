import json

from raphael_core.agent.conversations import Conversations
from raphael_core.agent.history import AgentHistory
from raphael_core.brain.settings import SettingsStore
from raphael_core.proactive.service import ProactiveService

STEPS = [{"goal": "Collect the three sample price lists", "note": "market research", "member": "Sample Researcher"},
         {"goal": "Write the comparison copy", "member": "Sample Writer"}]


class Desk:
    def __init__(self, rig, conn):
        self.rig, self.conn = rig, conn
        self.history = AgentHistory(conn, rig.wall)
        self.settings = SettingsStore(conn)
        self.notes = []
        self.questions = []
        rig.background.waiting_questions = lambda member_id=None: list(self.questions)
        rig.background.waits_for_owner = lambda task_id: any(question["task_id"] == task_id for question in self.questions)
        self.service = ProactiveService(
            conn, history=self.history, background=rig.background, members=rig.service, settings=self.settings,
            notify=lambda method, params: self.notes.append((method, params)),
            language=lambda: rig.language, call=rig.call, now_ms=rig.wall)
        self.service.register(rig.rpc)
        self.conversations = Conversations(conn, rig.wall)
        rig.language = "en"

    def team(self):
        researcher = self.rig.service.store.create_member(name="Sample Researcher", role="market research, prices")
        writer = self.rig.service.store.create_member(name="Sample Writer", role="copy and wording")
        return researcher.id, writer.id

    async def task(self, steps=STEPS, title="Compare sample prices"):
        proposal, _ = self.service.propose(kind="task", title=title, reason="Two lists changed this week", steps=steps,
                                           source="patrol")
        return (await self.rig.call("proactive.proposal_start", {"id": proposal.id}))["task"]

    async def chat_task(self, steps=STEPS, title="Compare sample prices"):
        made = self.service.model_tool("task_plan", {"title": title, "steps": steps, "start": True})
        return await self.view(made["task"])

    async def view(self, task):
        return (await self.rig.call("proactive.task", {"task_id": task["id"]}))["task"]

    def work(self):
        return self.rig.background.submitted

    def worker(self, task, position):
        return self.service.store.steps(task["id"])[position - 1].worker_task_id

    def end(self, worker_task_id, state="done", text="Three lists collected: 10, 12 and 15 a month."):
        self.rig.background.store.finish(worker_task_id, state, prefix="", text=text, detail=None,
                                         reason=None if state == "done" else state)
        task = self.rig.background.store.get(worker_task_id)
        if task.turn_id:
            self.history.publish_terminal(task.turn_id, prefix="", text=text, detail=None,
                                          status="done" if state == "done" else "error", cost_usd=0, replies=[text], model=None)
            self.conn.commit()
        self.service.worker_changed(worker_task_id, state)

    def reporter(self, task):
        return self.service.store.report_worker(self.service.store.job(task["id"]))

    async def finished(self, steps=STEPS, title="Compare sample prices"):
        self.settings.set("agent_model", "openai/gpt-6-luna")
        task = await self.task(steps, title)
        for position in range(1, len(task["steps"]) + 1):
            self.end(self.worker(task, position))
        self.end(self.reporter(task), text="The second list is the cheapest at 10 a month.")
        return await self.view(task)

    def events(self, turn_id):
        found = []
        for message in self.history.messages([turn_id]).get(turn_id, []):
            if message["kind"] == "event":
                found.append(json.loads(message["text"]))
        return found

    def turns(self, conversation_id):
        return [dict(row) for row in self.conn.execute(
            "SELECT id, question, text, source, route, status, member_id FROM agent_turns WHERE conversation_id = ? ORDER BY id",
            (conversation_id,))]
