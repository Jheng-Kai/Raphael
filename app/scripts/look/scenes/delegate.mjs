import { scene, wait, click, check } from "./steps.mjs";

const line = "[data-subagent-turn]";
const running = ["done", "running", "queued", "running"];
const done = ["done", "done", "done", "done"];
const steps = [
  { kind: "tool", tool: "read_file", outcome: "ok" },
  { kind: "progress", text: "I found the dates in the project plan. I’ll check them against the schedule." },
  { kind: "tool", tool: "search_files", outcome: "ok" },
];
const group = states => ({
  delegateGroup: states.map((state, i) => ({
    task_id: 700 + i, state, reason: state === "failed" ? "network" : null, waiting_owner: Number(state === "waiting"),
    model: "sample/orchid", model_name: "Orchid",
  })),
  delegateSteps: steps,
});
const view = (name, description, states) => scene(name, description, [
  wait(line), click(line), wait(".peer-thread [data-subagent-reply]"), check(name),
], group(states));

export default [
  scene("delegate-running", "Four subagents share one line while work continues", [wait(line), check("delegate-running")], group(running)),
  scene("delegate-done", "The completed group shows only the count and the action", [wait(line), check("delegate-done")], group(done)),
  view("subagent-running", "The second of four subagents is working", running),
  view("subagent-finished", "A completed report with a table, link and model", done),
  view("subagent-failed", "The last line explains why work stopped", ["failed", "done", "done", "done"]),
  view("subagent-waiting", "The last subagent needs an answer in the member’s conversation", ["done", "running", "queued", "waiting"]),
  view("subagent-one", "One subagent has no previous or next button", ["done"]),
];
