# Delegated work and truthful run endings

The core owns this behavior through existing history, background tasks, room messages,
tool snapshots and the single CLI driver.

- History context and search admit the selected member's own exchange rows, including
  delegated work. Private conversation filtering still applies to private rows; other
  members and room turns remain isolated.
- Worker attachment inputs reuse agent/attachment_inputs.earlier_files (at most eight
  unique earlier stored files). The source conversation's recent context supplies the
  IDs. Existing AttachmentStore validates paths; the existing numbered read_attachment
  path and native CLI images receive the restored bytes. Missing stored files are omitted.
- Local foreground timeout returns a failed PluginResult with timeout and partial-output
  guidance. The model reads that result whole (`worker.loop._timed_out_command`: stdout, stderr and the `background: true`
  hint, without credentials, cut by field like any long result), in a conversation and in a background task (R-WORK-08). PowerShell process defaults cover UTF-8 input/output and encoding-aware
  cmdlets, including Get-Content and Set-Content. Explicit per-command encoding wins.
- R-TOOL-08 covers foreground and background effects. Each dispatch has a receipt
  scoped to its foreground turn or background task. The MCP key uses that scope,
  the tool, the argument digest, and the occurrence number for those arguments.
  A consecutive retry with the same arguments after a definite failure keeps the
  key. Changed arguments and a new call after a success get a new key. Recovery
  dispatches an approved call once and settles each interrupted dispatch
  independently. A resumed foreground turn matches a completed call by the
  original turn, tool, argument digest and completed occurrence for those arguments.
  A match returns the saved result even with a fresh provider call ID. Later
  resumes search the full chain, including receipts skipped by an intermediate
  turn. A new occurrence or changed arguments go through the ordinary dispatch checks. An exact repeat of
  an earlier uncertain effect still requires checking.
- Delegated desktop requests track effects through confirmation and recovery.
  Esc, expiry, and a replacement request settle the receipt when they end a
  confirmation wait. A desktop handback keeps the receipt pending and gives the
  original turn the pause instruction. Esc and expiry settle it as unknown and
  end the task. After handback the card closes and the task resumes even if
  persisting the final receipt fails. Only a narrated turn marks its activity
  as waiting for the desktop. A repeat after handback gets the final desktop result
  or an unknown outcome if the run could not confirm completion. Observations,
  screenshots and display cards remain repeatable. A read deadline reports that nothing changed. Only
  `ask_member` and `computer` keep their own longer limits. Other tools on the
  computer server keep the general deadline.
- The model reads the terminal class and the tool's instruction. Definite failures
  remain retryable and count toward the loop's failure checks. A connection failure
  or token refresh timeout before dispatch leaves the write safe to retry. A lost
  or unreadable reply after dispatch directs the member to check the destination.
  Background completion commits the model result and evidence with the receipt,
  and approval recovery returns the saved result. An interrupted built-in write, including one the owner
  approved, leaves a cut-off step. A rerun tells the model that the call may have
  run. At a time limit, wrap-up reports that an unfinished dispatched write may
  still take effect. Calls refused by the loop or host before dispatch are
  reported as not made. A background tool that waits for an owner card keeps
  one step, which the answer settles when the task resumes.
  Shortening context preserves the guidance to check a possible effect.
  See `core/tests/agent/test_effects.py`, `core/tests/agent/test_effect_boundaries.py`,
  `core/tests/agent/test_effect_recovery.py`, `core/tests/background/test_in_progress.py`,
  `core/tests/worker/test_wrap_up.py`, `core/tests/worker/test_loop.py` and
  `core/tests/worker/test_context.py`.
- Startup ends legacy queued work and repairs unfinished turns of already interrupted
  tasks. Durable queued handoffs and waiting continuations remain recoverable; running
  uncertain effects are never replayed. A worker that disappears closes as interrupted
  with worker_lost; a parent already requeued after child completion is preserved.
  After an owner answers, the task retains the question's original call and continuation
  until the worker receives it. A restart during dispatch queues that task again.
  `test_answer_survives_clear_before_worker_dispatch` verifies the original call ID
  and one answer after reopening.
  A scheduled routine with a committed run, turn and queued task follows this same recovery.
  `core/tests/members/test_routine_recovery.py` checks restart on both sides of the task commit.
