# Group chats and folders

## Generated names

Open a new group with a long chief name, then add members. A combined emoji or accented character at the limit stays whole or is omitted along with any trailing separator. A typed name stays when participants change (R-ROOM-NAME-01).

## Saving a group

During creation or a participants or roles update, try a second submit, changing a member, Cancel, Escape and Close. The choices wait for the reply. On failure the name and draft choices remain, the chief stays fixed and retry is available (R-MEMBER-SAVE-01).

## Room cards, side-thread pages and the composer's voice (R-ROOM-15, R-ROOM-16, R-COMPOSER-02)

- `mountConversationCardActions` (rooms and side threads) sends pairing, template, computer-suggestion and bot-link buttons
  through `chatCardAction`, a failed connection's settings button to the connection settings, and a computer run's
  permission (`data-source="run"`) to `permissionAnswer`. Other permission cards are drawn with their buttons off in a room
  (`conversationCardsHTML`), since the room's background question list answers them. A computer suggestion whose setup
  needs the container engine installed is only passed to the core.
- Retry on a key that failed to save focuses its field, the key still in it, so it can be checked with the eye and fixed.
- A room's side thread mounts the page host (`mountPages` in `room-thread.ts`), so its page cards load. Drag a file onto a reply. Only the side thread shows the drop target and takes the file. Close and reopen the thread, room and private conversation in turn. Each closed target loses its overlay and listeners and the next drop adds one copy.
- Use the shell microphone in a group and a thread (R-MP-06, R-VC-05, R-VC-06). Leave during listening and come back.
  The meter moves to the emblem and back. Stop and change groups during recognition. The draft belongs to its starting
  group or thread. Repeat with Send. Delivery waits for files and keeps its quote. A page draft waits for Send.
  Exercise `group-words.test.ts` and `group-chats.test.ts`.
- Dictate in a working room and thread with words and a picture already attached. Check the microphone beside Send or Stop.
  Work starting during setup, listening or recognition leaves the recording alone and the combined draft sends once.

Offline checks from `app/`: `npx vitest run src/main/conversation-card-actions.test.ts src/main/group-chats.test.ts
src/main/chat-composer.test.ts`.

## No listener; a reply that does not finish is a status line (core)

R-ROOM-02.

- Nothing asks a member beforehand whether it will speak: `members/exchanges.py` has no `listen`, and
  there is no `Router.room_listener` or CLI listener. An @ or a reply to a member's message goes to
  whoever it names. A message that names no one goes to the room's default responder first (the chief,
  a saved member, or everyone at once), and every other member then reads that answer in a speech turn
  of its own and speaks or replies exactly `(pass)`. Each member costs one model call per message.
- A member the owner names may not pass: its turn says so, and a pass that started no work is the
  blocked reason `no_reply` (`rooms.intentBlocked` with `rooms.blockedNoReply`: "<name> couldn't reply: Gave no answer"). A colleague's @ may still be passed.
- A pass in any usual form (`(pass)`, `（pass）`, `Pass.`, bold, code) leaves nothing: no bubble,
  preview, side-thread count or line in a colleague's transcript. Words before a trailing pass stay.
- A reply has no total clock. `ROOM_STALL_S` (180 s, `background/service.py`) is its no-progress window:
  every CLI event, model reply or tool result starts it again, each model attempt has all of it, and a
  chosen wait before the next attempt is no stall. An attempt that hears nothing for the whole window
  ends the reply (`limit_time`, shown as `stalled`, `rooms.blockedStalled`: "No progress for too long") with no retry and no wrap-up call. A
  room reply rides no outage out (no patient waits), and the worker keeps only its default net for it.
