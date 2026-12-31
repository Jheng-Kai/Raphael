# Automations

## Raphael's proposals and tasks

R-PROACTIVE-01 to R-PROACTIVE-13 (there is no 09) and R-PROACTIVE-UI-01 to R-PROACTIVE-UI-05. Raphael's header is a slime's
pill with three tabs always shown beneath it (the feed, which is the conversation itself, then proposals and tasks), and Raphael
has a button of its own in the sidebar's top row, just before search: its slime alone in a circle as large as search's and the
plus's, with its name as a tip. On the folded rail it is a square at the head of the faces, and in a Mac window it stands there just
below the window's buttons that macOS draws at the top left; the account menu has none. The button is Raphael's face and nothing else: the face moves while it works, and its light is a slime's (what
waits, a failure, a finished task, something new). Each idea ends with Start (Add for a routine) and ⋯, always visible in the
same columns as Done and Delete in Tasks. One face has no count. Grey words name a routine, the need for a new slime or the
number of slimes when two or more take part. Skip and Not interested slide the idea out of the list and the feed at once.
A proposal made in conversation has a card there. Background proposals wait in Ideas. Starting from the row, preview or
card keeps the current view and reading position. The preview closes. A row slides away immediately (no motion under
reduced motion), independently of other starts. A failed start restores it in place and shows the error.
A task has one card in the feed, on the visible proposal or starting reply when present, otherwise in a quiet turn by
itself. A card in a slime's own chat stays there too. The whole task card opens the conversation. It keeps the idea frame,
title and space for the reason. The state and goal change in place to the waiting reason or the outcome.
The state mark stands at the end, where Start stood, with no tile around it. Three moving dots turn still and orange when the task needs the owner. A result gets a tick which pops once if it arrives
on screen. Reduced motion keeps both still. The header, card and Tasks row count steps only for several steps in progress.
The result stays in the task's conversation. Only that conversation gets the unread mark and the result's one finished
notice. Each wait gives one needs_input notice when enabled. Neither adds a feed message. The sidebar remembers results
seen in Raphael's space across restarts. A new result while reading Ideas or another task lights Tasks until Feed or Tasks
is shown, with the orange waiting dot taking priority.
Raphael's header keeps its face and name above the task's title and state. Press that line to open the checklist at any time.
While a task with several steps works or waits, the checklist also stands last in the thread and folds into the header when
finished. A single step has no checklist in the thread. A slime's step shows its 20 px face and name alone. Raphael's own
step has no heading. The step's words, files, pages, cards and working face stand there, words typed there reach it and Stop there
ends the step, and the Computer tab shows that member's own screen. The same member can work in any number of task conversations
at once while its own chat stays open, with greetings, replies and Stop independent of each task. The status list opens a
running task beside the member's face. The brief lists every other task with a running or waiting step as untrusted
data and directs the member to use a separate git worktree for a shared repository and report its location if created (R-PROACTIVE-13).
The member completes and checks the work, reports ordinary choices and respects read-only instructions. It shows the
finished work before an outward or irreversible act and asks once on the act's own card or with ask_owner. Start and an
answer leave all permission checks in force. The brief and patrol read without acting and propose complete work.
A waiting card stands at the end of the thread above the working face, below the checklist when present. It may show a new slime to create, a stuck step to hand on or a member's own permission question; a question, an app to connect or a secret
has its card on the step's own line. When every step is done Raphael writes the result as a message in that conversation, and the task waits for the owner to
look: only their Done finishes it. In the tasks tab a row is its slimes in one picture, its title and where the task is in words (who does
which step, what it waits for, or what came of it); a result to look at has that Done in its row, and every row has its Delete, which stops
a task at once and removes it with its conversation.

Every slime can do all of this too, on request, in its private conversation (`task_manage`: list, read, start, skip, dismiss, like,
mark done, hand on, delete), under the usual approvals; nothing of it is offered to a run nobody is talking to.