- The queue is worked only from the running loop (R-PUMP-01): start-up builds the service before the loop runs, so
  `use_team` puts queued work back without carrying anything out (`_ensure_pump` returns while no loop runs), and
  `core.hello` calls `BackgroundService.start` to take it up. A hand-off that never began and waited more than
  `STALE_QUEUE_MS` (2 h) ends at the next start as `stale_queue` (report, turn closed, waiting parent woken); a
  younger one is put back. Check: after a restart a member's queued own work starts, and a stuck "working" member
  never outlives the run that left it (`core/tests/background/test_queue_pump.py`).
  The agent's start-up sweep of turns left running (`AgentHistory.expire_pending`) leaves the turns kept work still holds (the
  work turn, the colleague's brief it answers) to that work, and a room drive asked for before the loop runs waits for
  `RoomsService.start`. Work the core's ordinary close cut off writes its result (`TaskStore.finish_interrupted`) as a kill
  does, delivered at the next start. Checks: `core/tests/agent/test_restart_turns.py`, `test_room_exchanges.py`,
  `test_rerun_and_interrupts.py`.
- Stop can end what it shows (R-PUMP-02): `worker.cancel` of a task that is `queued` ends it `cancelled` (turn closed,
  waiting parent woken) even when it is in no queue and has no carrier; `_withdraw` answers true for it.
  A task being started (`running`, carried, no run yet) ends too: its run keeps the generation it was taken up at and
  `_stopped_while_starting` ends it before the worker is asked anything.
  Checks: `test_stop_ends_a_queued_task_that_nothing_carries_and_its_parent_hears`, `core/tests/background/test_stop_states.py`.
- A stop says nothing (R-STOP-01): every `cancelled` ending (the owner's Stop, a member's own `stop_work`, a parent's end taking
  its children) writes no report text, no tool-call count, no `worker.report` and adds no line to the turn; a `stale_queue`
  ending is as silent (no report, `announced` 1, turn closed `cancelled` and empty). The thread draws no line for a task
  stopped before it did anything (`conversation.ts` `stoppedQuietly`). Crashes and lost workers keep their one line.
  A turn that ends without its answer (`settle_asker`, answered false) ends the pieces it handed on that wait as Stop does
  (`_waits`, `_end_later`), their card closed.
- A member lists its unfinished work with `stop_work` (R-STOP-02, `agent/team.py` and `BackgroundService.stop_own_work`).
  Use actual private and background tool lists. Find it by name and by “stop the long one” without changing the initial
  definitions. Check listing, checking progress and stopping as distinct activities in all languages with
  `core/tests/agent/test_action_sentences.py::test_stopping_a_command_has_its_own_activity_in_every_language`.
  A background command appears by description even during a later turn. Give its `task_id` to end that command and prevent its wake.
  Check `core/tests/background/test_stop_work.py` and `core/tests/background/test_command_wakes.py`.
- A member answers a plain question of work it handed to a colleague by `answer_work` (R-STOP-04; `agent/team.py`,
  `BackgroundService.answer_work`): no arguments lists the questions waiting (`task_id`, `ref`, the question, its options;
  untrusted text), with the `task_id`, the `ref` of a listed question and an answer it gives that answer, refused for a `ref`
  that is no longer the waiting question. Checks: `core/tests/background/test_question_answerers.py`, `core/tests/background/test_answer_work.py`.
- room_list returns the caller's real room IDs, names and membership, including the
  chief only where actually a member. room_post publishes a completed room turn as
  the caller, checks current membership, and deduplicates a retry of the same source
  turn and text. Posting a review does not start another discussion or create a room.
  Existing room_meeting exact-membership reuse, size limits and discussion design stay.
- Search allows one retry, respecting numeric/date Retry-After. Waits use at most
  eight seconds and the remaining twelve-second budget. A longer cooldown causes a
  bounded wait and a rate-limit result without another early provider request.
  Early Windows timer wakeups recheck the cooldown before sending.
- AgentService normalizes progress before storing it: one chief prefix, plain members.
  Routine worker metadata is mirrored into agent_steps as it changes and settles;
  history views show the mirrored steps once; arguments/results remain outside this audit.
- team_overview resolves brains from each member's own selection (or the existing
  chief default), and tools from the same worker snapshot, including hidden catalog
  entries. It reports configured native file/image limits and the local-command mode,
  without asserting provider health, quota or a running computer.
- At start, `_interrupt_unfinished` resumes each task a restart cut off once through the rerun path
  (`_resume_after_restart`): the new task has `rerun_of`, its earlier steps reach the model in
  `_earlier_attempt` with the restart note, and the cut task ends `interrupted` with reason
  `restart_resumed` and no report. A resume cut again ends interrupted with the usual report.