- A reply that does not finish is its status line (the blocked intent) and nothing else:
  `rooms.messages` lists no bubble for a failed, cut-off or incomplete reply, and an exchange a failure
  stopped gets no close-out in the chief's name (the owner's Stop and the reply budget keep theirs). A
  message whose speakers were never chosen still names the default responder that did not answer (a
  budget stop, say), and speech a restart cut off is a `restart` line that does not run again. The
  provider's or the CLI's own words stay in the task's private record; the exchange logs only the kind.
  The line is a size larger (`--fs-sm`) and a step darker (`--text-2`, the name in `--text`) than the quiet event
  lines, still one centred line: the owner needs to see it, so it must not read as small
  and faint.

## A delivered report keeps its digest round across a stop (core)

R-ROOM-14. `BackgroundService._deliver` asks for the report's digest round (`RoomExchanges.digest` with
`in_transaction=True`: the `room_digest_requests` key, the queued exchange and its reply intents) in the same write
that marks the outbox event delivered, and schedules the room after the commit. A core that stops between the two
still has the queued exchange, and `RoomsService.start` drives it. Evidence:
`core/tests/background/test_room_meeting.py::test_a_report_delivered_just_before_the_core_stopped_still_gets_its_digest`.
No screen changes.

## A room stops a spiral by itself; length is no error; a CLI member keeps its session (core)

Without these a long meeting fails for length again and again and nothing stops it. R-ROOM-10 to R-ROOM-13, R-MEM-11. No screen changes: the one new line is the existing close-out
bubble (`kind: wrapup`) in the chief's name, the only words a failure puts in the room.

- What a reply is given of the discussion follows the model's window (`fresh_budget` of `effective_window`, R-CONTEXT-07) as well as `ROOM_CONTEXT_CHARS`.
  A message that must be there and alone outgrows the window is left out and says how long it was.
- `RoomExchanges.breaker` reads the thread's replies since the owner's last message: 3 failures in a row of one cause
  (overflow, provider, refused hand-offs) stop the room (`reason: circuit_open`) and `RoomsService._breaker_notice`
  posts one line, in the owner's language, once. A pass neither counts nor breaks the run. The owner writing in the
  thread ends it.
- Hand-offs from a room: at most 6 for a reply and 24 for a thread between two owner messages; the same work for the same
  colleague under another stage_id is the stage conflict (`TaskStore.accept_handoff`).
- A CLI member's reply resumes its own native session for the thread (`room_cli_sessions`, migration 79,
  `background/cli.py RoomCliSessions`) and is sent only what is new; the team, the members and the board are sections
  sent again when they change. `room_thread_summaries` holds the thread's rolling summary (`members/room_summary.py`),
  folded after the discussion rests, and given to a renewed session before the newest messages. At the threshold a CLI
  that summarizes itself is asked to do so in its session first (`summarize_session`, R-CONTEXT-08); a session it does
  not summarize is renewed.
- Memory passes (`reflect`, `consolidate`) and the conversation's fold are asked again with less when the model says
  the input is too long, skip an item that alone is too long, and never block: a fold that cannot be written is covered
  without a model (`Conversation._fall_back`).

Offline evidence: `core/tests/members/test_room_breaker.py`, `test_room_length.py`, `test_room_summary.py`,
`core/tests/background/test_room_handoff_bounds.py`, `test_room_sessions.py`, `core/tests/memory/test_length_is_no_error.py`.
Not proven offline: a real CLI resuming a real session by its id in a room, and a real model writing the summary.

Files travel with the work (R-DELEGATE-07): `handoff`, `room_post` and `ask_member` take `files`, up to 20 numbers or IDs
of files of the sender's conversation. All are checked before anything is sent, so one file that is not the sender's
refuses the whole call; the grant is stored in one step with the hand-off's task, the room message or the question (it follows the task to a
rerun or a moved turn, and a question's own exchange sees only the files passed to it), and the receiver
lists the files with its earlier files and takes one onto its computer with `attachment_to_computer`. A room speaker is
offered that tool only when the thread holds files (R-ROOM-01). Offline evidence: `core/tests/background/test_handoff.py`,
`core/tests/members/test_rooms.py`, `core/tests/members/test_answering.py`.