After a restart each interrupted step or result resumes in its own task with the same member. The panel lists
the two built-in routines, the patrol made switched on and the brief switched off, with a switch each and no number to tune; a row opens to when it runs and its
instructions, in the app's language. The first patrol comes a minute after the first conversation pauses and leaves a few ideas to begin with, and
connecting an app brings the next one within a minute. A brief or a patrol that starts by itself is not seen while it works; with nothing new it leaves nothing in the
conversation, no unread dot and no notice, and with something new or a failure it is shown like any routine's run. One due with the
brief leaves the word to it. Nothing greets the owner for coming back.

How to get to it: press Raphael's slime beside search at the top of the sidebar, then a tab; a proposal's row or its card in the feed opens its preview,
Tab reaches Start and ⋯, and Enter acts on the focused row or button alone. The row's ⋯ or a right-click offers the like,
Skip and Not interested. A task's row or
its card in the feed opens the task; the task's line in the header opens its checklist; a task's row has Done, once there is a result, and
Delete; the line at the end of the tasks tab opens the done ones; the face in the header opens the panel, where a built-in routine's row
opens its instructions.

```powershell
npm run look -- proactive-feed proactive-entry-away proactive-entry-rail proactive-ideas proactive-row-start proactive-idea-preview proactive-feed-idea proactive-idea-new-member proactive-idea-new-start proactive-single proactive-idea-start proactive-idea-like proactive-idea-skip proactive-idea-dismiss proactive-running proactive-needs-member proactive-member-create proactive-member-decline proactive-question proactive-question-allow proactive-question-deny proactive-stuck proactive-reassign proactive-elsewhere proactive-review proactive-result proactive-finish proactive-delete proactive-tasks proactive-tasks-look proactive-tasks-ended proactive-page proactive-back proactive-routine proactive-routine-accept proactive-suggest proactive-details proactive-builtin-off proactive-tabs-narrow proactive-slime-unchanged --theme both --width 1120,720,1920x1080
```

The fixture is the mock IPC's own (`variant.proactive`): made-up proposals, tasks, steps and members, and no core,
model, scheduler or connected app runs. `proactive-align` measures the waiting card's left edge against the checklist
above it, and fails on any difference of half a pixel or more.
`proactive-feed` checks the waiting card in place. `proactive-single` opens the one step from the header. `test_dispatched.py` checks the notices and unread marks across three questions and a stuck step.
`proactive-row-start` starts three ideas from their rows and checks that Ideas stays open, Tasks counts them and two steps share a member in separate conversations.
`proactive-idea-start` checks the original idea card after Start. `proactive-result` drives a running task to its end and checks the header, Raphael's result and the checklist the header's line opens;
`proactive-finish` presses Done and `proactive-delete` Delete in a task's row. `proactive-page` opens a page inside a task and checks that one back button is left.
`proactive-slime-unchanged` checks that a member working in a task keeps its own composer open and its header has no tabs. Core behaviour (proposal limits, the steps' order, the next member after a failure, approvals, deleting a task, the written result, a run cut off by closing the app, the built-in
routines made once, the patrol switched on and the brief off, their words and their silence without a model) is in
`core/tests/proactive/test_proactive.py` and `test_proactive_rules.py`, what a slime does with them for the owner in `test_task_manage.py`, six concurrent tasks and a member's own chat in `test_dispatched.py`, and `test_app_wiring.py` runs a task and a patrol through the
real background engine with the offline model (`core/tests/background/test_silent_routine.py` has the endings of a run that may stay
silent); a PNG cannot prove any of it.

## Routine places, sign-in refusal and precheck