- R-WORK-25 uses independent command keys in the same alarm queue. Local completion wakes the private chat after its current turn ends. The result is outside data. A restart reports an unknown end for a command cut off at shutdown. See background/alarms.py and tests/background/test_command_wakes.py.
  Check the instruction outside the result data. Report an outcome the reader has yet to hear, including a failure.
  A wake may return `(pass)` after mixed exits. Check that it ends as done without a message, notification or unread mark.
  A refusal or incomplete step in the wake itself still requires a visible result (R-WORK-25, R-REPORT-SILENCE-01).
  Check `passed` in the task schedule, done status and the date on the routine page. Verify absence from history as
  speech, room lists, the digest, search, briefs, unread marks, notifications and channel output (R-REPORT-SILENCE-01).
- `set_alarm` writes one queued `worker_tasks` row per member and conversation (`dispatch_policy='alarm'`,
  `ready_at_ms` the due time, `idempotency_key` the destination). The queue pump skips it until due and
  wakes on a timer; when it rings it gets a turn with source `alarm` and runs as outside data, so its note
  is no owner request. A restart keeps it; a stop or `worker.cancel` in that conversation cancels it.

## Offline verification

Use the named tests in R-WORK-06 through R-WORK-15, R-WORK-21 (a tool cut off by the task's
time ends the task at its limit, whatever the clock reads), R-WORK-22 (a task a restart cut off
resumes once) and R-WORK-23 (a member's alarm), plus background handoff/restart,
room scope, CLI images, member administration and architecture boundary tests.
The whole core suite is required for this unit; use .fold/wait-heavy.ps1 first.
No app/src changes or look run are part of this unit. UI scene, judge, native,
real CLI/provider and network behavior remain integration acceptance boundaries.

Codex current-image support already exists: CliLoop selects image attachments;
Driver copies validated bytes to temporary paths and sends localImage entries in
app-server turn/start. Existing offline subprocess and member-turn tests cover it:
core/tests/agent/test_cli_images.py::test_native_images_are_supplied_in_provider_format_and_cleaned;
core/tests/members/test_cli_brains.py::test_cli_turn_delivers_only_current_images_natively.
Local codex --help documents -i/--image. No signed-in model request is needed or
performed. This does not establish real model vision quality or provider availability.

The Guardian manifest maps room_list and room_post to
S21.meetings.list and S21.meetings.post. Those live cells remain unimplemented;
the mapping guard is offline coverage metadata, never a live acceptance claim.

## A member does what its owner asks, and says plainly what it did not (R-WORK-16 through R-WORK-20)

A member that teaches a language, asked for daily reading pages from real news for the owner's own study in the owner's own app, must not refuse on copyright,
deliver only a headline, close every reply with a disclaimer, or fail to open a blocked page in its own computer when told to.
A core-only unit: prompt words and one card line, no page, RPC or schema change; every check is offline.

- Prompt words in `agent/persona.py` that decide this: the app is stated to be the owner's own (so a refusal on copyright has nothing to rest on); a report "with checks and anything unfinished" (task, CLI task, routine) and a part-answer that must "name the
  gap" (one closing disclaimer, not repeated ones); a closed page to be replaced by "another source … rewritten simply for a learner" (so a thin page or an
  unopened browser is not the delivery). Separate from these: `READ_NEEDS_BROWSER` and the wake policy (R-COMP-WAKE-01), the secret check of pages
  (R-PAGE-05), the report page's "recorded facts" line (R-PAGE-01).
- `_OWNER_WORK` ("Doing the owner's work") is in every member's reply prompt (API, narrated, CLI conversation), every member task and
  routine prompt and the chief's task prompt. The chief's conversation prompt carries only the shortened gap rule: the default prompt is
  held to a size budget (`core/tests/members/test_management_discovery.py`, 15909 / 15174 tokens, limits 16048 / 15212).
- A page the member wrote is a card line in the turns its later turns read (`agent/card_context.py`): title, page_id, revision, when made
  (and changed), and the first 360 characters of its visible text ("It begins: ..."); a plugin's page keeps title and ids only. There is
  still no tool that reads a page back whole; `update_page` with the id replaces it.
- A routine's run gets `ROUTINE_REPORT` after its task (never in the system prompt, R-CACHE-02).
- A background task or routine gets the shared reply-language rule beside the task. If there are no owner messages,
  the instruction names the interface fallback (R-LANG-01 and R-LANG-02).

Offline: `core/tests/agent/test_member_behaviour.py`, `core/tests/agent/test_card_context.py`, `core/tests/background/test_routine_report.py`,
and the default prompt budget (`npm run verify -- --contract`). Not covered offline, left to a live brain run: whether a given model, told
all this, still refuses; that needs a paid run on the owner's own models.