Offline evidence, written first: `core/tests/members/test_room_turns.py` (all 24 failed on the old code)
and `core/tests/background/test_room_attempts.py` (2 of 5 failed; the other 3 guard what already held),
then `app/src/main/group-chats.test.ts`. Scenes:

```powershell
npm run look -- room-reply-status room-mention-blocked room-discussion room-concurrent-replies room-routing-fallback --theme both --width 1120,720,1920x1080
```

Not shown offline: a live room on the installed Claude Code or Codex where a reply takes longer than
60 s; only a live run on the owner's brains shows it.

## Room CLI permission callback (core)

R-ROOM-01 / R-CLI-07: Claude Code's permission-prompt callback `approve` remains mounted
beside the four speech tools after every MCP catalog refresh. It is a permission decision,
not an additional room action. Permission for an offered Raphael/computer MCP tool admits
only that call to its existing context-specific gate; a board read needs no owner prompt.
Unknown tools, callback recursion and wrong server namespaces are denied. Native shell/file
actions remain denied in speech, including bypass mode, with guidance to hand off private work.
Private/background tool execution still uses exact owner cards and existing protected-data rules.
Codex uses its native permission callback; Antigravity permits only configured MCP servers in
print mode, Cursor only `Mcp(<server>:*)` for them in its own `cli-config.json` (R-CLI-CURSOR-03), and an ACP agent
such as GitHub Copilot only a permission request titled as one of their tools (R-CLI-ACP-01, R-CLI-COPILOT-03). None is offered
Claude's approve tool; all keep the same room/private scope.

CLI termination with observed missing-tool or tool-error evidence is tool_broken with a fixed,
localized explanation and bounded redacted private details, rather than a no-response retry.
Bare EOF remains cli_stopped; explicit provider/auth/quota/refusal/network failures retain their
classification. No new RPC, worker, model, schema or approval engine is introduced.

Offline coverage: core/tests/background/test_room_cli.py (real room, authenticated MCP,
four CLI brains, owner approve/deny and a synthetic Claude subprocess checking the actual
permission-prompt flag), core/tests/agent/test_cli_failure_detail.py and existing CLI/security
consumers. Report: app/.look/briefs/room-cli-approve-report.md. Synthetic CLI/MCP evidence does
not establish installed Claude Code, native window or live/provider acceptance.