Core behaviour only; no screen changed (verify with the pytest files named in each rule, not with `look`).
R-ROUTINE-11: two routines can run at once, with starts on the same CLI spaced apart. A member's own background work and
routines run one at a time, independently of other members and task conversations
(`tests/background/test_routine_places.py`). R-CLI-SIGNIN-03: a routine that would start on a subscription CLI that has
just refused its sign-in ends unstarted with the same cause sentence, and the existing sign-in button of R-CLI-SIGNIN-02 is
under it (see [Conversation](conversation.md)). R-ROUTINE-10: a routine's optional `precheck` (a read tool the scheduler
calls with no model; an unchanged result skips the run quietly, no turn, no message) is in `routine_create`'s schema (changed by `routines.update` and `member_routine_update`) and in
`routine_view` as `precheck` and `last_skipped` (`tests/members/test_routine_precheck.py`), and compares only with a run that did not fail (R-ROUTINE-12); the read-only routine view does not draw
it yet. R-CAL-01: the app has no calendar of its own and members have no tools for one (`tests/test_no_calendar.py`); the Google Calendar tools stay (`tests/test_connectors.py::test_google_api_routes`). Update this map if the routine view starts to show
a precheck or a skipped run.

## Routines are read; their members change them

Every routine setting is made through an agent, and the owner can read all of it. There is no routine editor:
a routine opens to read (`routine-view.ts`: its name, when it runs, who runs it, its instructions, no field and no
footer) from the member panel, Raphael's two built-in ones included, and a conversation's receipt. A routine is made, changed,
tested, paused for good or deleted by asking its member in the conversation (the routine tools; the member explains
webhooks, tunnels and event filters there). The member panel has no plus; a routine row keeps its own switch, inside the row's one lit surface. Under its trigger an event routine's row
gives the two check times a line each, and a failed routine's row gives its error two lines at most (the view has all of it).

```powershell
npm run look -- details-routine-view details-routine-hover routine-sentence context-menu-routine panel-routine-row --theme both --width 1120,720,1920x1080
```

`routine-view` checks the dialog holds nothing to change; `routine-row-hover` that the switch stands inside the lit row. The sections below
that describe the editor's rows, menus, test runs, webhook and tunnel cards are history: their scenes were retired with
it, and the core contracts they cite stay.

## Routine runs that tell the truth

R-ROUTINE-QUIET-01 keeps the working face for a personal routine. A successful quiet check leaves its date and outcome on the routine page and no message or unread dot. A corrected step clears its own failure, and a successful change can finish quietly.

R-ROUTINE-APPROVE-01 puts eligible reads, connected changes, commands and file edits under the report. Each stands on a card of its own that allows one exact call or declines it. An answered card leaves; one that ran out leaves a quiet line. No task waits for the decision. The continuation reports below the earlier run and keeps its earlier outcome intact. Check the full path and change or the command and its folder before allowing it. In Auto, a local change outside the work folder needs a press for this one action. Changing a target invalidates approval. A T3 action always needs a press. An uncertain result is shown without a retry.

Check a routine that needs approval for two actions in the same app. Read a separate card for each eligible action without any added explanation. Calls without a card give a way to ask for another try. Check that files, commands and the member’s computer have plain names in every language. A call that no approval could open adds no line of the app's own (R-PERM-MODES-02). A report already explaining the obstacle gets no extra line (R-ROUTINE-05).

A run is done only when it did its work (R-ROUTINE-05): a refused step or a missing page makes it failed, with its reason on
the routine (`last_error`, `last_failed`) and in the member's conversation. The read-only routine view says so as a status with
a dot (`routine-view-failed`), the dot and red on the reason alone, with an event routine's two times as a quiet paragraph above it, and a routine that is running shows the member's working line in its conversation, with no owner
bubble for its instructions (`routine-running`, R-ROUTINE-08). Existing consumers: `routine-sentence` (a failed run's line and
the same view), `details-routine-view` (a routine that works has no status line).
A later good run, also a run started again, clears the reason, and a run that broke in our own code keeps its exception type and
frame locations in its run record (R-ROUTINE-FAIL-01); offline evidence is `core/tests/members/test_routine_health.py` and
`core/tests/background/test_outcomes.py`, with no scene (nothing is drawn differently).

A routine's run reads the team without a card (R-ROUTINE-09; a health check that reads many members must not raise a card for each one, or its runs time out and are
cancelled): `member_manage` reading actions (a member's routines, skills,
commands, settings) are T1 and wait for nobody. Every change a run makes to the team keeps its exact-action card, and a
destructive one its T3. Core only, no screen: `core/tests/members/test_routine_reads.py`.