## A failure is information (R-PERSIST-01 through R-PERSIST-08)

A member does not give up fast: it keeps trying the next plausible way and asks only for what only
the owner can give. A core-only unit: harness words, the failure text, two notes, a reader fallback and a history projection. No
page, RPC, schema or stored member data (routines, skills, instructions, memory) changes; every check is offline.

- Recovery guidance reaches the brain with the failed result and the harness's corrective note. The note names the failed
  calls and untried tools. It preserves the distinction between a refusal, an uncertain effect and a failure before effect.
  The default prompt budgets and tool-name checks are described in [Speaker capability parity](speaker-parity.md).
- How a failure reads: `worker.loop.failure_text`, used by `result_text` (API turns, background API runs, a paused call's
  answer) and by `agent/cli/loop.CliLoop._tool` (interactive and background CLI). `REFUSED` (owner and safety rules),
  `NOT_MADE` (held back by the harness), everything else "failed" with the harness's words of what to do instead (no code
  beside them) or its own kind and words (2000 characters, redacted; a command that timed out gives its whole output, without credentials), and "Another way may still work." A failure that classifies as `auth_expired` (a 401, "unauthorized", a sign-in word) and that the harness did not word itself ends with `failures.SIGN_IN_FAILED` instead, and the note after it (`failures.failure_ledger`) leaves out the computer's browser while that is the latest failure (R-PERSIST-10). `worker/context.py` still tells refused and failed calls apart by these words.