Live proof on the installed Claude Code (owner's subscription, Haiku at low effort, isolated data):

```powershell
$env:RAPHAEL_NATIVE_BINARY = "<a --debug build of this commit>"; npm run native -- room-cli
```

A room with Raphael and a new member, both addressed, must finish both turns `done` with their words in the room
and no "is not responding for now" failure line. Both answer within seconds, and the member's words are stored as text, never as the
raw `{"text","detail"}` envelope.

There is no Team page, route or spatial canvas.
The global sidebar owns folder creation, rename, collapse, member moves and order.
Details shows routines and messaging channels, followed by any saved side chats in a private conversation. Rooms keep their own thread panel. The plus offers new members
and group chats. Everyone is the existing all-member `is_team` room in the room list.
Opening an uncreated Everyone entry creates it once through production rooms.create.
A group's avatar in the list draws up to four participants' own faces in one 36px square (`--side-face`),
each face 56% of it, overlapping, with no backing and no ring; a group of one takes the whole square.
The header pill draws its faces at 24px, each overlapping the one before by 6px.
A group's header pill draws at most four faces, the chief first, then a quiet +n whose tooltip names the
rest, then the name; check it with 2, 4, 9 and 24 members in a narrow and a wide window.

Keep the existing room composer, mentions, roles, Stop, reply references, source
events and durable handoffs. The same AgentService owns member work.

A room message carries no speaker name:
the face beside it says who spoke, its name in the face's tooltip and for a screen reader (the author
stays in the markup, visually hidden); a message with nothing else in its meta line has no meta line.
The face stands beside the message, never above it, small (24 px) at its lower left, level with the last
line of its last bubble of words, also with cards under it, or at the foot of its last card when there are no words (R-ROOM-17); of the owner's messages in a row only the
last shows the owner's face. A reply carries its source inside its bubble, with the name before the passage. A press jumps to the original. A missing source has no name. In a room or thread select words and press Quote, including a passage of the parent message. The selection and message stay separate. This bar has no side action (R-QUOTE-01, R-QUOTE-02).
Each finished bubble in either view has Read aloud immediately after Copy when speech is on
(R-UI-189). The message's other controls follow them in one row beside the bubble at every width; the bubble gives up the
room that row needs, down to 240 px. They stand in a row under it under a message with a card, and on a screen without hover
with the side thread open or in a main area of 819 px or less. A right click opens the pressed bubble’s or picture’s actions once with the shared message actions. Only the latter appear between bubbles. The menu fits beside the pointer. Shift+F10 or the Menu key opens it at the focused bubble’s edge or the last bubble. Escape restores focus. Text fields keep their own menus.
The room and side thread tests in
`group-chats.test.ts` cover split bubbles and switching speech off. Checks: `room-discussion`,
`room-replies`, `room-reply-owner`, `room-reply-peer`, `room-reply-source-missing`.
That hidden name is placed absolutely, so the thread (`.ra-scroll`) is its box: were it not the box, it would take the
stage instead, escape the clip at its depth in a long room and stretch the main area, and the wheel past
the last message would scroll the whole room away. Scene: `room-long-reply-wheel`; R-UI-62.
The room's right-click dialogs `rooms.members` ("Participants") and `rooms.roles` ("Group roles") (and the new room dialog) are one list of rows
(`.room-list`): each member's face and name, a check on the right of a chosen member,
a pressed state for a reader and the selected fill on a chosen row, as Safety's member rows have it
(R-UI-174); in `rooms.roles` each row carries its role as a bare dropdown on the right.
No separate list of picked names. Scenes: `primary-room-members`, `room-role-assignment`, `new-room`,
`plus-create-room`, `room-replies`.

Everyone in a room reads each message and decides for themselves, on their own model, in a speech
turn of their own: no one is asked beforehand (see "No listener" below). An address is always
answered. Nothing hands out the floor or sums up unasked, and no turn is given a template: a meeting
closes and finished work reports back in plain words (R-AG-02).
A member's question waits above the room's composer and the room's row says so; anywhere else the
member's sidebar row wears the waiting light until it is answered (R-AG-34). Nothing floats over the
window for it (R-TOAST-01): pressing the row opens the thread where the question waits.

```powershell
npm run look -- room-question-card --theme both --width 1120,720,1920x1080
```

Pin/hide and read position persist in SQLite migration 44. Hidden rooms appear in
search and can be restored through their menu. Reading marks only the open room.
Room previews ignore hidden pass replies and unresolved worker status.
The look IPC boundary derives preview, timestamp and unread from room messages,
matching the production rooms.list projection. Reading preserves preview and time.
Away from the conversation no row is selected; only a visible conversation selects its member or room.

Run `sidebar-group-avatar`, room-text, room-mentions and the
affected room action scenes. Native readable-layout, locale-sweep and
delete-conversation use the shared sidebar. Keep fake brain, isolated data and one
heavy process at a time.

Owner review regression scenes: sidebar-group-avatar-hover, sidebar-group-avatar-pair,
sidebar-room-away and sidebar-unread. Run every sidebar-prefixed scene plus the foot-prefixed scenes
and chat in both themes at 1120, 720 and 1920x1080. The native
readable-layout journey checks two- and three-face rooms, production RPC summaries,
and selection after leaving each room for the dictation page. Inspect contact sheets and full-size
images separately from automated assertions.
Keep a requested room ID separate from the complete loaded Room while opening.
An update can supersede that first refresh: never render an incomplete placeholder,
leak the previous room's content, or lose the destination of a message sent during
loading. The deferred-refresh regression test covers the native notification race.

## Sub-features

Global folders, Everyone, group avatars, persistent room actions, mentions and work.

## How to get to it (user POV)