```powershell
npm run look -- routine-view-failed routine-running routine-sentence details-routine-view --theme both --width 1120,720,1920x1080
```

`routine-view-failed` checks the failed state has words and a dot and the dialog still holds nothing to change;
`routine-running` that the live working line is there and no `.owner-message` is drawn for the routine's instructions.

## Calm conversations

See [Conversation](conversation.md#calm-conversations) for R-UI-101/R-CLI-07 and the selected matrix. Routine origins name the routine inside its reply, with its read-only routine view as the target. Failures appear once; rerun shares reply/copy actions. Public work receipts collapse into reply detail; owner cards retain their behavior. This supersedes older transcript trigger-chip and between-message receipt descriptions.


## Routine guard reasons

R-ROUTINE-01/02 share admission across schedule, event and webhook execution.
The existing member details row shows the localized rate/absence reason for
scheduled routines too. A 30-day absence pauses work until explicit re-enable.
See [Daily work](daily-work.md) for limits, receipts and offline/native boundaries.
Follow-up 1 authorizes this representative row/editor rendering:

```powershell
npm run look -- routine-guard-reason --theme both --width 1120,720,1920x1080
```

Inspect the full-size paused reason in both themes/all sizes, comparing its
existing row, icon and typography with ordinary routines and event error rows.

R-RT-07: after the core resumes ticking, a timed routine catches up at most once within twelve
hours, even if an older pending slot was already outside the window. The schedule cursor advances
with a durable slot that can resume after interruption. Manual and scheduled admission commit
the run, turn and linked task together. Restart keeps scheduled tasks available while their slot is within the twelve-hour window; an older
queued scheduled run is skipped like an unclaimed slot past the window: its task and turn end cancelled with no error turn, the
slot records `outside_window`, and no run row is left to count toward `max_runs` or light the failure light, `last_run_ms` returns to the previous real run, and a routine
that run had taken to its limit gets its next slot again at the next tick. A one-time routine missed that way is deleted and leaves one notice in its member's private conversation. A queued manual
run can resume within the slot length of its routine, which only a routine that repeats every few
minutes or hours between a from and a to time has; every other routine uses 24 hours. An older manual run ends as interrupted with the `stale_queue` reason.
Restart finishes the run history when an interrupted task has already ended its turn. The scheduled
time and actual start stay separate. Run history returns the stored
reason codes for skipped slots.
The saved timezone sets the first weekly slot, and a failed run leaves the following slot scheduled. A routine moved while its check looks runs at the new time only (R-RT-10, `test_routine_changed_meanwhile.py`).
Core coverage is in `core/tests/members/test_routine_recovery.py`, `test_routine_guards.py`,
`test_routines.py` and `test_routine_precheck.py`.

## Routine windows

An every routine may have from/to, for example every three hours from 08:00 to
23:00 (R-CAL-02). Member rows say the interval and window. Migration 54 merges
eligible historical daily rows.

## Connected-app event routines

A routine has exactly one of schedule or when. In conversation, the existing
routine_create/update tools accept a connection id, its observed read tool and
arguments, an array/id path and a narrow exact field/value filter. A member must
ask the owner for a sender/channel when the request is too broad. The first poll
records old items without running them. Checks use the production tool gate with
no model, every three minutes, exponential failure backoff up to one hour, and at
most five new tasks per successful poll. Pending matches survive restart even if
the next tool result does not contain them. A missing/revoked connection or read
permission stops the routine and names Settings > Connections in its conversation
and row. The shared editor offers the existing connection repair entry.

The member's existing routine list shows scheduled and event work together, with
the same switch/menu. Event rows and their shared editor show the readable filter,
last checked and last fired; editing the exact filter establishes a fresh baseline.
Event row details wrap so that the exact match and both times remain readable;
last checked and last fired each start on a separate line, including in the editor.
the additional lines justify their greater height compared with a clock row.
The event editor shows its one fixed member and uses the shared centered dialog
placement: it has no schedule chips or expandable schedule fields. The clock
editor retains its existing top placement for those expanding fields. Both use
the same dialog width, typography, fields and footer actions.
The read tool and arguments are selected by the member, never edited as raw JSON
in the window. The baseline note is essential to explain why old mail does not run.
Each matched item enters the existing
background engine, attributed to its routine in the member's thread, wrapped and
marked as untrusted external data. Polling itself cannot write or send anything.
A dedicated inbox address needs a mail service and remains out of scope (W21).

```powershell
npm run look -- routine-event-row routine-event-profile details-routines --theme both --width 1120,720,1920x1080
```

Inspect all contact sheets and event full-size images, comparing row switches and
editor actions with details-routines and automation-edit at the same width/theme.
Core contracts: core/tests/members/test_events.py,
core/tests/members/test_event_harness.py (API and CLI create/list/update),
core/tests/brain/test_db.py (migration 49 schema parity). The frontend edit contract
(member-profile.test.ts) was retired with the routine editor.

## Sub-features

Routines: once, daily, weekdays, weekly, monthly and every schedules (an every window can be kept to chosen days of the week), connected-app event triggers and
webhooks, set by the member when the owner asks; the window reads them, and a routine's switch in the member panel turns it on or off. A once time must be in the future (up to 120 seconds past still runs); the member turns a relative time into a date and time and says it back, and a once routine is deleted as soon as its run ended or its slot was skipped: the result or the reason stays in the conversation, where its name is then plain words. The app has no calendar of
its own (R-CAL-01): an event goes on the owner's Google Calendar through its connection, and an old
calendar receipt in a conversation keeps its words with nothing to open (`event-calendar-line`).
Keep awake (`auto.awake`, "Stay awake") is a switch in Settings › General (R-COPY-05).

## How to get to it (user POV)

Open a member's details panel for its routines; a routine's receipt in the conversation opens the same
read-only view. Settings › General holds the keep-awake switch. There is no Automations or Calendar entry.

## Driving it with look

```powershell
npm run look -- details-routines details-routine-view routine-sentence routine-event-row context-menu-routine panel-routine-row event-calendar-line --theme both --width 1120,720,1920x1080
```

For scheduling work extend scenes through save/reopen and assert fixture records.
In an authorized isolated native run, schedule a harmless task, observe its actual
due-time execution and persisted accounting, disable/delete it and verify it does not run again.

## Gotchas

Time is fixed to 24 October 2026, Asia/Taipei.
Mock routines never execute jobs or OS wake behavior.
A PNG cannot prove scheduler reliability. The old separate run-log UI is
gone; Usage retains aggregate summaries and CSV only.

## UI audit regression coverage

The rendered audit rejects mismatched controls in one schedule column.

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.

## Leaving a deleted routine

R-UI-47: confirming deletion in an open routine editor closes it, refreshes the
list and shows the existing localized named success toast. The journey
continues through confirmation to the returned page, instead of ending at the
confirmation dialog. Saved routines removed in member details also refresh the
list and show the shared success notice.

(Its scenes were retired with the routine editor.)

## Moving routine triggers

Rules R-RT-01 through R-RT-05 extend the existing editor, with no new page. Monthly saves a date 1-31 and clamps per month. The ordinary interval menu includes 5/10/15/30 minutes with the same window. A scheduled slot is consumed while that same routine's preceding task is queued/running/waiting. Migration 55 leaves saved routines intact and snapshots each new run's trigger for its transcript button.

Webhook details show a loopback address, a masked vault secret and explicit show/copy controls. The address is local to this PC; outside services need an owner-managed tunnel. SettingsStore remembers the loopback port. A free saved port is reused after restart; only address-in-use selects a new port and shows an update notice in details. Send the exact body's HMAC-SHA256 in X-Raphael-Signature: sha256=<hex>. The body is capped at 256 KB, rate limited to one admission per 10 seconds per routine, wrapped as untrusted data, and skipped while that same routine has live work. No provider, real vault, public socket or native acceptance is exercised by fake-stream tests.

The catalogue offers only ACTIVE connected toolkits from the supplied slug inventory, never preconfigured result paths. One ordinary gated read at pick time detects the first object list with a common identity breadth first, continuing past unidentified arrays such as Calendar defaultReminders before items. Each entry carries verified small arguments. Owner and member share routine_list detection and create the identical ordinary when; first poll remains baseline-only. Empty/wholly unidentified/failing reads retain the selected event with a visible localized retry. GitHub repository and Slack channel are plain inputs, validated by the read call. Calendar and Gmail observed wrappers use synthetic items; other toolkit upstream fixtures are explicitly unobserved. No provider acceptance is claimed; dictionary order is not normalized or guessed.

Selected matrix: every automation-*, routine-event-*, plus routine-sentence and details-routines, both themes at 1120,720,1920x1080. New scenes: automation-monthly, automation-minutes, automation-event-pick, automation-event-none-connected, automation-webhook, automation-webhook-reveal, routine-sentence. Inspect all contact sheets and full-size monthly/minute editors, empty states, both masked/revealed hook cards and transcript. Compare editor controls with automation-edit, switches and sentences with details-routines, and secret controls with the existing masked secret card.

Existing pins updated: member-profile.test.ts recurrence count grows from five to six; test_db.py latest version/schema includes the appended trigger snapshot. Existing event and window protections remain. Targeted core and UI tests fail before their changes.

This extension supersedes the earlier centered event-editor placement: all routine editors share a top-aligned, horizontally centered dialog. The outer scrim scrolls as one page; the form and member choices have no inner scroll panel. This prevents flex shrink or vertical recentering from moving the clicked recurrence control as its fields change.

Additional affected consumers: automation-offer shares the same sentence in a suggested routine. routine-sentence-event retains the existing waiting owner-question card and routine-sentence-webhook retains a failed run. Each transcript scene opens and closes its exact routine before capturing the transcript. Compare automation-webhook with mcp-proposal-secret at matching theme/width: both use the existing field/sc-field, lock icon, masked input and shared small buttons. The generated secret is read-only and has Show/Hide/Copy instead of the provider card's owner-entered key and Save. Copying an unchanged value preserves the existing form DOM.

The automation-offer scene uses the existing Ctrl+N new-member shortcut. The offer matrix does not prove the narrow sidebar plus route. The shared key driver releases Control even if dispatch fails (driver.test.mjs).

```powershell
npm run look -- routine-sentence routine-sentence-event routine-sentence-webhook automation-offer --theme both --width 1120,720,1920x1080
```


## Review fixes

The event-pick scene selects, reads, creates once, and reopens the saved condition, and does not pin an empty catalogue. event-undetectable retries without saving. Repository/channel scenes exercise the shared plain-input row. webhook-address-changed explains the working replacement port. The existing no-connected, manual filter, masked/revealed secret and transcript scenes remain representative consumers.

```powershell
npm run look -- routine-sentence-event --theme both --width 1120,720,1920x1080
```

## Real-account review fixes

R-RT-04/05: Gmail requests twenty items with payload and verbose output off. Calendar discovery samples ten existing items without updatedMin; its saved event carries optional since={arg:updatedMin,format:iso} and polls fifty items from the last check that worked minus five minutes in UTC, fourteen days back at most (R-RT-09). Empty windows succeed quietly. Other catalogue entries use the supplied small arguments and newest-first options where available. Core tests cover fixture sizes against the 50,000-character result limit, real Calendar field order, text/structured numeric envelope paths, first-poll baseline, new-id-only dispatch, unchanged legacy arguments and truncation refusal. These are synthetic fixtures, not real-account acceptance.

The new automation-event-calendar scene uses the same event form as Gmail: pick, create once, then reopen. Its check preserves the ordinary detected path, small arguments and moving window without exposing them in the UI. Selected scope is all six automation-event-* scenes; the UI appearance is unchanged.

(Its scenes were retired with the routine editor.)

## Cold Calendar catalogue review

R-RT-06: event discovery and polling ensure the connected Composio toolkit's cached catalogue before classifying its read. The fake HTTP integration uses GOOGLECALENDAR_EVENTS_LIST with readOnlyHint from a cold cache and after clearing process caches to model restart. Startup catalogue failures back off without disabling or adding error turns, then recover. Loaded createHint and missing tools still stop with the existing localized message. A shared deadline includes catalogue loading and reading; other connection kinds never fetch a toolkit catalogue.

Their scenes were retired with the routine editor; `core/tests/integrations/test_event_routines.py` proves cold-catalogue ordering through the production gate.


## Manual tests, saved zones and trigger recipes

The shared routine editor and both existing member row menus offer Test once.
`routines.run` sends the saved instruction through the existing worker and history
of the owning member. It shares R-ROUTINE-01 admission and normal worker spend.
An explicit test can run a paused routine without enabling it or advancing its
next scheduled occurrence. Pending state survives closing/reopening the editor;
confirmation remains running until the history row has a finished timestamp.
Readable refusal and recent running/success/failure rows stay in the editor.
The empty list asks the owner to create a routine in the conversation, retaining
its existing add button.

Schedule JSON stores an IANA `timezone`. New editor schedules use General's
preference or browser detection. Member owner-viewing reports pin legacy unzoned
schedules before following a changed PC zone. Existing saved zones survive
preference changes, edits and restart. The scheduler
uses that saved zone. Nonexistent DST wall times are skipped, and refused for a one-time routine; ambiguous wall
times use the earlier occurrence once. Test spring/fall, sparse weekly/monthly
DST gaps, preference changes and later owner zone reports.

Sentry and PagerDuty recipes show their respective JSON paths and URL/key setup.
The existing loopback listener also accepts Authorization: Bearer with its vault
key, retaining HMAC compatibility and existing admission/untrusted-data gates.
A user-managed HTTPS forwarder is required for external delivery. Sentry signature
verification belongs at that forwarder; no tunnel or cloud endpoint is provisioned.
Slack's existing selected-channel read optionally adds a literal text substring
(including a raw <@USER_ID> mention); it retains baseline, deduplication and gates.

Selected rendered matrix (synthetic fixtures and IPC, real app entry):

```powershell
npm run look -- routine-when-words routine-empty-words routine-zone routine-zone-search routine-zone-saved details-routines --theme both --width 1120,720,1920x1080
```

Inspect every contact sheet and relevant full-size editor, row menu, conversation,
settings/search, history and recipe image. Compare editor controls with automation-edit,
member rows with details-routines, and General's timezone control with its existing
size control at matching theme/width. Run judge on the same selected run, or record
missing external references as blocked/SKIP. The brief skips full verify/core suites;
fake acceptance does not prove native, live brain or provider delivery.

Targeted contracts: test_routine_test_run.py, test_schedule.py, test_routine_guards.py,
test_events.py, test_event_catalog.py, test_event_harness.py, test_webhooks.py,
test_settings.py; timezones.test.ts,
member-details.test.ts, routine-sentence.test.ts,
settings-view.test.ts, agent-members.test.ts and look audit/app tests.


## Owner-provided external webhook tunnels

R-COLLEAGUE-05: Edit a saved webhook routine > External URL. Choose Tailscale Funnel, Cloudflare Tunnel or ngrok, copy the exact command and run the already-installed tool yourself. Paste its HTTPS URL and Test external URL. The PC-on reminder stays beside auth choices. Explicit key generation rotates the key; copy uses the displayed value and closing clears it. HMAC and Bearer share the existing receiver.

(Its scenes were retired with the routine editor.)

The self-post uses a short-lived authenticated nonce and must reach this exact hook without executing its work or consuming admission. Private addresses, redirects, credentials and unrelated endpoints fail. Fakes prove these boundaries; no tunnel, public network or live form service is started during offline checks.