- In an owner turn, the API and CLI loops warn the brain once, on the third identical text result or
  the third lap of a repeated short cycle. On the fifth, the member asks the owner for direction
  and says which step kept repeating, in the language of the turn; a member asked by another member says it
  to that member. The history records one terminal escalation (R-PERSIST-09). Screenshots reset the repetition
  streak; rate-limit, overload and other waited-out failures never count, and neither does a CLI restart after a
  failure. Five identical command failures with the same output are a stall and escalate. A loop that does not
  escalate keeps reminding at every call from the third. Owner turns have no fixed turn cap or per-turn spend notice.
  A refused call (an unknown tool, bad arguments, still cut off, or a `use_tool` call refused with one of the kinds in
  `USE_REFUSED`) counts by its tool and refusal, once for a batch (`ToolGuardrails.after_refusal`). A read of a job that
  still runs (`_pace`: `local_job` in the state `running`, or a read of a `.raphael-jobs` file on the member's computer, with or without a `sleep` of any length between) has its own count and
  limit, `POLL_STOP_AT` (120); `_only_reads` takes a command with a redirect to a file, a substitution or another program
  for no read. Offline: `core/tests/worker/test_persistence_guards.py`, `core/tests/worker/test_tool_guardrails.py`,
  `core/tests/agent/test_local_command_flow.py`.
- A nonzero exit code (R-LOOP-08): `tool_guardrails.exit_code` reads it from a command's result, plain in a background
  task and inside `content` in a conversation. `command_failure` uses it for `vm_exec` and `local_exec`: in
  `failed` for the notes and the note before a turn may end, in `failed_commands` for a command that ran after the owner's
  approval, in `TaskRun._note_result` for a routine's verdict (126 and 127 only), and `worker/context.py` lists the command under the errors
  of a checkpoint; `agent/steps.work_summary` counts commands apart from changes. The step
  itself keeps the outcome `ok`.
- The note before a turn may end: `failures.failure_ledger`, sent by `run_task` once for each round of failed calls
  (`corrective_rounds`: 1 in a narrated turn, 2 in `worker/runner.py`) and by `CliLoop._ledger` with a tool's first
  failure. `OWNER_DENIED` stops it; `NOT_MADE` kinds never start it. Background tests that script a run ending on a
  failed call give the model one more reply for it (`test_handoff`, `test_routine_health`).
- Code changed and never checked (R-LOOP-10): `worker/code_check.CodeCheck` follows a run's `edit_file` and `write_file` of
  a source file (`SOURCE`, by extension) and forgets them when a command that is a check ran after them (`runs_a_check`:
  any part of the command outside `NOT_CHECKS`, and not exit 126 or 127). `run_task` sends `NOTE` once, after the
  failure ledger, never after an owner's no or for a reply with no words, and keeps the reply it held back (`unchecked`):
  a `Stop("failed")` after the note, or a final-report ask that gets no words, ends done with it. `CodeCheck.of` rebuilds what a resumed run
  changed and whether it was told (`NOTE_HEAD`, also in `_SAVED_NOTE_PREFIXES`). `CliLoop` sends the same note at its
  `final` event by starting the turn again (`reload_note`, as `ComputerVerification`), only while it still has tools, and
  `_keep_unchecked` ends the turn with the held answer when the restarted run fails, or stays silent through `_missing_terminal`. Codex shows a final
  answer while it streams, so there the earlier answer can stand above the new one. Offline:
  `core/tests/worker/test_code_check.py`, `core/tests/agent/test_code_check.py`.
- Guards: `worker/stall_guards._INTENT` (announced steps) and `ToolGuardrails._across` (failures of different tools).
- Replayed turns: `AgentHistory.with_work` sets `Turn.stopped` for an answered turn whose last step failed, whatever its
  reply says; `memory.conversation.turn_text` and `attribution.py` keep the answer and write the failed calls beside it. The fold's
  instructions (`_SUMMARY_SYSTEM`) and `SUMMARY_HEADER` (API `build_user_message`, CLI `fresh_user` / `resumed_user`).
- What a web search and a page read give the model (R-TOOL-14, R-TOOL-15): a search asks one page of `SEARCH_RESULTS` (10) hits and gives the list once (no `sources` copy; the work receipt reads the same list); `services/web.window` gives a page in `PAGE_CHARS` (12,000) windows with `next_offset`, and `web_read` takes `offset` (`read_offset` refuses anything but a whole number of 0 or more). `core/tests/services/test_web.py`, `core/tests/agent/test_web_read_hint.py`, `core/tests/background/test_web_tools.py`.
- Who searches: `Tools.searches_itself` (the brain's `searches`, the choice `auto`) and `ToolGate.search_permission` switch on the CLI's own search (`CliLoop.search_itself`, `Launch.native_search`, `agent/cli/native_search.py`); `AgentService._own_search` and `TaskRun.own_search` record it. Raphael's own goes through `ServiceHub.search_order` (R-SEARCH-01, R-SEARCH-02). `core/tests/agent/test_native_search.py`, `core/tests/agent/test_search_fallback.py`, `core/tests/members/test_own_search.py`, `core/tests/background/test_own_search.py`.
- Reading: `ServiceHub.read` / `backup_reader` (`WHOLE_READ_FAILURES`), `tools.web_read` (`BROWSER_MAY_READ`,
  `READ_CAUSES`), `services/web.needs_rendered_read` (consent and terms words).
- `self_check.own_connections` adds `your_connections` to the snapshot.

Offline: `core/tests/agent/test_persistence.py`, `core/tests/worker/test_persistence_guards.py`,
`core/tests/services/test_read_fallback.py`, the existing worker, agent, memory, services and background folders, and
`npm run verify -- --contract` (scenario drivers and the prompt budget). Not covered offline, left to a live brain run on the
owner's own models: whether a given model, told all this, now opens its browser or tries another source instead of
stopping; a live read of a real consent page; a real reading service's fallback.

## A weather request that hangs is asked once more (R-WEATHER-01)

`agent/tools.Tools._get_json`: each Open-Meteo request (the place, then the forecast) has tries of `WEATHER_TRY_S` and a
second try when one hangs or loses its connection, inside the one `WEATHER_TIMEOUT_S`; an error page is not asked again. A
member still told `timeout` reads "The call failed (timeout). Another way may still work." and in every case seen took a web
search next. Offline: `core/tests/agent/test_tools.py` (an `httpx.MockTransport` Open-Meteo, which ignores httpx's own
timeouts, so a hang is an `asyncio.sleep` and a stage timeout a raised `httpx.ReadTimeout`). Not covered offline: whether
Open-Meteo answers a second try when it hangs; the log line names the request, the try and the error class to tell.

## Work that was to leave a file is judged on a file that exists (R-WORK-FILE-01, R-WORK-FILE-02)

- `background/service.py::_record_artifacts` records as evidence the files found in the member's folders (its own, then its team's):
  the paths the condition or the report names inside the computer (`outcomes.computer_files`: `/home/cua/workspace/...`,
  `/home/cua/team/...`), the files named in the handoff's `deliverables` (`Task.deliverables`), else the newest. Each folder has its own scan budget (`ARTIFACT_SCAN`); `ARTIFACT_SKIP` holds a browser's profile;
  a file this PC cannot read takes none of the `ARTIFACT_KEEP` places.
- `computer/vm.py::bound_folder`: on Windows a folder made with mode `0o700` takes a closed access list (SYSTEM, Administrators, owner)
  that the container's files inherit, as another account's: the app then cannot read what a member made. The folders a computer binds
  take the access of the folder they are in; one made closed earlier is left as it is (the owner's to reset). Files and folders the
  engine already made under a closed folder stay closed to the app until their access is reset; the app cannot verify them.
- Offline: `core/tests/background/test_endings.py` (the four tests named in R-WORK-FILE-01 and `test_files_named_by_their_path_in_the_computer`)
  and `core/tests/computer/test_bound_folders.py` (Windows only).

## Every way a tool runs passes a declared control (R-TOOL-09)

`core/tests/architecture/test_dispatch_inventory.py` keeps the inventory, all offline.

- The surfaces are found in the code. `evaluate/` and `tools/` are command-line harnesses, and no core module imports
  them, so they are left out. The scans find each function that calls a door of the gate (`check`, `check_for`,
  `call_plugin`, `check_admin_batch`, `check_management_batch`), declared by surface: the API tool path, commands for this
  computer, background runs, the owner's desktop (`ComputerRun._pass_gate`), drafts, connected-app event reads and the
  native journeys. They also find every hub `call` that takes an approver: connected MCP servers, the member's own computer,
  Raphael Chrome, local commands, the owner's files and media. Each takes it keyword-only and compares it. They find every
  place that names an approver itself. There is one: `ToolGate.call_plugin` after `_door`. They find each branch on
  `cli_permission`: `_cli_permission` (the data floor, project refusal, screening, the owner's Always or a card), a task's
  CLI loop (a read of Raphael's own data asks; anything else is refused unless `chat.modeBypass` ("Allow all")) and `TaskRun._lookup` (`check_for`
  after a yes). Every `run_command` comes after a
  gate check, and every desktop shell request comes after `_pass_gate`; the look snapshot is reached only from gated
  steps. There is one `RaphaelMcp` server, in the CLI loop, and it answers only its token and offered tools. The MCP app
  page bridge is `pages.tool_call` (owner-only), then `source == "mcp"`, then `_carry_out`.
- One call per kind goes through the real `ToolGate`, over an inert hub and the real media executor. Lookups, memory
  writes, team tools and commands pass; harness deletes, desktop final steps, `cli_permission` and both batches need the
  yes. Commands and desktop steps never pass for a task, and a tool with no tier never passes. A yes for other arguments
  covers nothing. A connected tool receives the approver its door gave (`auto`, `user` or `none`), and the media executor refuses a refused
  call before it generates anything. The member's computer gestures are its sandbox (`is_vm_tool`); paying with a card is not.
- The production app (`fake_llm`) gives what models are offered: the snapshots of a quick question, the owner's chat, a
  background task with a routine, and a sub-worker, plus the native registrations of the gate, the pinned plugin tools,
  the computer status and suggestion tools, the member computer catalog (on the offline driver list) and Raphael Chrome's.
  Each is held to an explicit tier table. `find_tools` and `use_tool` are the only offered names with no tier: they name
  the tool that runs. `approve` (Claude's permission prompt) is `cli_permission` (T2).
- The source still gives some tools a default tier instead of their own. A harness tool not named T0 is T1
  (`harness_tools.TIERS`), and so is a management row without `destructive=True`. Every member-computer tool but
  `fill_card` is T0 (`VmTools._catalog`), and a Raphael Chrome tool outside `WRITES` and `INPUT_ACTIONS` is T0
  (`HostComputerTools.base_tier`). Until the source names each, the test's table is their declaration.
- Not covered: the tiers the owner gives a connected server's tools, which the gate reads at each call; a member
  computer's live tool list beyond the offline one.

## The worker loop's terminal results (R-LOOP-01 through R-LOOP-07, R-LOOP-09)

`worker/loop.py::_run_task`: `_refusal` answers `CUT_OFF` for every call of a reply that ended at the output limit, so a
call whose arguments parse is still never made; an exception from `host.tool` other than `Stop` or a cancel becomes
`_unfinished(call, "error", <type name>)`, failed before effect for a read and outcome unknown for a write; a second blank
reply after `FINAL_REPORT` returns `Outcome("stopped", "", "missing_terminal", "no_answer")`, which the background
service ends as failed `missing_terminal` and `NarratedLoop.reply` as `AgentFailure("no_answer")`; a cancel during a batch
gives the running call `_unfinished(call, "cancelled")` and each unstarted one `STOPPED_NOT_MADE` (`_not_made`, the same
receipt `_settled` gives at a limit). The owner's Stop arrives as `asyncio.CancelledError` and leaves the results in the
narrated turn's live conversation; nothing stores them yet, and the agent service still writes tool events, steps and
receipts only for calls it dispatched. One visible change: Raphael's own background task that ends this way reports with
the negative prefix, as a CLI task with no answer already did. Offline: `core/tests/worker/test_stalls.py`,
`core/tests/worker/test_loop.py`, `core/tests/background/test_outcomes.py`, `core/tests/agent/test_narration.py`.

R-LOOP-06: `worker/loop.py::with_screenshots` builds the one screenshot message from `(call id, tool, pictures)` for
each call of a batch that returned pictures, after dropping every earlier one (`is_computer_image`), and
`NarratedLoop.continue_with` uses it for the call answered after a pause, so a resumed turn keeps only one.
Providers that refuse pictures inside a tool result still get them, as data in the app's own message. Offline:
`core/tests/worker/test_loop.py`, `core/tests/agent/test_narration.py`.

R-LOOP-07: `worker/loop.py::name_calls` gives a call whose provider id is empty, repeated in the batch or used in an
earlier round an id of its own, before `SnapshotTools.prepare_calls` and the approval see it: in `NarratedLoop.chat`, in
`background/run.py`, in `computer/run.py` and in the loop itself. It writes the same id into the reply's native items.
`TaskRun.continuation_state` keeps the used ids for a task that pauses. Offline: `core/tests/worker/test_loop.py`, `core/tests/agent/test_narration.py`, `core/tests/background/test_hardening.py`,
`core/tests/computer/test_run.py`.

R-LOOP-09: after `MAX_PIECES` continuations a text that is still cut off ends the turn as done with the detail
`INCOMPLETE`; `agent/answers.incomplete_reply` closes a cut envelope, keeps its words and adds `reply_incomplete` in the
language of the turn for a recovered answer or background report. At the end of a plain answer `answered` delivers it
once with its cut status before reading new input. A command program that finishes first leaves unread input queued.
Check `tests/worker/test_owner_input.py` and `tests/background/test_steering.py`. A blank ending after work still gets
one tool-free request for a report. In API and command-line work, fail the delivery reminder after a sent opening
and check the recovered result. If the reminder finishes silently, a plain closing note stays private.
Other JSON and code stay as written (`_cut_input`). `_wrap_up` says whether its one last
report was cut. Offline: `core/tests/worker/test_stalls.py`, `core/tests/worker/test_loop.py`,
`core/tests/agent/test_long_turn.py`, `core/tests/background/test_live_replies.py`, `core/tests/background/test_hardening.py`.

R-LOOP-05: `brain/providers/clients.py::STOP_REASONS` types the stop reason of Anthropic and Bedrock replies
(`pause_turn` is `pause`, `max_tokens` is `length`, `model_context_window_exceeded` is `context_overflow`, an unknown
reason is passed on as it came); a paused Anthropic reply keeps all its blocks in `anthropic_output`, which the next
request sends back unchanged. `_run_task` keeps a paused reply that makes no call in the conversation and asks again
with no note after it, joining its words to the next reply as it does for a text cut by the output limit, and raises
`Stop("failed", "no_answer")` at the fifth pause (`MAX_PAUSES`), which a member turn shows as no answer and a background
task records as failed `no_answer`. A `context_overflow` reply raises `Stop("failed", CONTEXT_OVERFLOW)`, so the
conversation is shrunk and sent again as for a refused prompt; the reply is still charged. `background/run.py` hands
`pause` and `context_overflow` to the worker beside `length`, and `worker/runner.py` reads them back. Only Anthropic
direct sends `pause_turn`, and only with server tools, which Raphael does not offer; Bedrock's Converse API has no
pause, OpenRouter reports a normalized finish reason, and the ChatGPT plan tells a reply cut by its output limit from a
completed one and fails any other incomplete one. `computer/run.py` does not read the finish reason. Offline:
`core/tests/brain/test_providers_more.py`, `core/tests/worker/test_stalls.py`, `core/tests/worker/test_context.py`,
`core/tests/worker/test_runner.py`, `core/tests/background/test_run.py`, `core/tests/agent/test_long_turn.py`.

## A yes covers one call, and a refused call is not asked about again (R-TOOL-12, R-TOOL-13, R-AG-37)

`agent/policy.py::Confirmations.resolve` makes an `Approval` bound to the pending action and its digest, spent by one run,
and every card or question has a new id, so a second call id with the same arguments opens its own `agent.confirm` card or
background question; `background.answer` answers only the question its task is paused on and returns a closed question's
state for any other. `background/run.py::TaskRun._answered_call` keeps the digest of each refused call
(`_denied`), and `_builtin` answers a later call with that digest with `OWNER_SAID_NO_BEFORE` before anything is asked;
connected tools keep the per-tool `_declined` refusal, and a conversation turn ends at a no or declines every later asking
call (`AgentService._carry_out`). `_builtin` asks the gate's `mode_asks` whether the mode wants a yes, so one of
Raphael's own T1 tools (`memory_update`, `routine_create`) pauses in `chat.modeAsk` ("Manual") and `chat.modePlan` ("Plan") as a connected T1 tool does. The
unattended matrix runs a `TaskRun` for each mode, tier and can-wait cell: a T2
call in `chat.modeDirect` ("Auto") with nobody to ask is refused at the hub's door (audit approver `none`, effect receipt `refused`), the other refusals
inside the run; T3 tools stay out of the snapshot outside `chat.modeBypass` ("Allow all") (`SNAPSHOT_MAX_TIER`). Offline:
`core/tests/agent/test_permission_cards.py`, `core/tests/background/test_questions.py`,
`core/tests/background/test_unattended_matrix.py`. Not covered: the denied digests are not written to a task's
continuation, so a task resumed after the core restarts can ask about a refused call again.

## A yes, a no, a Stop and a delete end the turn they were meant for (R-ASK-MEMORY-01, R-ASK-OPEN-01, R-STOP-CLI-01, R-YES-RUN-01, R-STOP-RETURN-01, R-DELETE-QUEUED-01)

`AgentService._reply_without_memory` finishes a `chat.modeAsk` ("Manual") reply whose memory card got a no, ran out, or got a yes after it ran
out, with the reply's memory edits dropped; `_resolve` and `_expire` fall back to the denied or expired phrase only when
the reply has no text. Every approved card goes through `_resume_narrated`, which registers the work in `_inflight`, so
`agent.cancel` ends it and its failure ends the turn through `_failed`; `_resume_computer` keeps the whole resume of a
desktop yes inside its `try`. `ComputerRun._open` asks `computer_confirm_open` when `gate.mode_asks` says so and hands
the approval to `AgentService._open_for_run`, which checks it with `check_for`; with no approval it passes the gate's
`check`. A CLI brain drives the desktop itself: in a quick question `take_snapshot(desktop=True)` offers it
the presence tools, and `AgentService._drive` feeds each call into one `ComputerRun(driven=True)` per turn (`drive`,
`_driven`), which runs the same gate, app question, owner-step look and owner rules as a run with its own model and hands each
result back (`Stepped`). A desktop question parks the CLI turn (`Stop(WAITING)`), `_resume_computer` carries the answer
into the same CLI call, and `_end_desk` ends the run with the turn; `_settle_unheard` cancels a loop that was waiting on a
stopped desktop question and restarts the conversation's drain. `_history_stop` collects the withdrawn queued messages first; the steps after it are best-effort
and logged. `_delete_turn` treats a turn the queue already claimed (inbox state `started`) as running and cancels its
session, so the drain's `_execute_ask` returns before the model is asked. Offline: `core/tests/agent/test_memory_turns.py`,
`core/tests/agent/test_plugins.py`, `core/tests/computer/test_run.py`, `core/tests/computer/test_operate.py`,
`core/tests/computer/test_harness.py`, `core/tests/agent/test_inbox_recovery.py`, `core/tests/agent/test_conversations.py`.
Not covered: a real desktop and a real CLI brain.

## Release gates and fault points (R-GATE-01, R-GATE-02)

`evaluate/harness_live.py` scores each `--harness-live` cell from what the run records: `PlanTransport` adds the usage
of every request from the third of each conversation (its `session`) on to `steady`; `score_scenario` times each
`agent.ask` or `rooms.send` to the next turn, progress, member, report or room notification (first activity), reads
`turn_tool_events` for runs of three identical calls and results (`repeated_runs`) and `owner_questions.result`'s
`by_member` against `worker_tasks.from_member_id` (`wrong_answerers`); `tool_receipts` skips refusals and calls not
made (`worker/loop.py` `REFUSED`, `NOT_MADE`) and pairs an error with a success of the same tool and scope at most three
calls later. `measured` sums the run, `missed_thresholds` applies `harness_thresholds.json` and compares with
`last_report` (the newest earlier `runs/run-*/scorecard.json`), and every scorecard prints the `not_measured` entries
with their reasons. The default model is `@chatgpt:gpt-6-sol?effort=medium`. `core/tests/architecture/fault_points.json`
lists each fault point of the standard with its end state and tests, or its open reason, and the tests of each P0
requirement; `test_fault_points.py` fails on a test that no longer exists. Offline: `core/tests/evaluate/test_harness_live.py`
(fake run records, a scripted plan model, no account) and `core/tests/architecture/test_fault_points.py`. Not run: a live
plan run with the new thresholds, which runs by hand before a release.