Open a room in the global sidebar; in a compact window its face stands in the rail.

## Driving it with look

```powershell
npm run look -- sidebar-folders sidebar-folded sidebar-group-avatar sidebar-chief-pinned sidebar-rail sidebar-rail-folded room-text room-mentions --theme both --width 1120,720,1920x1080,1280x800
npm run look -- sidebar-group-avatar-hover sidebar-group-avatar-pair sidebar-group-avatar-four sidebar-room-away --theme both --width 1120,720,1920x1080
```

The following retained room and sidebar journeys cover their shared consumers:

```powershell
npm run look -- sidebar sidebar-many sidebar-unread sidebar-drawer sidebar-search sidebar-search-rail sidebar-plus sidebar-owner room --theme both --width 1120,720,1920x1080
npm run look -- room-composer-empty room-composer-hover room-workflow-blocked room-workflow-childwork-open room-workflow-file-unreadable room-final-owner room-progress-status-only room-no-dangling-mention room-short-wrapup room-handoff-queued --theme both --width 1120,720,1920x1080
npm run look -- room-handoff-running room-handoff-result room-handoff-failed room-immediate-work room-source-dates-not-schedule handoff-centred-line mentions-bots-apps plus-create-room --theme both --width 1120,720,1920x1080
npm run look -- room-routing-fallback room-role-assignment room-round-typing room-mention-after-hop-limit room-mention-after-turn-limit room-mention-blocked room-wrapup-after-replies compact-rooms --theme both --width 1120,720,1920x1080
npm run look -- new-room room-group-menu room-draft room-menu room-replies room-discussion room-wrapup new-room-responder --theme both --width 1120,720,1920x1080
npm run look -- room-required-chief room-generated-name room-private-isolation room-reply-owner room-reply-peer room-reply-source-missing room-reply-send room-thinking --theme both --width 1120,720,1920x1080
npm run look -- room-stop room-stop-after-reply room-row-menu room-rename room-members room-delete room-hover esc-room-armed room-long-reply-wheel --theme both --width 1120,720,1920x1080
```

`room-stop-after-reply` (R-CHAT-STOP-02) is `room-stop` after a member had already replied: `room-stop-before` records the thread's messages, then Escape twice; `room-stop-quiet` asserts one `rooms.stop`, no `.au-room-wrapup` and no `.room-intent-blocked` line, no `rooms.blockedOwner` ("Stopped"), "Cancelled" or `rooms.intentBlocked` ("couldn't reply") word in the thread, every message that stood still as it was, and no toast. The look mock settles `rooms.stop` as the core does: with a member message shown there is no wrap-up and the replies that never began leave no mark; with none shown it still writes the wrap-up, as `room-stop` does.

The following retained room and sidebar journeys cover their shared consumers:

```powershell
npm run look -- sidebar-owner-upload sidebar-owner-crop sidebar-owner-crop-held --theme both --width 1120,720,1920x1080
```

The picture crop dialog (owner photo and Raphael's picture share it) shows the whole picture under a
square frame: the left button drags the picture or, on a corner, resizes the frame; the wheel zooms;
the thirds show only while the button is held; there is no slider. On a 160 px stage try all four corners of 3:1 and 1:3 pictures. The 48 px square can shrink and grow again.

## Gotchas

Synthetic IPC does not establish native persistence, provider or design acceptance.

## Group choices

Change the group, responder and role. Compare each tip with the selected name. Assign a second moderator and check the first moderator's role and tip both return to participant.

## Folded room receipts

R-UI-72 groups consecutive handoff rows using the same renderer as private turns. handoff-group-room places a message between two receipt runs and requires two groups; handoff-group-open keeps the line node and the open conversation between members through WorkerChanged delivery and arriving data. See conversation.md for the selected shared matrix. Room workflow checks read the request, result, files and reason in that conversation (peer-chat.ts).
## Send while rooms work

R-QUEUE-06 uses the shared chat composer: clear the submitted draft immediately,
preserve new typing and files, and serialize rooms.send per room without changing
speaker selection. Failed delivery keeps its request identity for retry. Scene:
room-send-while-working, both themes at 1120,720,1920x1080. Shared private
consumers and the selected matrix are in conversation.md#durable-owner-inbox.


## Meetings and private work

An explicit meeting keeps
meeting=1 and gives every participant a speech turn in order, even when earlier
members pass. The agenda author also receives a review turn. Owner corrections re-open
that ordered queue; an explicitly addressed follow-up schedules only its recipients.
Serial meeting rounds use the existing turn budget, including follow-up mentions,
so the smaller parallel-round cap cannot truncate a normal meeting. Ordinary room chats
have no listeners (see "No listener" above). Persistent turns
sharing a member and conversation serialize through the existing session lock. An early CLI exit retains
bounded, scrubbed stderr in private failure details; normal logs retain only the kind.
A missing resume session gets one fresh attempt
with bounded recovery receipts, without replaying completed tool effects.
Completed room rows preserve authored text with a trailing (pass) suffix removed;
an exact pass stays silent. Fresh TeamContextSnapshot.meetings and work_status
carry persisted exchange state so a finished meeting cannot be reported as running.
Regression evidence: core/tests/members/test_meetings_followup.py,
core/tests/background/test_room_meeting.py and core/tests/agent/test_cli_brains.py.
Core-only behavior; no new UI scene or provider acceptance is claimed.

R-ROOM-01 through R-ROOM-07 supersede sequential-speech/normal-room-tools clauses.
Selected speakers share one snapshot. Their private work can continue beside speech;
status is computed per member, chief decisions are pinned, and short report cards link
to the assignee's actual private turn. Approval content stays private. Member-to-member
questions retain asker-only presentation. CLI members choose speak/pass themselves,
without a dispatcher, templates, or model substitution.

Offline evidence: core/tests/background/test_room_meeting.py,
core/tests/members/test_room_meeting.py, core/tests/brain/test_room_meeting_migration.py,
app/src/main/room-meeting.test.ts and group-chats.test.ts.
The existing Guardian driver reads private work/report destinations and report_task_id,
seeds meetings from actual private chief turns, and stops self-handoff work through
the same production path. Its fake CLI listeners return their own structured choice.
The driver also verifies the work turn belongs to the assignee's main private conversation even
when the hand-off started in another member's private chat. The exchange remains an audit.
Owner-private management discovery is shared by members; it does not authorize
delegating member management through handoff or ask_member, which remains refused.
guardian_manifest.json maps the read-only work_status tool to S08.completion.

Follow-up 1 authorizes the selected offline look matrix below. Network and paid APIs
remain forbidden. The status board is a compact row pinned
under the header, outside the scrolling thread. It opens the shared popover with
member faces, the title of each member's current work (never its stage_id or a task number, R-TEXT-02), shared state pills and plain decision lines. Empty
meetings hide the row. Report cards reuse conversation-card and the shared file chip,
never display digests, and retain the private work destination. A chip uses an opaque
task/evidence handle for the shared file page. TaskStore resolves only recorded artifacts
inside their stored root whose bytes still match. Check a readable report file, its return
to the room, and the existing open_team_file action for a file without a reader.
Executable files retain the existing show-in-folder policy. Tests also cover
core/tests/background/test_tasks.py and core/tests/computer/test_team_file.py.
The existing runner and mock IPC boundary include deterministic assertions:


```powershell
npm run look -- room-concurrent-replies room-status-board room-report-card group-live-line room-handoff-running room-handoff-result room-handoff-failed handoff-centred-line --theme both --width 1120,720,1920x1080
```

Inspect every contact sheet and relevant full-size image. Compare with private
owner-question-pending, card-task-no-file-card and team-file-reply scenes at the same
themes and widths, then judge the
same run with authorized external references. Formal subscription judge remains
SKIP without references and network authorization. Manual image review is required
by the follow-up; offline fixtures do not establish native file opening or live calls.
