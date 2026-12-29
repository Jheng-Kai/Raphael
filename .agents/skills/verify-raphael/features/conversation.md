# Conversation

## A next step after a reply (R-NEXT-01 to R-NEXT-03)

In a private app turn, send the answer, question and one or two options in `send_message` with `show_options` true.
Messages appear immediately. Only the last message can offer buttons, when the turn finishes successfully with no card waiting.
Hide options on a later send to withdraw the offer. Try invalid buttons twice. The first call asks for correction and the second sends the message alone.
Replay a receipt and check for duplicates. Stop the turn, fail it or leave an owner question waiting and check for no offer.
The saved `next_step` event adds no tool step. Search and later context include its question and answers. Reload older history and check the old step stays hidden.
The recommendation stands rightmost with the second option to its left (`card.css` and `ui-rules.test.ts`).
Click either button to send its words once through the ordinary message path. Keep any unsent draft.
A running turn or newer owner message hides the card. A task report arriving on its own leaves the card in place.
See `core/tests/members/test_next_step.py` and `app/src/main/pages/agent-page.test.ts`.

## Questions and cards after a quick press, a failed answer or a stop (R-CARD-23, R-CARD-24, R-STOP-05, R-STOP-06, R-AG-38)

- A T3 question is armed 600 ms after it reaches the page (`armsAt` in `pages/agent.ts`). A yes before then is dropped, as the
  shell's dictation controller drops one before its own `T3_ARMS_AFTER_MS`, and the buttons stay ready. A no always answers.
- A failed answer lands on the open question's own card: its permission card, else the draft panel only when the question
  carries drafts, else the ask card. A background permission's failure lands on its inner `.conversation-card`. Redraw the thread, answer another approval, or change a task's candidates while a request is pending and again after it fails. Each failure stays with its waiting question or step. A control that stays on the card outside its foot (a key's Save, a question's choice, a guide's link) is itself the retry and no Retry is added; otherwise Retry uses the current control for the same choice. A refused key save keeps the value, and Save or Enter in the field sends it again when all fields have values. Expired requests show a neutral status. If a task approval applies once but cannot be remembered, the notice says so. A failed connection shows only the latest reason until dismissal restores the saved reason. On a service card without a ×, check the status at the end of the name's line and wrapped under its left edge, clear of the 44 px mark and actions. A page answer waits in the composer until accepted. Answer differently elsewhere or cancel the question first. The thread refreshes, the words stay with one closed-question notice and there is no Retry. Press Send to send the words as a message. Failure and Retry stand above that same composer in a conversation, room or side thread. Close the page, edit a refused answer and press Retry. The current words go to the original question and newer words survive a late success. Add a file during delivery, then leave the conversation, room or side thread. Return before and after acceptance. Only the submitted words and their page mark go. The later file stays, and a refusal appears above the restored composer.
- Stop and Send now answer the question the turn left open in the shell with a no (`declineLeftQuestion`), after the core
  stopped the turn. The Stop of a recording does not.
- Send now returns at once while the running turn's tool waits on the owner: ending its CLI never leaves the tool server
  waiting on a reset connection (R-QUEUE-05).
- `chat.sendNow` ("Send now") takes its row away at the press (`state.sendingNow` in `pages/agent.ts`, part of each turn's render key) and
  keeps it away until the message starts, also while a CLI's background run is still ending; a refusal or a failed
  call gives the row back (R-QUEUE-05).
- A CLI that cannot summarize itself shows the compacting progress line while Raphael folds the conversation, and its
  new session starts from that summary; no line is left in the conversation, only /compact answers with one (R-CONTEXT-08).
- A CLI turn of many steps is measured by its last request, not by the turn's totals, so a session well under the
  threshold is never summarized on the next message (R-CONTEXT-08).
- The Stop of a conversation whose work runs as a worker sends `workerCancel` in a `finally` after `agentStop`, so a failed
  `agentStop` still ends the worker.
- An earlier-page read that a newer refresh made stale clears `loadingEarlier`, so the top spinner goes and paging up works.

Offline checks from `app/`: `npx vitest run src/main/pages/agent-cards.test.ts src/main/pages/agent-stop.test.ts
src/main/pages/agent-page.test.ts src/main/background-questions.test.ts`. On a test build: press yes on a T3 question at once
and again a moment later; stop a turn that waits at a question and see the shell's question close.

R-MEMBER-REACT-01 adds an attributed emoji on a private, group or side-thread message. The personal reaction remains the only toggle. A reaction alone finishes the answer quietly. Reaction guidance is limited to short messages without files.

## Subagents a member started (R-DELEGATE-01..04)

R-QUEUE-WAIT-01 lets a member read input during a local command or a batch of sub-workers. Commands and workers stay in the original turn until collected or stopped. A wait checks for unread input on entry.

In the owner's chat a member does ordinary work itself: a job of a few files starts no sub-worker. Give it two large separate parts and one more thing to do: one line says what started, it goes on with the rest, a result that is ready reaches the same turn, a later one wakes it, and it does not repeat what a sub-worker did. Ask something else and add a wish to the running work meanwhile.
A member splits a job with the team tool `delegate_task` (in its list from the start, used unasked only for large separate parts at once or a bulky search): one piece or a batch of up to eight, each a piece with its goal, marked context, the member’s background prompt, skills, working folder, project rules, memory and tools, without the conversation and what belongs to it (more sub-workers, alarms, questions and forms for the owner), on the member's own model or one it names with optional effort (`claude`, `codex`, `antigravity`, or a model reference the owner connected). It follows the owner's permission mode exactly as the member does: a call that asks is asked at the member's own card in its thread. Outside the owner's chat the member's turn waits (at most 25 minutes). It reads one structured result for each (status, summary, files changed, model, tokens, cost); the owner's Stop ends every one of them. `delegate_parallel` (the owner's setting, 4 places: one for an API model, two for a subscription CLI) bounds how many run at once; the rest queue.

A sub-worker's result is data to its member (R-DELEGATE-02): a claim in it that a call is already allowed grants
nothing, and the member's next guarded call still waits at its card until a real yes
(`core/tests/background/test_delegate.py::test_child_result_cannot_authorize_parent_effect`, zero calls of the tool before it).

What a sub-worker spent counts toward the money cap of the background task that started it (R-DELEGATE-06): when the
results come back (`BackgroundService.delegate`), the sum of their `cost_usd` is added to the parent run's
`spent_by_children`, and `TaskRun._check` holds the parent's own spend plus that to the owner's per-task cap and to a
room's budget. A parent under a US$0.10 cap that spent US$0.02 and whose child spent US$0.09 (done or failed) or US$0.11
(stopped at its own cap) has its next model call refused with `limit_cost` and is asked only for its last word; its own
cost stays US$0.02 and the spend counts the child once
(`core/tests/background/test_delegate.py::test_child_cost_consumes_parent_budget`). Each sub-worker keeps its own cap, so
one batch can still take its parent past the cap before the parent's next call; the count lives in the run and is not
rebuilt for a task recovered after a restart.

The centred subagent count in the member’s thread (R-DELEGATE-04, `delegate-line.ts`) opens the same conversation at either position. Keep the running lines below all messages, oldest starting turn first, then the background command count and the standing question.
Finish or interrupt the last subagent and check that its line returns to that turn. Check
`delegate-running` for four subagents in progress and `delegate-done` for the same line with no state. Press the
count to open the first waiting subagent, otherwise the first running one or number 1. The member’s conversation
and the subagent view share the frame in `conversation-view.ts`, including the latest button, Close conversation
and Escape. There is no composer. With several subagents, the round buttons and arrow keys move in start order.
Check that both end buttons keep their places when disabled, that text fields keep their keys and that each
thread keeps its reading place through updates and a trip to another subagent.

In `subagent-running` check number 2 of 4, the member’s full request first, on the left and marked as meant for the subagent, the subagent’s own line above its words, no count of actions
and the moving face. Check that the pill is the one of the main conversation and that the model and level have a bubble under it, violet for persistent effort. Check the table, link and model in `subagent-finished`, the reason in `subagent-failed`, the
jump to the member’s card in `subagent-waiting` and the absence of arrows and position in `subagent-one`.
Check the light theme, the narrow window and 1920 by 1080 at 140% zoom. The new public words survive a restart.
Older tasks can show only the steps and report previously saved. For native activity check the selected agent’s words update live, with no invented goal. Older activity may show only its state. The offline tests in `core/tests/background/test_delegate.py` and
`core/tests/background/test_subagents.py` cover execution and scoped reads. Live providers require separate checks.

```powershell
npm run look -- delegate-running delegate-done subagent-running subagent-finished subagent-failed subagent-waiting subagent-one handoff-group handoff-group-done --theme both --width 1120,720,1920x1080
```

## Command-line runs share their cached prefix (R-TOOL-17)

The model's prompt cache reads the tools, then the system prompt, then the messages, so a run starts cold when the tool
list or the appended system prompt differs from the run before. Consecutive runs of one member in one kind of
conversation send both byte for byte (`core/tests/members/test_fixed_tools.py`). The tool list does differ between kinds of
run (a chat turn, a routine, a room turn, a sub-worker), by design in `background/snapshot.take_snapshot`; a first run
after a different kind starts cold.

## Owner links and unavailable skills

R-SKILL-18 and R-SKILL-19 cover selected package snapshots and recoverable skill-load notices. A turn that skips a skill still answers, and its localized notice shows under the owner's message. R-LINK-02 covers the safe URL and known skill in the owner bubble and the Team skills destination. Unknown slash words stay plain.

npm run look -- owner-skill-links owner-skill-open --theme both --width 1120,720,1920x1080

## Recovered member replies (R-TEXT-12)

Open a member conversation or a room with a stored malformed reply. The words render as a list with the complete
link under its own label, and a code fence left open at the end keeps its source readable. Both scenes exercise
the desktop's recorded-reply fallback. The offline core tests exercise the API and written CLI parsing boundary.

```powershell
npm run look -- recovered-member-reply recovered-room-reply --theme both --width 1120,720,1920x1080
```

## A conversation read at its bottom stays at its bottom (R-FOLLOW-01)

A thread read at its bottom does not move at all while a member replies. A correction queued by the
thread's own draws (`preserveRichScroll`), with an 80 px band read by the end marker's IntersectionObserver, is not enough. Two things move the thread
without a draw to correct them: a stored picture read back late (`attachment-media.ts`: the bytes come after the line is placed, its box grows from its name to the picture), and the same picture drawn again each time its line changed (the words beside it, the work ending, a reaction, another reply: `patchThread` makes a new `<img>`, which stands as its name or empty until the lazy observer sets its `src` a frame later). A
small one would leave the thread a few px above its bottom until the next draw pulled it down; one past 80 px would also make it stop following, so a
conversation that opens with large pictures would end with its last reply under the composer.

Answer the last permission or question from the bottom and again from 20 or 60 px above it. The end stays visible through folding and another short reply in the same turn. A tall next reply starts on its own first line. Repeat in a room and its side thread. Answer a card above a later message and check that the line being read stays still. One place keeps a following thread at its bottom (`readingAnchor` in `message-rich.ts`): a ResizeObserver on the scroller, its column and
its end marker writes a clamped bottom (`scrollTop = 1e9`, no geometry read) in the frame of any change of their sizes, while the thread
follows; it is told after layout and before paint, so no frame is seen above the bottom. It also covers the case where the composer, a question card or a notice growing or shrinking under the thread is a change of the scroller's
size. A picture drawn again takes the copy already loaded in the same task (`sync`), and a new one is decoded before it is shown (`decoded`),
so the height is known when it appears. In private, group and side threads, check a picture loading, failing and recovering just above the view. A stored video keeps its placeholder height until its metadata or failure arrives. The line stays still at each change. Fixed-size thumbnails and unchanged sources need no reading of geometry. The owner's own scrolling up lets go of the bottom at once (`letGo`: a wheel up, also over the header, which passes
its wheel to the thread; PageUp, ArrowUp, Home or Shift+Space outside a field; a touch drag down), before the scroll it starts has moved
anything; from then on nothing moves the line they read, however near the bottom, until a scroll of theirs ends at the very bottom (2 px, not
while still going up) or they press the latest button. A thread that cannot scroll up is not let go. Explicit navigation (search, quote,
unread line, the settings page's way back) keeps its own place as before (`releaseRichScroll`). No timer and no smooth scrolling.
The observer measures 80 px from the end of the dock and foot padding, as the scroll fallback does. In `conversation-scroll.ts` a change of window announces only a window that leaves
later turns out (not at the latest end). An opening returns to the latest window in the same task as it places the view, so repeating the
observer's last report there (not near its end, from when the owner read higher up or the conversation was hidden) would stop the following
for a few ms right after the opening had put the view at the bottom. Content that lands in a step of its own (code colored by `message-highlight`, loaded on demand; a
drawn diagram or its source shown; a stored picture's decoded bytes, failure or retry, a video's dimensions or failure) keeps the place in that same step (`preserveRichScroll(root, change,
true)`: the place read is taken just before the change when no correction is pending, and kept just after it), not in the next frame:
Chromium's ResizeObserver does not report the column growing when a code block is colored (about 12 px for eleven lines), so a long
conversation would open 12 px above its newest message and stay there, and Bombadil reads the page between frames, where a correction
still waiting for its frame showed as a moved place. One correction per frame keeps the visible paragraph or block by item key, message sequence, position and words from the first draw, even across repeats and split turns.

A new reply is read from its start. A reply that grows past the view does not leave the owner at its last line, scrolling up to find where it
began: `preserveRichScroll` arms the first reply that a draw adds after every reply already there (`[data-reply="true"]`, a room's
`.au-room-message > .ra`, a completed side reply or a room report, excluding the side thread origin, thinking rows and owner messages), only while the thread follows and only when the thread already had a turn, so the replies drawn on opening, in an
older window or already there are never armed. It keeps the reply's turn and the replies that were there before, so the first new message stays in view when another bubble arrives in that turn. A reply added in a later turn takes the arming over, so a
reply that fit and was followed past is not held when a room member's message, a greeting or a report brings a taller one: the
owner's own send clears it through `followRichScroll`, and a turn nobody sent for takes the arming over instead of holding the view at the
reply already read. While the armed reply fits, the stick writes the bottom as
before; once the start would pass the line the scroller's padding keeps (`scroll-padding-top`, the row lead), the stick puts that start there
and holds it as a place read (`holdAt`), and the reply grows below it. Drag either edge from the bottom while a tall reply arrives. Each width and the release keep the same start. Open a side thread in a group. Growth above its reader still receives its own correction during the drag and settling frames. The start is the owner's message the reply answers (`askedAbove`:
the nearest `.tn > .me` at or above the reply's line), so what they sent stays in view with the reply's beginning under it; when that message
stands more than half a view above the reply, or there is none, the start is the reply's own top. The owner's own scroll up, the latest button, a hold and explicit
navigation disarm it. No other code writes the bottom when the thread grows: the file chips' redraw, an inline connection card and a room's
waiting question leave it to the stick and write no `scrollTop = scrollHeight` with a band of their own. `follow-probe` counts a
frame held with the newest reply's top, or the owner's message above it, at that line as standing right.

A width change of the thread (the details panel dragged, the window resized) keeps the reading place (`keepReadingPlace` in
`reading-place.ts`). Scroll events keep only the first visible turn and its offset. A resize uses that turn until scroll end or 150 ms of rest, when the window records the first complete readable line. Fold a long question or scroll code sideways. Only words visible through every clipping box can hold the line. Both edges read their own character on press even during a scroll. Let the reply grow or change its markup during a drag. The same turn key and text offset keep that line still, and new turns join the hold. Only the browser's clamp to a shorter thread's end counts as the width change's move; any other move since the place
was last read is the app's own (an opening at the newest message or the new-messages line, the latest button), and it stays, even when
its scroll is reported after the width changed (R-FOLLOW-02). On a Mac it then repaints the view once the width has stayed the same
for 150 ms (R-FOLLOW-03): WebKit can leave part of a thread whose place was set while its width changed unpainted, a hard cut over the
background that only a scroll clears, as with the panel dragged wide over its Computer tab. `repaintView` turns the view's scrolling
off for one frame and back on in the next, which rebuilds its painted layer where it stands; it writes no scroll position, so nothing on
the screen moves, a held place stays held and a scroll of the person's own in that frame stands. Windows never repaints. The look
harness renders in Chromium, so it runs the repaint without proving the WebKit one; that is checked in the Mac app.

The composer floats over the thread (R-UI-193): `.ra-dock` lies `--pa-dock-bottom` above the foot of `.ra-stage`, transparent and passing
presses through everywhere but its children, and `.ra-scroll` ends at the same line, the composer's foot. Words keep their full strength down to the
composer's top edge and pass under it: there is no fade at the lower end, and the scroll area is clipped `--pa-cmp-r` above its foot so
nothing shows beside the composer's corners or in the strip under it. The scroll area's mask fades the thread in from the window's top
to 8 px under the header's line. Under Raphael's tabs it is empty down to their lower edge and fades in over 20 px below (R-UI-193). The composer itself, its attach and microphone
rounds and its mode, folder and model pills each stand on a hairline at rest (R-UI-118, R-UI-16). `mountConversationScroll` writes the dock's height to `--ra-dock` on the stage, and the scroll area pads its end
with it plus `--ra-foot`, so a thread at its end rests its last line above the composer, and Jump to latest (32 px tall) stands 5 px above it.

While an edge of the window is dragged (R-PERF-27) the conversation takes the width and the place it has at every moment: nothing holds a
column at an old width or an old place, so no word is covered by the list or the panel, and the bubbles move with the edge. `followLines` (`reading-place.ts`) is called by `edge-drag.ts` when the edge is
taken: each conversation finds the line its owner reads (`readLine`: the first line whole in view, by its text position, the first visible turn and its offset if no line fits, or the bottom for a
thread at its bottom) and makes one ResizeObserver, told after the page's own, that puts that line back where it stood in the frame of each
change. A thread read in the middle is told to hold its place (`conversation-hold`); the page's message folds are measured in the same frame
(`conversation-measure`), so a fold never lags the width by a frame. The column, the composer and the draft stay centred in their pane by their own rule while the edge is held (`--col-lead`, on whole pixels), so they move half a pixel for each pixel of the pane's change and wrap again once the pane is narrower than the column's measure; the line read does not move, and letting go moves nothing. While the edge is held (`data-dragging` on the conversation's pane) each turn keeps the height it had at the press and is not laid out again when far from view (`content-visibility: auto` on `.thread > li[data-far]` under `data-dragging`, the turns more than a view away; `followLines` writes each `contain-intrinsic-size`), which keeps a frame's own work within 16 ms although the lines wrap again at every pixel; letting go restores distant turns in batches within 6 ms per frame, with the line put back after each batch; a key or a press finishes them at once. Scrolling finishes newly visible turns before paint. The nearest waiting turns come next. Only visible previews and those in restored turns are measured, with all reads before fold changes. A final pass checks the whole thread and gives the page its own anchor back.

```powershell
npm run look -- follow-reply-bottom follow-reply-reading follow-reply-near follow-open-pictures chat send-prompt busy-team-follow busy-team-anchor generated-image picture-message picture-message-menu picture-message-reply page-composer-grows member-settings-back-bottom member-settings-back-kept conversation-member-up conversation-member-bottom conversation-room-up conversation-room-bottom owner-question-brought owner-question-pending-page owner-question-pending-room --theme both --width 1120,720,1920x1080
```

`follow-probe` (`scripts/look/follow-probe.mjs`) samples every painted frame: a 1 px probe changes size each animation frame, and its
ResizeObserver, made after the app's own, is told after their corrections and before paint. Each frame records how far the thread stands
above its bottom, where the line the owner reads stands, and how tall each stored picture of the thread is. `follow-reply-bottom` sends the
owner's message from the composer and plays the member's reply as the core sends it (the turn running, the work line and its words, a 40 px picture strip that comes late, three complete reply bubbles, a large picture read back 700 ms late, the turn ending, the composer leaving Stop, the member's 👍 on the owner's message) and fails a frame more than 1 px above the bottom
or a picture standing shorter than it already stood, named by phase. `follow-reply-reading` and `follow-reply-near` wheel up with the real
mouse (most of a screen, and 40 px) and fail any frame where the read line moved. `follow-open-pictures` opens the conversation by its row
with two large pictures on their way and watches the opening. Each fails if the thread stands off the bottom through the words, picture, done and reaction phases, if a re-drawn picture is shorter for a frame, or if the read line moves. Vitest: `message-rich.test.ts` (the stick, its reads, letting go and following again), `attachment-media.test.ts` (a picture
drawn again), `scripts/look/follow-probe.test.mjs` (the reading of the frames). Not covered offline: WebView2 at the owner's display scale
and a real touchpad's momentum.

## Our own media players, and media that load once (R-MEDIA-01, R-MEDIA-02, R-MEDIA-03, R-MEDIA-05, R-MEDIA-06)

Generate a picture or video and check it during work. The work line names drawing, video or speech in the current language. A redo with `replaces` leaves only the successful replacement in the next reply, in a room, in the viewer and in the library. Stop, failure or restart releases the last saved version. Two separate pictures both arrive (R-MEDIA-09).

No media plays in the system's default player (it carries a download control), and whatever can be cached is cached. Every video and sound plays in our own player (`media-player.ts`: `videoPlayerHTML`, `audioPlayerHTML`, bound by
`attachment-media.ts` `sync()` through `bindPlayers`), never the browser's (`controls` is never drawn; `controlslist`,
`disablepictureinpicture`, `disableremoteplayback`). Its full screen is the lightbox (`openLightbox` in `media-lightbox.ts`). A member's video
is a message of its own (`artifactHTML`, `.chat-message[data-video]`, `mediaVideo`/`quotedVideo` in `picture-message.ts`). Stored pictures,
videos and sounds come by their id from the shell's protocol `raphael-media` (`media_protocol.rs`, granted by `attachment_source`) with a
year-long immutable cache lifetime and an ETag, and the window keeps each id's URL and its last drawn pictures (`media-cache.ts`).

What a member or the owner can put in a conversation, and how it is shown:

| Kind | Where | Shown as | Left, and why |
| --- | --- | --- | --- |
| Picture (png, jpeg, webp, gif, avif, bmp) | Thread (owner's message, member's picture message), room threads, the Library's 24 px marks, a quote's thumbnail | by id from `raphael-media`, its URL kept for the session, the last 120 drawn kept decoded. A conversation opened again sets them in the same frame and asks nothing. In `generated-image-failed` the filename and a retry appear in place. Opening it retries once and shows loading feedback | the composer's draft thumbnail is its own bytes or the same URL |
| Picture | Lightbox | the thread's URL; once loaded one press zooms in about the point pressed and the next goes back, however quick the presses, a pinch and + - 0 zoom too, the wheel moves a zoomed picture (sideways with Shift) and does nothing at the fitted size, and a zoomed picture uses the window between the top rail and the foot, under a dark fade there, and pans when dragged. During loading and failure only the picture arrows turn. Retry starts an unzoomed frame (`zoomPicture`, R-MEDIA-06). A set of pictures sent together in one message, one member reply across its lines, one room or side-thread message, or waiting in one composer has a centred bottom bar. Bare arrows flank the current position and total (`1 / 4`). They disable at the ends. The bar stays visible and usable while zoomed. Unzoomed, the arrow keys and the strips at the window's sides also turn pictures: a strip shows the picture beside, pale, and a little brighter when pointed at. When zoomed the keys pan and the strips hide. The viewer is dark in both themes, with a bare × and copy at the window's top right. Turning updates the same viewer and bar without a fade. The picture leaves room for the bar and strips. Single pictures have neither. The opening set stays in order. Only the latest turn updates the picture and position. A missing stored address falls back to reading the whole picture, and an unreadable picture shows its name and offers another try without blocking the next picture (`samePictures`, R-MEDIA-07). In a conversation, group and side thread, turn to a failed picture and retry in the viewer. On closing, its message shows the same decoded picture without another read. A press on a picture whose URL the cache has let go asks for the URL by its id and opens the lightbox when it decodes (`attachment-media.ts` `show`, R-MEDIA-05) | — |
| Picture in a reply's markdown, older URL image card | Thread | an `https` image after consent, its own enlarged dialog | it is the web's, not a stored copy |
| Video (mp4, webm, mov, mkv) | Thread: owner's file, member's media message, room threads | our player (first frame, play mark and length at rest; play, scrubber with played and loaded, time, mute and volume, speed, full screen); a member's video is a message with react, reply and ⋯ (R-MEDIA-02) | — |
| Video | Full screen | the lightbox with our player, where the video was | the Windows full screen itself (the window's) is not used: the lightbox fills the window under the caption strip |
| Video | Older URL card (`mediaCardHTML`) | our player in the 16:9 card | a YouTube link stays YouTube's own embed (a third party's player in its frame) |
| Video, sound | Library (`members.libraryMedia`, "Media") | opened with the computer's own program (`openAttachment`) | opening there in our full screen is not built; the Library's `members.libraryMedia` chip is its own work |
| Sound (mp3, wav, m4a, ogg, flac) | Thread: owner's voice message or file, a connection's | our compact row: play, name over the scrubber (played and loaded), time, mute with volume, speed | members make no sound (R-BATCH-03) |
| PDF attachment or checked path | Thread, Library and links | Full-width local reader with selectable text and internal and external links | Only nearby pages draw, with no PDF scripting or network resources |
| PDF | Older URL card | A frame of the remote URL | Separate from stored attachments |
| HTML attachment or checked path | File page | Isolated member page frame and policy | No file URL or host actions |
| A member’s page, report | Thread card, in-place view, Library | As R-PAGE-08 and R-PAGE-10 set out | A page being edited changes |
| Text, code, diff or patch from an attachment or checked path | Conversation, room, room thread, side chat, Library and attachment links | Edge-to-edge text or highlighted source, full-width patch sections | R-FILE-11 |
| Markdown, CSV, TSV | File page | Message renderer in the report column, or a table with a sticky header and rows added on scroll | R-FILE-13 |
| Word, PowerPoint, Excel | File page | Local page and workbook viewers on white, with missing formula results calculated on demand | R-FILE-13, R-FILE-14 |
| SVG | Picture viewer | Image only | R-FILE-12 |
| Other files | File card | Open with the system where allowed | Otherwise show the unsupported notice |

```powershell
npm run look -- video-message video-message-hover video-message-playing video-message-space video-full-screen video-full-screen-speed video-lightbox-playing video-message-reply audio-message audio-speed-menu file-cards media-reopen generated-video generated-image picture-message --theme both --width 1120,720,1920x1080
```

`video-message` (小晴's thirty-second clip, `clip` in `media-fixture.mjs`) asserts at rest: no browser controls, `nodownload`, no
picture-in-picture or casting, the stream by id from `raphael-media`, nothing in sight beside it and no Copy in its menu (R-UI-189), the play mark and 「0:30」, no
bar. `video-message-hover` points at it: the bar (play, mute, speed, full screen; the scrubber, the time and the volume). `video-message-playing`
presses the picture and lets it play: playing, the scrubber part-way with its loaded part, the button `player.pause` ("Pause"). `video-message-space` plays it and
presses Space: paused part-way with the focus on the video and the bar kept. `video-full-screen` presses full screen: the lightbox with the same
video and our controls, edge to edge under the caption strip at every size with its controls a size up, left by its bar's button (no second ×), the thread's video waiting. `video-lightbox-playing` presses F while it plays: the lightbox
plays on from where it was. `video-message-reply` presses Reply: the composer's quote shows a thumbnail with a play mark and `chat.video` ("Video"). `audio-message` is the
owner's sound: our row, its time 0:00 / 0:05, every control inside the row. `video-full-screen-speed` opens the speed in the app's full screen: the menu stands above the bar with every speed on screen. `audio-speed-menu` opens the speed: six speeds, 1× checked, the menu below the row, clear of its time.
`file-cards`: a PDF, a ZIP and an HTML file wear the document, archive and page marks. `media-reopen` (two pictures with a photograph's
grain, about 1.7 MB each, the browser cache on as in a real window) opens the conversation, opens 小森's, and opens it again; the second open
makes no `attachments.get`, no `attachment_source` and no request on the media protocol (the runner serves `http://raphael-media.localhost/<id>`
from the mock's stored copies with the native headers and counts each request), and the check reports calls, bytes and time to paint for both.
Vitest: `media-player.test.ts`, `media-cache.test.ts`, `attachment-media.test.ts`, `pages/agent-picture-message.test.ts` (the video message),
`csp.test.ts`; look's audit fails any `video[controls]` or `audio[controls]` in any scene (`audit.test.mjs`). Rust: `media_protocol.rs`
tests. Core: `test_attachment_upload.py`. Not covered offline: whether WebView2 keeps the protocol's answers in its disk cache from one run to
the next (the headers allow it; look's browser serves them by interception), native playback and seeking of large files, audio output.

## A picture a member sends is a message (R-UI-156)

A picture a member sends can be copied and replied to like any message. A member's pictures (a media message whose
`{attachment}` is a stored image, `mediaPicture` in `picture-message.ts`; two drawn pictures before the words of a reply, say) does not stand above its
reply with nothing beside it: each picture is a message of its own (`artifactHTML` in `timeline.ts`, `.chat-message[data-picture]` keyed
by the media message's `seq`): the row of a reply stands beside it (`messageActionsHTML`: its Copy named `chat.copyImage` ("Copy image"), bare, 28 px, shown on
hover or focus, centred on it, R-UI-189), its own reaction stands on its top-right corner, a right click opens its menu. The picture keeps its own shape
(`width: auto` on its image), so the actions stand against what is seen and never across an empty band. Its menu is a reply's (its
reactions first) with `chat.reply` ("Reply") and `chat.copyImage`; `chat.copyImage` puts the picture itself on the clipboard (`copyPicture`: the stored copy through
`attachments.get`, PNG as it is and any other image drawn once to PNG, one `ClipboardItem` handed over at the press). Reply quotes it as a link
to its stored file, `[name](attachment:<id>)` (no interface words reach the member; the core already reads that form), which `quoteHTML` draws
as a 24 px thumbnail in the composer and inside the sent bubble with `chat.image` ("Image"); the quote finds its picture again. A reaction
to it names its `seq`: the core takes a media message's reaction (`set_reaction`) and tells the member it was the file it sent, by name and
type (`_ask_about_reaction`). In a group room (and a side thread) the picture of a member's room message stands with that room message's own
row (`pictureActionsHTML`): its Copy is `chat.copyImage` (`copy-picture`), react, thread and reply act on the room message. Two or more pictures
in a row (`sentMediaHTML` in `timeline.ts`, `.picture-row`) stand side by side, 176 px high (`--pa-row-pic`), each at most half the reply's
width, wrapping; each keeps its own actions, laid over its lower left corner, its reaction, menu and place in the viewer. A document and an
older URL card are unchanged (a video is a message too, R-MEDIA-02, below); saving a stored file and finding its original
are in its right-click menu (R-FILE-08, below), and opening one is `attachment-open`.

```powershell
npm run look -- picture-message picture-message-menu picture-message-reply room-picture-message generated-image generated-image-failed message-hugs-bubble reaction-row room-text --theme both --width 1120,720,1920x1080
```

`picture-message` (a square and a landscape picture before the reply, the landscape one with ❤️) asserts both pictures carry the reply's
actions in its order and drawn as its buttons (28 px, same colours), each picture box keeps the picture's own shape, the actions stand 0 to
8 px from the picture and are centred on it, and the reaction stands on the picture's corner clear of them; `picture-message-hover` (a step of
the scene, with the reply scrolled into view) points at the landscape picture and requires its actions shown beside its ❤️ and the
other's hidden. `picture-message-menu` right-clicks the picture:
`chat.saveFileAs` ("Save as…"), `chat.reply` and `chat.copyImage` under the reactions. `picture-message-reply` chooses `chat.reply` in that menu: the composer's quote shows the loaded thumbnail and `chat.image`,
never the link or the file name, and the composer has the focus. `room-picture-message` hovers the picture of a room message: copy-picture,
react, thread and reply beside it, the words keeping their own row. Vitest: `pages/agent-picture-message.test.ts` (the page),
`group-picture-message.test.ts` (the room), `picture-message.test.ts` (quote, clipboard). Core: `tests/agent/test_emoji_reactions.py`,
`tests/members/test_reaction_ask.py`. Not covered offline: the native clipboard of WebView2 (that a pasted picture arrives in another program).

## Copying keeps the shape (R-CLIP-01), and takes only what it stands beside (R-CLIP-02)

A reply's `chat.copy` ("Copy") (the whole reply or one bubble), a member's message in a room (`copy-message`) and in its side thread, and a table's copy
button put the plain words and the same content as formatted HTML on the clipboard (`copyRich` in `ui.ts`, one `ClipboardItem` with
`text/plain` and `text/html`). The HTML is the reply's own rendering cleaned for pasting (`messageClipboardHTML` in `message-content.ts`):
card headers, buttons and diagram views removed, wrappers unwrapped, every attribute but `href`, `colspan`, `rowspan` and `start` dropped,
math as its source, a code block as `<pre><code>`, a web image as a link. Pasted into a notes app or a document, a table arrives as a
table and a list as a list; a plain editor gets the words as before (a table as tab-separated rows). The owner's message and a code
block copy their exact text only. The menu keeps the original owner text available beside a selection or even one code block. Owner selections use plain text alone, including skill names. Tests include `copy-button.test.ts`, `message-rich.test.ts` (table) and `agent-page.test.ts` (reply). Native paste remains a manual check. With Find open, paste a selection that crosses a hit and an authored highlight. Only the authored highlight remains.
In `message-selection.test.ts`, selected rows without a header paste as TSV or a headerless table. Both copies keep even one list number, separate formula blocks, open disclosure lines and closed summaries, omitting folded bodies, hidden table rows and hidden diagram source. A drag across a diagram or chart takes just the surrounding text. Reaction labels and counts are left out of both formats. A drawing alone counts as no selection in every menu and keyboard Copy leaves the clipboard alone.

## Words meant for the model stay out of what the owner reads

- **A page shown is no question (R-PAGE-09).** A task that shows an HTML page (`show_page`) goes on: the page is already a card in
  the thread, so the core makes no owner question (`kind` show_page) of it. The model's
  own note, "The owner can see the page in this conversation.", is a plain fact for the
  model; a member that needs a choice from the owner asks with `ask_owner`. Question rows of that kind written earlier still draw.
  Evidence: `core/tests/agent/test_owner_questions.py` (the page tests).
- **A note to itself is no reply (R-TEXT-05).** In a Chinese, Japanese or Korean conversation, English planning that leads a reply
  (`brain/reasoning.py::split_notes`) is taken off in the CLI loop (`_publish`, `_unthought`) and where every reply is stored
  (`AgentService._message`). "The user must …" with no step of its own beside it (`_OWN_STEP`) is a statement and stays. Tests: `core/tests/agent/test_output_hygiene.py`.
- **No line between two messages (R-TEXT-01).** Versions before `send_message` had a model write `<<<next message>>>` between two messages, and a resumed
  conversation still holds it. `brain/reasoning.py::without_breaks` turns it into a paragraph in `Delivery.send` and the CLI and API answers (both through
  `spoken`, with the reasoning and control tags), in `parse_reply`, and where saved turns, messages and room reports are read. Tests:
  `core/tests/brain/test_reasoning.py`, `core/tests/agent/test_send_message.py`.
- **No reply fields in the words (R-TEXT-09).** A reply whose words end with the rest of its own object (`","messages":[…],"memory":[],"need":""}`), as a ChatGPT
  sign-in model has written, is shown without it; authored JSON stays. Core-only: `core/tests/agent/test_reply_envelopes.py`.
- **The outermost frame wins (R-TEXT-06).** `parse_reply` takes the 《答。…》 frame off the whole authored message before it is cut into
  pieces; `plain_replies` (core) and `plainReplies` (`app/src/shared/anime.ts`) open a line only where none is open.
- **No pointer to `detail` (R-TEXT-07).** The conversation folds `detail` away, so `parse_reply` takes 「見 detail」 out and says what
  the field held in the reply.
- **The wake line is an event, not a reply (R-TEXT-08).** `computer_woke` is drawn by `publicEventsHTML` as `.bot-renamed[data-computer-woke]`;
  look scene `computer-wake-line` asserts one such line and no reply of the member's.
- **A data-floor refusal does not end the turn (R-FLOOR-04).** The model is told up to three times, and answers with what it can.

## A file the owner attaches reaches the model as it is (R-ATTACH-RAW-01, R-ATTACH-RAW-02, R-ATTACH-RAW-03)

A file attached to a message reaches the model as raw data: a member given an `.html` file to copy
its design receives the page's source, not only its visible text (`services/file_reader.py` `read_text` does not run `.html` through a text
extractor, and `agent/attachment_inputs.py` `text_context` does not wrap the result in JSON). A text file (`is_text`: the
extension set, `text/*`, JSON, XML, YAML, JavaScript) is read as its source, character for character, by every consumer of
`read_text`: the inline context of an API or CLI turn (`agent/service.py`, the background worker's `_prompts`) and the
`read_attachment` tool. In the inline context a line of facts is followed by the raw text (never inside a JSON string, so no
quote or line end is escaped), inside the same untrusted wrapper; the prompt's own delimiter tags are neutralized. A file over
the limit is not pasted (R-ATTACH-RAW-02): the facts line (`lines`, `pasted: false`) and a note (`reference_note`) name
`read_attachment (index N, offset 1)` and the stored path; a CLI brain opens that path with its own Read. `read_attachment`
reads a text file like Claude Code's Read (R-ATTACH-RAW-03, `read_lines`): `offset` (1-based line) and `limit`, 2000 lines by
default, `cat -n` numbering, a line over 2000 characters cut with a note (base64 inside it shown as a marker first), a
60,000-character cap per call, and `next_offset` with a note when there is more. Images, PDF, Office
documents and media keep their readers. Offline evidence: `core/tests/agent/test_raw_attachments.py` (API and CLI brains,
every text type), `core/tests/agent/test_attachment_read_on.py` (a 100 KB embedded font, long lines, paging, edges, the tool
call), the room and worker prompts in `core/tests/background/test_attachment_text.py`.
A refused `read_attachment` (R-ATTACH-RAW-04) says which case it is, the same in a conversation and in the worker: no files in
this turn, a number out of range with the files it can read, or a window that is not valid; evidence
`core/tests/agent/test_attachment_refusals.py` and `core/tests/background/test_web_tools.py`.
A 3.4 MB log attached after three long turns is named, not pasted, and the request still carries every earlier turn whole
(`test_attachment_text.py::test_attachment_cannot_consume_history_budget`).
Not covered: a real model's use of the source, a native attach in the running app.

## One file, one conversation (R-FILE-07, R-COMP-FILE-03, R-DELEGATE-07)

Every stored file belongs to one conversation: a private conversation, a room thread, or the turn it came with
(`attachment_owners`, migration 116, which gives each file of earlier turns, saved versions, rooms and media messages to the
conversation that used it first and grants it to the others that used it). A file is recorded when it is written (an owner's upload when its message is sent, `attach_file`, a
download, a generated picture, video or voice), and every place that hands a stored file to a member checks it first
(`attachment_store.check_ownership`, `select`): the speaker's own conversation, or a grant a colleague wrote. A turn lists
its message's files and its conversation's earlier files with their numbers, and says to take one onto the computer with
`attachment_to_computer` (index or ID): the core copies it into the team folder's `attachments` folder under the name it
came with, numbered when the name is taken, never over a file or through a link (`computer/attachment_transfer.py`
`place_attachment`, `services/video.py` `place`, `owner_transfer.place_remote` for a computer on another machine).
`handoff`, `room_post` and `ask_member` take `files` (up to 20); all are checked before anything is sent, and the receiver
lists them with its earlier files (`attachment_shares`). A file named by its ID, or read by its path (R-FLOOR-03), may be of
any conversation. A replaced or deleted version's files and grants reach no later turn's list, though the owner still sees that version; an upload
is claimed only by the message admitted with it; a stopped write records its file or removes it; a sub-worker started with
`delegate` owns its files (`task:<id>`) until it returns them. An inventory test names every production reader and writer of
the store, and fails on a renamed receiver or a guard named and not called.
Offline evidence: `core/tests/computer/test_attachment_transfer.py`, `core/tests/architecture/test_attachment_inventory.py`,
`core/tests/brain/test_attachment_ownership_migration.py`, `core/tests/computer/test_host_download_card.py`,
`core/tests/background/test_handoff.py`, `core/tests/members/test_rooms.py`, `core/tests/members/test_answering.py`,
`core/tests/messaging/test_links.py`, `core/tests/agent/test_message_edits.py`, `core/tests/services/test_attachment_upload.py`,
`core/tests/background/test_delegate.py`, `core/tests/computer/test_datasets.py`.
Not covered: a real Chrome upload of a taken file, the copy in a running Docker computer or one on another machine, and a
live model choosing the tool.

## A video the owner attaches is watched, not only heard (R-ATTACH-VIDEO-01..04)

A video attached to a message is passed on as it is wherever the model can take it. `read_file` does not make a video into its audio's transcript only, and a CLI brain
is not given the original's path on the owner's PC, which the member's own computer cannot open, so a member given a 138 MB screen
recording can see it (`services/video.py`): a
model whose OpenRouter list takes video is given the video as it is (`video_url`, a `data:` URL, up to 15 MiB, mp4 mpeg mov
webm; `ServiceHub._watch_video`, `Vision.watch_raw`); every other brain's reading is frames evenly spaced over the video (one
every ~5 s, 8 to 32, each labelled `Frame at 0:35`, at most 768 px, JPEG; `extract_frames`) read by the vision model
(`Vision.watch`) beside the transcript: the member's own model when it takes images, the Images row only for one that does not (R-HELPER-01). Any other CLI brain gets the frames themselves from `read_attachment`, as it gets an attached image and a PDF's scanned pages (MCP image blocks, `Tools.read_attachment`), and a Claude or Codex member is handed those frames natively with its message
(`CliLoop._native_images`, `drivers.py`: a text line with the time before each image); the original stays in the store and
the prompt names `attachment_to_computer` to take a copy onto its computer, as for any file (R-COMP-FILE-03). `read_attachment` takes `start` and `end`
(seconds) to look closer at part of a video. Offline evidence: `core/tests/services/test_video.py` (real ffmpeg on a generated
clip: the frames, the sizes, the range, the OpenRouter parts, the numbered copy), `core/tests/agent/test_video_attachments.py` (a fake
Claude and Codex given a 20 s clip: the frames, the labels, the `attachment_to_computer` note; the task and room prompt).
Not covered: a real model watching a real video (a live check: attach a screen recording of a few minutes to a Claude CLI member,
a Codex member and an OpenRouter member, and ask what is on the screen at 1:30), the frames in the running Docker computer, a
native attach in the running app (no app file was changed).

```powershell
node scripts\verify.mjs --contract
```

## No card of changed files; the member undoes in chat (R-CARD-15, R-CARD-17, R-COMP-UNDO-01)

There is no card under a finished turn (a "N files changed" card with open-changes and undo-changes buttons, a work-result heading, a green done mark and a files-changed count) and no file-changes entry in the member computer panel's ⋯ menu.
There is no `task-result.ts`, `checkpoint-view.ts`, `.task-result` or `.desktop-checkpoints` style, `data-task-result-slot` in `timeline.ts` or owner RPC
`computer.checkpoints`. Instead:

- A finished turn that changed files shows its reply and nothing under it, in a private conversation, a room, a routine and a background task alike.
- The record stays in the core: before a turn's first change the member's computer keeps a copy of its workspace (`core/src/raphael_core/computer/checkpoints.py`, at
  most 20 per member). The owner asks in chat (「剛剛那個改壞了，改回去」, 「只把 report.md 改回原本的」) and the member undoes it with its tool `file_history`
  (`list`, `show`, `restore`; T0 like `write_file`; it takes the run's own checkpoint first, and a file changed again since is kept). Nothing in the app lists or restores files.
- What the member's `file_history` lists is still decided by the core's own rules: no hidden folder, package or build store, cache, lock or partial file, bare-hash name or
  browser profile (R-CARD-18, R-CARD-20, `checkpoints.py` `noise_folder`, `noise_file`), and the counts are null where text could not be compared (R-CARD-16).

```powershell
npm run look -- card-task-no-file-card computer-menu-teach-only card-sheet --theme both --width 1120,720,1920x1080
```

`card-task-no-file-card` (a done turn of a member whose computer changed files, fixture `cardTaskResult`) asserts the reply is on screen as prose, no `.task-result`,
`[data-task-result-slot]` or `[data-task-result]`, none of the words of the open-changes and undo-changes buttons, and no `computer.checkpoints` call; `card-sheet` waits on the turn
`.tn[data-id="980"]`, not on a card. `computer-menu-teach-only` is in `member-computer.md`. Core: `core/tests/computer/test_checkpoints.py`;
`npm run verify -- --contract` after a change to what the core lists.


## A sign-in the CLI refused is mended once for every routine (R-CLI-SIGNIN-03)

Routine runs that would start on a CLI that has just refused its sign-in end unstarted with the same sentence and the same
turn failure `cause`, so the one button of R-CLI-SIGNIN-02 stands under each of them (the newest answered reply of its
conversation). A sign-in finished from that button under a task's reply (a routine's run) runs the failed task again through
the core (`signinRetry` in `cli-signin.ts`) in place of asking the routine's title as a question. The scenes
`chat-cli-expired` and `chat-cli-signin-flow` still stand for the button; the retry choice is covered by
`cli-signin.test.ts`, and the native sign-in console and a real routine are unverified offline.

## What a program writes by itself is not the member's work (R-CARD-18, R-CARD-19)

A program that runs by itself under a member (a browser's component updater, on-device models, extension manifests) writes files that are not the member's work (core `computer/checkpoints.py`): a turn's checkpoint is the workspace as it was at the turn's first command, and the changes are the
difference to the folder now, so anything that appears in `/home/cua/workspace` meanwhile would count as the member's. The names in
`EXCLUDED` (`.browser-profiles`, `.cache`, ...) are left out by folder name; the browser's own files can lie under another name:
`member-<16 hex>` is the folder the carry-over (`carry.py`, run by the member's first browser use) makes for an older computer's home
that no member record names, and a Chrome user-data directory in it, or
anywhere else outside `.browser-profiles`, must not be counted file by file, hashed by a live walk, or read whole on both sides to learn it is not text.
`checkpoints.py` does not walk a browser's user-data directory (found by its marker files), `PROGRAM_FOLDERS` and lock files, and
`_changes` also drops them from a checkpoint kept before (and `restore` never undoes them); a folder carried in whole in the window
(`.raphael-carried-member`, 16 bytes) is not listed; text is read only for small text files (R-CARD-19), and a closed window is compared once.
No image change, no UI change: a turn with only such files leaves nothing to list. Not covered here: a real Chrome run on a computer.

```powershell
python -m pytest tests/computer/test_checkpoints.py tests/computer/test_checkpoint_revision.py   # from core/, PYTHONPATH=src
npm run verify -- --contract                                                                      # from app/
```

## An address in words read whole is a link (R-LINK-01)

Focus a link and check that its preview describes it until Escape. Outside a message an address would be dead text, as in a permission card's words or a routine's instructions. `linkedText` (`message-content.ts`, sharing `bareUrl` with the message renderer) draws plain
words with each `http(s)` address as a link whose words are the address itself, and `installLinkOpener` (`link-opener.ts`, started in
`main.ts`) is the window's one listener for every `[data-act="open-url"]`: a click, Ctrl or Shift click and middle click open it
through `open_external_url`, taken before the row, card or panel around it hears the press (the conversation page has no
handler of its own; a message's link chip opens the same way). Linked: a conversation card's
words (`cardHTML` body) and a question card's title, a permission card's message and step, a sent mail, a connection's technical
reason, a room's decisions, a routine's instructions (the view opened from the member panel), a template's words, a connected step's
result and a connected app's description. Plain on purpose: fields being edited (mail
drafts), one-line previews cut short (sidebar rows, chips, quotes, search snippets, card titles other than a question's), words
inside a button (a routine row, a question's options, member settings' personality and instructions), code and file contents, and
the page card's "open this?" dialog, whose address must not open without its Yes.

`urls-card` (fixture `linkedReason`: a long address in full-width brackets in a permission card's
words) and `urls-member-routine` (a routine read from the member panel, its instructions with Chinese words right after the address)
press the link with the real mouse and run `urls-are-links`: the link's words are the address it opens, it ends before the
punctuation or words after it, every line of it is inside its words and what holds them at that width, it is the `--link` colour, and
exactly one `open_external_url` with that address was made while nothing around it was answered or changed. Not covered here: the
native shell opening the browser.

```powershell
npm run look -- urls-card urls-member-routine card-permission-waiting card-question-waiting card-message-waiting card-connect-failed card-sheet details-routine-view routine-view-failed room-status-board template-review-pages link-chips --theme both --width 1120,720,1920x1080
```

In a reply a link's words take the colour of the text around them over a faint underline that grows full under the pointer, after its
logo in a small tile; a mail address, bare or linked, is in the member's colour with no mark (`link-mark.ts`, `app-logos.ts`). In the owner's own bubble a link is plain words as typed, underlined in the words' colour, with no mark or title,
and the preview shows only when the pointer rests on it (R-UI-82, R-LINK-02).

## A model's link to a file it delivered is that file's chip (R-MSG-LINK-01)

A routine's message once ended with
`[已查核的部分紀錄](attachment:4e43d6d3fd9d47fab8b552f849c3c48b.md)` as written: a model links the file it delivered by its stored id
(the core reads that form, members/library.py), and the renderer (`message-content.ts`) must not show the whole link as text because it knows only `http(s)` targets:
`[words](attachment:<id>)` is the file's chip (the `fileChipHTML` of the team folder's files, inline in the
words) that opens that file through `attachment-open` when the id is a file of the conversation (`knownFiles` in `timeline.ts`:
what the owner attached, what a member delivered in a media message, over every turn, put in `TimelineState.files` by `lines()`);
any other `attachment:` target is its words alone, and a renderer that is not given the files (a group, search, copy) shows
the words alone. `message-attachment-link` mirrors the picture (the file's card, the routine line, the message with a known link and a
link to a file no turn holds) and presses the chip: no raw target in the words, one chip with its words standing in the line, the
file card above, and one `open_attachment` call with that id. Not covered: the native open of the file itself.

```powershell
npm run look -- message-attachment-link composer-send-while-working transcript-working link-chips --theme both --width 1120,720,1920x1080
```

An image link to a stored file is its chip too (R-MSG-LINK-02). A member's reply ended with
`![影片中的反向金字塔截圖](attachment:<id>.png)` under the picture it had just sent as a media message, which the renderer must not show as
raw markdown: `parseMessageBlocks` takes only `http(s)` images, so `inline` reads an
image whose target is of the `attachment:` kind as R-MSG-LINK-01 reads a link: a file of the conversation is its chip (the picture
itself stays the media message above, not drawn twice), any other target says "Picture “<words>” is not available" (`chat.pictureMissing`,
`chat.pictureMissingBare`, all 15 locales), a renderer given no files shows the words alone, and one still arriving shows its words.
attachment-links.test.ts holds it with a turn of the real shape; `message-attachment-link` does not draw an image link yet.

## A link a phone cannot open goes as the file, or in words (R-MSG-LINK-03)

Links that members send to Telegram are opened on a phone, and some could not be opened: three replies of 43
Telegram turns (and 22 tasks) named a file by its path in the member's computer (`/home/cua/team/...`), next to six with
public links that open. Every message to an outside chat (Telegram, Slack, Discord; Raphael's bot and a member's own; a reply,
a task's report, a routine's) leaves through `Switchboard.tell`, and there it passes `messaging/links.py deliverable`. The one
judgement is `unreachable(target)`: a path of a computer (POSIX under a system top folder, `~/`, a drive letter, a share,
`file:`, `sandbox:`), an `attachment:` link, this PC's page host (`http://127.0.0.1:<port>/p/<token>`) and any other local
address (loopback, private, link-local and shared ranges, a one-label name, `.local`/`.internal`/… and `localhost:<port>`
without a scheme). A public link, `mailto:`, `tg:` and an API path like `/api/users` are none. The app's `LinkedFiles`
finds the file: a path under the member's `/home/cua/workspace` or `/home/cua/team`, read from the folder this PC keeps for it
(the reach of its `attach_file`; a computer on another host has none here), a stored `attachment:` id, or a page as the HTML
file `pages.export` saves (`Pages.file_at`; a report or a plugin's page is none). A found file goes after the messages through
the channel's own document/photo upload, once (a file the turn already delivered is not sent again), and its link becomes its
name; anything else becomes its name or words and a note in the interface language (`link_file`, `link_local`, all 15 locales),
never the dead link. A path of this PC is never uploaded for a link (R-BATCH-02). A link in a fenced code block is code.
The member is told twice: the turn being answered from a chat carries `PHONE_LINKS` with its source line (attach the file with
`attach_file`), and a turn of the conversation so far that went over a chat says how many of its links a phone cannot open.
Offline contracts: core/tests/messaging/test_links.py (the judgement table, words in five languages, the folders, a fake Bot API
receiving the document and no dead link, a report naming the member whose work it was) and
core/tests/agent/test_card_context.py (the note in the next actual prompt). Not covered: a real Telegram chat on a phone.

## A message a chat app delivers again is answered once (R-MSG-REDELIVER-01, R-MSG-REDELIVER-02, R-MSG-REDELIVER-03, R-MSG-REDELIVER-04)

A message that still waits when Raphael ends is answered after the next start (R-MSG-WAIT-01, `messaging/waiting.py`). Each channel hands the switchboard the app's own message id (`Incoming.message_id`: Telegram `message_id`, Slack `ts`, Discord
`id`); an album is keyed by the sorted ids of its messages. `agent.ask` takes it as `channel_message`; the messaging service puts
the bot's identity before it, and the core keeps `<session>#<bot>#<id>` in `channel_receipts` (schema 108), written in the same
transaction as the turn (`AgentInbox.admit`, or `_record` for a message that answers a waiting question or joins running work). A
message seen again returns `duplicate`, or the stored reply of its turn when that reply was not sent; a turn that ended in error
or expired (a crash, or a core that closed mid-turn) is run again. A voice message is looked up (`Switchboard` `redelivered`)
before it is transcribed. The receipt also holds the delivery of the reply: `Switchboard.tell(turn=...)` sends piece by piece
(`pieces` and `send_piece` of each channel), records how many pieces and files the app accepted and marks the reply sent once all
did, so a failed send resumes after the last piece that went out. A failure is recorded (`ChannelReceipts.failed`): network and
rate limits retry after a wait that doubles, up to six attempts; any other refusal gives the reply up. `MessagingService.resend_unsent`
sends the replies still pending every minute and at start, under the chat's lock (`Switchboard.resume`, which skips a chat whose
lock a live turn holds until the next round), once their turn settled at least thirty seconds ago and within a day of the message;
an unexpected error on one reply counts as a failed attempt; it ends with its channel. A turn a closing core cuts short is
expired at every cancel point (`AgentService._cancel_status`), except one a newer message replaced (superseded). A piece that went out and was cut short before
it was recorded is sent again (at-least-once). Commands, unsupported-message notices and pairing notices carry no key on purpose.
A background task's report to the chat of its turn rides the same receipt: `App._worker_notice` opens the turn's row again
(`ChannelReceipts.reopen`: pending, no attempts, received now; a turn without a row gets `<session>#task:<id>`) when the turn
ended done in that chat's session, then sends the turn's stored reply through `_report_platform_reply` with `turn=`, so the
pieces already sent are skipped and `resend_unsent` replays the same stored reply after a failure or a restart; a failed or
limited task, or a turn of another session, keeps the one send without a receipt
(core/tests/messaging/test_redelivery.py::test_background_channel_result_retries_without_run). Not covered: pieces count by
position, so files the turn's first reply already sent are counted before the report's pieces.
Offline contract: core/tests/messaging/test_redelivery.py, with the real payload parsers of the three apps, the real piece
splitting of each channel, a fake chat app and a counting fake model; core/tests/brain/test_channel_receipts_migration.py for the
table. Not covered: a real Telegram, Slack or Discord delivery.

## One member, one working slime (R-SLIME-03)

A member has one working slime at a time, even when a reply queued research in the background (an empty slime under the reply and a task line with the
slime and its progress words under that would be two).
A reply and the task it handed to the background are separate turns of one conversation, each of which would draw its own working slime
(`turnHTML`): the earlier one waits (a task or card waiting on the owner), so its face has no words, and the newer task line works.
`standingPresence` (timeline.ts) decides for the whole thread, in `lines()` of `pages/agent.ts`: the newest turn that works
stands (a task line with progress words wins over a face that only waits), every other turn draws none (`TurnLook.presenceTurnId`),
and what the owner has just sent or is saying is newer than all of them and takes the slime under the newest bubble, with the working
turn's words. `slime-one-working` mirrors the picture (a reply, a task that waits, a task that works) and counts the working slimes
in the thread: exactly one, on the line that works with its words, none under the reply (two lines, two moving, fail it). A group's thinking lines are per member and per message and are not part of this rule.

```powershell
npm run look -- slime-one-working composer-stop-background composer-queued composer-send-while-working composer-stop-pending transcript-working running --theme both --width 1120,720,1920x1080
```

## Editing in the bubble and returning a message to the composer (R-UI-163, R-UI-190, R-REWIND-01)

`chat.edit` opens the message's own editor while the member thinks, answers or has finished, with or without an answer. Opening it leaves the composer, work and thread intact.
On an earlier private message the owner typed or spoke to open a turn, the menu offers `chat.rewind` (red, not while a bubble editor is open or a confirmed go back runs, and no editor opens meanwhile). Work the thread shows (turns, tasks, colleague handoffs) or a recording disables it, and confirming checks again. Confirmation asks the core (`agent/rewind.py`), which refuses with its reason (`chat.rewindBusy`, `chat.rewindReminder`, `chat.rewindShared`, `chat.rewindChanged`, then reloads the thread) while work runs or waits, a card waits, a reminder is pending, the tail changed, or something in the removed part is also kept outside the conversation; otherwise it removes that turn and those after it in display order, including their drafts and pages, and the next request starts a fresh native session from the kept history with no added note.
The words, files and quote follow the current draft in the focused composer without sending. Files and memories stay in place. A test reads the schema so every column that points at a message is decided for going back. `pages/agent-edit.test.ts` covers the menus, reasons, confirmation and read notices; Cancel on a message already steered into a turn deletes nothing; the core answers `read`, and only then the app says it was read. A pending background command keeps its wake and blocks rewind. A successful rewind removes side exchanges that saw the discarded turns, retaining earlier questions in the same chat.

**Cancel and Stop.** Two actions put an unanswered message back in the composer
(`gaveTurn` in `message-edit.ts`, the core's `answered_through` in `agent/answered.py`: a reply or media line with words, the answer of a turn without reply lines, a draft, a page, a template or a question
the owner answered; thinking, progress lines, steps and cards that wait are no answer): `common.cancel` in its menu (`takesBack` in `timeline.ts` gives the line `data-owner-act="cancel"`; `agent.history.retract`,
the words after what the composer held, R-UI-190) and Stop or Escape twice (`agent.history.stop`, with the waiting messages, R-CHAT-STOP-01). Once something was given, the message has no `common.cancel` and Stop only stops; `agent.history.retract` decides again, so a message
answered as `common.cancel` was pressed is stopped and stays (`deleted: 0`), and the page reads the thread anew after either. Both put the exchange before an unanswered edit back (`AgentHistory.restore_previous`). `common.cancel` holds the queue of its conversation until the
message is gone (`_taking_back`), and a message that had joined it unanswered goes back to the front of the queue. Taken back, the message's steps leave the thread with it, while what they did outside it (a file written) stays.

**Nothing the composer holds is touched by an edit (verified against every kind of message, state and ending, `pages/agent-edit.test.ts`).** The kinds
checked: words only, one picture, several pictures, a file, pictures without words, a quote, a mention, a skill, a spoken question; the states: an empty
composer, words, words with a picture, a picture only, a recording; the endings: sent, Escape, Escape twice after a change, another conversation and back, a
routine's turn from the core. Stop while an edit is open gives the queued words back to the composer and leaves the editor as it is; Escape in the editor
closes the editor only, never the work, while Escape in the composer stays the work's own.
Opening the editor, leaving it and dropping a missing file keep the bubble's top on the same pixel (`holdRichPlace` in `message-rich.ts`), also at the end
of the conversation. Only buttons that would lie under the composer move the view as far as needed.
Cancel and Send restore following if the reader stayed at the bottom. Edit above a running command, then check that the count stays fully visible after the answer and another arrival. Repeat while reading higher up and verify the same reading place (`pages/agent-edit.test.ts`).

**The edit stands where its message stood.** With routine turns
newer than the owner's message, an edit written at the end of the thread would move away from its message, and when the message was the newest the new row
would take the old row's id (the table reuses the id of a deleted last row), which the app would hide by id until the member had finished answering, so the message
would vanish for the whole turn. `agent.ask` with `replace_turn_id` writes the edit with the id and `created_at_ms` of the turn it replaces (`place` in
`AgentHistory.add`, `_Ask.place`), unless that row is still there (a message that only waited in the queue is withdrawn, not deleted: the edit is then
written at the end). The app keeps the old message in its place while the edit is on its way (`Outgoing.replaces`, `lines()` in `pages/agent.ts`)
and keeps a reader higher up in place. `settlePending` takes a turn that names the request as the edit whatever its time. The retraction forgets the
brain's resume session and the summary because they hold the old words, and `MembersService.forget_delivery` so the edit's "finished" is told again
(its key is the id and the time, which the edit shares with the message).
Unchecked: an edit sent while the member is working on a later message is steered into that work by the queue (as any message), and then stands in its
place as a message without a reply of its own.

```powershell
npm run look -- message-edit-open message-edit-long message-edit-armed message-edit-cancelled message-edit-sent message-edit-placed message-edit-picture message-edit-draft message-edit-draft-sent chat actions message-hugs-bubble reaction-owner reaction-row member-text --theme both --width 1120,720,1920x1080
```

These scenes open member 1's conversation with its message 8201 still being thought about (`ownerThinking` in the mock: running, no reply), and `chat.edit` opens
the editor in its bubble. `message-edit-before` (a step of the scenes) records the sent message (its words, its pictures, its bubble's box).
`message-edit-open` and `message-edit-long` (a message of several lines, the field growing with them) assert, after `chat.edit`: the bubble is the editor with the
words ready (the caret after them, the focus in the field), the member's live line still there, the composer empty and unmarked, and no send, stop or
retraction; `message-edit-armed` is the first Escape on changed words (`common.cancel` armed with its hint, the words and the focus kept); `message-edit-cancelled` is
Escape on a message with a picture straight after `chat.edit`: the bubble and its picture stand as large and where they were, nothing sent; `message-edit-sent` types
new words and presses Enter: one `agent_ask_text` with the words and `replaceTurnId`, one `.tn[data-id]` with the new words, the composer empty, nothing waiting.
`message-edit-placed` runs a thread with the 07:00 and 08:00 routine turns after the message against the look mock, which retracts and writes the
edit as the core does: `message-edit-pending` (the edit stands first, above the routine turns, nothing at the end), `message-edit-written` (the same
place with the member answering) and `message-edit-answered`. `message-edit-picture` is `message-edit-open` for a message with a picture (the picture stays
above the editor at its size), after `owner-picture-actions` on the sent message. `message-edit-draft` writes words in the composer first and opens the
editor (`message-edit-draft-held`: the composer still holds those words) and leaves it with Escape (`message-edit-draft-back`: the words still there, the
message in the thread once, nothing sent); `message-edit-draft-sent` sends the edit instead (the words still there, the edited message once in its place,
one call naming it).

### Stop and Escape twice only stop (R-CHAT-STOP-02, R-CHAT-STOP-01)

```powershell
npm run look -- stop-after-thinking stop-after-words-esc stop-after-step stop-closes-card stop-before-anything stop-before-anything-esc message-edit-open composer-queued-stop owner-sendnow-order esc-main-armed --theme both --width 1120,720,1920x1080
```

These scenes open member 1's conversation with its message 8201 still being worked on (`ownerThinking`), and the mock's `stopShown` says what the member has shown of its reply:
a thinking line (`stop-after-thinking`), words (`stop-after-words-esc`), a step (`stop-after-step`) or nothing (`stop-before-anything`, `stop-before-anything-esc`).
The mock's `agent.history.stop` settles the turn as the core does: with no real bubble (words or a picture), draft, page, template or answered question, the turn is taken back and its words
are returned, so a thinking line, a step or a waiting card alone does not keep it; with one, it is closed `cancelled` with the words it had and nothing added. `stop-before`
(a step) records the owner's bubble (its words and box) and what was shown (the thinking block, the words, the step line). `stop-keeps-reply` asserts, after the
composer's Stop (a press) or Escape twice: one `agent.history.stop` and no `agent_retract`, the owner's bubble in the thread with its words and its box as
before, what was shown there as it was, the member no longer at work, no cancel word anywhere in the thread (`ownerQuestion.cancelled`, `agent.reason.cancelled`, `handoff.cancelled`, cancel, stopped), no toast or
failure card, no failure styling or Run again, and the composer empty and idle. `stop-takes-back` asserts the case of no real bubble (`stop-after-thinking`,
`stop-after-step`, `stop-before-anything`): one Stop call, the turn gone from the thread, its words in the composer, no word of the stop. `message-edit-open`
is the separate action (`chat.edit` in the menu, the editor in the bubble);
`composer-queued-stop` and `esc-main-armed` are the existing Stop consumers, and `owner-sendnow-order` keeps the wording of a card closed by a newer message (the turn is superseded, not stopped).
`stop-closes-card` (`stopShown: 'card'`) presses Escape twice at a permission
question: the message was not answered, so its turn leaves the thread with the card and its words are in the composer (a permission card closed by a stop or a newer message leaves in every other case too, and an answered one stays as one shut line, R-CARD-PERM-01;
the fixtures of `card-permission-once`, `-always`, `-deny` and `card-message-*` carry no place for that line, so there the answered card goes); `stopped-cards.test.ts` holds that a connection, key,
question, proposal or draft card closed by the stop keeps its action, with no status, buttons or ×. The group chat's scene is `room-stop-after-reply` in `team-and-rooms.md`. The card of a background task (`taskCardHTML`, `timeline.ts`) is drawn nowhere in the
app's thread today (only tests call `stepsHTML`), so no scene can show it: a task the owner stopped keeps its count with no `agent.reason.cancelled` and no empty `.task-mark` slot in `timeline.test.ts`.

## The editor in the bubble, and an answered message keeps its first exchange as a version (R-UI-163)

`chat.edit` opens an editor in the owner's last message's own bubble, whatever the state of its work. Sending it stops the work still under way, as Stop does, and
when the member had answered it with a real bubble the edit becomes the message's second version: the first exchange stays, and ‹ 2/2 › under the bubble
shows either one; a message answered with nothing yet is only replaced. Only the owner's last message can be edited at all.

**One rule decides `chat.edit`.** `ownerEditable(turn, last)` in `message-edit.ts`: false when the message is not the owner's last (`lastOwnerTurnId`: the newest turn
that opens with their own words; a routine's run after it does not count, a message still on its way does), for a queued one (`common.cancel` and `chat.sendNow` stay) or an
earlier version, true otherwise. `messageMenu` asks it when the menu opens and `editMessage` asks it again; a line carries a hidden `chat.edit` for every message it
could take as the last, and `showLastEdit` shows the last one's after each draw, so the thread's lines do not depend on which is last (a message that stops
being the last is not drawn again; `data-owner-act` is `own`, or `cancel` while `common.cancel` can still take it back).

**The editor in the bubble.** `editInBubble` reads the message as the composer would (`draftFor`), `openEditor` keeps it as `bubbleEdit` (the conversation's
key and the files and quote) and sets `TimelineState.bubbleEditing`; `turnHTML` draws `ownerEditorHTML` in place of the bubble (`.owner-message.is-editing[data-msg-editor]`,
the `.bubble` with a `[data-edit-input]` textarea sized by `field-sizing: content` and the `common.cancel` / `chat.send` row inside its bottom right), the message's quote and files above it as sent
and the actions beside it held (`is-held`, `inert`) so nothing moves. `carryEditor` keeps the words, the caret and the focus across redraws. Enter (`sendsOnEnter`, the composer's rule) or
`chat.send` runs `sendBubbleEdit`: one `agentAskText` call (`replaceTurnId`, the files by their stored copies, the quote) with an `Outgoing`
that `replaces` the message, so the edit stands in its place on its way; a failure opens the editor again with the words as typed. Escape is a cancel gesture of
its own (immediate on the original words, armed on `common.cancel` once they changed). `render` closes the editor when the conversation changes, the message goes, or it
is no longer the owner's last (the owner sent something from the composer). The composer is never touched.

**Versions.** The core keeps each earlier version in `agent_turn_versions` (migration 87, `AgentHistory.snapshot`/`versions`): the words, files and quote and
the reply, media and event lines its member answered with, taken after the old work was stopped and before the old turn goes in the same transaction that admits the replacement, after its files are stored. The pages of the answer stay in `pages` with the version's number (`pages.version`, R-PAGE-22): set aside while the turn is written anew (`_set_pages_aside`, `_bring_pages_back`), in the Library as before, and read by no member. Stop returns an unanswered edit to the composer and restores its preceding exchange. A progress line, a thinking line or a step alone is no answer.
`AgentHistory.add(versions=...)` writes them back with the new turn in one transaction (the `agent_turn_versions_delete` trigger takes them with any deleted
turn, so an id the table gives again never shows them). `_turn_views` adds `version`/`versions`; `agent.history.version {member_id, conversation_id, turn_id,
version}` returns one version in the shape of a turn (an earlier one with its pages and no steps, task or other cards). `versionPagerHTML` draws ‹ n/n › under the bubble
(`.msg-versions`, `role="group"`, the message actions' bare icon buttons with their names and app tooltips, `aria-live` on the count). `showVersion` reads an
earlier version once (`versionTurns`), keeps the choice per conversation (`shownVersions`, forgotten when a newer version comes) and keeps the focus on the
pager; `shownTurn` puts the chosen version in the line, and `messageSource` reads it (Copy copies its words). An earlier version is read only: `earlierVersion`
gives its bubble and replies Copy alone (`messageActionsHTML(…, actionable=false)`), no ⋯, reaction, Run again or sign-in. The member reads the newest alone:
the retraction forgets the brain's resume session and the summaries, and only `agent.history.version` reads the kept rows (`core/tests/agent/test_edit_versions.py`
checks the model's own messages for the second run and the next one, the search and `recent`; `core/tests/test_e2e_edit_versions.py` drives it over stdio).

Edit a follow-up already read during work. `AgentHistory.edit_target` finds the turn that read it. `_remove_joined_answer` uses `read_id` and `after_turn_id` to remove just its replies and update the searchable text.
After restarting the core compare the transcript, the next API request and a rebuilt command session. Earlier answers and other additions stay once. Repeat after a successful write but before the original request has an answer.
Check both requests, only the corrected follow-up and a single write through the existing receipts. See `agent/interruption.py`, `agent/effects.py`, `core/tests/agent/test_joined_edit.py` and `test_effect_recovery.py`.

Not covered: a member's own memory notes written while it answered the first version stay (as after any retraction), and the search does not find the
first version's words.

```powershell
npm run look -- message-edit-bubble-open message-edit-version-answering message-edit-version-earlier message-edit-not-last message-edit-open message-edit-sent message-edit-placed chat actions --theme both --width 1120,720,1920x1080
```

`message-edit-bubble-before` records the answered message's bubble (its box and its computed colour, shape, padding and type). `message-edit-bubble-open` presses
`chat.edit` on it and checks the bubble is the editor with the same style and place (a short message keeps its size), the field focused with the caret after the words,
the held actions hidden and inert, `common.cancel` and `chat.send` 30 px under the bubble at its right edge in no box, the answer still under it, the composer empty and nothing sent.
`message-edit-version-answering` types new words and presses Enter against the mock's `ownerEdit: 'answering'` (the first exchange kept, the edit written as
version 2, running): the new words once in the message's place, ‹ 2/2 › under the bubble at its right edge with › off, the member's slime, no old answer, one call
naming 8201. `message-edit-version-earlier` (`ownerVersions`) presses ‹ and checks 1/2 with the first words and answer, ‹ off and › focused, no ⋯ or reaction in
the line, and one `agent.history.version` read. `message-edit-not-last` (`ownerLater`, a later answered message 8205) opens the later message's menu (`chat.edit` there),
then the earlier one's: `chat.reply` and `chat.copy`, no `chat.edit`.

## A message with a picture keeps the bubble's own width (R-UI-149)

The bubble under a picture takes its own width, not the picture's.
The blue bubble under a picture is not stretched to the picture's width (`.owner-message:has(.me-files) { width: min(420px, 78%) }` would wrap its
words at 420 px and cut a long text with `chat.showAll` ("Show all") far earlier than without a picture). `.me-files` is 420 px (or the column when it is narrower)
and the message is as wide as the wider of the picture and the bubble, both at its right edge: the bubble is as wide as the same words without a picture.
The group room's messages and threads draw the same markup and follow.

One picture keeps its own shape and size within 420 by 200 px (or the column), never enlarged, at the column's right
(`.attachment-grid:not(.is-multiple)`): a phone's screenshot is not a narrow strip in a 420 by 300 box (100% wide,
at most 300 px high, `object-fit: contain`) small enough to read as blurred, and the box shows no grey under the pointer (the
button's hover fill); a small picture is not enlarged to 420 px wide. The picture's button is the picture's own size and keeps no
fill under the pointer. `owner-picture-portrait` sends a 480 by 1040 px screenshot and ends with the pointer on it.

```powershell
npm run look -- owner-picture-short owner-picture-portrait owner-picture-long owner-picture-pending owner-pictures-four message-edit-picture message-edit-open room-files-sent room-files-words-sent chat --theme both --width 1120,720,1920x1080
```

`owner-picture-bubble` (the check of the first four) draws the same words in a bubble without a picture in the
same line, measures it and requires the bubble to be as wide (±1 px), one picture to keep its own shape and size within 420 by
420 px or the column and never enlarged, its button to be the picture's own size, a short
message's bubble not to equal the picture's width, a long one to be wider than the picture, and the bubble to stand under the picture at its right edge.
`owner-picture-short` is a sent message, `owner-picture-long` a message of several lines, `owner-picture-pending` a message on its way (a pasted picture and
Enter, the call held), `message-edit-picture` the message opened in its bubble by `chat.edit` (R-UI-163).

**The actions stand beside the bubble, not the pictures (R-UI-159).** The actions in sight (R-UI-189) stay beside the message bubble and do not change place because of a picture above it.
The actions are not the message's first column, centred on the whole of picture and bubble (`.owner-content`, one grid item in a private conversation, a room and its side thread:
`withFilesHTML`). The message keeps its own layout (R-UI-149) and the actions are anchored to the bubble
(`agent.css`: `anchor-name` on the bubble, `position-anchor` on `.message-actions`, `right: anchor(left)` plus the usual gap, level with its last line, `anchor-scope` per message),
out of the grid, with no column gap left behind, so a wider picture never moves them and R-UI-189's measure holds. The buttons stand in a column of no width and hang out
into the free room at the left, so the bubble keeps one width whatever buttons it has: an Edit that appears or goes never wraps the words again.
Only a side thread keeps their room free (`--beside`, its two buttons), and a picture may use that room. A
`display: contents` box or a three-column subgrid would leave the actions at the picture's left edge or squeeze the bubble.
A message of pictures only keeps them beside the pictures. `owner-picture-actions` (on `owner-picture-short`, `owner-picture-long`, `owner-pictures-four`, `owner-pictures-twelve`, `owner-pictures-mixed` (with a document), `message-edit-picture`
and the room's `room-files-words-sent`) draws the same words and actions without a picture in the same column and requires the actions to end where the bubble begins at the same gap, to be within the
bubble's height and at the same place on it as without a picture, and not at the pictures' height. `room-files-words-sent` passed in a rendered run at 1120, 720 and 1920 in both themes.

## Several pictures: a scrolling row in the composer, small squares once sent (R-ATTACH-01, R-ATTACH-02)

The composer's pictures scroll sideways in one row (twelve of them do not run past its right edge out of the mouse's reach), and sent
pictures stand as small squares, not a two-column grid of tiles about 230 px wide, several screens tall.

The composer's files (`composerHTML` in `chat-composer.ts`, shared by a member's conversation and a group room) are the shared
chip row: `.cmp-files[data-chip-row]` around `.cmp-file[data-chip-scroll]`, so the wheel moves the row sideways, an arrow and a fade
stand only at an end with more behind it, and a picture reached by Tab comes into view (`chip-scroll.ts`, which also marks the ends
again when chips are added or removed without the row changing size, and when a tile takes its width). A waiting picture is a 64 px tile of itself with no name beside it, its × inside the corner; other files keep one line (R-ATTACH-03). Both arrows scroll in all three composers, including a side thread. Remove follows the chosen file through a read finishing under the open menu. Escape returns to the chip's button. Remove focuses the next chip, then the previous chip if it was last, or the field when the strip empties. A press of Send or Enter waits once for all files with a spinner in Send. Editing, changing files or the reply target, changing the conversation, opening, closing or changing the page, or a read failure cancels that send (R-ATTACH-04). Leaving a conversation, room or side thread keeps unfinished files in its draft. Returning shows the same files, still loading or ready. A failed read removes only that chip and tells the owner where they are. The row is gone with its last file (`.cmp-files:has(> .cmp-file[hidden])`). A picture pressed there opens large and turns to the other waiting pictures (R-MEDIA-07); a file's right click, in a member's composer and a room's alike (`openWaitingFileMenu`), offers `chat.copyImage` for a picture, `chat.saveFileAs` once its bytes are read and `agent.unattach` (R-ATTACH-08).

Sent: `filesHTML` in `timeline.ts` puts two or more pictures in `.attachment-thumbs`, squares of `--pa-pic` (96 px) side by side,
wrapping, every row ending at the bubble's right edge; one picture keeps the R-UI-149 size, a video keeps `.attachment-grid`, and
documents and audio follow, before the bubble. The message on its way, the editor and a group room's message draw the same markup. A
member's pictures are messages of their own (R-UI-156) and are not changed: each has its own actions and reaction.

The squares are 96 px rather than 120 so that four stand in the 452 px a bubble has beside its actions at 1120 px, so twelve take three rows.

```powershell
npm run look -- composer-pictures-strip owner-pictures-four owner-pictures-twelve owner-pictures-mixed owner-pictures-open owner-pictures-pending owner-picture-short owner-picture-pending message-edit-picture room-composer-files room-files-sent attachment-limits --theme both --width 1120,720,1920x1080
```

`composer-pictures-strip` drops twelve numbered pictures on the composer (`file-drop` with `fill` and `label`), checks one row inside the
composer, wider than it, at its start with only the right arrow (`composer-pictures-start`), turns a real wheel over it and checks the row
at its end with only the left arrow, the twelfth picture and its × whole and pressable, and the page and the thread unmoved
(`composer-pictures-end`). The composer's box is at most 768 px wide. In a window of 1400 px or more the checks accept a row that holds all twelve, and then require every picture whole, no
arrow or fade, and a wheel that moves nothing (narrower windows must overflow). `owner-pictures-four`, `-twelve` and `-mixed` (three and a PDF) are the sent message (`ownerPictures`,
`ownerFile` in the mock); `owner-pictures-pending` pastes three and presses Enter; `room-files-sent` is a group room's. Each runs
`owner-pictures-row`: 96 px squares, full rows first, as many side by side as the column holds, no taller than its rows, every row at the
bubble's right edge and the bubble under them; and `owner-picture-bubble` (the bubble keeps its own width). `owner-pictures-open` presses
the third thumbnail and finds that picture in the viewer. Vitest: `attachment-layout.test.ts` (1, 2, 3, 4 and 12 pictures, mixed),
`chat-composer.test.ts` (the row and its wheel), `chip-scroll.test.ts` (ends after a change).

## The delete dialog

The question before a deletion or a history
clearing (`confirmDelete` in member-dialogs.ts: a member, a group, a room, a conversation's history) is one dialog
(R-UI-146), the class `.mb-delete` on the `.mb-confirm` shell:

| | Raphael |
| --- | --- |
| box | 320 px wide on `--float`, 12 px corners (`--r-lg`) |
| padding | 12 px at the top and under the buttons, 16 px at the sides |
| title | 14 px (`--fs-sm`), semibold |
| title to sentence | 8 px (`--sp-2`) |
| sentence | 14 px in `--text` |
| sentence to buttons | 24 px (`--sp-5`) |
| buttons | 32 px tall (`--h-field`), one width, 8 px apart, together as wide as the box, pill; a label too long for its half takes the room it needs |
| colours | Cancel `--btn`, ordinary action `--accent` with `--on-accent`, high-impact action `--close` with `--on-close` (R-UI-184) |

`delete-confirmation` asserts the shape (box 320, the two buttons side by side in one width, Delete last in the
red, no ×, no rule line, the focus on `common.cancel`, a sentence of two lines whose longest line takes at least three quarters of
the box) and returns these numbers. The sentence wraps as ordinary text (`text-wrap: pretty`): `balance` cut it into two
half-width lines with the right of the box empty. A question that deletes nothing (`confirmAsk`) has the same form with
its own primary; `members.newMember` is the small dialog with a form in it (`member-maker`, `member-maker-taken`).

```powershell
npm run look -- member-delete-ask member-delete-ask-computer member-delete press-through-delete-dialog room-delete polish-caption-confirm member-maker member-maker-taken --theme both --width 1120,720,1920x1080
```

## Card buttons at the right; confirmations

A conversation card's
`.card-actions` stands at its right (`row-reverse`): the primary rightmost, the others and the quiet exit to its left,
the primary still first in the markup (R-CARD-01). A confirmation (`.mb-confirm`: restore, reset) is a small
dialog: the question at 17 px, the consequence in secondary words, Cancel then the action at the right, no
line inside it and no × beside a Cancel (R-UI-27). The question before a deletion or a history clearing has a
compact form of its own with a red action (R-UI-146, see [Delete dialog](#the-delete-dialog)). A card drawn failed keeps
one ×: `cardFailure` reuses it instead of adding a second (a message that could not be sent has one). Checks:
the card shell (`the card's buttons stand at its right`), `delete-confirmation`, card-send-failed. A card's and a
confirmation's text buttons stand at the field height (`--h-field`), not the compact one.

The card shell measures the primary against the card's own right padding, not against the end of its row: a row its
parent had shrunk to its button would leave a failed page's `page.retry` ("Try again") at the card's left and still pass. Over
the 152 scenes that show a conversation card (dark, 1120) the measure finds no other card. admin-approval,
member-draft and secret-saved-not-resumed ask for this order (the primary at the right, the head's ×
not taken for the first action). template-skill-expanded presses `[data-tpl-skill] [data-card-disclosure]` (a skill's full text behind its row's disclosure) and `member-templates.test.ts` holds the selector.

```
npm run look -- admin-approval admin-approval-batch admin-approval-long admin-delete-approval admin-delete-approved admin-delete-many admin-delete-many-approved member-draft member-draft-edit admin-cli-draft-edit admin-draft-apply-result chat-secret-saved-not-resumed card-approval card-team card-secret-failed page-gone page-product --theme both --width 1120,720,1920x1080
```

```
npm run look -- room-delete computer-maintenance-reset card-question-waiting card-permission-waiting card-mail-ready card-connect-waiting card-key-waiting card-send-failed card-page-failed card-mcp-draft connector-key email-draft-handed-off chat-secret-masked card-send-retry card-mail-failed card-key-failed --theme both --width 1120,720,1920x1080
```

## Opening a conversation fast

Opening a conversation has to be fast. The core answers requests in order on one loop, so what is asked
first is answered first. A press on a member in the sidebar switches the thread before the page shows, and the page
asks for that thread before anything else (its conversations first on the first open of that member), once; the
page's other reads (computer, commands, questions, status, quotas) follow, and the roster is read only when the page
comes on screen, never on every switch. On a copy of a real database an open must not send the thread's
request 17th, read it twice or read the roster each time (history 0.2-0.8 s, roster 0.2-0.35 s in the core).
Scene: `conversation-open-cost` opens a 50-turn conversation from the sidebar three times (the first cold) and fails
past 1.5 s cold / 1 s coming back, if the first request is not the thread's (or its conversations'), if the thread is
read twice, or if `members.list` is read. Repeated identical reads at start-up share one answer (`api.ts`
`SHARED_READS`, never a conversation's turns), and Settings / Connect apps read ahead only after start-up.

```
npm run look -- conversation-open-cost --theme both --width 1120,720,1920x1080
```

## No view-process control

A reply offers no way to view how it was worked out: no work control,
and no view-process entry in its ⋯ menu. What a member said while working is progress, folded out of sight (dev/u-reply);
the closed work body stays in the page only so a search that finds words in it can open it, and takes no room
(`.work-section:not(.is-open)` is not drawn). What a step was missing stands in sight under the reply with its one
repair (`.turn-prerequisites`), said once (R-UI-120). Under a reply that speaks it
is only the `missing.open` ("Open settings") button, after the reply (the sentence is said once, R-UI-02); a turn with no
words keeps the note's sentence, its button following the sentence.
Scenes: missing-search, missing-provider, missing-pdf, generated-image-missing.

## Reading a stored file (R-FILE-08, R-FILE-11 through R-FILE-14, R-PAGE-18)

Open the same file page from a file card, a checked path in a reply, a team file chip, a task artifact and a Library delivery. Check both themes at narrow widths in conversations, rooms, room threads, side chats and read-only conversations. `file-source.ts` uses `attachments.read` or `computer.file_view` with the core’s `view_kind`. Back and Escape restore the reading place and focus. Save copies the complete original attachment. Paths offer only their existing external or reveal action. Folders and files without a reader take that action directly. Check these routes in `file-page.test.ts`. Distinguish a missing file, an unsupported type and an unreadable document. Check closing during load.

Read source, plain text and a unified patch without a surrounding card. Check the truncation notice at 2 MiB or 20,000 lines, highlighting, gutters, change signs, file names between hairlines and scrolling a long line. Try a rename, new and deleted files, binary changes and a malformed patch.

`commands/attachment.rs` supplies at most 100 MiB as raw bytes after a fresh `attachments.path` or `computer.file_path` check. Try a changed artifact, a symlink outside the grant and a Library handle under a different member. A checked picture opens in the picture viewer. Check the exact shell policy in `app/src/csp.test.ts`. In `file-document.test.ts` and `file-zoom.test.ts` exercise:
- PDF text, destinations and web links. Scroll through many pages, watching near pages draw at device scale and old pages release their canvases. Fonts, maps and decoders ship locally.
- HTML in `page-frame.ts` under the closed frame policy, Markdown in the report column, and SVG in the picture viewer.
- CSV and TSV with quoted delimiters, numbered rows, right-aligned numbers, a sticky header and 20,000 rows.
- DOCX and PPTX fitted to the view on white. Pinch or use Control/Command-wheel to zoom around the pointer from fitted width to four times.
- XLSX in `file-workbook.ts`. Check original formatting, merged cells, frozen panes, pictures, charts and selection copy. Move through visible sheets by keyboard, scroll the light tabs sideways and try a workbook with one visible sheet. Check cell announcements and 50–400% zoom. The page controls float over white in both themes. Scroll the final rows clear of the composer.
- In `file-formulas.test.ts` check a workbook with and without cached results, cross-sheet references, defined names, shared formulas, date and percentage formats, typed results, real errors and unsupported formulas. `file-formulas.ts` loads the local calculation worker only when results are missing. Check leaving, the 200,000-cell and four-second bounds, and that Save and the outside action still use the original.

## One column with the composer

R-UI-45 (at every width the messages and the composer begin and end at the same x): a conversation's column
starts and ends where its composer does, as [Content width](README.md#content-width) says. The thread and the members'
conversation laid over it take the composer's sides (`--pa-dock-x`); the search box floats at the top right, at most
315 px wide and 36 px high. At every width it starts below the header and any tabs, adding 44 px above the first message and the count of waiting cards. Scroll a right bubble under the future box. Opening Find leaves 8 px below the box, moving the bubble at most 44 px. A short reply at the left stays still. Close without scrolling or visiting a hit to return to the original pixel. Visit a hit inside a disclosure, then one farther down the same long reply. Clearing or closing folds it again while the visible line or picture keeps its pixel. A group's side thread aligns its composer with messages and header. Closing a side thread or peer chat ends its listeners and observers. Side drafts survive reopening. At zoom 1, 1.25, 1.4 and 2, measure the same word before and after opening Find in the middle, at the end and in a short conversation. Its top changes by less than half a CSS pixel if it needs no room. Check a card 1 px below the foot moves 7 px and one 8 px below stays still. Repeat with a picture and a file. Delay a search and change the language. Check the loading words before the count and a clear status when reopened. Find a phrase crossing a coloured number in code. Its pieces move together, with one current position. Clear Find and verify the colours, including any that arrived during the search.
Bubbles and the cards between them align as in R-FORM-05. In a group's side thread a message keeps its face at the
column's left; in the group itself the faces hang in the gutter beside the column
(`.au-room-pane`'s `--room-pad`), so its words and cards begin where the composer does: `thread-edges` measures the reply's box, the words (`.ra-body`) and the faces, including the face's slot checked by page-room-draft and owner-card-room-page. `thread-edges` checks every
main-entry scene. The selected matrix covers the private, quick,
group, side-thread and members' conversations, the search field, and the empty and details states:

```powershell
npm run look -- chat member-text missing-search long-owner raphael-one-conversation search shortcut-find-member shortcut-find-room conversation-member-up room-text conversation-room-up room-composer-learn room-thread-open peer-chat empty details --theme both --width 1120,720,1920x1080
npm run look -- chat shortcut-find-member room-thread-open peer-chat --theme both --width 1120,720,1920x1080,1280x800
npm run look -- page-room-draft owner-card-room-page room-text --theme both --width 1120,720,1920x1080
```

The question card in page-room-draft (R-UI-17): its answer field is `--h-field` tall (32 px, 33 with its hairline box) and its
24 px `ownerQuestion.submit` button stands inside it, at its right end. A card's other text buttons are `--h-field` tall (`card-shell`).

## Finding by name forgives typos (R-FIND-01)

Every place that finds a thing by its name uses `app/src/main/find-match.ts`: the @ and / menus, the store and the
connected apps, members, models, languages, time zones, commands and the bot market. Plain matches come first, then a
typo, a missing or extra letter or two swapped letters (from four letters; two typos from seven), so 「@gamil」 offers
Gmail and 「@notoin」 Notion. Numbers and short words are typed right; a space after the words ends an @ or / query.

```powershell
npm run look -- typo-mention completion-filtered completion-mentions plugins-store-search --theme both --width 1120,720,1920x1080
```

## Share in the conversation header

Share left the member panel for the conversation header: the status light at the left, share at the right, symmetric. It
shows in every member's conversation once it is read, never in Raphael's (it is the app's own), and opens one
choice that asks the member, in its own conversation, to write its template (`askInChat(..., "share-template")`).
The panel's left tool is the settings gear.

```powershell
npm run look -- conversation-share chat search --theme both --width 1120,720,1920x1080
```

## The status light

The left of a member conversation's top row is the status list (status-light.ts, R-HEAD-01): one icon whose tooltip
names who waits, works or finished. A press lists them in the shared menu, the waiting, failed and finished ones with a coloured dot and the working ones without: `status.groupNeeds` ("Waiting for you"; waiting for the
owner, or work that went wrong), `status.groupDone` ("Finished"; finished work not opened yet), then `status.groupBusy` ("Working"); picking one opens its conversation and shows its member in the sidebar: a folded folder that holds it opens and its row, when not wholly in view, scrolls to the middle of the list (`reveal`, R-SIDE-09, as every other way of opening a member does). A row for one of Raphael's tasks carries the task's title beside Raphael's face, and marking the task done takes the row out. It
follows `slime-activity`, told by slime.ts whenever a member's live state changes, the roster's `waiting` and `unread`,
and the conversation's actual opening path. The menu leaves the header dot on while any conversation
has unopened finished news or an unseen waiting card. It uses the most urgent unseen colour, with no dot
for work under way. The sidebar, status list and other conversation entry points acknowledge only the
conversation opened. Waiting cards retain their row until answered and a different card lights the icon
again. A conversation whose newest turn is an unfinished reply (the retry card, `interruption.cause`) counts as a
waiting card: `members.list` gives each member `unfinished` (`AgentHistory.unfinished`, the newest non-room turn of
each conversation with no worker task), and the row stays under `status.groupNeeds` ("Waiting for you") until a newer turn replaces that reply. Finished news uses the member_unread table, keyed by member and conversation, so
opening a conversation reads only its own news (a database made before schema 102 may still hold two for Raphael). The status-light-seen scene
opens the menu with two finished conversations, then opens one through the menu and the other through
the sidebar. It checks the row and header dots at each step.
Neither a member's nor a group's top row has a search button; Ctrl+F (⌘F) opens the search
bar. The title pill draws no dot, and its arrow shows on a hover only while the details panel is closed (R-HEAD-02).

```powershell
npm run look -- status-light-idle status-light-idle-open status-light-list status-light-dot status-light-seen status-light-pill-open top-row-find top-row-room-find conversation-share --theme both --width 1120,720,1920x1080
```

## A waiting card read out of sight

The count in `waiting-cards.ts` (R-CARD-FLOAT-01, R-CARD-FLOAT-02, R-OWNER-03) takes the shape and colours
of the new message count. In a room use the next card’s speaker or the member who asked. Check both themes
with the header, Raphael’s tabs, Find and a meeting board. The count stays centred on a whole pixel, clear of
the header and the arrow at the bottom. Use Tab and Enter. Each press goes directly to the nearest waiting
card still out of view, focuses it and marks it for a moment. The arrow points to it and the count changes
as cards come into view. A waiting question, key, permission and page each count once. Check the title or
one whole answer on a question. A strip of padding is insufficient. A failed answer keeps its Retry on the
original card. A different question never inherits it. Each close control retains its action (R-CARD-CLOSE-02).

In private chat type into the last card as a long reply arrives above. The thread keeps the bottom, focus,
selection and composition. A later answer closes older questions here (R-CARD-08, R-CARD-12). On Ideas or
Tasks the button shows the conversation before jumping. From a room or older page check that a failed move
can be retried and a successful one brings the same card to the newest turn. Scrolling with Quote, the
neutral arrow or a video open button over content never exposes the words below on hover or press (R-FLOAT-01).

```powershell
npm run look -- waiting-key waiting-key-raphael owner-question-pending owner-question-pending-room owner-question-pending-page owner-question-brought owner-question-pending-many computer-key-card --theme both --width 1120,720,1920x1080
```

## Retired voice features

There are no voice calls, spoken Alt+Space answers, per-member voice settings or `generate_audio`.
Every composer keeps the microphone beside Send or task Stop. Dictate by click, hold or key with text, a picture and work in progress (R-UI-106).
An audio file the owner or a connection sends plays in the shared audio card. Stored legacy `tts_*`
rows stay unread (core/tests/test_no_voice.py, R-BATCH-03). Read aloud and `text_to_speech` follow R-TTS-01.

## Message metadata and side threads

Reactions are owner-authored message metadata: the message's menu offers 👍, 😂, 👎, ❤️, 🎉 and every other emoji (R-UI-108);
a selected reaction stands on its message's bubble, a 30 px round whose centre is on the bubble's right edge, 6 px above
the top-right corner (the owner's own bubble: left edge, top-left) with a 2 px ring of the page's colour (R-UI-108). It is drawn inside the first bubble, so a button
(`conn.relogin`), card, attachment or failure row under the bubble never takes it from its message. A message that
carries one keeps 8 px more room above it, and its bubble stands 24 px under another bubble of the same run, its own
quote, its own files or a card, so the round never touches what stands above. A message that is only files carries it on its first file. The buttons beside the bubble begin past it, so it
covers neither the words nor the hover actions.
A message carries one reaction of the owner's (R-REACT-01): choosing another emoji replaces
it, choosing the same again takes it back, and the bar, the menu and the grid press only that one. The core
keeps one row per message (migration 82 kept the newest of a message that had several); the app shows only
the newest of whatever a core lists. Scenes: `reaction-row` (reply), `reaction-owner` (the owner's bubble),
`reaction-signin` (a failed sign-in reply with `conn.relogin` under it), `room-thread-open` and
`room-thread-chip` (room messages), each with the `reaction-layout-rest/hover` check; `reaction-replaced`
(another emoji replaces the one given, and the open bar presses only that one), `reaction-taken-back` (the
same emoji again leaves no chip), `reaction-thinking` (a 👍 shows the member's usual presence at once, with no message), `reaction-silent` (the member decides that no words are needed: the presence goes and nothing is left), `reaction-ask` (a 👎 shows the presence, then the member asks what was wrong) and `reaction-changed` (another emoji ends the analysis under way: one presence, never two). Private
model context and room transcripts label reactions as metadata, never approval or
instructions. No reaction answers a permission, owner question or draft.

Every reaction is analysed, at once (R-REACT-01: no 4 second wait, no fixed list of emoji; each shows `agent.thinking`). A reaction to a member's own finished reply (Raphael's too) starts that member's own turn
(`agent/reaction_asks.py`, `AgentService._ask_about_reaction`) on its own model with no tool and no other model, and
no owner message above it. The thread shows the member's usual presence under the reply while it thinks. The member's
own model reads the emoji, its reply and the few turns before, as data, and either says one or two sentences (ask
what was wrong, a few words, the obvious next step) or answers exactly `(pass)`, the group rooms' own pass: then the
turn is taken out of the thread and nothing is left (no message, card, failure or notice). Each reaction is one model
call. A reaction taken back, or changed to another emoji, while its turn runs ends that turn (the new emoji starts its
own); the owner writing in the conversation ends it too. The same emoji on the same message is analysed once; another
emoji is a new reaction. A member working for the owner starts none (skipped, not queued, and not recorded). Never
analysed: the owner's own message, a member's answer to a reaction, an unfinished reply. In a
group room only the author of the reacted message thinks, in the same thread, and what it makes is no discussion of
the room. The mock core of `look` simulates the member's decision for `reaction-thinking`, `reaction-silent`,
`reaction-ask` and `reaction-changed` (`reactionAsk`: "silent" or "words", ended by `reactionEnds`); the model path is
the tests of `core/tests/members/test_reaction_ask.py`, with fake models only. Not proved by either: a real model
choosing well between words and a pass.

Room action rows open a side thread. At 864 px of main area and above the thread takes 440 px beside the room. Below that width it covers the right side. Resize across the limit with a draft and check that the thread stays open and the room holds its place. Room Find and Reply close a covering thread, preserving its draft. A neighbouring thread stays open. The main room keeps only an N-reply chip under
the root; rooms.messages defaults to the main thread. The existing room worker and
thread_id carry the replies, with only the root plus that thread in member context.
No sibling or main-room discussion joins the side context.
Side-thread Stop cancels only its exchange and worker trees. Room permission queries
default to the main thread, with explicit thread_id for a side thread; legacy null
thread tasks belong to the main thread. Side replies use the shared conversation cards. Plain questions and permissions name the asking member. The approval list scrolls above the composer, with its own backing and a 50vh limit when a page is open. What waits in a group's or a side thread's composer belongs to it (R-WORDS-02): `group-chats.ts` keeps one draft per room (`keepRoomDraft`), `room-thread.ts` one per thread in memory, `room-outbox.ts` sends in order with one id per message, and a composer left while speech is being written out hands it over (`createChatComposer`'s `handOver`).

Slack drafts reuse the email store, digests, owner edits, conditional send claim,
safety screening and existing permission modes. The slack_draft tool is private-chat
only, including resumed/background calls. Channels/people and body are editable;
only Send sends, while Discard changes no external state. The member's draft_first
preference applies to discovered Slack send tools as well as email.
Guardian S05.slack-draft exercises the production model/tool loops and draft RPCs
with a recording Slack connector: editable card, discard without sending, old
digest refusal and one version-bound send. It maps slack_draft in the tool registry;
offline API/CLI fakes prove the driver, separately from authorized live acceptance.

Voice memos and the other features under Retired voice features, above, stay gone. A finished
reply speaks only when the owner presses `speech.read` ("Read aloud") beside it: its visible words are
read sentence by sentence, a second press stops, and nothing is written into the conversation (R-TTS-01).

```powershell
npm run look -- message-hugs-bubble reaction-picker reaction-row reaction-owner reaction-signin reaction-replaced reaction-taken-back reaction-thinking reaction-silent reaction-ask reaction-changed reaction-not-approval room-thread-open room-thread-chip slack-draft calm-thread --theme both --width 1120,720,1920x1080
```

Synthetic zh-TW fixtures replace only native IPC. Inspect all contact sheets and every
new scene at light 720 and dark 1120, then judge this same selected run. Compare the
Slack card with email, the thread chip (a pill) with shared compact controls and memo
actions with adjacent reply/copy controls. Tests use fake Slack only. Native
persistence/playback, live Slack/provider behavior and design judge remain separate.

## Member panel destinations

R-PANEL-01/02/03/04 set out the member panel. The conversation title opens Details first; its Computer tab shows the computer (the header has no computer button and draws no dot; the name's label says it is working), and new computer activity selects Computer unless a side chat is open. One member identity line precedes the shared Details / Library / Computer tabs, with arrow-key navigation. Details shows routines, messaging channels and any saved side chats. Library opens delivered pictures in the viewer and pages beside the sidebar. The gear opens member settings. See [Member computer](member-computer.md#three-tab-member-panel-and-local-engine-recovery) for the selected matrix, state-layout assertions, external references and deferred native acceptance.

Open a side chat during work (R-SIDE-CHAT-01 through R-SIDE-CHAT-05). Compare the idle and live request prefixes, disposable session branches and history fallback in `core/tests/agent/test_side_chat.py`. Trace `agent/side_chat.py`, `agent/side_answer.py` and `agent/side_place.py` into the same owner turn and execution path in `agent/service.py`. Verify that another conversation’s session, queue, drafts, pending approvals and Stop remain independent. Check the same file checks, leases, command limits and spend records as for concurrent background work. In the panel approve two removals, edit a draft, settle a choice, save a key and open a subagent. Compare typed approval and press-only decisions. Repeat through `ask_main` and check that the approval waits in the main conversation. Verify that a colleague still cannot manage members. With `side_chats` list, read or ask a saved chat and check that neither direction can loop. Try an older table, restart, deletion and rewind. Check file ownership and absence from search, exports and memory. Follow [Members](members.md#member-panel-tabs) for the saved list and panel width.

## Calm conversations

R-UI-101 overrides the centred routine/event and thirty-minute separator
contracts of R-UI-42/75/76/79. Each private calendar day has one date-only heading,
including pending turns. Message clocks stay in each hover action row. Routine runs
have a muted, clickable routine name inside their first reply, including a failure
without an ordinary reply. An unfinished conversation turn follows R-RESUME-01 through
R-RESUME-04. Only the last turn shows a card explaining that Raphael closed, the model
connection broke, or the model service returned an error. Try again continues from the
saved replies and tool results and from the messages the turn read while it worked
(`interruption.transcript`). Such a message (route `owner_input`) leaves the card in place:
`AgentHistory.latest_request` and the page's `look()` pass over it, and both take the last request by the order the messages were read. Sending a new message or
starting the continuation removes the card. A manual stop stays quiet, and sign-in and usage failures keep their
own actions. Check the card, its single button, the retained reply and sending another
message in `app/src/main/pages/agent-page.test.ts`. Other terminal failures keep the
rerun action beside reply/copy, visible for the latest failed turn and on hover
for older failures. The core does not emit the same terminal CLI sentence as an
event. Historical matching events are omitted from the rendered projection.

Progress, steps and routine or calendar changes live in the reply’s collapsed work detail. Adjacent changes share one line.
Each existing routine name opens its own target. A calendar receipt from an earlier version has no target (R-CAL-01).
Find reveals the enclosing detail before visiting a name. Colleague exchanges
and handoffs retain one closed line (R-UI-72); unread navigation and cards needing the
owner remain. Groups retain their existing handoff/report/card projection, with
message time in the shared hover actions. No additional room work engine is added.

R-CLI-07 gives premature CLI completion its own cli_stopped kind, preserving
the bounded retry contract. Only real connection errors use network guidance.
The same foreground/background loop carries a bounded, secret-redacted original
CLI error and last stderr lines into the persisted turn detail. A required MCP
startup failure names its server. Fake children prove these boundaries; they do
not establish native, subscription, provider or live recovery acceptance.

Selected rendered verification (both themes, all three sizes):

```powershell
npm run look -- calm-thread calm-thread-days handoff-group-room thread-new-divider-short owner-question-asked event-routine-line event-routine-find-group routine-sentence-webhook centred-system-events --theme both --width 1120,720,1920x1080
```

calm-thread uses synthetic zh-TW words for the 07:00 failed routine and 08:00 owner
retry. Its check counts one day heading, three messages and no other centred item,
one failure sentence per turn, inline routine identity and action-row rerun.
calm-thread-days requires two date-only headings. Inspect every contact sheet,
calm-thread light 720 and dark 1120 at full size, plus representative controls.
Run judge on this same selected evidence. At unit level: targeted Vitest/pytest only;
the full verify/core run is made on the merged result. Native/live remain separate acceptance.

Run again under a routine's failed run (R-RERUN-01) takes the failure out of the thread: the core (`worker.rerun`) removes the failed
turn from the stored history and the new attempt stands alone, so only the newest failure, or the run's progress, is drawn.
The look mock models that answer (`worker.rerun` in mock-ipc.js).

```powershell
npm run look -- routine-rerun routine-rerun-again calm-thread --theme both --width 1120,720,1920x1080
```

routine-rerun checks the failed run alone before the press, then the failure gone and only the new progress drawn, with no Run again
on a run under way; routine-rerun-again checks that a run that fails again leaves exactly one failure, with its Run again. Inspect every
contact sheet and routine-rerun dark 720 and routine-rerun-again dark 1120 at full size.

A reply that failed on a plan's usage limit leads with `brains.manageUsage` ("Manage usage") under its words (OpenAI's
guidance asks for Manage usage as the primary action). The turn carries `failure: {kind, provider, resets_at}`
(core migration 74); the button shows for `usage_limit` from `chatgpt` or `cli:codex` and opens ChatGPT's usage
page. Other kinds, providers and finished turns show nothing.

```powershell
npm run look -- chat-usage-limit calm-thread --theme both --width 1120,720,1920x1080
```

A reply that failed because its subscription CLI cannot take the turn says its true cause in one sentence that names
the tool (for example an expired Claude Code sign-in; R-CLI-SIGNIN-01/02) and carries one button under its words.
The turn's failure has `cause` for a `cli:` provider: `expired` `brains.signinLost` ("Claude Code's sign-in has expired") with `conn.relogin` ("Sign in again"),
`signed_out` `brains.signinNone` ("… isn't signed in") with `brains.signinFirst` ("Sign in"), `not_installed` "… is not installed" with the install guide (`brains.install`, "Install guide", the page Settings
opens). The button (`cli-signin.ts`) starts the CLI's own sign-in through `brains.cli_login` with `again` (a session that
ran out keeps its credentials, so the plain call would only reconnect it), then reads `brains.cli` until the console's
process ended: `signing_in` and `login_result` (`done` or `stopped`) come from the process, never from a credential file.
All five programs decide their own sign-in (R-CLI-SIGNIN-04/05/07/09/11/12/13). The list, allowance checks
and runs share a short-lived answer. A stamp change asks again, and an inconclusive status preserves the last answer.
Claude uses `auth status --json` with the same setting sources and token as a run. Codex uses the account's
app-server and an in-memory login in each private member server. Refresh must keep the same account.
Antigravity uses `agy login --status` and opens `agy login`. Only older versions use the private model list
and the open-window watch of R-CLI-SIGNIN-08. Cursor asks for status even without a file (R-CLI-CURSOR-02).
Copilot's new session lists models without a prompt, trying stored sign-in before accepted environment tokens
and finally the host CLI (R-CLI-COPILOT-02). Temporary profiles keep personal skill folders out.
See `core/tests/agent/test_cli_sources.py` for the five-program sign-in, row and run matrix.
On each start prefer the installed program. Check numeric version selection with incomplete and removed builds.
On Mac the Claude bundle in Application Support uses the CLI sign-in and the usual Connect action. On Windows
skip WindowsApps for Codex, try the direct desktop executable, then the latest versioned copy in the same bin folder.
A lost copy gives the missing-program notice without revealing a path (R-CLI-SIGNIN-04 and R-CLI-SIGNIN-13).
While the window is open the reply says to finish there beside `common.cancel`; a window closed first says `brains.signinFailed` ("Sign-in was not finished") and keeps
the button; a finished sign-in says `brains.signinDone` ("Signed in. Sending again") and sends the question again once (the reply's own `chat.regenerate`
path), only while that reply is the newest answer. An API model's refused key shows the provider's `missing.open` and no sign-in
button; a room or routine run records the same cause (`cli_login_expired`, `cli_login`, `cli_missing`) with no button.
The mock holds a sign-in console open until the scene's `cli-signin-ends` step, so every state is seen in order.
Native acceptance with a real expired session is the owner's: close the CLI's own sign-in window to see the stopped state,
and finish it to see the question go again. For Antigravity, check that the login command returns by itself.
For an older version leave its own window open and verify the CLI confirms the new sign-in.

A lost sign-in is not only the newest reply's (R-CLI-SIGNIN-06): a routine's failed run never carries the button, and a newer
turn takes it away from an older reply. While the core says a CLI's sign-in is lost (`brains.cli` `sign_in_lost`, read when the
page shows and on `BrainsChanged`), one line stands right above the composer, in its column: `brains.signinLost` and
`conn.relogin` (`brains.signinFirst` for `signed_out`), the same sign-in as the reply's button, keyed by the CLI. It waits while the newest reply
carries that CLI's own button, and leaves when the core says the sign-in is back. The core then runs each routine's newest
failed run again and deletes every turn that failed for that sign-in, so none of them stays in the history; the window sends
nothing for a task's turn (`signinRetry` is `core`). Scenes `chat-cli-line` (the line after newer turns) and
`chat-cli-line-done` (waiting beside `common.cancel`, then gone once the sign-in is back).

```powershell
npm run look -- chat-cli-expired chat-cli-signed-out chat-cli-not-installed chat-cli-signin-waiting chat-cli-signin-stopped chat-cli-signin-done chat-cli-signin-flow chat-cli-line chat-cli-line-done chat-usage-limit calm-thread --theme both --width 1120,720,1920x1080
```

## Streaming composer files

Private and room composers share twenty-file admission, 250 MiB document limits and
1 GiB video limits. Exact maxima are admitted and the next byte retains the existing
localized refusal. Files above 4 MiB upload in 1 MiB chunks; draft/sent history retains
opaque store IDs. Cancelling/navigation aborts incomplete uploads. Document readers
retain bounded extraction; media uses the native asset range protocol rather than a
whole-file page Blob. Saved large files restore by metadata without fetching their bytes.

Selected scenes: attachment-limits, attachment-too-large and chat, plus the settings
update/import consumers listed in settings-appearance.md. Both themes at
1120,720,1920x1080, synthetic zh-TW fixtures. Oversize scene metadata is synthetic and
is rejected before any read; exact upper boundaries are covered without allocating a
gigabyte in unit tests. Actual native upload/playback and upgrades remain unverified.

```powershell
npm run look -- attachment-limits attachment-too-large --theme both --width 1120,720,1920x1080
```

## Looking at the conversation's pictures (R-UI-145)

A scene's checks can pass while a picture is wrong (the slimes of every closed tab drawn over the open tab's, a dialog that reopens itself,
a note piled up six times). The look audit therefore asks the page itself, in every scene,
what stands over each visible control (five points of each button, link, field, menu item,
tab, switch and option); only a layer made to stand over the page may cover one. A scene's
own check is not the only guard. The audit also lists, without failing, the words a box
cuts off without an ellipsis (`clippedText`) and, in the dark theme, bright borders and large
bright surfaces (`lightEdges`) in `report.json`, for whoever reads the pictures.

Reading the pictures of the conversation scenes (all of them, both themes, three sizes) shows what the checks must hold:
the permission card of the composer begins at its button (`mode`, `composer`), not right-aligned to a button at the composer's left over
the sidebar; a note stands over the composer's top edge (`attachment-limits`, and `toast-clearance` asks it), not a fixed
height above the window's foot where it would lie over the attachments of a tall composer; the armed
Escape (1.5 s of real time) stays on screen for the 1920 capture of a passing check (`esc-*-armed`,
`composer-stop-armed-with-words`: the check holds the window open for the picture).

## Commands and conversation shortcuts

In private member and task conversations use the palette, the primary semicolon shortcut or `/btw` to open a side chat. Select a passage and use Ask in side chat to place it in a new or open side draft. Submit a question after `/btw` to send it there immediately. See [Composer discovery](composer-discovery.md).

R-NAV-01 reuses the shared popover, cross-conversation search and the existing
chief/member/room finders. The Ctrl shortcuts (K, F, Shift+F, B, N, 1..9) work
while typing, so they work from the composer the moment a conversation opens; Alt+Up/Down, the combinations a field uses itself and IME are left alone. The palette filters names and shortcut labels,
restores focus on dismissal and routes selection through the existing shell.
Its field is the first line of the card (a search icon and the words, no box and no
clear button) and its rows stand in two named groups that scroll inside the card.
See [Daily work](daily-work.md) for the full behavior and native limits.
This selected rendered matrix covers it; native/live remain deferred.

```powershell
npm run look -- shortcut-new-in-composer shortcut-sidebar-in-composer shortcut-member-in-composer command-palette command-palette-filter command-palette-member shortcut-find-chief shortcut-find-member shortcut-find-room shortcut-search chat sidebar-rail sidebar-drawer --theme both --width 1120,720,1920x1080
```

Compare palette rows with the existing cross-conversation search popover at
matching theme/width. Inspect all contact sheets and full-size new scenes,
including compact focus, filtering, long names and the room finder.

## Pending conversation questions and readable results

R-OWNER-03, R-CARD-09 and R-CARD-10 extend the shared conversation cards. Change language with a connected app result in a side thread. Grouped replies update in place with the draft intact.
`ownerQuestionHTML` keeps the free answer. `waiting-cards.ts` observes the thread, scroll and layout.
The pending_questions projection keeps a question reachable outside the mounted page. A private question
already standing last is reached in place. Where a move is needed, `owner_questions.bring` preserves the
task and the question. Wait for the returned turn to render and leave a different conversation alone.
Chief history writes member_id=0 and resolves a concrete conversation_id. The
pending projection also accepts NULL chief member rows using IS, while retaining
the conversation/member boundary. Tests cover both representations outside the
loaded page; the nullable case shadows the current NOT NULL schema in a fixture.

The same RPC supports room scope, preserving room/thread ownership and adding a
room receipt with a unique per-move request ID. Repeated bringing at the newest
turn is idempotent. Answers continue the same task. No approval is granted.

Permission detail labels cannot shrink; values wrap into the remaining width.
The permission-detail-label scene opens the existing local-permission-card
disclosure and checks each real label's height against its computed line height.

composio-result.ts projects recognized envelopes into bounded readable
app-brand/outcome/field text with localized outcomes and field separators. Missing
app slugs use the localized result label, and operation verbs are never expanded. Member-authored private/room replies, progress, work
rows and turn details require a tool slug or successful with data/error; an
action hint alone never replaces ordinary fenced/inline JSON config. Composio
permission summaries and step details explicitly use trusted tool mode, which
also projects unmarked JSON objects. isComposioTool shares server/tool detection
across these consumers and composioAction. Raw model messages, persisted replies and original permission objects stay
intact. Synthetic tests cover failure, nesting, long/incomplete output, excluded
fields, ordinary code and owner text. This does not prove live provider behavior.

Selected integration matrix (both themes; 1120,720,1920x1080):

```powershell
npm run look -- owner-question-pending owner-question-brought owner-question-pending-page owner-question-pending-room owner-question-pending-many owner-question-asked owner-question-typed owner-question-text owner-question-answered owner-question-cancelled owner-question-room permission-detail-label local-permission-card card-message-waiting composio-readable-result member-text room-text --theme both --width 1120,720,1920x1080
```

New scenes: owner-question-pending, owner-question-brought,
owner-question-pending-page, owner-question-pending-room,
owner-question-pending-many, permission-detail-label, composio-readable-result.
Compare the waiting count with the new message count and permission details with card-message-waiting at matching sizes and themes.
The selected look matrix and a visual review cover it. Judge requires
external references and authorized network access; native and live-provider
acceptance remain deferred. DOM/Vitest and offline core checks alone
do not establish visual/native/provider/design acceptance.


## Visible work sentences

R-UI-75 and R-WORK-01/02 use one 28px avatar and one muted action line in private
threads and below each working group member. A running tool wins; otherwise the
newest of the public progress and the tools used (`latestProgress` in `timeline.ts`,
by message order, a background task's `progress_at_ms` against the newest message),
then the activity label and localized thinking, so a tool that ends never sends the
line back to older words. Long text ellipsizes; the shared hover holds the whole
sentence. Only that text and its tooltip change: `patchThread` swaps them in place.
The words carry a moving light (R-UI-200, `.live-action.shimmer`, `shimmer.ts` and
`agent.css`): a copy of the words in `--text` (other lights: the words' own colour) over the words dimmed to 70 percent (74 in the light theme; still 3:1, R-UI-52), seen through
a 400 px band tile that moves in pixels at one pace, with every light set to one
clock, so changed words, a redrawn row or a line shown later never move it. A
command run on this computer reads as the sentence its approval card shows
(`local_exec` `description`), else its first line after any change of folder; words
that `_plain` in `actions.py` refuses (`_SENSITIVE`, `_PRIVATE`, `_UNSAID`, `find_secret`)
fall back to the program and plain subwords.
Live work has no list, dots or clock. A plain steps icon opens completed sentences;
old steps receive readable generic past phrases, errors use existing reason words,
and model/cost (including separate media billing) stay in the small footer.

Core `agent/actions.py` is a deterministic three-language table. Sanitized action
records are `event` messages with type `action` inside agent_messages, never step
metadata. API tools and CLI MCP use AgentService's shared execute boundary;
fast planned calls use _make_call; background tools and resumed approvals use
TaskRun. History/model and search readers discard these records. Activity-only
turn notifications refresh the window without unread or room delivery. The animation and the present step continue between complete messages. Background chat sends are stored as messages and routine sends form the report.

`agent/chat_messages.py` provides `send_message` to owner chat across API and CLI brains (R-TEXT-14 to R-TEXT-16).
One call delivers one whole message to the right conversation. Answer simple questions directly. For longer work check a short opening, meaningful changes and one full answer with any steps for the reader. Use `ask_owner` last for a choice needed to proceed. Never repeat a card. Only a turn with buttons offers other next steps with options (R-NEXT-01). A reaction can stand alone.
Test 700 units per message, 1,400 since work, one combined return per interval and three returns at most per turn. No return quotes the space left.
After `end_turn`, retry without publishing a second closing message. New work, pending results or new input reopen delivery. Check an empty send, a length return, unchanged resubmission,
a cancellation, a retry, a restart and the single same-session reminder. The model's commentary and closing notes stay private. The migration line goes into the first turn on an older session. Check a private handover and its one
follow-up after a call without a reply. Reopen a room and a side thread, compare sent messages in order, and confirm that channel receipts advance as the messages arrive. Check a silent routine, a report kept once, a delegated or native subagent's updates in its own view and the final report to the member. Colleague work and
structured calls keep their own result path. See `core/tests/agent/test_send_message.py`, `test_live_replies.py`, `test_cli_recovery.py`, `core/tests/background/test_room_meeting.py` and `core/tests/messaging/test_redelivery.py`.

The one delivery reminder identifies the unsent text and asks for the whole result unless already sent. Hold a plain answer through that reminder. Check refusal, disconnection, a timeout and an exhausted budget. Close a command program or its output first. Recover the answer once without a stall or another retry. Send an opening,
do work and leave a plain result. Break the reminder and verify the result below the opening once, including after restart. Complete the reminder silently and verify the opening stands alone. Stop still cancels the turn. Check one billed reminder
for a missing send, none after a complete send, and the same tool order, prompt prefix and cache limits. See `test_send_message.py`, `test_harness_invariants.py` and `test_accounting_turns.py`.

Driver response events still supply session history, structured results and the last fallback. See `core/tests/agent/test_cli_brains.py` and `core/tests/agent/test_cli_cursor.py` (R-CLI-CURSOR-04).
The shared Agent Client Protocol driver (`agent/cli/brains/acp.py`) ignores history replayed during session loading
(R-CLI-ACP-01, R-CLI-ACP-02, `core/tests/agent/test_cli_acp.py` against a scripted agent). GitHub Copilot is one
(`agent/cli/brains/copilot.py`): its own home, every built-in tool excluded and only Raphael's servers allowed
(R-CLI-COPILOT-01 to R-CLI-COPILOT-04, `core/tests/agent/test_cli_copilot.py`; unverified with a real signed-in run).
Judge it from a real database by counts only, never text: messages per turn, the share of turns with
three or more, and the share opening with process words, per brain family (Claude Code, Codex, API).

R-PROGRESS-01 uses `agent/progress_updates.py` for a reminder at the next tool result after 120 seconds
without a first message, and again each time the silence has doubled. Only a sent line ends the clock. A command
wake has the same clock and the same rule for messages while working. The trusted `<progress_reminder>`
sits outside untrusted data and asks for an update through `send_message`. Keep only the tool result in history.
Check that the Claude driver sets both silent-turn reminder thresholds to 100000. Even if the program adds its own
note after the result, the closing message remains final. No commentary becomes a message automatically.
The reminder reaches a CLI through its
MCP result (`CliLoop._tool`), an API turn through `ToolOutcome.note` (`NarratedLoop.tool`, `run_task`), a background
API task through `host.tool`'s `note` (`TaskRun.reminded`). A meeting's reply, a routine, a consultation, a colleague's
question, greetings and memory passes keep none. Tests: `tests/agent/test_progress_updates.py`,
`tests/background/test_progress_updates.py`. No UI changes: an update is an ordinary reply bubble. Judge it from a real
database by counts only: messages per long task (over five minutes) and the longest gap between two.

Selected matrix (both themes, 1120,720,1920x1080):

```powershell
npm run look -- running running-motion transcript-working transcript-clean generated-video-running busy-team-thread busy-team-typing busy-team-room presence-hover-action transcript-action-long group-live-line room-thinking --theme both --width 1120,720,1920x1080
```

`busy-team-typing` changes the live progress text during real keyboard input and
requires zero replaced lines/faces/cards. Compare the shared live line in
transcript-working and group-live-line at the same size/theme.
`room-thinking` keeps its coverage. Core privacy/path regressions live
in test_action_sentences.py, test_harness.py and background/test_service.py;
work-line.test.ts covers precedence, text-only patches, escaping and detail.

The offline fixtures prove rendered behavior only. Native CLI operations that bypass Raphael
MCP, and legacy quick-voice computer runs before a conversation turn exists,
cannot supply argument-aware sentences through these boundaries; their existing
activity labels remain the fallback.

## Member media

OpenAI is asked for a picture without `response_format`, which its GPT image models refuse (R-MEDIA-08). The shared image_generate/video_generate tools use only the owner's explicit image_model
and video_model settings. Both default unset: discovery is not consent. These media models are
independent of every member's conversational brain; changing a brain changes neither
setting. The owner chooses in existing
Settings > Models rows, with provider, per-image/per-request/token pricing when
known and an explicit API-charge note. Image-only catalog entries remain selectable.
No compatible discovered video model is shown as none available, never invented.

Unset or removed providers show the shared inline notice and repair directly to the
matching row without saving a choice. Paid responses record image/video spend, model and
cost, including delivery failures. Work steps show those public metadata only; unknown
cost is visibly unreported. Video keeps the existing live work, Stop and stored player.
Generated output belongs only in media messages, not fabricated owner attachments.
Data tables and SVG file cards continue using the existing rich reply and attachment UI.

The unchanged dataset consumers remain mapped separately:

```powershell
npm run look -- dataset-table dataset-chart --theme both --width 1120,720,1920x1080
```

```powershell
npm run look -- media-models-unset media-models-set media-models-menu media-models-codex generated-image generated-video generated-image-missing generated-video-missing generated-image-repair generated-video-repair generated-video-running generated-video-cancelled quick-model-menu running --theme both --width 1120,720,1920x1080
```

Inspect all sheets and full-size controls at both themes and all selected viewports.
Compare media rows/pickers with quick-model-menu, stored image and video with each other,
running video with running, and inline repairs with each other. Fixture
prices and media do not prove live billing, provider compatibility, native playback or
external design acceptance.

`media-models-codex` (fixture `mediaCodex`) opens the drawing-model picker with the core's own Codex subscription model beside OpenRouter and asserts
OpenAI's mark (R-UI-123) in the source list, the head of its models and its row, the same drawing in all three, no plug or robot, and the Codex subscription label said
in the window's language. With a signed-in ChatGPT account, the same scene checks one quiet note under Subscriptions, above API, with no ChatGPT drawing source.
The ChatGPT plan's [OAuth route](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) does not support the hosted image tool.
`media-models-menu` asserts OpenRouter's own mark and the absence of the note while signed out. Other subscription tools (Claude Code, Antigravity) are
covered by the unit case that every tool in `CLIS` resolves to its maker's mark under its id and its lowercased name; their sources appear in the
answer picker only. Core tests cover the Windows launcher order and login-status diagnostics, including a ChatGPT login with no credential file. Live Codex drawing is a separate check.

`price-parts` (R-MODEL-06) runs in `media-models-unset`, `media-models-set` and `media-models-menu` (and in `models`, `quick-model-menu` and `model-choices-*`):
a price is parts joined by 「 · 」 and no part is broken across lines while a line of its row could hold it, measured from the client rects of each part's own
text, and a short model name is never cut by its price. Inspect Gemini Image's row (the longest price) at 720 and 1120 wide, in the picker and in the
rows of Settings, and with `--locale es` and `--locale pt-BR` (the longest prices); the composer's model menu keeps a price on one line.

## Connected apps and chosen models

API and CLI brains receive Composio discovery and execution guidance in the offered tool descriptions.
COMPOSIO_SEARCH_TOOLS returns a tool slug and schema; execute that slug through
COMPOSIO_MULTI_EXECUTE_TOOL with its arguments. Discovery alone does not establish
that the requested app is unavailable. The execute envelope accepts the documented
optional string fields thought/current_step/current_step_metric/session_id and a
boolean sync_response_to_workbench that must stay false. Unknown fields, malformed
per-call objects, disabled slugs and draft-only violations are blocked. The actual
contained slugs use the same read/write classifier as Connections: all enabled
reads are T1 and run without a permission card; any write is T2 and requires one.
Production agent/gate/MCP flow is exercised with a fake MCP and synthetic email.

The three Composio router tools are
core-pinned (a member once could not read Gmail without them), so they are listed while Composio is connected (the executing tool shares no word
with any request).
With the fixed tool list (owner-management.md) a connection's other tools are found
with `find_tools` and called with `use_tool`, and no search restarts a CLI brain. Raphael and
every member are offered the same tools on the API and the CLI path:
core/tests/members/test_plugins_everywhere.py.
A step of the app's own tools (server "Raphael") reads `agent.tool.readOnly` ("Read"), `agent.tool.changeOnly` ("Change") or `agent.tool.askMember` ("Ask a colleague") and
never names Raphael, on a member's turn or its; a connected service keeps its name
(timeline.test.ts; the work itself is not shown, R-UI-120).

Conversation and routing fallback controls are absent from the UI. Only the chosen
model is called; there are no fallback-model settings, and a failing helper retries once on the member's own model and provider (R-HELPER-01).
Agent, tool-selection, computer and
memory consumer defaults have no implicit CLEANUP_FALLBACKS. Dictation cleanup keeps its separate documented retry
contract and saved fallback behavior. Each provider attempt receives the complete
caller timeout. A failed answer names the selected model, a localized failure and
an actionable next step; successful history records the actual answering model.

Focused evidence: core/tests/agent/test_composio.py (21), test_persona.py (121),
test_model_choice.py (11), test_service.py (174), test_routing.py (111),
core/tests/test_connectors.py (91), core/tests/brain/test_provider_registry.py (26),
test_providers_more.py (48). All use fakes or mock transports.


## Message previews and conversation scrollers

Only owner messages use eight-line faded previews with a quiet expand action inside
the bubble. Assistant messages render fully; authored reply envelopes retain separate
bubbles and complete Markdown blocks in private and room conversations. Chief,
member and room scrollers hide their scrollbar, retain normal scrolling and expose
an accessible jump-to-latest action only when away from the bottom. New messages do
not move an owner reading older messages. Recording/STT cancels on one Escape;
in-flight in-app answers require two. Menus, dialogs and ordinary overlay keep their
existing Escape handling.

`dictionary.correct` carries bounded dictation snapshots to the same Rust Tracker
used for external editor corrections. Core owns final term acceptance and opaque,
single-use batch Undo, including prior evidence restoration. A separate passive
`learned.html` native window shows the learned batch and localized Undo at the active
monitor's horizontal center, 56% down its work area. It expires after five seconds
without hover. The ordinary overlay remains click-through. Fixture pill evidence
does not establish native hit-testing, positioning, paste or persistence.

`stable-click` records the clicked view control and persistent content above it,
then rejects position/size changes over 1px after settling. Normal look clicks on
tabs, switches, pressed filters, Settings panes and view controls automatically use
it (sidebar/Home excluded for the parallel redesign). Explicit scenes cover
Connections tabs/categories, Dictionary filters and Models/Settings tabs. Existing
member and Plugins scene clicks inherit this check. Connections search is
below the fixed Installed/Store switch in both states. A selected look report is
required to establish the actual covered controls and any remaining movements.

Scenes: `long-owner`, `long-owner-expanded`, `long-member-reply`,
`long-room-messages`, `reply-split-bubbles`, `conversation-chief-up`,
`conversation-chief-bottom`, `conversation-member-up`, `conversation-member-bottom`,
`conversation-room-up`, `conversation-room-bottom`, `overlay-learned-pill`,
`stable-connections-switch`, `stable-dictionary-controls`, `stable-settings-controls`.
Run both themes at 1120,720,1920x1080. One heavy
process at a time, Vitest --maxWorkers=2, CARGO_BUILD_JOBS=2 and the shared native
CARGO_TARGET_DIR apply.


## One conversation per member

Each member has one conversation and nobody makes, renames or deletes
conversations (R-UI-103). Migration 68 folds each member's standard conversations into its
default in turn order, moving turns, calls, cards, drafts, pages, proposals and inbox rows; only
the folded summaries and CLI sessions go, and a partial unique index keeps one standard
conversation per member; Raphael's quick conversation is folded into its main one by schema 102 (R-RAPHAEL-04). The core, the shell allowlist, the management tools and the
look mock have no `conversations.create`,
`.rename` or `.delete`; `list` and `clear` exist in the core (Settings' data section clears Raphael's conversation), and no menu of the conversation
calls `clear`. No panel lists conversations, Raphael's included: it has the one, and its
Alt+Space questions are turns of it. The header names only the member. Raphael's header has no ⋯: its right slot, where a
slime has its share button, holds only that button, hidden for it (R-UI-183; `raphael-space` asserts the empty slot).

Beside a message stand only the actions used most (R-UI-189, `messageActionsHTML` in timeline.ts): a
finished text reply has Copy followed by Read aloud when speech is on (Run again after them when the latest failed), a member's picture `chat.copyImage`,
a video nothing, the owner's message Copy and, on their last one, `chat.edit`. A reply that cards split into several bubbles
draws each bubble, its tables and code included, on its own `.ans-line` with its actions right beside it, level with its last line (a text bubble's
actions keep their distance from its bottom edge, so a narrower window that rewraps the words leaves them in place; a picture's stay centred): the first holds the reply's
row when the reply opens with words. Each later bubble and every bubble after an opening card has
`.part-actions` with the same Copy and Read aloud pair. Read aloud speaks the reply and Copy cuts
that bubble, with its tables and code, from the reply's words (`pressedPart`, counting the bubbles `replyTextParts` keeps exactly as `replyContentHTML` draws them); the menu's `chat.copy` ("Copy") copies the selected words, else the bubble, table or code it was opened on (the ⋯'s own bubble), and `chat.copyWhole` ("Copy whole reply") the whole reply when `chat.copy` took less than it: a partial selection, one bubble of several, or a table or code sharing its bubble with other words (`partOfReply`, R-CLIP-02). Rooms and side threads put both buttons beside the words too. No Read aloud appears below the reply, on a card alone or while words are arriving. No react, reply or ⋯ is drawn:
the ⋯ (`[data-act="more-message"][data-overflow]`) stays in the page, hidden by the overflow list in
styles.css, for a right click anywhere on the message, Shift+F10 and the Menu key, which open one menu:
the reactions above `chat.reply` and `chat.copy` on every sent message (the owner's too, kept as `owner`), `chat.regenerate` on the
latest answer, and on the owner's last `chat.edit`, with `common.cancel` while no real bubble answers it yet (R-UI-190). Every message `ownerEditable` could take carries a hidden
`chat.edit`; `showLastEdit` in pages/agent.ts shows the last one's after each draw, so a message that stops being
the last is not drawn again. The room's reactions, thread and reply controls stand in one box with the last bubble's Copy and Read aloud
at every width under a pointer (see [Team and rooms](team-and-rooms.md)).
`chat.regenerate` answers the same message again where it stands (R-UI-170): the thread keeps one message,
the answer before stays as its version (‹ ›), and its pictures go as their stored copies, drawn at
once. A picture the owner sends is drawn from its own bytes until its stored copy takes its place,
never an empty square with its name between them (R-ATTACH-06).
Jump to latest stands centred above the composer (R-UI-105). Read up in a private conversation or room and let replies arrive during work.
Each unseen bubble, standalone block, picture, file, page or content card below adds one from the opening frame. Seen history, older pages, owner words, work lines, events and waiting questions add none.
The pill takes the newest unseen writer’s colour, caps its words at 99+ and counts even beyond the mounted window. Scroll down then back up. Seen messages stay off the count.
Jump loads the latest window first. At the end the count clears. Leave partway down and check the remaining count on return (R-UI-50, R-UI-96). There are no voice
calls (R-UI-106): the voice button records voice messages only.

Reactions (R-UI-108): the reaction row of the menu, and the pill a message's react
button opens, hold 👍 😂 👎 ❤️ 🎉 and a last slot (a smiley with a plus) that opens every emoji in
one card about 300 by 340 px: a focused search field, one scrolling grid of eight 34 px cells under
small section labels in Unicode's order (names from emojibase-data in the app's language, skin
tones left out, emoji newer than 15.1 left out because a Windows font may draw them as boxes), and
a footer naming the emoji under the pointer. Search filters in place with no labels; the arrows walk
the grid; a click chooses and closes; one Esc leaves. The data loads the first time the card opens.
The quick bar is a named group. Left and Right wrap across its six buttons. A message shows the one emoji it has as a chip (one per message, R-REACT-01); the core accepts any
single emoji and takes back ✓ and ? from earlier data.

```powershell
npm run look -- raphael-details-no-list member-conversation-sections raphael-one-conversation actions reaction-bar emoji-picker emoji-picker-speed header-pill-hover emoji-search thread-new-divider-latest raphael-details details member-panel-details composer-voice-pending-0 composer-voice-pending-1 empty-conversation-recording empty-conversation-hearing --theme both --width 1120,720,1920x1080
```

Core: tests/brain/test_one_conversation_migration.py and tests/agent/test_folded_conversations.py.

## Sub-features

One conversation per member, Raphael included (see One conversation per member below); public work/event chips; answers,
attachments, reply quoting, message actions, search and composer menus; connector cards for an app a
task needs, and the one resume of that task (see Connecting an app from the chat below); a secret card for a key a
connection needs and a computer card for the owner's turn at a sign-in (see Handing a key or the computer to the owner below);
a permission card for an action that needs the owner's yes and an editable email card for a draft a member wrote (see Asking
the owner's yes and writing mail for them below).
A delivered conversation lists what colleagues asked or handed it as one closed centred line;
previews, search, unread state and every model read exclude those exchanges and room turns. Room answers stay in their room/thread and have no shortcut into private history.
Raphael has one conversation, like every member: what is said at Alt+Space and right-Alt voice (the
`quick` flag, `destination: "quick"`) is written to it beside what is typed, and only how it is answered
differs (see Quick questions below). Its permanent identity has nothing to clear in its header; individual
messages are deleted one at a time from their own menus. What is typed names its conversation and never a destination.

## One waiting line (R-UI-38/42)

Pending typed and spoken requests share the running turn's `work-section think-box is-live`
line: the same three animated dots, `agent.thinking` and `chat.workingFor`, with no answer
bubble or empty toggle. Their clock starts at the owner's send/voice-processing time and
continues across the history announcement, subsequent refreshes and member navigation.
`pages/agent-stop.test.ts` exercises pending rendering, ticking and typed/spoken handoff.
A completed turn keeps its sent messages and settled work, without another thinking line.
`pages/agent-members.test.ts` also covers finish, navigation, search and reduced motion.

The look `pending-work` check requires the shared line, elapsed seconds and no empty
expander; `work-dots` checks the running and pending dots held mid-bounce. The shared
rendered audit rejects `.page-agent .ans.thinking` in every captured conversation.
The affected scene set includes every private-thread pending/live fixture and the
pending/Stop result journeys; room speaking rows use a separate room contract.

```powershell
npm run look -- composer-stop-pending composer-stop-pending-result composer-stop-roster composer-stop-voice composer-stop-voice-result composer-stop-member composer-stop-navigation composer-stop-background composer-stop-background-result composer-task-stop running running-motion quick-stop raphael-typed-asks --theme both --width 1120,720,1920x1080
```

Compare full-size `composer-stop-pending` and `running-motion` images in every size and
theme: identical line/dot/text geometry, with no pending chevron. Inspect every contact
sheet. Group rooms name the current speaker (`rooms.speaking`); onboarding lessons
show their own phase (`onboarding.lessonThinking`); the desktop overlay uses its emblem
and rotating/static waiting caption. These are separate surfaces and remain unchanged.
Offline fixtures do not prove native microphone, providers or transport.

## How to get to it (user POV)

The app opens on Raphael's conversation; select another member in the rail or open a member report. Select Raphael or another member in the sidebar (compact width:
member picker). Raphael stays first with its original large bare emblem and name. The column's top-left arrow toggles a remembered 56px face strip, including at compact width. Other expanded rows retain their 40px faces, time and preview. Click the stacked member/conversation title to toggle details. The title displays
the current session only; conversation creation, search, switching and row menus
live in the details list. The header's only tool is the computer, for Raphael too. Use sidebar search, or
the compact picker's search action, for messages.

A jump lights nothing (R-UI-118): opening a conversation focuses the composer, which keeps
the same black shadow focused or not (no white halo in the dark theme), and a search result or report opens its
turn in the middle of the view with no tint. Scenes: `chat`, `search-target`.

The composer's permission control lists its four modes from the safest to the least safe, each with its own icon and one
whole line: `chat.modeAsk` ("Manual"), `chat.modePlan` ("Plan"), `chat.modeDirect` ("Auto"), `chat.modeBypass` ("Allow all") (R-PERM-MODES-01). The control wears the saved mode's icon. With two composers visible, choose twice and refuse the second save. Both buttons and any open mode menu keep the first saved choice. Refuse a model, thinking level or folder change and check the saved label, slider and selection. Choosing `chat.modeBypass` opens the
app's red delete dialog, which says plainly that members then ask before no action (deleting, sending, writing outside the
project folder) and that this raises the risk of data loss or leaks; only its red button saves the mode. Scenes: `mode`,
`mode-bypass-confirm`.

Each mode has one fixed behavior (R-PERM-MODES-02). Manual asks before every change and its
cards offer a standing yes for their own scope only: `perm.commandHere` (that command in this project), `perm.domainHere`,
`perm.searchHere` and `perm.editsHere` (edits for the rest of this private conversation). No standing yes covers a T3
call or a protected path (version control, editor and tool configuration, shell profiles), and an NTFS stream is never
written. Plan asks as Manual does. Auto runs ordinary work and asks with a card before a deletion of the
team's things, a write outside the work folder or on a protected path, a command that runs what it downloaded or destroys
existing work, and, once outside content was read, a connection's change, an upload or a command whose program cannot be
named; the member may request approval with a short reason (R-AG-SAFETY-01). A routine, an event run and a colleague asked from one
never wait: a call that needs a yes is skipped and said. A private card at this computer, a desktop step's included,
waits with no deadline.

## Driving it with look

```powershell
npm run look -- composer-task-stop chat running running-motion empty details raphael-details details-closed --theme both --width 1120,720,1920x1080
npm run look -- raphael-one-conversation quick-question-result raphael-typed-asks quick-stop --theme both --width 1120,720,1920x1080
npm run look -- live-scenario-owner-view --theme both --width 1120,720,1920x1080
npm run look -- composer mode mode-bypass-confirm actions reply search search-target tooltip slash-commands --theme both --width 1120,720,1920x1080
npm run look -- member-composer-empty member-text member-composer-hover conversation-notice --theme both --width 1120,720,1920x1080
npm run look -- composer-learn member-composer-learn room-composer-learn --theme both --width 1120,720,1920x1080
npm run look -- plain-bot-chat centred-system-events --theme both --width 1120,720,1920x1080
```

Keep reports and result PNGs: answer/attachment, expanded work, open menus/dialogs,
quoted draft and highlighted search target. Inspect action-menu placement and
composer clearance at 720. The lists after @ and / stand 8px above the message box, their left edge on the box's (R-MENU-02), with a fallback under it. The `thread-edges` check measures that edge within half a pixel on every main-entry scene that leaves a list or the + menu open. The chat scene also checks 15px message type on a 22px line,
bubble corners of half that line and the padding (19px), an answer with only a hairline (R-UI-162) and the original Raphael emblem and other members' 40px faces. Owner
messages use the bubble colors; assistant messages use a raised surface. Every thread reads plainly
(R-UI-42): the core stores Raphael's replies and progress as its 《prefix。…》 line, split over messages when long,
and the window shows, copies and quotes them without it; its in-app questions are plain too, while the overlay keeps
the persona. `chat`, `running` and `plain-bot-chat` reject a visible prefix or stray closing mark. Work is one muted
line above the answer and the day is a plain centred word. `running-motion` runs with motion on and holds the live
row's three dots at the top of their bounce (`motion: true`, `freeze-motion`): no box around them may cut them, and a
reply that has just started says `agent.thinking` once, with its seconds, never a "processing" word beside it. `centred-system-events` shows a hand-off, a consultation and
a meeting between the question and the answer, each one centred grey line. A real send needs a native journey: submit an innocuous
prompt, observe public progress/final reply, navigate away/back, and verify
conversation persistence. Keep the resulting turn and relevant logs.

The four composer-learning scenes seed synthetic dictation through the existing native event
boundary, correct Sample Too to SampleToolX, and send through the real composer.
They assert exactly one dictionary.learn call with the complete correction, exactly one
localized notice clear of the composer, and the microphone beside Send for a draft and beside Stop when work runs.
Only dictation seeds learning; ordinary typing and clipboard paste do not. Native microphone,
external-editor correction tracking and persistence still require isolated native acceptance.

## Stopping a private reply

An empty draft shows Stop beside the microphone while a typed request awaits its first turn, a persisted turn is
running/confirming, its background task is queued/running/waiting, or the native voice controller
is processing before any turn exists. Roster/avatar redraws retain the actual Stop glyph and
accessible label. The same target chooses the glyph and cancellation: an outgoing request first,
then the newest active turn/task, then pre-turn voice. A repeated Stop is disabled until its call
settles; it never sends a voice key. Request/worker cancellation preserves history.

A private task parked only at an unanswered question needs no Stop. Stop and double Escape target only other work, keeping the question and any draft intact. Permission and sign-in waits keep their controls (R-UI-08). Stop is only ever as true as the last read (R-PUMP-03: Stop once stayed after the work ended). The page reads
its live turns again on `CoreReady` (a restarted core expires the turns and interrupts the tasks and sends no other word)
and, while the composer tracks stoppable work, even with a draft, every `STOP_RECHECK_MS` (15 s) whatever events came; an idle
composer reads nothing by itself. `pages/agent-stop.test.ts` replays a restart and a dropped event; the core side is
R-PUMP-01 and R-PUMP-02 (`work-truth.md`). A group room's composer follows its exchange and hand-offs and reads again on
`CoreReady` already.

A stop leaves nothing in the thread (R-STOP-01): no "task stopped, N tool calls made" line (the core writes none), and a
cancelled task with no steps and no words draws no line at all (`conversation.ts` `visibleTurn`, `stoppedQuietly`); the
composer and the member's presence go idle. `conversation.test.ts` covers the drawing, `core/tests/background` the endings.

Composer voice processing belongs to the conversation selected when recording began.
Desktop hotkey voice belongs to Raphael's one conversation, including navigation into it after Alt+Space. Older voice history cannot settle a new
question whose own history boundary was not on screen. Running turns read on a fresh page do not
need a new send event to show Stop. The happy-dom `pages/agent-stop.test.ts` replays native phases,
running/final turn announcements, roster changes, navigation and delayed ask RPC completion.

```powershell
npm run look -- composer-stop-roster composer-stop-pending composer-stop-pending-result composer-stop-voice composer-stop-voice-result composer-stop-member composer-stop-navigation composer-stop-background composer-stop-background-result running running-motion composer-task-stop quick-stop chat empty member-composer-empty member-text --theme both --width 1120,720,1920x1080
```

`composer-stop-slot` requires the Stop glyph beside the microphone and no Send.
Verify that each button acts independently. Result scenes press Stop and assert the exact session/task or native
controller boundary and the microphone alone at idle. These fixtures prove the real frontend's
boundary calls; native microphone/hotkey/transport cancellation still needs isolated native
acceptance. Judge and live calls require an authorized network environment.

## Gotchas

Typed requests run independently per request id, including different conversations of
one member, while the voice slot owns microphone and overlay priority. A queued typed
YES/NO card opens in its conversation immediately; either the card or overlay can answer
first, and the question follows foreground focus once voice releases the overlay.
The `admin-approval` look scene opens a second member question through the
native event boundary, visits that member, then returns to Raphael and requires its original
approval card. Window cards retain independent ids across members and conversations.

Typed progress never goes to the overlay. Browser fixtures cannot prove native concurrency,
Esc, spoken-question and paste-last behaviour.

Collapsed work contains hidden `.chat-message` elements before the visible reply.
Answer scenes target `.chat-message[data-expandable]`; the driver chooses a visible
match. The title reflects the details panel with aria-expanded; opening rooms preserves
the remembered member-panel preference. Rename/delete scenes open
dialogs, not committed changes. Empty/running are fixture variants, not proof of
streaming, cancellation, persistence or file transfer.

Delete confirmations use a compact 480px panel with a fine theme border, a top-right
close control, an announced irreversible-action description and pill actions aligned
right: Cancel then theme-accent Delete. Cancel retains initial focus. The shared
`delete-confirmation` rendered check covers conversation, group, room and routine
deletion, including a confirmation stacked over the routine editor.

## Team administration and progress

Team administration approvals are covered by the member feature's `admin-*`
scenes. Public progress parses complete reply envelopes and drops malformed or
partial JSON; the exact CLI regression is exercised by core tests. The shared
rendered audit also rejects non-finite durations in work summaries.

## Guardian scenario owner view

The live-scenario-owner-view scene replays S17 synthetic history through the shared IPC fixture. It checks the personal conversation, actionable Traditional Chinese failure, and separation of progress from the final answer. This rendered fixture does not prove live model or connector acceptance. Core scenario reports retain digests, scopes, message kinds and test-mode receipts in owner-view.json.

## Meetings and shared inventory

Durable assignments use `handoff`, which returns a task receipt immediately. The requesting
conversation displays one centred grey line (the assignee's face, forwarded-to or asked and the name, then the
state) whose detail shows the request, the result and the produced files, never task numbers. Work runs
in the assignee's isolated work turn; results return only to the requesting source. A member that handed work
to a colleague is free meanwhile (R-DELEGATE-08): no Stop and no waiting line in its conversation, an idle face in the
sidebar, and Stop for the work in the assignee's conversation; it is at work again once the result is back. A quick
`ask_member` question is answered in the same turn and draws the same asked line, with no task behind it.
Source-document deadlines never schedule work.
The room handoff scenes in [Team and rooms](team-and-rooms.md) cover the shared event renderer;
private and room result destinations are also checked by offline core tests.

Every private/API/CLI/member turn receives the current public TeamContextSnapshot with self,
count, stable IDs, roles, primary/chief and secret-free app connection states. The primary is the owner's chosen primary contact (see [Members](members.md): Raphael
until another is chosen), read from that snapshot fresh on every turn: the primary is told it hands work it is given to the colleague it belongs to with the one hand-off
(S03.primary-dispatch), another member forwards work that is not its own to that colleague or, when it cannot tell whose it is, to the primary, and every speaker can propose team changes that the owner confirms. Meeting requests
use room_meeting; one centred grey line with the group icon, outside Raphael's message, opens the room, and quick ask_member answers are
folded into the requesting assistant reply. Room history remains outside private turns.

```powershell
npm run look -- meeting-open-room meeting-chief-event member-mentions-bots-apps --theme both --width 1120,720,1920x1080
```


## Consulting a colleague and the shared memory (P14)

A consultation has two sides: the asker's chat shows an "asked X" line (handoff-line.ts), which opens on
the question that was sent and the answer, and the asked member's own chat shows a "message from Y" line with Y's
face where the question came (exchange-line.ts); several in a row from one colleague on one day fold into
an "N messages with Y" line, opening on each question and answer with each speaker named once,
never a pasted transcript or a per-line label. Both ways of asking leave the same record, the asked
member's exchange turn: `ask_member` answers in the asker's turn, a `handoff` in consult mode runs as the
asked member's task with its own notes and conversation, and a private chat turn that consulted that way
comes back once with the answer. An entry of the shared file ends with which member it was told to and when, in every
member's prompt (no page shows it, R-MEM-10); what one member was told stays its own until a colleague asks.

When one member speaks with another, both sides keep the conversation. Each side keeps its own copy in its thread and later context; the receiver's context includes the received question and answer, and the asker's context includes the colleague's answer.

```powershell
npm run look -- bot-ask-centred bot-message-from-centred bot-exchange-count bot-exchange-expanded --theme both --width 1120,720,1920x1080
```

The scenes seed 小森 asking 小晴 through the IPC fixture (`colleagues`); the mock lists
a member's exchanges in their recorded delivery conversation as the core does. Model behaviour is covered by Guardian
S04 and S12: offline with honest fake brains on both brain paths and both ways of asking, live on the API
brain. Rendered fixtures do not prove a live consult.

## Quick questions (P19)

The Alt+Space hotkey sends `agent.ask` with `destination: "quick"`. Raphael has one conversation, so a quick
request is written to it like any other turn; `quick` says only how it is answered. Nothing names a destination
but the key: the page, the composer's voice button and typed words name their conversation and never `quick`, and a
spoken question to Raphael needs no destination of its own. The core refuses a quick request for another member and
an ID that is not the member's own conversation. The quick model and effort answer quick turns whatever the
conversation is (`AgentService._ask_settings`), CLI quick turns keep their own native session per model, and each turn
records the model that actually answered (Raphael's face tooltip). A new request, quick or typed, replaces the YES/NO
questions waiting in the conversation. A spoken answer with public progress has no reply message: the thread shows its
text after the work line. Once speech recognition returns words, the core records the spoken question as running and
announces it with `agent.turn`; the thread replaces the recognition placeholder with the question and its live presence
while the answer is pending (R-AG-06). A quick question is the one turn that drives the owner's own screen (R-PC-01):
the fast router, the commands to open, lock or copy and the desktop run are its alone, and a typed turn goes to the narrated
harness with none of them; the hidden local commands are every turn's, with the card (R-PC-02).

```powershell
npm run look -- composer-stop-voice quick-question-result raphael-typed-asks raphael-one-conversation quick-stop quick-model-selection --theme both --width 1120,720,1920x1080
```

`composer-stop-voice` announces a running Alt+Space turn during recognition, and checks the question, live presence,
and disappearance of the recognition placeholder. `quick-question-result` announces an Alt+Space answer through the native
`AgentTurn` event in Raphael's conversation and checks its answer and quick model. `raphael-typed-asks` sends two typed
questions through the real composer and checks that each names the conversation and no destination at the native boundary, and
that the thread holds them with the Alt+Space question. `raphael-one-conversation` opens Raphael's panel and checks that it lists no
conversation and that the typed work and the Alt+Space question are one thread. `quick-stop` presses Stop in the composer slot on a
running quick question no bubble answered yet; it leaves the thread and its words return to the composer (R-UI-190), and what was
typed before it is untouched. `quick-model-selection` (Settings › Models)
picks a Codex model and High effort for quick questions, both inside the model chooser, and checks that Raphael's answer model stays;
`quick-model-menu` and `quick-effort-menu` cover the quick model chooser and its effort row. Rendered fixtures do not prove the native
hotkey, routing or a live model: core tests and Guardian S16 (the quick and the answer model in one conversation, each reading the other's
words) cover those, and the native Alt+Space entry needs its own live check.

## Raphael's guided tour (R-RAPHAEL-05)

An empty conversation of Raphael's begins its tour on its own: the page asks `members.greet {id: 0}` once it has read the empty
conversation and an answer model is chosen (agent.ts `greetIfSilent`; it asks again when the conversation became empty again after it had words, its messages deleted or its data cleared in Settings), and the core writes the hidden first
turn on Raphael's persona (`persona.TOUR`). It uses `send_message` for the welcome, then one `ask_owner` card of what to do
first (make the first slime, connect an app, dictation and usage, settings), in the owner's language. The pick starts a turn of Raphael's
own (`begin_setup`, `persona.TOUR_ANSWER`) that explains that part and offers to do it with its own tools under the usual approval rules. With no
answer model one quiet line above the composer in the dock says `models.missing.answer` ("Answers have no model yet") with its choose button (`.model-chips`, the quota and sign-in lines'
shape; only while the conversation is empty). The look fixture's `tour` variant is the fake brain.

```powershell
npm run look -- raphael-tour raphael-tour-answer raphael-no-model --theme both --width 1120,720,1920x1080
```

`raphael-tour` checks the welcome and its card as one message (four lettered options, free text, nothing in the owner's mouth, no old greeting,
one `members.greet` for Raphael); `raphael-tour-answer` the card answered in place with the tour going on below it; `raphael-no-model` the line and
its button just above the docked composer with no greeting and no greet call. Core: tests/members/test_raphael_tour.py.

### An empty conversation is the ordinary layout (R-UI-183)

No start screen exists: a conversation with nothing in it, Raphael's or a slime's, is the empty thread with the composer docked at the bottom, as
every conversation has it (agent.ts `render`: the thread and the dock are shown, the thread empty; the one dock holds the composer, the card, the
quota lines and, for Raphael with no model, `.model-chips`). A thread that could not be read says so in the thread's one quiet line (`.ra-none`).
While a greeting is coming the page is this same layout; the greeting is the first line that arrives in it. Deleting messages until none is left leaves this layout and asks for the greeting again, as does emptying the
conversation in Settings; the tour or the greeting is asked once for each time the conversation became empty after it had words.

```powershell
npm run look -- empty member-empty raphael-no-model empty-conversation-recording empty-conversation-hearing no-naming start-conversation no-slimes no-chief --theme both --width 1120,720,1920x1080
```

`empty` (Raphael, no turns) and `member-empty` (a slime whose greeting did not come, `greetRefused`) run `conversation-empty`: no `.ra-empty`, `.ra-hero`,
`.ra-hi`, `.ra-slot` or `.ra-notice`, an empty thread, and the composer in the lower half of the stage, on its column, with its bottom at the stage's
bottom; `raphael-no-model` adds the one line just above it. Unit evidence: pages/raphael-conversation.test.ts and agent-members.test.ts (the layout, the
no-model line, the read failure, the tour, the removed ⋯, the greeting asked again after deletions).

## Connecting an app from the chat (P08a)

When a typed request in Raphael's or a member's private chat needs Gmail or Google Calendar and the app is not
connected (or its sign-in expired), the brain calls `connect_app`. The turn shows that app's card below its reply
and calls nothing else. Connect (`integrations.card_connect`) answers at once and signs in in the background
through the owner's own Google authorization (loopback, PKCE, `state`) or Composio; Cancel
(`integrations.card_cancel`) ends it. The card reads pending, authorizing, connected with the real tool count,
failed with its reason (Open Connect apps when nothing is set up), cancelled, or expired after 24 hours; an expired
grant shows Reconnect. When every card of the turn is connected, the request runs once more in the same thread as a
`connector` turn: one centred line with the app's mark names the apps in place of the typed words, the apps'
tools are offered, and an action the task did before its card is refused if repeated with the same arguments. A
replayed callback or a second Connect resumes nothing. No URL, code, `state` or token reaches the card, a model,
the history or a log, and each member's TeamContextSnapshot counts the app's usable tools.

```powershell
npm run look -- chat-connect-gmail chat-connect-calendar connector-authorizing connector-expired connector-reconnected --theme both --width 1120,720,1920x1080
```

The scenes press the real card buttons; the IPC fixture reports the card's states as the core does. They cannot
prove a sign-in. Core tests (`core/tests/test_connect_cards.py`) and Guardian `S14.gmail` run the core's own
loopback sign-in against an automatic Google fixture on both brain paths. A real Google account stays an
authorized smoke, and Instagram (P08d) keeps the parent S14 open.

## Handing a key or the computer to the owner from the chat (P08b)

Two more cards pause the task that asked for them, in a private chat typed at this computer (Raphael's or a member's),
and resume it once. A room, an exchange between members, a quick question, a spoken request and a message from a phone
never get either, and never carry their payload.

**The secret card.** A connection of the owner's own declares a secret (a header or an environment variable) that the
vault holds no value for: a call of its tool fails with `missing_secret` and the roster shows it as `needs_secret`.
The brain calls `request_secret` with the connection (its id or name from the roster) and, if it declares several,
the secret's name; it never names a place in the vault. The turn shows the connection's card below its reply with the connection's own mark, the secret's name, a masked field and `card.keySave` ("Save securely"). The key goes from the field
to `integrations.card_save`, straight into that slot of the vault (an Authorization header given as a bare token is
kept as a bearer); the field keeps the key until it is saved (an eye shows it, and a failed save leaves it to fix), and the key is in no row, notification, reply, exception,
history, room, file or log. The model learns the card state alone. Saved and resumed are two states: the card
reads `card.keyResumed` ("Saved · the task continued"); when the resume failed, including for a messaging key, it reads `card.keyNotResumed` ("The key is saved; the task did not continue") with `card.retry` ("Try again")
(`integrations.card_resume`), which carries the task on without asking for the key again and without repeating what
the failed attempt did. A replayed save does not touch the vault and resumes nothing; Stop, expiry (24 hours) and a
cancelled card never resume; a resume cut off by a restart is saved with `interrupted`.
Close a key or login card while the opening turn runs. Check `ownerQuestion.left`, one closure notice to the member and its next unrelated action. A saved card keeps `cards.done`. Compare `secret-card.test.ts` and `core/tests/test_chat_setup_share.py`.

**The watch on the owner's input (macOS).** A run on the owner's PC is operated only while the owner's key presses and mouse
reach the shell's watch (`computer/watch.rs`), so that any input of theirs, Esc included, stops it (R-COMP-WATCH-02). macOS takes the events it does not
allow out of an event tap and refuses only a tap left with none: without Input Monitoring a tap of keys and mouse is made
and sees the mouse alone. The watch first makes a tap of the keys alone (`keys_delivered`); without it no run starts, every
request fails with `watch`, and the core says `computer_watch` (allow Raphael under Input Monitoring) (R-COMP-WATCH-01).

**The computer card.** A computer task (`computer`) that reaches a password field, a sign-in or a payment does not end
with the hand-off line: it pauses and the turn shows `card.pcTitle` ("Computer") · `desktop.operating` ("You are in control") with `card.pcSignIn` ("Sign in to your account in Google Chrome, then hand control back"),
Stop and the primary `card.pcDone` ("I'm done"). The computer is the owner's own PC, so the card names the window to use and there is no
open-computer step. While the owner has it the run holds a human lease: it takes itself off the desktop (the overlay and the
watch on the owner's input are down) and asks the shell for no look, step or key, and the owner's own input ends
nothing. `card.pcDone` (`integrations.card_done`) answers at once and gives the computer back, once: the run looks at the
windows again, checks that the form is gone (once; when it is still there the card says `card.pcStill` ("That does not look done yet; try again") and the
computer stays the owner's), and carries on with the same task, repeating nothing. When the run resumes in its thread, the card leaves and the member's messages remain. Stop (`integrations.card_stop`), Stop, a newer
computer task, the time (30 minutes) and closing end the run; a replayed `card.pcDone`, the app closing or the core
restarting (the stale card is gone) never resume it or give control back by themselves. Spoken, quick and room runs keep
the hand-off line. A step that needs a yes after the owner gave the computer back asks in a permission card (below).

```powershell
npm run look -- chat-secret-masked chat-secret-saved-not-resumed chat-computer-takeover chat-human-control chat-handback --theme both --width 1120,720,1920x1080
```

The scenes press the real card buttons and type a made-up key into the real masked field; the IPC fixture reports the
cards' states as the core does and receives the key in `integrations.card_save` only (the rendered checks scan the page
and every call for it). They cannot prove the vault, a sign-in or a desktop. Core tests (`core/tests/test_secret_cards.py`,
`core/tests/computer/test_handback*.py`) and Guardian `S15.secret` run the production cards and a recorded
MCP server that opens only to the saved key, on both brain paths. `S15.computer` (the owner's turn at a sign-in on their
desktop) does not exist (R-PC-01): that desktop is a quick question's alone, which shows no card.
`S15.permission` (below) is the other half of S15. A real key and a real sign-in stay authorized native
smokes: type a test key into the card, read the connection's result, and sign in on an isolated test account.

## Asking the owner's yes and writing mail for them (P08c)

R-CARD-28: the shell hears of a question from the reply of its own `agent.ask` or `agent.confirm`. A turn nothing waits for
(`AgentService.begin_setup`, a queued row no request took, `_start_narrated` for a replaced or expired card,
`resume_turn`, a page button's `pages.tool_call`) sends `agent.asked` instead (`agent/asked.py`), and the shell runs the same question loop from it
(`dictation/asked.rs`). Its card's Allow and Deny are pressable like any other. Evidence: core/tests/agent/test_asked.py,
core/tests/members/test_setup_chain.py, core/tests/agent/test_pages.py, app/src-tauri/src/dictation/tests/asked.rs.

**The permission card.** When the gate says an action needs the owner's yes (a connection's tool that changes something
while `chat.modeAsk` is on or a rule of theirs says to ask first, the first use of an app on the computer, a step on it that sends,
deletes or buys), a private chat typed at this computer shows a card in that turn as well as the overlay's question. Its
title names the requesting member, action and target. The area and state share the heading. The place, actual command or fields and known consequences stand above the existing answers. Where a standing answer is offered, the primary button says `perm.once`. Otherwise it says `local.allow`.
The question is the one `agent.confirm` has always answered (the shell holds it); the card follows it
(`agent.permissions`) and the docked question stays away while its own card waits. One decision still releases just that call. Firm confirmation keeps one press. A management batch with repeated actions names their targets in one row, a mixed batch names each change.
Scenes: admin-delete-approval (words, no JSON, no ID), admin-delete-approved (one press settles), admin-delete-many (one card,
three lines), admin-delete-many-approved. `perm.always` keeps a narrow rule for that one
tool (`safety_rules.scope`, Always) and is offered only where it can take effect: an owner's Ask first always wins
over an Always, so where a rule asks the card offers no `perm.always`, and a rule of the owner's that is
Never refuses the call without a card. A yes is bound to the digest of the action asked about: changed inputs, a replay,
a card of another action, a restart and time never use an old approval. A question someone sits at lives 30 seconds (the overlay's spoken
yes or no, the attended run on the desktop, the card of a connection's tool); the card of an administrative change asked in
the owner's conversation has no timer (R-AG-MGMT-04); the question of a task that waits unattended (the run that carries on
after the owner gave the computer back, a background task) lives thirty minutes, and the former answers through `integrations.card_allow`, `card_always` and `card_deny`
with the card's digest. A yes is told to the member with the result, so it never has to guess which button was pressed. A
no is for the whole request: the tool is not tried again, no other tool of a connection that changes something is tried in
its place (reading through that connection goes on), and the computer and the CLI's own permission question are refused after it,
on the API loop, on the CLI brain's MCP path, on the computer run and in the background worker alike (Guardian
`S15.permission`). Rooms, exchanges between members, quick questions, spoken requests and messages from a phone get no card.

**The email card.** A member that writes an email does not send it: `email_draft` puts a draft in the owner's chat with
`mail.from` ("From"; a dropdown of the connections that send mail, the mailboxes connected through Connected Apps included,
one entry per mailbox; the first is chosen while the draft has none), `mail.to` ("To"), `mail.cc` ("Cc"), `mail.subject` ("Subject") and the body, all editable, and `mail.discard` ("Discard") and the
primary `mail.send` ("Send"). Every edit is saved as a new version with a new digest on top of the digest the card holds
(`integrations.draft_save`, in order, each on the digest the one before came back with); `mail.send` first saves what is
typed, then sends the digest of that version and nothing else (`integrations.draft_send`): once (a single conditional
claim), through the one gate with the owner's click as the yes, a rule of the owner's that is Never still refusing
it; an old digest, a replay and a double click send nothing, and a send that failed is not tried again by itself (an
edit makes a version that can go; one that a crash or a lost reply cut off offers no retry at all, R-AG-DRAFT-03). With no mailbox connected the member shows the connect card beside the draft, and the
same draft can be sent once it is connected. `mail.discard` touches nothing outside. A member can offer the draft to a colleague with a
choice card (`mail.handover`, "Can {name} send this reply?", with `mail.handoverNo` "No" or `mail.handoverYes` "Yes"); on yes the first chat keeps one centred line
(`handoff.forwarded` ◎ {name}) and the same version, with its digest, is an editable card in the colleague's private chat
(a `draft` turn that shows no words of its own; the card says whose draft it is); handing over never sends. A draft leaves only with the last message that shows it: the message it was written in can go without the colleague's draft, and a message that asked for a change gives it back to that one (R-AG-DRAFT-02). A member's
profile (Permissions) has a switch for writing mail as a draft first, on by default: while it is on, a fast-tier
request cannot send mail with a connection's tool and is told to write the draft; when it is off the member sends
through the gate like any tool, and a safety rule set to ask first has the question asked (the permission card
names the rule). A routine or a background task keeps sending through the gate. Rooms, exchanges, quick questions,
spoken requests and messages from a phone are told to write it in the member's private chat and get no draft.

```powershell
npm run look -- local-permission-card draft-preference-ask-first email-draft-edit email-draft-discard email-draft-handed-off --theme both --width 1120,720,1920x1080
```

`local-permission-card` shows Raphael's chat with a pending card for a Gmail send (three answers, the primary last, the
gold card away). `draft-preference-ask-first` first opens 小晴's profile to check the draft switch is a real switch and
off, then shows the card its rule has asked for: it names the rule and has no `perm.always`, and there is no draft card.
`email-draft-edit` types in the copy and the subject (two saves, the second on the digest the first came back with,
the card at version 3 holding the newest digest); `email-draft-discard` presses `mail.discard` (one quiet line, nothing saved or
sent); `email-draft-handed-off` answers `mail.handoverYes` on the choice card (one centred `handoff.forwarded` 小森 line in 小晴's chat), then
opens 小森's chat: the same version, editable, with `mail.handedBy` ("Draft from 小晴"). None of them presses `mail.send`, and the checks require
that nothing was sent. The IPC fixture (`permissionCard`, `memberDraftFirst`, `mailDraft`, `mailOffer`) reports the
states and the digests as the core does and keeps no mail. Rendered scenes cannot prove the gate, the shell's
question or a real send: core tests (`core/tests/agent/test_permission_cards.py`, `test_drafts.py`,
`test_draft_tool.py`, `core/tests/computer/test_handback_permission.py`) and Guardian `S15.permission` and
`S05.draft-handoff` run the production cards, gates and the recorded connector on both brain paths with every send
recorded and none real. `S05.gmail` (P08d) keeps the parent S05 open. A real mailbox stays an authorized native
smoke.

## P04 task lifecycle

Background narration uses the typed worker.progress status channel and is never appended to
agent_messages. Legacy stored progress remains readable. Terminal replies are separately validated
and published atomically with the task verdict and result outbox. Private Stop calls
agent.history.stop and preserves completed history and tool evidence; ack, running and owner-question
waiting keep Stop beside the microphone for an empty draft (R-UI-08). Task Stop never triggers dictation.
The shared composer tests cover IME Enter, Stop acknowledgement races, independent send completion
and the microphone alone with its tooltip at idle. Native microphone/controller behavior remains
unverified by rendered fixtures.

## Right click on an answer (R-UI-44)

A right click anywhere on one of Raphael's answers opens the menu of its ⋯, which is never drawn (the reactions, `chat.reply`, `chat.copy`, and `chat.regenerate` on the latest answer, R-UI-189), at the pointer: see
[Members](members.md) for the rule and its table. The quick-questions row in Raphael's details gives its clear menu the same way; its left click still opens the conversation.

```powershell
npm run look -- context-menu-message context-menu-conversation --theme both --width 1120,720,1920x1080
```

## Conversation ownership and composer voice

The composer fixes the member and the selected conversation before recording. Its voice
question, waiting line, pending turn and answer remain there through navigation, including
non-default conversations. Only the desktop question hotkey asks the quick way (`destination: "quick"`).
No panel lists conversations, and no ⋯ of Raphael's header clears its conversation (R-UI-183). Clearing, which Settings' data section does through
`conversations.clear`, keeps the conversation's identity and removes every delivered turn, message, step, summary, card and CLI resume ID.

Private and exchange deliveries belong to one conversation. Queries, paging and deletion
apply that identity to both scopes. Room history remains in its room. Member deletion removes
all non-room rows owned by or exchanged with the member. Migration 40 deletes ambiguous
legacy exchange/quarantine records that lost their delivery ID and non-room records of
removed members; it does not guess a current conversation for a lost delivery. Private
legacy rows use their existing default or are removed if none exists. Empty finished
records never create an exchange line or a date separator. Reopening the database is idempotent.

```powershell
npm run look -- raphael-details-no-list member-conversation-sections composer-voice-pending-0 composer-voice-answer-0 composer-voice-pending-1 composer-voice-answer-1 --theme both --width 1120,720,1920x1080
```

Regression coverage: `conversation-list.test.ts`, `conversation.test.ts`,
`pages/agent-stop.test.ts`, `member-voice-api.test.ts`, the native
`composer_voice_keeps_its_named_conversation_for_raphael_and_members` test, and
`core/tests/agent/test_conversation_cleanup.py`. These synthetic boundaries do not prove
native microphone/STT/global hotkeys/provider transport or an actual owner database upgrade.

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.

## Two-step cancellation and deletion

R-UI-46 uses the document-shared `cancelGesture` for pending, running and waiting
replies, including background jobs. Recording and STT cancel on one Escape. First Escape arms
only the visible task's Stop for 1500ms, displaying Esc and the current language's
`common.cancelAgain`. A second Escape cancels once. Typing, other keys, input,
clicks, pointer presses, blur, target changes and expiry clear the hint. Repeats and
IME composition do not count. Menus/dialogs consume Escape before this handler.
Task Stop and Send use `.task-action` with the same fill and hover. The microphone
shares the attach button's hairline, surface, hover and press. A pending empty typed request retains its
existing retract-and-restore behavior after the second Escape.

```powershell
npm run look -- esc-main-armed esc-member-armed esc-recording-cancel composer-stop-pending-result composer-stop-background-result composer-stop-voice-result composer-stop-navigation composer-stop-roster chat --theme both --width 1120,720,1920x1080
npm run look -- member-delete --theme both --width 1120,720,1920x1080
npm run look -- page-state-kept page-state-restored page-product page-buy page-expand page-gone page-composer-grows page-inplace page-inplace-back page-inplace-esc page-inplace-update page-inplace-working page-inplace-reply page-inplace-room page-inplace-room-update page-library-open page-library-scrolled page-library-report page-library-back page-library-esc page-library-older page-library-share --theme both --width 1120,720,1920x1080
npm run look -- composer-model-small composer-model-favorites composer-model-sources composer-model-same composer-model-long composer-model-none composer-model-none-add composer-model-off settings-models-fresh chooser-openrouter-off settings-provider-directory settings-provider-directory-stt settings-provider-editor settings-provider-editor-refused settings-provider-editor-local settings-provider-editor-saved settings-provider-editor-settings composer-model-menu composer-model-alias model-sync model-sync-member settings-chatgpt-row composer-model-arrives member-brain-saved --theme both --width 1120,720,1920x1080
```

The guide's AI tools step and Settings › `providers.title` ("Models") share the same provider dialog (R-PROV-TEST-01, R-PROV-EDITOR-01). A choice whose source is off shows in the composer's card with that source's mark, `chooser.off` and one `providers.connect` ("Connect") button, without depth or ruler (`composer-model-off`).
`settings-provider-editor` shows setup for OpenAI, with a key link on its label row and one Connect button.
`settings-provider-editor-refused` uses the synthetic key `look-refused-key` and shows an error below the fields.
`settings-provider-editor-local` shows LM Studio setup with an address and no key field.
`settings-provider-editor-saved` checks the automatic test, focused search, scrollable model list and framed button to add another.
`settings-provider-editor-settings` opens the gear for OpenRouter and shows Back, a trash icon and a configured key with a small framed Replace button to the right of its status.
`onboarding-provider-editor` checks setup and Connect through the guide, then waits for the save and model results.
All six scenes use the `provider-editor` check for the layout and controls of the current view.

What the owner does on a page stays with it (R-PAGE-14, issue 236): `page-state-kept` ticks a box, writes a note and a password
and sets `raphael.state` inside the real frame the core serves (`fixtures/page-state.json`, rendered by `document()`), then waits
for `pages.state` with the note (`waitCall`) and checks the fields, storage and value and that the password never went;
`page-state-restored` opens the page served with a saved state and finds the box, note and bag back, the page's own count and
storage gone on from them, `raphael.state.get()` back and the password empty. The core's own keeping is `test_pages.py`.

R-MODEL-05: a member saved with Claude Code's alias (`cli:claude:haiku`) reads the model the alias is
(`composer-model-alias`: 「Claude Haiku 5.5」 on the button, its exact row checked in the Claude Code list, no row for
the alias) and keeps the alias in its settings.

R-UI-47: successful conversation deletion invalidates its outstanding history load
and reloads the member's server-selected default before requesting history. The
cached list predates default promotion. The
existing named success toast remains. A removed member returns to Raphael; stale
roster notifications cannot leave a deleted member selected. Clear-history retains
the conversation's identity. Deleted reply-source references remain
unavailable citations, not active deleted-object pages.

## Thread measures, focus and immediate use

Raphael/member/room threads and composers share --layout-thread-max = 24 * 32 =
768px; a reply's bubble is at most 560px wide (`--pa-bw`, R-FORM-05). Details start collapsed below
1440px (rail + member column + details + a comfortable central track); the explicit
toggle always works. Opening from a pointer preserves pointer focus; keyboard
opening focuses Close with the existing keyboard-only focus treatment.
No empty conversation uses profile_ready to hide its ordinary composer.
Send ends a recording and submits it. Recording Stop keeps the transcript in the box. Escape cancels recording or recognition in one press.

The ordinary details scene retains its deliberate keyboard-focus screenshot after
asserting pointer behavior. Raphael-details also asserts pointer opening and captures
the ring-free resulting state; its close control shares the same details shell.
## Details panel and conversation header

The shared details scroll container owns the 16px horizontal inset. New
conversation, the actual search input, section headings, conversation rows and
the routines/memory block fill that same content width, without nested horizontal
padding. `details-alignment` compares actual rendered field/card edges.

Below the member-picker breakpoint (900px), the picker owns the identity and the
centered trigger shows only the conversation caption. Identity and caption lines
do not vertically shrink; captions reserve a full 1.5em line. The
`conversation-header` check rejects duplicate compact identity and text whose
range/scroll bounds exceed its line box. The reported 1920px half-line clipping
was not reproduced in the baseline chat fixture; baseline evidence must not be
claimed as a reproduction of that specific image.

Native regression: `npm run native -- readable-layout` uses a fresh real SQLite
database and a roster persisted through production RPC. The real WebView opens
Team at 1280x800 before pressing Fit, then inspects details at 1920x1080 and
compact identity at 720x900. It reuses the shared rendered assertions and retains
per-check failures and actual viewport sizes. No page module or DOM geometry is
substituted; fake brain remains enabled and no provider request is needed.

## Task endings

R-BATCH-07/08 use an explicit handoff requires_artifact boolean, default false.
Read-only reviews and file references do not create a file requirement. A required
artifact is verified from bytes in the member/shared workspace or an absolute
owner-PC path named in done_when or the report. Migration 59 defaults existing
tasks to false and preserves their reports; reruns retain the explicit contract.

R-WORK-03/04/05 persist a reason on every blocked step, explain bounded consultation
refusals, preserve completed replies and measured counters on Stop, and store
cancelled independently of denied permission. Conversation history still reads
cancelled owner requests as unfinished work. The existing work list translates
approval, memory-rule, secret-store and unseen-URL refusals for each speaker.

R-CLI-05/06 classify the Codex maximum-character input error as context_overflow,
keep background failure kinds and give an oversized resumed CLI history one fresh
attempt on the same model. The bounded continuation contains the current task,
accepted owner input and execution records; effects are never replayed by the
harness. Another overflow is terminal. New sessions with oversized input do not
enter this retry path.

The expanded reasons are not shown (R-UI-120); the stored reasons and preserved
answer/count are pytest and timeline.test.ts contracts.
Run npm run verify and the affected offline pytest suites. Native
history/Stop, real CLI continuation and live tool selection remain separate from
fixture evidence; network and judge calls require the task's authorization.

(It has no scenes.)

## Failure diagnosis and continuation

API and subscription CLI brains share the failure taxonomy in `failures.py`, which also
tells a context that does not fit (`context_overflow`, `is_context_overflow`), a request too
big to send (`payload_too_large`) and a filtered prompt (`content_policy`) from a refusal,
and a spent quota (`credits`, `usage_limit`: never asked again) from a throttle.
A failed API model call is made again at 1/3/8 seconds before any tool has acted; after
that, in an interactive turn or a background task, it is made again at 30/60/120/300
seconds (20% jitter, a provider's `Retry-After` or "retry in N s" when longer, up to 10
minutes) until the owner stops it or the task's time is up, with one progress line per
outage that says when it tries again. A usage limit says when it resets when the provider
does. API replies stream (OpenRouter and the OpenAI-protocol providers in
`STREAMING_KINDS`; ChatGPT as before): connecting may take 30 s, the model may think in
silence for 30 minutes, and once its answer flows a 10-minute gap is a dead connection.
The stream is read as the provider sent it (R-STREAM-01): only a line feed or carriage return ends a line, so a
U+2028 inside a model's words stays inside them, and a packet with choices or calls in a shape no provider sends is
skipped. `core/tests/brain/test_stream_fuzz.py` cuts a seeded reply at every byte, with filler lines, for the
OpenAI-protocol route and the ChatGPT plan. Only a packet that carries something restarts those two waits (R-STREAM-02): comments, field
lines, empty events, ping packets, packets with an empty delta or `{}` and bookkeeping status events do not, so a stream
of keep-alives ends as a timeout at the silence limit (`test_stream_heartbeats.py`, with a fake clock for
`brain.streams.monotonic`). A stream cut or failed after words arrived (a dropped connection, an error packet, a finish
reason of error, a failed ChatGPT response; R-STREAM-03) puts them on the error (`OpenRouterError.partial`: text only,
never a piece of a call); the call is never made, the model is asked again, and only if the turn ends with no reply are
the words said once, ending with the ellipsis mark, before the failure (`NarratedLoop._keep_cut`; `test_cut_stream.py`;
the stored reply is `test_cut_reply_history.py`). One conformance suite
(R-STREAM-04, `test_adapter_conformance.py`) plays the same conversation (words, one call, its result, the answer,
usage with cache reads and writes) through every adapter at its HTTP or process boundary, the four CLI brains
through their real driver parsers, and compares the story and the counted use; Bedrock counts its cache reads and
writes, and Antigravity's missing cache-write count is a strict expected failure. Core-only change: no visual scene.
A conversation continued from Anthropic to the ChatGPT plan's Responses request (`test_anthropic_to_responses_normalizes_retained_items`)
leaves the signed thinking behind, keeps each call before its own result and sends the screenshot as an input image.
Room/background CLI turns retain their 30/60/120/240-second waits. Failed
connection and secret cards return a redacted diagnostic to the original member
and conversation, preserving completed-action receipts. No card is automatically
reopened and an owner denial never triggers a corrective round. The API harness
allows one corrective round after a failed tool; two equal tool/failure pairs
block further attempts with that tool, even with different arguments.

What the thread drew live is what a reload draws (R-STREAM-05, R-STREAM-06), both pins in `app/src/main/pages/agent-stop.test.ts`
with the page mounted over a mocked `agentHistoryList` that answers delta reads (`after_id`, `turn_ids`) as the core does.
`reload reconstructs committed visible messages` plays five moments of a tool round through `AgentTurn` events, records each
`.thread > li` (its id, the turn it follows and its words) on delivery, then mounts the page again from what
was stored at each moment and expects the same items. `published text equals reloaded final` delivers
six CLI messages one event at a time (full-width punctuation and brackets, emoji with a zero-width joiner, a sentence said twice)
and expects the reply texts to be the sentences, then the same after the final refresh (status done, text all of them joined)
and after a reload. Both passed on the code they were written against; the core keeps the CLI's own side
(`core/tests/agent/test_live_replies.py`).

Three private member turns in `core/tests/agent/test_harness_invariants.py` check stable
system instructions, tool definitions and cache affinity at the HTTP boundary (R-CACHE-01,
R-CACHE-03). The middle turn runs a tool, and the checks include the continuation request.
OpenRouter and direct Anthropic requests put each past turn in its own content block and
mark the last stable block before the current time, attachments, team, memory and
permission mode. The next owner request preserves the preceding marked bytes. Tool
continuations can also mark current content and recent results within the shared
four-marker budget. The ChatGPT plan keeps its conversation cache key and session header.
Consecutive owner requests preserve instructions, tools and earlier input items while
the history fits the context budget. The frozen-clock check compares the whole provider
body before and after restart, for the ChatGPT plan and for Anthropic through OpenRouter. Deleting a turn invalidates later saved inputs that may
refer to it. An OpenAI-compatible provider has no markers: its one user message starts with the conversation so far, and
each owner request starts with the bytes of the previous one's (`test_compatible_provider_preserves_prefix_through_previous_history`).
A rate limit after a tool result keeps the owner's message, resends the result, and leaves
one tool execution (R-TURN-RETRY-01).
A provider that refuses a request because its output limit is too large is asked again with the smaller limit it
names (`smaller_output`), at most three times (`OUTPUT_HINT_RETRIES` in `agent/narration.py`); the fourth refusal ends
the turn with the invalid-request failure (R-TURN-RETRY-02, `test_long_turn.py`, which also checks the words shown).
A background task's model call (`background/run.py` `_chat`) has the same bound, with the same `OUTPUT_HINT_RETRIES`:
the fourth refusal writes a model step with the reason `invalid_request` and ends the task as failed with that reason and
the same words (`test_hardening.py::test_successive_lower_output_hints_are_bounded_in_a_background_task`, four requests).

Every interactive and background brain receives the T0 `self_check` and
`raphael_help` tools plus the shared diagnosis doctrine and About Raphael index.
Self-check reads existing state only and reports key presence, never key values.
Full Codex plan windows remain visible in usage; explicit credits entitlement
allows the turn to continue. A terminal usage limit retains its reset metadata.

Owner replies and retry progress use complete per-kind phrases in Traditional
Chinese, Japanese or English. Diagnostic IDs and provider reasons stay on the
brain/tool wire, never in the chat or sidebar preview; the subject is the failed
service/brain or the speaking member, with Raphael's existing localized name.
`failure-owner-copy` checks both visible surfaces in `connector-failed-continued`
and the native self-diagnosis journey, including underscores rendered as italics.
The native fake brain writes a fixed natural reply independently of this helper.
A connection that fails for want of something names exactly what and where: with no
Composio key the card is `needs_composio_key` (not the old vague `not_configured`) and
the member says to add the Composio key in Settings > Connections; an app that needs the
owner's own key or developer app has its own card states and form (see
connections-mcp.md); `card-composio-missing` and `card-key-rejected` check both.

```powershell
npm run verify -- --contract
npm run look -- connector-failed-continued connector-reconnected chat-secret-saved-not-resumed --theme both --width 1120,720,1920x1080
npm run native -- self-diagnosis
```

`core/tests/agent/test_self_diagnosis.py` covers taxonomy, redaction, credits,
corrective/denial bounds, the tool-loop notes (a failing tool is told to diagnose and is never blocked), reference
names and T0 availability. `core/tests/worker/test_tool_guardrails.py`, `test_stalls.py` and `test_loop.py` cover the
notes for repeated calls (a note after the result, the call still made; a hard stop only for a background task), the
`Continue now` nudge, a reply cut off by the output limit and a reply that loops.
The native fake-brain journey exercises the production connection card, failed
sign-in, self-check and continuation in the original member conversation. Its
screenshots and SQLite assertions are separate from provider/OAuth acceptance.
The quota regression uses a synthetic protocol fixture because the
original packet is unavailable. Live checks and judge require an authorized
provider; offline results never establish live or design acceptance.

## Details scrim and avatar source

The scenes details/details-closed/raphael-details/details-routines assert a visible, hit-testable conversation scrim whenever the panel overlays, and close it with a real pointer click. Inline panels have no scrim. The details scroll container owns the only row inset; routine cards stay within 384px. Keyboard focus remains tested separately before pointer-state capture. no-naming decodes its avatar source and compares source resolution with rendered device pixels; the fixture uses an existing 1024px source, matching avatar_get image data.


## Growing memory context, phase 2

Quick and ordinary private routes retain the full answered conversation until
roughly half the selected model's context window. Folding summarizes the middle
on that member's own brain, preserving the opening and recent turns verbatim.
The saved summary and its source range commit with the fragment watermark. A
restart resumes from the committed offset and the original turns remain available
in history. Deleting a conversation removes its saved summary progress and
source-range keys. Reapplying the cleanup migration leaves exactly one trigger
(R-CONTEXT-05). The summarizer is given each batch in the order the messages were read
(`read_order`), and `whole_cut` moves a boundary back rather than part turns that were
read in another order than they were sent; the fold waits while such a group reaches the kept
turns, and `_batch` covers one that outgrows a batch by position, without moving the watermark.
Searches of past turns read the same turns as the context (R-CONTEXT-06): `AgentHistory.search` (history_search,
the app's conversation and cross-conversation search) and `recall_index` (session_search, session_read, automatic
recall) filter with `readable_sql`, so the owner's own request that did not finish is found and told as one that did
not finish (`unfinished_note`, or "[This request did not finish (status).]"); a routine's or colleague's failed run is
not. Evidence: core/tests/memory/test_service.py::test_search_finds_an_owners_request_that_did_not_finish_and_says_so
and core/tests/memory/test_growth.py::test_session_search_and_read_find_an_owners_request_that_did_not_finish.
CLI native sessions remain enabled; the normal context includes the saved summary
when a native session reopens. Cold context/summary reads never save or notify.
Auto-recall is permission-scoped FTS5 data before the question (not in system),
<=6000 characters, <=4 log and <=4 conversation hits. Search/read recheck room
membership and never cross another member's private home or threads. Retrieved
external provenance remains untrusted for later memory writes: they go in marked.
Automatic recall stays in the current conversation; explicit session_search can
retrieve that member's other conversations and currently joined rooms. Each hit gives its ID, kind, date, title when
there is one and at most 300 characters around the match; session_read reads it in full (R-TOOL-18).

See "Memory as living files" in [Members](members.md) for the files and their tool,
selected look scenes and the `memory-growth` native journey. Conversation
context contracts live in `core/tests/memory/test_conversation.py`; shared harness
wiring and recall order in `core/tests/agent/test_memory_turns.py`.

## A long job's context, inside one run

API brains only: a turn and a background task keep every tool result while the
provider's real usage stays under the trigger (75% of the window less the reply
reserve, 50% from 512K, with room for a reply and the next ordinary tool result;
the one rule of R-CONTEXT-07).
With a known window, the worker checks each request, caps its reply to the space
left, and reports the context limit when the input cannot fit. Dense JSON uses
2.5 characters per token and 2% of the window covers remaining estimate error.
Opaque native reasoning payloads count at six characters a token, the rate of
encrypted text, since a continuation replays them as input. Continuations calculate
reply room from provider usage and the estimated change since that request.
With an unknown window, its model family's window or the one default (256K) guides compaction and the provider
gets the usual reply budget (R-CONTEXT-01).
Old read-only results can be shortened or deduplicated even when they contain
structured task fields. The shortened result retains those fields and still
marks failed and refused calls. On overflow, an unread read-only result keeps
its head, tail and structured task fields. A checkpoint can replace older
rounds inside the task's first user message. It retains recent owner corrections
and structured task fields for questions, cards, plan items, receipts, paths and
short errors. An answered owner question keeps up to 240 characters across its
answer choices or its free-text answer. A colleague's answer stays attributed
to the colleague and grants no owner approval.
Retained details use up to 5% of the input limit. Owner corrections have a
reserved share, divided among corrections that need to be cut. Cut corrections
keep their closing quote. Other details
use the remaining space, with newer entries first. Tool
fields stay in untrusted-data wrappers that carry the result's status, and are
read back only from a result the app shortened itself (its wrapper says
`fields="retained"`), so a page that starts with the same words supplies none. The
checkpoint uses a message's recorded origin to distinguish owner corrections
from internal notes; a message saved before origins were recorded counts as a
note only in one of the app's exact note forms. Provider requests omit the internal flag. Free-form failure
output stays in its tool result (R-CONTEXT-02).
A failed summary falls back to a static checkpoint. A summary that the output limit cut off (`TextCompletion.finish_reason`,
`SummaryCut`) is asked for once more with more room and is never installed (R-CONTEXT-09).
Compaction installs only smaller checkpoints. The request still goes through
when it fits, including during the summarizer's pause. Above the input limit,
a tool continuation can use a shorter reply if there is room (R-CONTEXT-03).
A provider's "too long" shrinks and sends again, at most three times. Contracts:
`core/tests/worker/test_context.py` and
`core/tests/background/test_long_job.py`.
The assistant round being continued replays Anthropic signed and redacted
thinking or Responses reasoning and native call items verbatim. Ordinary API
continuations preserve the preceding prompt bytes through the last tool result
(R-CACHE-03). When a checkpoint rewrites the history, older surviving rounds
keep ordinary calls and results without native reasoning. OpenRouter's `reasoning_details` and the `reasoning_content` of
DeepSeek and Moonshot (theirs also without a call) go back in `reasoning_output`, which names the address and model it came from;
`chat_tools` leaves it out of a request to any other route, and `CliLoop` out of a conversation it takes over. Desktop runs carry
every form of native output and shorten earlier rounds only under context
pressure, against the model's window from the live catalog (its family's window or the one default when unlisted). Anthropic budgets thinking in addition to its reply
within the available window (R-CONTEXT-04). The ChatGPT plan's stream contracts
are in `core/tests/brain/test_chatgpt.py`. Provider acceptance requires a real
long round.

## One window and one compaction rule (R-CONTEXT-07)

`core/src/raphael_core/brain/windows.py` gives every brain its window, API model and coding CLI alike:
`known_window` is a window reported for that model id (a CLI's `context_window` in its usage event, kept by
`remember`; an overflow error that names the window, from `agent/narration.py` and `background/run.py`), then the
live catalog the app registers at start (`use_catalog(Brain.known_models)` in `app.py`: the OpenRouter list and each
provider's model list, the built-in table without it; a `cli:` model is matched by `catalog.cli_entry` on its own
model name, `catalog.model_name` (the last part of the id, lower case, dots read as dashes), with any effort suffix
dropped, so `cli:gemini:gemini-4-neon-xhigh` reads `google/gemini-4-neon`), then `family_window`, the table of model
families (`FAMILY_WINDOWS`, after Hermes' `DEFAULT_CONTEXT_LENGTHS`: the longest family name the model name contains
wins, so `cli:cursor:gemini-…` reads Gemini's 1,048,576 and `claude-opus-5…` reads 1M before `claude` reads 200K),
else nothing; `effective_window` adds the one default of 256K, the fallback Hermes uses; a smaller model names its
window in its overflow error and is remembered from then on, and the owner's 24K fold cap keeps the conversation
history small either way. The model maximum comes from the catalog or family table.
On every new or resumed Codex start, check the account's `config.toml` limits, selected profile first.
The first message uses today's limits even when the last session reported a different window. Removing them
restores the normal threshold. See `test_codex_summary_follows_this_start_even_when_the_override_is_removed`. `threshold_tokens`
(75% of the window less `reply_reserve`, 50% from 512K) starts the conversation fold (`memory/conversation.py`, under
the owner's `memory_threshold_tokens_cap`), the in-turn `ContextKeeper` (`worker/context.py`, also bounded by the
input limit less the next result) and the CLI session reset (`agent/cli/context.py` `should_compact`), all in tokens
from `memory/terms.estimate_tokens`. A CLI that summarizes its own conversation
(`model_ref.compacts_itself`) uses the common threshold unless a native limit is set. At the start of
a turn at or over the limit, `agent/cli/loop.py` calls `summarize_session` in `agent/cli/compact.py`.
This uses the same native request as a manual summary, Claude Code's `/compact` or Codex's
`thread/compact/start`. The session continues with the boundary's `post_tokens`. A missing or failed
summary starts a fresh session, as do Antigravity, Cursor and GitHub Copilot (R-CONTEXT-08).
During the turn the loop passes the same limit as `compact_at` to `Driver.run`. Claude Code is started with `autoCompactEnabled` in its `--settings`
(the owner's own switch in `~/.claude.json` would turn it off), without `DISABLE_AUTO_COMPACT`, `DISABLE_COMPACT` or
`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, and with `CLAUDE_CODE_AUTO_COMPACT_WINDOW` at the threshold (at least 100,000), and
Codex with `-c model_auto_compact_token_limit`. Claude Code then compacts between the requests of one `-p` turn (a
`compact_boundary` with `trigger` `auto` mid-turn); without the setting, a turn of large reads grows past the window
with none. Its drivers (`agent/cli/drivers.py`) turn the CLI's own summary
into an `Event("compacted")`: Claude Code's `system` packet with `subtype` `compact_boundary` and no
`parent_tool_use_id` (a sub-agent's summary is not the conversation's), Codex's `item/completed` of an item of type
`contextCompaction`. The loop (`agent/cli/loop.py`) writes `COMPACTED_EVENT` (`agent/public_events.py`,
`context_compacted`) among the turn's messages for each, and also at a turn's start when it asked for a summary or its
own reset drops a session that existed, so the conversation shows one quiet line, "Earlier conversation summarized to make room; the full record is kept" (`event.compacted`), either way. A
summary the CLI made in a turn also sets the session's `estimated_tokens` back to 0. The owner's /compact
(R-SLASH-APP-02, `agent/cli/compact.py`) asks for the same summary at once (`summarize_session`) and takes the boundary's `post_tokens`
as the session's context; `compact_session` returns `True` for a session it summarized or dropped, or `False` with
none, and the service writes `COMPACTED_EVENT` with no size: no request has measured the summary yet, so `analysis.tab` ("Analysis") shows
none until the next one (R-SPEND-06). `fresh_budget` gives a fresh CLI prompt that threshold less the system prompt for its
mandatory part and half of that for the whole message. The summariser, rooms, a memory pass, background tasks,
desktop runs and the `Ledger` (usage records) ask the same functions. `CliBrains._one` puts a reported window on its
model row as `context_length`, and `cliModels` (`app/src/main/cli-brains.ts`) keeps it so the chooser shows it
(`400K`). A session saved by an older build counted its estimate in bytes, so it may renew once early.
Contracts: `core/tests/brain/test_windows.py`, `core/tests/agent/test_cli_context.py`,
`core/tests/computer/test_cache_session.py`, `core/tests/memory/test_length_is_no_error.py`,
`app/src/main/cli-brains.test.ts`, `app/src/main/model-picker-cli.test.ts`.

## The one conversation and scroll fade

No panel lists conversations (raphael-details-no-list, member-conversation-sections). The shared private and room conversation scrollport fades its top 24px to soften partial message fragments beneath the fixed header; connector-reconnected, chat/member-text/room-text and details consumers cover this boundary. The compact sheet/scrim behavior remains unchanged.


## Learned skill notices

A `skill_learned` event stays in the originating turn. Check `skill-learned-notice` and `member-text` for a quiet localized line
without icons or payload data. Native skill-growth checks the notice after background review and reads the skill in the next task.
`timeline-events.ts` shows each name at its first change. Learning followed by an update reads as learning.
Up to three names of a single kind share one list. A longer or mixed list opens from its counts with all names on
left-aligned rows by kind. Read the turn again and check the box stays open (R-SKILL-43).

## Acceptance fixes

Conversation approval cards use the shared card width (at most 560 px), independently of the
composer and the thread. The selected matrix covers admin-approval,
admin-approval-batch, admin-approval-long, admin-delete-approval, admin-approved
and admin-denied, plus chat as the neighbouring ordinary composer consumer.
Run both themes at 1120,720,1920x1080. The shared content-width check rejects
stretched approval cards. Desktop overlay confirmation geometry is unchanged.

## Message expansion and reply envelopes

Messages of the owner, of a member and of a room share message-preview.ts and data-act=expand-message.
Owner text preserves numbered paragraphs and blank lines. Room toggles update the
existing button and message node so keyboard focus survives expansion and collapse.
Collapsed text shows at most eight lines with a two-line fade. One framed action
expands the complete body in place and collapses it again; no message has its own vertical
or horizontal scroll container (a wide table and long lines of code scroll sideways inside
the bubble). Page/thread scrolling remains.
The runner checks every main-entry scene for message-no-inner-scroll and
message-no-raw-envelope. Shared CLI parsing covers normal, quick, resumed, failed
continuation, room and background replies. Legacy stored envelopes are unwrapped
at rendering without rewriting historical data. Authored code remains plain content.

```powershell
npm run look -- long-owner long-owner-expanded long-member-reply long-room-messages reply-envelope --theme both --width 1120,720,1920x1080,1280x800
```

## Escape, scroller and stable-click matrix

```powershell
npm run look -- esc-main-armed esc-member-armed esc-room-armed conversation-chief-up conversation-chief-bottom conversation-member-up conversation-member-bottom conversation-room-up conversation-room-bottom reply-split-bubbles overlay-learned-pill stable-connections-switch stable-dictionary-controls stable-settings-controls --theme both --width 1120,720,1920x1080
```

## Native regression journey

```powershell
npm.cmd run native -- conversation-and-learned-pill voice-conversation locale-sweep delete-conversation
```

`conversation-and-learned-pill` uses the bundled debug shell, real Rust correction Tracker, core
acceptance and SQLite evidence. It checks owner expansion, conversation scrolling,
two Escape presses for a pending fake answer, that nothing is learned while `auto_learn` is off, a complete learned
batch once it is on, hover retention past the ten-second Undo window, exact batch/evidence Undo and expiry. Read-only Win32 inspection
checks the learned window's NOACTIVATE style, rounded click region, click-through
expiry, active-monitor placement and foreground continuity. The passive learned
window starts independently of the ordinary overlay, including native isolation.
`voice-conversation` additionally verifies one Escape cancels a new native recording.
Its speech path still requires installed local Qwen3 ASR and VAD; missing models
are BLOCKED. The pending-answer marker is inert outside isolated fake native runs.
No real provider, owner data, Gmail, Composio or OpenRouter is used.

The armed Escape hint replaces the ordinary hovered Stop tooltip. The main,
member and room Escape scenes hover Stop before arming; cancel-armed rejects
stacked tooltips. The native pending-answer journey checks the same rendered rule.

The floating latest action keeps its own surface and edge over message content,
unlike ordinary borderless icon actions (R-UI-50 exception to R-UI-16/18). Browser
checks require a round button or a counted pill of the same height in chief, member and room views.

Composer learning retains bounded consecutive input snapshots, replayed through the
same Rust Tracker as external editors. Two corrections separated by unchanged
words remain two terms in one batch; the final core acceptance stays authoritative.

## Mentions as chips, and the input method

An address in a typed message (`@Raphael`, a member, `@everyone`, a group in a private chat, a connected app) is drawn as a
chip: the mark where the @ is (the member's slime, the service's own logo, the team grid), then the name, in a quiet pill, apart
from the words. It is drawn in the composer's field and in the owner's sent bubble (private chat, pending and sent, and rooms).
The words stay the plain text `@Name` everywhere else: what the core receives, what is copied or quoted, the draft, voice input,
composer learning, the slash menu and the length limit all read the textarea's `value`. A chip is derived from the words by the
core's own rule (`members/rooms.py::_targets`: the whole name after an @ that no letter or digit precedes, the longest name at
each @, nothing inside code or a quotation), so a name that matches nothing, or a letter typed against a chip, is plain text
again. Backspace or Delete beside a chip removes it whole, an arrow key crosses it in one step, Shift takes it into the
selection whole, and a caret or selection edge dropped inside one goes to its nearer edge. While the words hold a chip the
textarea paints no text and an aria-hidden copy (`.cmp-mirror`, no click) is drawn over it; the caret, selection and input
method stay the textarea's own.

A chip's mark ends about 2 px before its name in the field and the sent bubble, however wide the font draws the @
(R-UI-57). `mention-chip-generic-sent` @-addresses an MCP server added by hand with no logo of its own: the scene measures
its generic app mark against the name in the field and the bubble.

The mention menu never takes the focus while an input method composes: it is drawn as the words are composed and takes the
focus once they are committed (`bindTeamMentions`). Taking it while composing would type an @ twice with a Chinese input method:
the composing `input` opens the menu, the menu takes the focus, the focus change ends the composition (events:
compositionstart, compositionupdate, input(composing), compositionend, blur, focus), and the commit that arrives next finds
nothing to replace and inserts its text again.

```powershell
npm run look -- mention-ime-open mention-ime-at mention-ime-filter mention-ime-compose mention-ime-commit mention-chip-composer mention-chip-sent mention-chip-generic-sent mention-chip-delete mention-chip-arrow mention-chip-room --theme both --width 1120,720,1920x1080
```

The `ime` step drives the browser's own input-method path (CDP `Input.imeSetComposition` and `Input.insertText`) with the
events a WebView2 input method sends, and `mention-ime-at` fails with `@@` if the menu takes the focus while composing. It cannot be a Windows input
method: the Bopomofo editor itself, its candidate window and TSF are not driven, so a real Zhuyin session stays a manual
check. The consumers of the shared composer are covered by `composer-learn`, `slash-commands`, `member-mentions-bots-apps`,
`mentions-bots-apps`, `room-mentions` and `chat`.

## Up and down arrows bring back what was typed

In a composer (a private chat's and a room's) the up arrow brings back what the owner typed, newest first, and the down arrow
walks forward and ends on the draft that was in the field before the first up arrow, so nothing typed is lost. The history
is what the core keeps (`agent.history.sent`: the typed turns, source `app`, repeats in a row once), scoped to where the
field is: a member's composer passes `member_id` and gets what was typed to that member across its conversations, so a
conversation just made still has the last thing typed to that member; a room's composer and its side thread pass
`room_id` and get the owner's messages in that room. It survives a restart. It is read when the first up arrow is pressed, never when a conversation opens, and it is
not a setting. The arrows are the field's own where they would move the caret (the up arrow acts only on the first line of
the words, the down arrow only on the last, and only while a walk is under way), they belong to a mention or slash menu that
is open, and they do nothing while an input method composes or with a modifier or a selection. A recalled line is edited and
sent as edited; the original stays in the history, and a line edited and walked past keeps its edit until the walk ends. A
write of the words by anything else (a send, another conversation, a dictation) ends the walk. A recalled address is a chip.
Unit tests: `composer-history.test.ts` (the walk, the draft, the guards), the core `agent.history.sent` tests in
`core/tests/agent/test_conversations.py` and `core/tests/members/test_rooms.py`.

```powershell
npm run look -- composer-history-recall composer-history-send composer-history-menu composer-history-room --theme both --width 1120,720,1920x1080
```

The fixture states the history (`typedHistory`) or derives it from its typed turns as the core does. These scenes do not prove
a restart or a real database; the core tests do.

## One recording row in every message box

Check the private, side, group and thread composers in both themes (R-UI-60, R-VC-05, R-VC-06). With a draft or work in progress the microphone stays beside Send or task Stop. Start recording.
The same microphone element becomes Send at the right edge. In toggle mode a neutral Stop keeps the dictated words at the
end of the editable draft. Hold by pointer or keyboard and release to send. Hold has no draft Stop.
Check the listening and recognition hints, existing text, the attachment button where offered, returning pills and
one Escape to discard dictation. Quiet input stays flat. Listen for a soft voice after a loud one and watch the
wave adapt. During recognition both controls are disabled and the wave fades into one low travelling swell.
With reduced motion, listening advances by whole columns and recognition shows still dots.

Follow `window_hotkey` and the requesting channel through `composer-voice.ts`. Check `composer-wave.ts` with the
level, spacing, smoothing, growth, fading, reduced motion, device resolution and hidden-window tests in
`chat-composer.test.ts`. Compare the same samples at 60 and 120 Hz and check that switching away stops drawing.
In `pages/agent-stop.test.ts` check the selected private conversation and the draft, files and quote through Send and Stop.
A group or thread sends once its files are ready, even after navigation. A page draft waits for Send (R-MP-06).
A side question uses `agent.history.side.ask`. A follow-up waits for the previous answer. Editing withdraws a pending send. Close during recognition and reopen before and after completion.
Only that side chat receives the draft. Check the main task Stop and prediction stay unchanged. Also run
`group-words.test.ts`, `group-chats.test.ts`, `member-voice-api.test.ts`, `pages/agent-written-words.test.ts` and `ui-rules.test.ts`.
See [Polish of Settings, Data and conversations](owner-polish.md) for the group recording comparison and shared conversation-find matrix.

```powershell
npm run look -- composer-voice-recording composer-voice-sent composer-voice-attachment-quick composer-voice-attachment-member composer-stop-voice composer-stop-voice-result composer-stop-pending composer-send-while-working composer-stop-armed-with-words esc-recording-cancel composer-learn chat --theme both --width 1120,720,1920x1080
```

`composer-send-while-working` sends three messages during running work and checks that the microphone stays beside Send or Stop, each message shows in order and nothing stops.

## The owner's bubble and link cards

The owner's bubble in a member's own conversation wears that member's colour (`owner-bubble.ts`, set in `drawFaces` so an avatar change follows at once); Raphael is the first blue slime and its conversation wears that blue like any member's (R-UI-81), and group chats stay neutral. A reply's links are chips in its words (the site's logo in a small tile, or a connected
app's, then its words; a bare address says its short form, an address of this machine says itself in full), with no row of
link cards under the reply, and the page's preview shows under the pointer (`link-previews.ts`). No page is read for a
link's words. Their words keep the reply's ink over a faint underline that grows full under the pointer (R-UI-82); the links in the owner's own bubble are plain words as
typed, underlined in the bubble's words colour (R-LINK-02).

Every bubble is slim and at most 560 px wide (`--pa-bw`, R-FORM-05):
8 px above and below, 14 px at the sides (`--pa-bpy`, `--pa-bpx` in `agent.css`), and corners of half a line plus
that padding (`--pa-br`), so a one-line message is a 38 px pill and a longer one keeps the same corners. The
owner's bubble, a member's reply in a conversation or a group and the conversation between members share it;
short windows set no padding of their own. A side thread loads rich content from its inner scroll area and holds the reply in view as its origin changes. Rooms and side threads join only where two bubbles meet. They check for intervening cards, diagrams, pictures, forms and files without drawing them. Bubbles in a row from one speaker stand 4 px apart and read as one group:
the two corners that face each other on that speaker's side are 6 px (`--pa-bj`), every other stays round, and the next
speaker begins 16 px below (`--pa-gap`). A reply's fill falls from `--reply-surface` to `--reply-foot` at its bottom edge,
which in both themes is nearer to the page (R-UI-186). A turn that failed before its member said a word draws no empty reply,
so the next turn begins 16 px below it like any other.

A quote (R-QUOTE-01) sits inside the sent bubble above its words, with a 2 px line, 10 px inset, at most three lines and an 8 px gap. Check both kinds of ink, thumbnails and room authors. Try files, a passage without a body, an edit, Find, copy, hover and reactions. In `message-quote.ts` the same composer row has the reply icon, one line in local quotation marks and a round remove control. Selecting a passage shows an opaque action bar (R-QUOTE-02). Tab through it and dismiss with Escape, a scroll or a lost selection. Only the main private conversation offers Ask in side chat. Open and reuse the panel with the passage and check the main draft stays put. Send words or a file, reopen the chat and follow the quote back. A press on a sent quote finds its source across cells, paragraphs and toggles in one bubble. Exact words win, then matching separators and spacing, then loose words with amounts intact (`quoteMatch`). A matching cell sequence stops paging. A weaker match allows one more page.

```powershell
npm run look -- owner-bubble-member owner-bubble-other-member owner-bubble-light-character owner-bubble-long owner-bubble-chief owner-bubble-room link-chips --theme both --width 1120,720,1920x1080
```

A dialog dims the window caption too and starts below it, and the window buttons still answer:

```powershell
npm run look -- dialog-caption-confirm --theme both --width 1120,720,1920x1080
```

`composer-voice-recording` checks the wave, draft Stop, right button placement, size, fill and Send label.
`composer-voice-sent` checks that pressing Send ends recording and the microphone returns beside task Stop after sending. `composer-voice-attachment-quick` and `composer-voice-attachment-member` paste a picture, type words, record and press the same button (R-UI-106): the words and the picture cross to the recording once (`agent_voice_composed`) before the key ends it, no typed message is sent and the composer is empty. The native side holds them for the question being recorded and sends them with the words said (`dictation.rs`), so the turn is one voice message with its files and quote; the fixture proves the page's half, the Rust tests the controller's. The unit tests are `agent-stop.test.ts` (the whole sequence in the real page),
`agent-members.test.ts` and `chat-composer.test.ts` (`bindComposerVoice`). The fixture cannot prove a microphone or the native key.

## Rich replies

Reply words, links and cells wrap long words only when necessary. Strict line breaks keep Chinese and
Japanese punctuation with the words it belongs to. A reply's paragraphs and list items fill each line, with no pretty wrapping. Inline
code moves as one unit when it fits on a fresh line and wraps when longer (R-UI-201, `ui-rules.test.ts`).
Words, lists, tables, code, checklists and toggles run on in one bubble with no frame of their own; a diagram, a picture still
to load and an answer form stand between bubbles and continue the count of a list. Inside a quote they stay quoted. Quotes and items hold reply blocks up to eight levels deep, with 10 px between ordinary blocks and 8 px between items. Copy keeps the levels and code loses only the item indent. A backslash before a line break stays out of the words (nested-message-blocks.test.ts). Drawing and placement share one form result per block (R-FORM-05). A diagram ends where
the widest bubble does. Code is a quiet well in the bubble: long lines fade at the right and scroll, and its Copy lies
over its corner, with no language named. No table takes a bubble past that edge: a bubble with a table is exactly that wide, and the table and
the words around it use its whole inner width. The words of a numbered and of a bulleted list begin
on one line, 20 px in, and a number stands clear of them. The parts of a reply stand 10 px apart (`--part-gap` in
`message-rich.css`), on a skill's page too, which draws its document with the same parts. Short labels keep their natural
width and longer columns have a 6em minimum (R-UI-167, `reply-measure` and `rich-table-example`). A file linked by its `file://` address shows the path it names, which
wraps in its cell, so the table fits its bubble (`rich-file-link-table`, the owner's disk-cleanup table, whose raw link would
push the last columns out of the bubble); a table still wider than its bubble keeps the app's own bar along its bottom,
always shown, to drag: the system's thin bar hides until the table is scrolled where the system draws overlay bars
(`rich-wide-table` reads its style: the headless browser draws no bar). Selected acceptance:

```powershell
npm run look -- rich-reply-html rich-chief rich-member rich-room rich-code rich-diagram rich-source rich-expand rich-image rich-image-loaded rich-table-example rich-table-short-columns rich-invalid rich-unclosed rich-sequence rich-line-breaks rich-class rich-state rich-er rich-architecture rich-wide-table rich-file-link-table reply-split-bubbles conversation-chief-up conversation-member-up conversation-room-up long-owner long-owner-expanded long-room-messages chat --theme both --width 1120,720,1920x1080
```

R-MSG-HTML-01 uses the same text blocks, link chips, tables, code, toggles and image card for supported HTML and
Markdown in replies. The `rich-reply-html` scene checks both syntaxes in the same reply, literal code, an escaped
unknown tag, a safe link and the image's consent state. Mail links use the same shell action as web links and
bypass web previews. Unit tests cover the scheme restrictions and the HTML image's load and lightbox actions.

R-UI-186 covers the neutral owner bubble and reply surface. `owner-bubble-room` measures each surface (a reply's
where its fill starts, `--reply-surface`) against the actual conversation background in CIE L* and checks its text
contrast. The five member-colour scenes retain the R-UI-81 checks. `rich-reply-html` measures reply leading, headings,
paragraph and list spacing, and table and code padding. Run these scenes together with `message-text-colour` and the
affected rich reply scenes at both themes and all three widths.

A diagram opens larger from its whole chart, not only the header's expand icon (R-UI-173): the drawn chart under the header is
one control (`role="button"`, `chat.diagramOpen` "Expand diagram", one Tab stop once drawn) that a press, Enter or Space opens; the header's copy,
source and expand keep their own actions, and a drag opens nothing. The diagram is unselectable and a press still opens it (message-rich.ts). Under the
pointer the chart shows the pointer and one grey step laid over it (a `::after` veil of `--text` at 5%, so the nodes keep
their contrast). The larger view (`showDiagram`, diagram-zoom.ts) is the shared dialog with `.diagram-dialog`: −, + and reset
are head icon buttons before the × (`tools` of `openDialog`), the stage's ground is the reply's surface the chart was
drawn on (`--diagram-ground`; the dialog's own panel sank the dark nodes), it fits the chart in its middle (air of 24 px, at most
twice its own size), the wheel or a pinch zooms about the pointer from 25% to 400% of the fit (always up to twice the chart's
own size), any mouse button drags it with no menu and keeps 48 px of it in view, a double press, reset or 0 fits it again,
and the arrows and + - work from the keyboard. The chart is redrawn at each size (its width and height), never scaled as a
picture. One line under the stage (`.diagram-hint`, `chat.diagramHint`) says how to use it in the window's language. Esc and ×
close it as before. `rich-diagram-hover` measures the pointer and the veil, `rich-diagram-press` and `rich-diagram-key` open
it by a press and by Enter and check the fit, the head's controls beside the × and the hint's one line, and
`rich-diagram-zoomed` zooms with the wheel, drags with the left and the right button and checks the zoom, the move and that no
menu opened. Unit tests: message-rich.test.ts (the press, the keys, a moved press) and diagram-zoom.test.ts (fit, limits,
wheel, pan, reset, the dialog's head and hint). The fixture cannot prove a real trackpad's pinch; it is unverified there.

```powershell
npm run look -- rich-diagram rich-expand rich-diagram-hover rich-diagram-press rich-diagram-key rich-diagram-zoomed rich-source rich-line-breaks rich-sequence rich-invalid rich-unclosed --theme both --width 1120,720,1920x1080
```

## Small core regressions

The mention menu, chips, mirror and room recipients accept both ASCII `@` and full-width
`＠` (U+FF20). Both sides retain the same whole-name, longest-match and quotation rules.
The original prefix and owner text stay unchanged, including in the mirror and when sent;
Backspace/Delete still remove a whole chip. Offline contracts are the shared case tables in
`core/tests/members/test_rooms.py` and `app/src/main/mention-text.test.ts`, plus
`mention-field.test.ts` and `team-mentions.test.ts`.

Direct search services share one provider queue across hubs, members and turns on the
core event loop. Starts are at least 1.1 seconds apart; HTTP 429 observes Retry-After
(seconds or HTTP date), with at most three attempts. Queueing, waits and requests share
a 12-second deadline and remain cancellable. `core/tests/services/test_web.py` and
`core/tests/agent/test_services_turns.py` cover mock transport and tool consumers.

An expired CLI owner confirmation declines only its call, using the existing localized
expired wording. The same CLI continues, its answer is saved, subsequent cards wait for
their own answers, and Stop still cancels it. The card lifetime and non-CLI expiry stay
unchanged. Offline contracts are `core/tests/agent/test_cli_confirmation.py` and the
fake-child expiry/Stop regressions in `core/tests/members/test_cli_brains.py`.

## Missing prerequisites

`failures.Missing` extends the existing diagnostics and connection-card flow with
resource, requirement, state and repair. `agent.steps.step_view` serves both
foreground and background history. Raw errors, credentials and service URLs are
never interpolated into the shared UI note. Known provider and service causes
survive persistence; an unknown cause never asks for a key or credits.
`main/missing.ts` renders the sentence and one existing-settings action, and the
real main entry delegates its navigation to the corresponding provider or service
form. Installation dependencies and file repair steps without an app setting have
no settings button. Local services remain in Settings > Raphael > Services.
A store card opens the Composio form; the native Google client needs an administrator.

npm run look -- missing-card missing-card-repair missing-search missing-search-repair missing-vision missing-model-list missing-provider missing-provider-repair missing-routines missing-pdf missing-media missing-expired missing-mail --theme both --width 1120,720,1920x1080

Run both themes at 1120,720,1920x1080. Also cover desktop-absent,
desktop-unavailable, desktop-install, model-choices-answer, plugins-store-key,
messaging, connections-empty and email-draft-edit as affected existing consumers.
Inspect all contact sheets and relevant full-size images. Offline tests cover
dictation prerequisite routing; Rust/native acceptance,
real microphone/audio, provider/login and judge are separate checks.

## Durable owner questions and background cards

The shared permission-card component renders ask_owner with at most four real
choice buttons, optional text, submit and cancel. Its settled state is persisted
on the same turn. The existing task summary reports the number waiting for the
owner. API turns and authenticated CLI MCP transfer their continuation to the
existing background worker; no model or worker slot is held during the wait.
Background and routine connect/key/mail/page cards use the existing services
and components, including in rooms. Page sends answer a waiting page before
starting any new message. Cancellation is a tool outcome, never an approval.
Room redraws keep the iframe connected while moving it into the new message, so
answering a page does not reload it or lose its state. Room draft revisions stay
inside their room and thread instead of sharing the null private-conversation key.
The card is the only place its question is said: the core still saves the question as the
turn's reply and text, and the conversation draws no bubble for a reply or turn text that
only repeats a card's question, waiting or answered, live or reopened from history.

Selected scenes: owner-question-asked, owner-question-answered,
owner-question-cancelled, owner-question-background, owner-question-text, owner-question-room;
Room consumers: owner-card-room-connect, owner-card-room-secret, owner-card-room-mail,
owner-card-room-page; representative consumers: local-permission-card, page-product,
chat-connect-gmail, chat-secret-masked, email-draft-edit, member-text, room-text.
Run both themes at 1120,720,1920x1080. Inspect every sheet and relevant full-size
card and compare its spacing and controls with the existing permission card.

```powershell
npm run look -- owner-question-order-asked owner-question-order-answered owner-question-asked owner-question-answered owner-question-cancelled owner-question-background owner-question-text owner-question-room owner-card-room-connect owner-card-room-secret owner-card-room-mail owner-card-room-page local-permission-card page-product chat-connect-gmail chat-secret-masked email-draft-edit member-text room-text --theme both --width 1120,720,1920x1080
```

Where a question card stands: while an `ask_owner` card waits in a private conversation it is the last thing in the thread (`standing-question.ts` `endThread`), under later turns and live lines and also when its turn is outside the loaded page, with the face under it only when no live line stands above; in a room it is the last part of its turn. Answered, cancelled or expired it is part of the conversation and stands among the replies (permission-card.ts `settledQuestions`, used by timeline.ts `turnMessagesHTML`), by the time it was asked when the turn's data carries one (`OwnerQuestion.created_at_ms`) and before the replies it led to when it does not: the core keeps `owner_questions.created_at_ms` but `agent/owner_questions.py` `view` does not send it yet. `owner-question-order-asked` and `owner-question-order-answered` hold the order against two replies and the computer's card.

Core contracts: core/tests/background/test_owner_cards.py and
core/tests/agent/test_owner_questions.py. The shell allowlist and its existing
allowlist test include owner_questions.answer. Who may answer a waiting question (the owner, or the member that handed its task over, through the team tool `answer_work`; permission cards the owner alone) is core/tests/background/test_question_answerers.py, core/tests/background/test_answer_work.py and core/tests/architecture/test_answer_boundaries.py (R-OWNER-01, R-STOP-04).

## The question card's shape

Raphael's flows use one form of choices for set-up and for everyday work
(R-CARD-02, R-CARD-08, R-CARD-12, R-CARD-13, R-CARD-14).

- Tool and storage: `ask_owner` also takes `subtitle`, options as a label or `{label, description}`, `multiple` and `skip`
  (`core/src/raphael_core/agent/owner_questions.py` `question_input`; the schema in `harness_tools.py`). The card is the existing
  `owner_questions.payload` (labels in `options`, `descriptions` beside them, `subtitle`, `multiple`, `skip`), so no migration. An answer is a string, a list
  of labels (a several-choice card) or `{skip: true}` (`owner_questions.answer` takes `skip: true`); the member reads `{"state":"answered","answer":[...]}`, a skip as
  an answer, words the owner typed in the conversation as the answer with a note that they came as a message, or a card closed by a
  message it cannot take as unanswered with the message's words (`model_result`). A card settled by a message (`result.by == "message"`)
  is not drawn (`ownerQuestionHTML` returns nothing), and the member's reply that repeated its question is a bubble again.
- Card (`permission-card.ts` `ownerQuestionHTML`, `owner-questions.ts`, `owner-question-sync.ts`, `card.css`): title and ×, an optional grey sub-line, a well of rows (letter badge,
  words, optional smaller grey line), a skip row lettered after the options, the own-answer row last (a textarea that grows to three lines, its pill hidden until something is typed),
  a several-choice card's checks and one submit. Answered, one row under the title, a letter badge (or a check) before its words; the typed words on one line with an ellipsis, a press shows them whole.
  Closed with the × is `ownerQuestion.cancelled` ("Cancelled"), closed by the owner writing something else is `ownerQuestion.left` ("Left unanswered"); neither has a row. What is typed or ticked on a waiting card is kept by the question in memory (`typed-answers.ts`) and put back on every new drawing of its card; a card that moves to another line takes everything typed into it along (`patchThread`'s `moved`, `typed-carry.ts`), R-WORDS-01.
- A question of several lines (R-CARD-25): its first line is the title, drawn with inline Markdown (`inlineMarkdownHTML`), and the
  rest is a `.message-text.question-text` block right under the head (`cardHTML`'s `lead`), drawn as a reply's Markdown is (lists,
  code, paragraphs) and scrolling inside itself past 40% of the window. The × stays in the head's top corner (`.owner-question > .card-head`
  aligns to the start). The core keeps the question's line breaks (`owner_questions.py` strips only its ends).
- A card waiting makes the composer of its conversation say `ownerQuestion.type` ("Type your answer, or talk about something else") (private `pages/agent.ts` `drawComposer`, rooms `group-chats.ts`), and an ordinary message closes it:
  `AgentService._close_waiting_question` for a typed or chat message, `rooms._send` for a room thread. In a Telegram, Slack or Discord chat the card is written as lettered lines
  (`messaging/words.py` `question_text`) and a reply naming the letters, the words (of several words too, R-CARD-26) or the skip word answers it (`answer_from_text`).
- Mock: `ownerQuestionShape` (`described`, `multiple`, `skip`) shapes the fixture card; `agent_ask_text` and `rooms.send` close a waiting card as the core does.

Selected scenes (the new states first): question-card-described, question-card-skipped, question-card-multiple-asked, question-card-multiple-chosen,
question-card-multiple-answered, question-card-long-typed, question-card-long-answered, question-card-long-open, question-card-composer-waiting,
question-card-composer-after, question-card-message-closes, question-card-room-asked, question-card-room-answered; the unchanged consumers owner-question-*,
card-question-*, routine-sentence-event. Both themes at 1120, 720 and 1920x1080; check the badge column, row heights, the check's alignment, the collapsed row and the
pill at the foot of a three-line field, and that nothing is clipped at 720.

```powershell
npm run look -- question-card-described question-card-skipped question-card-multiple-asked question-card-multiple-chosen question-card-multiple-answered question-card-long-typed question-card-long-answered question-card-long-open question-card-composer-waiting question-card-composer-after question-card-message-closes question-card-room-asked question-card-room-answered owner-question-asked owner-question-typed owner-question-answered owner-question-cancelled owner-question-room card-question-key --theme both --width 1120,720,1920x1080
```

Unverified by definition: a real model choosing the new fields, and a real Telegram chat answering a card.


## Owner input

```powershell
npm run look -- owner-sendnow-order owner-addition owner-addition-answered owner-addition-older-work exchange-mid-work exchange-mid-work-answered composer-queued composer-queued-sendnow composer-send-while-working --theme both --width 1120,720,1920x1080
```

An owner message in an active private conversation is an ordinary owner bubble and
enters the same loop as a user-role message at its next step, after the complete
tool batch, as Claude Code takes a message typed mid-turn. Until the model reads it (`agent_inbox.state = 'steering'`, the turn view's
`steering`), its bubble keeps `common.cancel` ("Cancel") and `chat.sendNow` ("Send now") like a queued one, whatever the brain. A Claude Code or Antigravity call the CLI
gave up on (`RaphaelMcp.abandoned`: the request closed or `notifications/cancelled`) carries no words. Stop cancels the work.
`chat.sendNow` ("Send now") lets a queued turn take over. The inbox seals
atomically at the final reply; a later message starts a new turn that reads that reply. A message
said while the turn is still starting (`AgentService._narrated` registers the loop before it runs,
`_take_queued`) is part of its first request. An API brain whose final reply came back with words
waiting shows that reply first (`NarratedLoop.answered`, the worker's `host.answered`) and goes on. A request that is made
again reads the waiting words first: the one with more room after a cut-off call, and an owner turn's next try after a
provider failure or a smaller output limit the provider names; a background task's next try sends the same request
(`background/run.py` `_chat`).
Codex takes the addition natively (turn/steer) once its turn has started (the driver's `turn` event;
words said before it wait in the loop); Claude Code reads it on its own input as a call to Raphael's tools ends,
and Antigravity with the result of its next call, or, when no call follows, in the next turn that resumes the
existing native session (see Durable owner inbox). Background tasks use the same
inbox inside the worker process, through internal task.steer admission; a typed message's
turn id goes with it as its ticket, and the message is settled when the task's model reads
it, or comes back as a turn of its own when the task stops running first (R-QUEUE-11).
Accepted owner-only history rows use owner_input and render no empty member reply.
Such a row stands where the work read it, inside the line of the work it joined (R-QUEUE-09,
conversation.ts threadItems): the work's line breaks at the row's `read_id` into stretches
(`TurnPart`), what the work said before it above and what it made or said after it,
the reply included, below; the turn's question opens its first stretch and only the last
holds its cards, work, slime and after-lines. Each stretch is a `.tn` with the turn's
`data-id`, the later ones with `data-after` naming the owner row and standing under it at
the turn's inner spacing, as a reply under its question. A row the running work has shown
nothing after yet (no reply or file; its steps alone do not count) stays
below the whole line, so the
owner's mid-work message (read by Claude Code at its next tool result) does not stand last, under
the reply that answered it. `owner-addition-answered` checks the finished order.
A message already read divides every earlier work of its conversation that has shown
something since (`joinedWork`), oldest first: usually the turn just before, but also older work
still under way, a background task, with other turns between. Each message and the stretches
after it stand in the message's stored arrival position, so what such work says later stands under the
message, below the turns between, never up in the work's first line (issue 231).
`owner-addition-older-work` checks that order.
What the member reads back in later turns keeps the same order: `AgentHistory` gives each turn the
messages that joined it (`Turn.additions`, from inbox rows settled `steered` into it, each with the number of
lines, stored progress included, the member had sent when it read the message. Its private notes stay out of `Turn.messages`) and leaves a joined message out as a turn of its own
(`Turn.joined`), so `turn_text` shows it after those lines and before the rest of the answer
(core/tests/agent/test_steering.py::test_a_steered_message_is_read_back_inside_the_turn_it_joined_before_its_answer,
`test_history_places_steered_words_after_what_the_member_said_before_reading_them`,
`test_history_places_steered_words_after_the_message_they_answered_and_leaves_thinking_out`).
A colleague's exchange that comes while the work goes on breaks its line the same way, in the same list of the work's
stretches (see Where an exchange stands in work that goes on, R-EXCHANGE-01).
R-MSG-ORDER-01 uses stored arrival ids for private and room bubbles, including late Telegram inputs
and room reports. The same order drives the transcript window, search and quote jumps. Loaded older
pages prepend history. Overlapping refreshes preserve the order of existing bubbles. An owner message
not read yet (`waitingTurn`: queued or steering) stays last, below the live line, by its place in the queue
(`queue_seq`). `AgentInbox.claim` and `settle_steer` store the next id of `agent_turn_sequence` in its payload as
`read_id`, the same counter replies and files take their `after_turn_id` from, so the bubble is fixed there and
what comes later stands below it; a requeued message loses it. A message sent with nothing ahead of it is drawn
as started at once (`startedTurns`), so it never shows as waiting for a moment.
`owner-sendnow-order` checks the place and the absence of a cancellation line or stopped styling.
`exchange-mid-work` and `exchange-mid-work-answered` exercise the live line and the stored output
that follows a newer arrival. Room replies take a publication position when they finish.
Room coverage uses `room-text`, `room-thread-open`, and `conversation-room-up`.
CLI handoffs preserve accepted input in their saved continuation.
Room messages use that inbox for a single active recipient in the same room and
thread. Several addressees, files or a sealed inbox start a new room turn without
cancelling running tools. Only rooms.stop cancels room work.

Tool receipts from attach_file are checked against AttachmentStore before publishing
media messages. Room cards share the same attachment renderer.

Telegram returns only attachments from the completed turn's stored tool receipts
to the paired chat. PNG/JPEG up to 10 MiB use sendPhoto; MP3/M4A use sendAudio;
other files use sendDocument, with a 50 MiB maximum. An oversized file names the
original Raphael conversation as the place to open it. Revocation is checked again
before delivery. A path of this PC supplied by a model is never uploaded; a link in the
words that names a file of the member's computer folders, a stored file or a page goes
as that file (R-MSG-LINK-03).

Offline contracts: core/tests/agent/test_steering.py,
core/tests/agent/test_cli_steering.py, core/tests/worker/test_owner_input.py,
core/tests/background/test_steering.py, core/tests/agent/test_background_unread_steering.py,
core/tests/messaging/test_outgoing_files.py,
core/tests/agent/test_scrub.py.
Selected real-entry scenes: owner-addition, owner-addition-answered, owner-addition-older-work and composer-send-while-working, both themes, 1120, 720 and 1920x1080.
Fake Telegram and fake CLI are not live or native acceptance.


## CLI recovery after recorded work

Conversation members and background tasks share CliLoop's bounded transient
recovery. A new request resumes the latest native session or starts with the
original task, owner additions, recorded tool results and uncertain native steps.
The model must check effects before repeating actions and use answered cards.
No harness-side tool replay or model/billing fallback is allowed. Every post-action
wait is progress; terminal text distinguishes completed/answered, failed and
unconfirmed steps and says the remaining work is incomplete. Exact arguments and
results are private model context, never public progress or final diagnostics.

Offline coverage: `core/tests/agent/test_cli_recovery.py` covers Codex/Claude,
missing/existing/nonpersistent sessions, transient errors/EOF, finite API waits,
provider cooldowns, permanent failures, Stop, owner steering and in-flight receipts.
`test_cli_brains.py::test_member_cli_recovers_after_an_answered_card_and_write`
uses a real fake CLI subprocess, a conversation card and one memory write.
`test_room_cli.py::test_background_cli_recovers_from_receipt_without_reopening_card`
uses a fake CLI subprocess, the background permission card and one plugin call.
Both prove the resumed prompt and final owner-visible result, with no API fallback.
Existing room cancellation and card-expiry tests remain affected consumers.

Core-only change: no new visual scene or frontend change. Run the selected core
agent/background/members/worker/integrations suites.

### Acting, stalls and failure kinds

R-CLI-08: a turn has acted when a call succeeded and was not a read (the plugin server's read hint, Raphael's tier T0;
`ask.made` in a conversation, `TaskRun.acted` in a task) or its CLI ran a command or file change of its own. Reads alone
leave a CLI turn or a task with a question's three waits; the conversation's API loop still counts any tool for its patient
mode (an open decision; `test_long_turn.py` pins it). R-CLI-09: a private CLI turn is stopped after 1,800 s of silence
(7,200 s with a call out, no clock while the owner's yes is awaited); it is asked again once if nothing outside was done and
no call was out, otherwise it ends naming the receipts. `Driver._read` gives up after 3 h. R-MODEL-03: a ChatGPT 503 is
`server`, a ChatGPT in-stream error is its code's kind (`server` when unnamed), an early clean end of stream is `network`,
and a 429 with a short stated wait is `rate_limit` on every route.

Offline coverage: `core/tests/agent/test_cli_stall.py` (watchdog, windows, owner wait, receipts), `test_cli_recovery.py`
(reads alone vs a write), `tests/background/test_run_retry.py`, `tests/members/test_cli_brains.py` (a real fake CLI that
goes silent after a write and after a read), `tests/brain/test_chatgpt.py` and `tests/agent/test_failure_kinds.py`.
Core-only change: no new visual scene or frontend change.

R-CLI-10: a fresh native session's first message (`agent/cli/context.py` `fresh_user`) follows the model's window, not a
fixed 16,000 characters. The request, file names, additions, note and records are never cut and overflow only when they
alone outgrow the window; the rest is filled with memory and team sections, the summary, the owner's own recent words and
then recent turns, newest first. Covered offline by `core/tests/agent/test_cli_context.py`.

R-CLI-13: a native CLI brain (Claude Code, Codex, Antigravity) of a member with a chosen project starts in it (Codex's thread is told
it, and Cursor and GitHub Copilot are told it in the `AGENTS.md` of their private workspace), keeping its private state in the member's private workspace. Core only (no screen changes): `core/tests/agent/test_cli_project_cwd.py`.

R-CLI-11: a subscription CLI waits for one call to our MCP tools as long as the loop gives a call in flight (2 hours:
Claude Code `MCP_TOOL_TIMEOUT`, Codex `tool_timeout_sec`), not the vendors' 60 s, and each MCP call is recorded under the
server's, endpoint's and request's ids so `/mcp` and `/computer` never overwrite each other's tool events. Covered offline
by `core/tests/agent/test_cli_brains.py` and `core/tests/agent/test_cli_mcp.py`. Core-only change: no visual scene.
## Background app discovery

Background API and CLI snapshots offer the same read-only find_app catalog contract
as conversation turns. Discovery opens no owner question and exposes no account
data. An app absent from the task snapshot can be found by exact catalog id, then
connect_app uses the existing card in the originating private chat or room. The
owner signs in on that card even in full-permission mode. The same task and turn
resume once with current tools; no extra RPC, table, page or toggle is added.
Offline evidence: core/tests/agent/test_owner_questions.py and
core/tests/background/test_owner_cards.py. Real catalog completeness, provider
consent and live model choice remain unverified; fixtures use fake transports.

Routine event lines distinguish once, weekdays, daily, weekly and every in zh-TW,
ja and en, including start_date, until and max_runs. Evidence:
core/tests/agent/test_event_receipts.py and core/tests/members/test_harness.py.

## Local paths in messages

Owner messages and member replies share Markdown file link rendering (R-UI-185). A plain `file://` link labeled with
the file's name shows that name, including a label in code marks. A distinct label stands beside the file's name, and
the full path is on hover. When the URL has a query or fragment, the path is displayed by file name. Line references such as `#L49`, `#L49-L70` and `#L49C3`
append `:49` or `:49-70`. The hover and opener use the decoded full path, including Windows drives and percent-encoded
spaces or characters, with the query and fragment stripped. Unreadable URLs and other hosts' URLs show their label alone.
`message-content.test.ts` checks both renderers and the checked-path press. A checked local path is inline code in the
conversation, with the same text, background and spacing as other code. Hover or keyboard focus adds a thin underline
and a pointer. Keyboard
focus also shows the shared focus ring. A path outside the member's workspace, the team files,
the member and team shared folders and the remembered projects stays plain code. The core resolves
links and parent components before deciding, and checks the current roots again on press.
A readable file opens in the shared file page or picture viewer. Other files and folders keep
the existing native open or reveal action. A missing file gives a quiet notice.

```powershell
npm run look -- reply-local-path reply-local-path-hover --theme both --width 1120,720,1920x1080
```

Compare each scene's checked path against the outside path in the same reply. The browser
fixture covers appearance, hover and the main-window check. The operating system's file
association and file manager selection require a native press.

## Existing composer and file consumers (feature-map sync)

A link in the composer is drawn in the link colour but stays words (R-UI-168): `composer-link-edit` pastes one, presses
Backspace at its end and again two letters in, and checks one letter went each time and it is still drawn as a link. An
address (@) and a skill (/) stay one unit (`mention-field.test.ts`).

The composer's line (R-UI-118): `composer-opened-calm` gives the composer its focus as opening a conversation does and
expects the quiet `--composer-edge`; `composer-engaged` presses into the empty composer and expects `--line-lit` (`data-engaged`,
set by `bindComposerRow` on a press or a key, cleared when the focus leaves).

```powershell
npm run look -- composer-opened-calm composer-engaged composer-long-link composer-long-link-sent composer-link-edit room-long-link room-composer-files room-composer-drop-sign room-draft-picture-opened room-files-sent --theme both --width 1120,720,1920x1080
npm run look -- empty-conversation-recording empty-conversation-hearing composer-voice-recording composer-voice-sent composer-stop-voice composer-stop-voice-result composer-stop-pending esc-recording-cancel composer-learn chat --theme both --width 1120,720,1920x1080
npm run look -- team-file-reply reply-local-links rich-chief rich-member rich-room rich-code rich-diagram rich-source rich-expand rich-image rich-image-loaded rich-table-example rich-table-short-columns rich-invalid rich-unclosed rich-sequence rich-line-breaks rich-class rich-state rich-er rich-architecture rich-wide-table reply-split-bubbles conversation-chief-up conversation-member-up conversation-room-up long-owner long-owner-expanded long-room-messages chat --theme both --width 1120,720,1920x1080
```

Links: a link in the composer shows its whole address in the link colour (`--link`, blue), never a shortened name; the field's words are the address itself, so copy, cut and send give the same text. In the sent message the address is the chip a reply draws, in the bubble's own words colour and always underlined, on a member's colour and on a neutral bubble alike (R-LINK-02, R-UI-81). `composer-url-chip` requires the whole address, the link colour, a matching field and copy and no sideways overflow; `composer-link-sent` requires the whole address to go out with the words after it, and `room-link-sent` also requires the group's sent message to link the whole address as that chip (the member conversation's mock does not echo the sent bubble; message-content.test.ts covers its HTML). The look driver's `clipboard-paste` does the browser's default insertion of pasted words when no page code took the paste.


## The composer writes Markdown, drawn as it will read (R-COMPOSER-RICH-01 to 05, 07 to 10)

Every composer (a member's conversation, a group, a side thread; `createChatComposer`, `composerHTML`) is a rich field, a
TipTap editor (ProseMirror underneath) mounted on `.cmp-input` (`composer-rich-field.ts`; the formats are
`composer-rich-extensions.ts`, the keys and the typing rules of the app's own blocks `composer-rich-behavior.ts`, the bar over a
selection `composer-rich-toolbar.ts`, Markdown `composer-rich-markdown.ts`, paste `composer-rich-paste.ts`, node views
`composer-rich-views.ts`, equations `math-html.ts`). It answers as the textarea it replaced (`value` is the Markdown, offsets are the Markdown's, `input` is said once
after the words changed), so drafts, history, dictation, the @ and / menus, the attachments and the send are unchanged. The owner's
bubble, in a conversation, a group and a side thread, shows what the field showed (`ownerMessageHTML`, R-COMPOSER-RICH-05): the
field's blocks and marks are drawn, and addresses, paths, HTML, entities, picture Markdown and diagram or chart code stay as typed; a reply
gains toggles and equations; the sidebar's draft line stays plain words (`plainWords`). Headings and bold words weigh 600
(`--weight-bold`) in the field and in every message, and nothing else in the app is heavier than 500 but a card's title and an approval's area (`ui-rules.test.ts`). A press on a button of the conversation may leave the focus on its scrolling area with the text cursor still in the box; Enter and Shift+Enter then act as in the box (`composer-rich-enter.ts`, R-COMPOSER-ENTER-01).

Switching slimes focuses the composer with a single caret at the end of the restored draft, including an empty draft.
If loading hides the composer, it takes focus when it returns unless the owner has moved focus elsewhere.
Sending, changing conversations, restoring a draft or recalling history starts a fresh editor state. Empty words give one
plain paragraph and clear the bar's active formats. A restored draft keeps the headings and marks in its Markdown. An
empty heading can still take typed words in the current message, and it adds no words to a saved draft. The field,
toolbar and paste unit tests cover resetting a formatted composer and continuing with plain typing or paste.

How to get to it: open a conversation and type `# `, `- `, `1. `, `[] `, `> `, `>> ` (a toggle), three backticks and a space, `$$ ` or
`---` at the start of a line; Shift+Enter in a numbered list starts the next number; paste a reply copied from the app, a web page,
Notion, Word or Google Docs. The look driver's `typing` step presses real keys (`{Shift+Enter}`, `{Tab}`, `{Backspace}`), since a
shortcut never fires on a value written into the field; `paste(selector, { html, text })` carries HTML beside the words.

- `composer-rich-example` / `composer-rich-example-room`: the owner's own example, a heading and five numbered items copied out of a
  reply, keeps its heading (larger, heavier), its numbers and its indent, and the Markdown is `# …`, `1. … 5. …`.
- `composer-rich-example-sent`: that paste is sent as Markdown and the owner's bubble draws the heading and the list.
- `composer-rich-list`, `composer-rich-list-leave`: Shift+Enter numbers on (1, 2, 3) and an empty item leaves the list.
- `composer-rich-lists`, `composer-rich-quote-toggle`, `composer-rich-toggle-closed`, `composer-rich-code-math`,
  `composer-rich-marks`: every block and mark once, typed with its shortcut; the toggle's arrow closes what is under it.
- `composer-rich-sent`: headings, a list, a quote, bold words and an equation go out as Markdown and every part is drawn in the bubble.
- `composer-rich-bubble-lists`, `composer-rich-bubble-blocks`: sent messages drawn again from their finished turns (short, wrapping and
  nested numbered lists, numbers past 9, tasks, a quote first, only code) stand on the bubble's own padding; every number has room,
  inner bullets are hollow and hug their item, and task boxes are the composer's in the bubble's colours (R-COMPOSER-RICH-06).
- `composer-rich-bubble-marks`: sent bold, italic, strike, code, an address, a table, an open toggle, a
  display equation and a divider, each in the bubble's words colour; the divider is never the browser's grey.
- `composer-rich-room`, `composer-rich-docs`: a group's composer takes the same shortcuts; a Google Docs copy keeps its nested list.

Consumers of the field, each checked again on the new field: the mention chips (`mention-chip-*`, `mention-ime-*`, real input-method
events), the history walk (`composer-history-*`), a link in the words (`composer-long-link`, `composer-link-edit`), the slash menu
(`slash-*`, `completion-*`), drafts (`sidebar-draft`, `daily-draft-*`, `message-edit-draft`), the queue and send (`composer-queued`,
`card-send-failed`), and the line and the controls under it (`composer-opened-calm`, `composer-engaged`, `composer-plus-menu`).

```powershell
npm run look -- composer-rich-example composer-rich-example-sent composer-rich-example-room composer-rich-list composer-rich-list-leave composer-rich-lists composer-rich-quote-toggle composer-rich-toggle-closed composer-rich-code-math composer-rich-marks composer-rich-sent composer-rich-bubble-lists composer-rich-bubble-blocks composer-rich-bubble-marks composer-rich-room composer-rich-docs composer-rich-keys composer-rich-bar composer-rich-bar-pressed composer-rich-bar-block composer-rich-bar-heading composer-rich-link-edit composer-rich-link-set composer-rich-bar-code composer-rich-bar-table composer-rich-bar-keyboard composer-rich-sent-marks --theme both --width 1120,720,1920x1080
npm run look -- mention-chip-composer mention-chip-sent mention-ime-compose mention-ime-commit composer-history-recall composer-long-link composer-link-edit composer-opened-calm composer-engaged chat --theme both --width 1120,720,1920x1080
```

Formats, shortcuts and the bar (R-COMPOSER-RICH-07 to 10): select words (`{Shift+Home}`) and the bar stands above them; Ctrl+B, I, U,
Shift+S, E and Shift+H are bold, italic, underline, strike, code and highlight (the look driver presses `{Control+b}`,
`{Control+Shift+s}`); Ctrl+K opens the link editor in the bar; Alt+F10 goes to the bar. Underline is `<u>` and highlight `==` in the
Markdown, and the reply renderer draws both.

- `composer-rich-keys`: every mark by its shortcut, the Markdown, each mark's drawing, and Ctrl+B left the sidebar as it was.
- `composer-rich-bar`, `composer-rich-bar-pressed`: the bar above the selection (never over it, whole on the screen, 26 px icon
  buttons with 16 px icons, named, the keys in the tooltip); a press formats and keeps the focus, the selection and the bar's place.
- `composer-rich-bar-block`, `composer-rich-bar-heading`: the block menu with its thirteen choices, headings, keys and the checked
  kind; Heading 2 turns the line into one and the bar names it.
- `composer-rich-link-edit`, `composer-rich-link-set`: Ctrl+K puts the link editor in the bar's place; an address and Enter make the
  words a link in the link colour.
- `composer-rich-bar-code`, `composer-rich-bar-table`: in code the language and marks off; in a table the table menu.
- `composer-rich-bar-keyboard`: Alt+F10 goes to the bar, the arrows move its one tab stop, the focus ring is drawn.
- `composer-rich-sent-marks`: underline, highlight, strike and code go out as Markdown and the bubble draws each in its own colours.

Why TipTap (the comparison, with the versions the npm registry gave): every format is needed, with an
open-source framework used systematically rather than hand-written.

| | TipTap 3.35 (MIT) | Milkdown 7.23 (MIT) | Lexical 0.53 (MIT) | hand-written ProseMirror (before) |
| --- | --- | --- | --- | --- |
| Engine | ProseMirror | ProseMirror and remark (Crepe, its UI kit, is 3.5 MB unpacked) | its own | ProseMirror |
| Formats | official extensions for every format here (bold, italic, underline, strike, code, highlight, link, headings, quotes, lists, code blocks, tables, history), each with its shortcut, typing rule and command | presets for GFM, math, history | nodes, plugins and Markdown transformers | bold, italic, strike, code, headings, lists, quotes, tables; no bold key, no underline, no highlight |
| Markdown in and out | its Markdown extension (marked): the framework's dialect, no map between a position and an offset of the text | remark's: the same gap | transformers: the same gap | the app's own codec, in the reply renderer's dialect, with an offset map |
| Offsets for the @ and / menus, drafts, dictation | not provided | not provided | not provided | the codec's map |
| Input method (Chinese, Japanese) | ProseMirror's, which the app already ships and tests | ProseMirror's | its own composition handling (a rewrite of every test of ours) | ProseMirror's |
| The page's textarea adapter and the owner's paste rules | kept: a ProseMirror view with ProseMirror plugins and props | kept, under its own context | rewritten | is them |

Facts from the npm registry and the packages' sources; Milkdown and Lexical were read about and not built here. TipTap's
shortcuts, rules and Markdown were read in its source (`@tiptap/core`, `extension-*` 3.35.0), built into this field and tested.

None of the three writes the Markdown the reply renderer reads with a map of offsets, so the app keeps its codec and its adapter
(a thin layer on top); TipTap is what the formats, their shortcuts, their typing rules, the commands the bar presses, the table
editing and the history come from, and ProseMirror's input-method handling is kept. Milkdown's strength (Markdown-first) is its
remark pipeline, which cannot hold the app's dialect (a blank line is a paragraph, an empty line is kept, `<details>`) and offsets
at once; Lexical would be a rewrite of the field, the codec, the adapter and every test of them. Where TipTap does not fit it is
left out and the reason is in the code: its bubble menu (a flag that a press sets and only a blur clears, and no way to stay open
under a menu: its positioning engine, Floating UI, is used directly), its task list and details (separate nodes where Markdown has
one list and one `<details>`), its mathematics (an atom edited in a prompt: here the LaTeX is the text and is drawn under it), its
Markdown extension (no offsets), its link autolink and paste (they would rewrite an address the owner typed as words), its ordered
list's and code block's own paste handlers. Bundle: `vite build`, the main chunk is
3,069.28 kB (1,239.50 kB gzip), of which 249.8 kB, 80.6 kB gzip is the editor framework (@tiptap/core, tables, lists, Floating UI); the catalogues' 29 words in fifteen languages weigh 18.5 kB, 5.6 kB gzip, in the i18n chunk. The largest parts are @tiptap/core (300 kB of source), prosemirror-tables (90 kB) and linkifyjs (64 kB, TipTap's link extension carries it for an autolink this field turns off): a mark of its own for the link would save the last.

Not covered by the browser fixture: a real operating-system paste from Word or Notion (the HTML shapes are fixtures, in
`composer-rich-paste.test.ts`), and macOS and Linux webviews' input methods.

## Answer forms

For stock, finance, scores, shopping, places, travel and events, pressing a row, a button
or an action link leaves its text unselected. Headings, totals, sources and other plain
text outside the controls stay selectable. All seventeen data, shopping and travel scenes
check the reply width and how words break with `reply-measure`. Their photos use the
available width and rows scroll inside the card when they need more space.

Offers (R-FORM-15, R-FORM-18, R-FORM-19, R-FORM-22) use the existing cards. Find store pages by web search and read up to twelve seen URLs with `read_offers`. Compare prices, stock, store names, photos, item links and read time across stores. For a shopping list check a size before the price and a sentence after it. Include a list page, zero prices, unknown currency, sign-in, refusal and a blocked redirect. Check a requested
site is tried first and unreadable sites are disclosed. For prices behind a login, the person signs in alone and the member can use `show_items` with the facts it saw. See `core/tests/services/test_offers.py`.
Read an HTTPS page with a query that declares the same host and path over HTTP or without a scheme. Check one request and the original secure destination. Reject other hosts and insecure list entries.
Check `search_flights` on Kiwi.com across the date line. Both routes share one fare and one quote.
Check `search_hotels` on trivago by place and by name. Compare nightly and total price, seller and original score.
Use `show_trip` for other sites and check the seller for each item on a mixed card. Verify Choose on a single private result. Choosing sends a quote and never pays. Check room routing, a typed yes and a refusal with a changed query.
Flight and hotel cache hits after Allow once ask again. Store pages use the page reader's ordinary permissions.

Shopping and places (R-FORM-15, R-FORM-16, R-FORM-17) use the shared reply frame,
point-to-quote and source menu in private and group conversations. A member finds `show_items`
and supplies a kind, items, optional title and source. It formats the facts from a search,
a store or a map without a lookup, payment or booking. The three closed fences use the same
24,000-character budget. The app and core turn them into words for captions and external messages.
The store, website, tracking and directions pills use the shared link opener. Check the Call
pill with a configured phone handler on a test machine, without placing a call.

Also check a normal reply with two linked items and one price, then four with a range and a price per set.
While the list is open it stays a list. At its end the products card takes its place (R-FORM-07).
Keep the lead-in in place. Copy the list, search a name and read it aloud. Check the fixed photo space
with web reading on and off. The list uses `links.preview` as it nears the view. The built-in `web_read`
extracts product fields from the HTML it already has. Check the first search reminder and the
`find_tools` examples against every form in `test_every_answer_form_has_a_route_from_the_shared_offer`.

In a private conversation tab to Choose on a comparison, including related products and places.
Send while work runs, with a draft in the composer. The item and URL go into a quote and only the
fixed choice goes into the message. A second press during the send does nothing. Check that a sold-out
item, a single offer, a shipment and a room have no button. Check blocked sending with a closed composer.

- `form-products` shows four bags in a scrolling row, a deal and a sold-out item.
  `form-products-wide` shows one with a whole photo on the left, independent size and colour
  choices, a description and two related rows. `form-products-compare` has three and a verdict.
- `form-shipment` shows a parcel in transit, the expected date, photos and tracking.
  Copy beside the order number leaves the message menu's copy action unchanged.
- `form-places` shows one place with its rating source, hours, distance and links.
  `form-places-row` shows four with open, closed and next opening states. Supply a pin
  for a place from a separate map. A map in the same reply supplies its own numbers
  for unique matches, in either order. An unmatched place in that list has no number.
  Home and work do not count.

Check these six scenes in both themes at 1120, 720 and 1920x1080 alongside `form-map`.
Their HTTPS image addresses resolve to the scene's own SVG fixtures. A failed image
keeps its space. Only the item rows scroll sideways. Inspect the rating, price and
button wrapping at the narrow width, and the two independent Show all buttons.

Travel and event cards (R-FORM-18 through R-FORM-21) use the same reply and quote paths in private conversations and the same drawing in rooms. A member finds `show_trip` with `find_tools`, passes the results it found and copies the returned card unchanged. It accepts 1–24 items, optional title and source, ISO dates, times with offsets unless the flight gives its duration in minutes, numeric amounts with a currency and scores with a scale. A card never buys, pays or reserves. Follow a web link in the browser or tap the rental desk's number to open the phone handler through the same checked link path as a place's Call pill.

- `form-flights` shows both legs and opens baggage, ticket rules and fees above the first fare. Each leg reveals results past eight separately.
- `form-hotels` advances a wide gallery to the second picture. Two or three stays compare rates and totals side by side. Four or more scroll within the reply.
- `form-cars` shows two pickup desks, hours and payment terms. Four or more rentals scroll sideways, with a button for results past four.
- `form-events` reveals more than eight screenings for one day. Other dates keep their own limits. Times use the venue's local date.

Check Choose and the row quote on each travel kind, including an item without a link.
A sold-out hotel keeps its row without the button. A choice never reserves or pays (R-FORM-18).
The fixture serves the card pictures locally. Check lazy loading, no referrer, the fixed placeholder on failure and the external phone handler separately on a test build.

```powershell
npm run look -- form-flights form-hotels form-cars form-events --theme both --width 1120,720,1920x1080
```

Closed forecast, board and chart fences carry strict JSON. The shared rich reply
path draws them for Raphael, members and rooms as cards of the one shared kind that
conversation cards use (R-FORM-05): in a message a hairline edge, 24 px corners, 16 px of padding, a raised surface and
a soft shadow (outside a message a 1 px edge and 16 px corners); a head row with the form's own name (the forecast's place,
a chart's or a map's title) at the start and its controls at the end; rows parted by hairlines; no
copy button, since the message menu's `chat.copy` over a form copies its source. The widest bubble
and each card share the right edge defined by R-FORM-05. Copy and
Read aloud stay beside the words. A bubble with a table, in sight or as its chart, is exactly that wide and never wider;
a table that still cannot fit scrolls inside it. The hours fill one scrollable strip and the daily range stretches between
low and high. A table's icons (its chart switch and Copy) take no row: they lie over its top right corner under the
pointer or with the keyboard. While the chart shows, and always on a touch screen, they stand in a row above it, at its end. The
chart takes the width of a reply even when its table is narrow. The checklist keeps its width when the table changes views.
`reply-measure` checks every visible reply card within one pixel of its local bubble limit, and a
bubble with a table at that limit in a private conversation. Compare the long text above the forecast in `form-member`,
`form-forecast-full`, `form-room` and `form-side-thread`. In a room, compare a text-only reply with the
cards above it. The room's other actions follow Copy and Read aloud beside the bubble in a wide window; with the side
thread open, in a main area of 819 px or less and under a message with a card they sit below it, leaving
Copy and Read aloud next to the words.
The side thread uses the column after its face.
`form-hotels-row` shows four stays with local scrolling. `form-code-diagram` compares code and a diagram
with a table in one reply.
A card stands 12 px from the words around it, on one surface with them, and the words before and
after it are bubbles of their own (R-UI-186, R-FORM-05). A reply that starts with a card keeps its
menu and any retry below it, with Copy and Read aloud beside each bubble. Where a message has no menu (a room, its side thread), a right click over a
form, or Shift+F10 on a focused part of it, opens a menu of that `chat.copy` alone
(`mountRichContent`). Two or more standalone `- [ ]` items at the same indent form a checklist when each is a single paragraph. Start a task with a quote or a heading and check the block inside the item. Nested tasks use ordinary list boxes and keep their levels in both copies (R-FORM-07).
Invalid, oversized and provisional blocks retain escaped code. Schemas and readable
conversion live in shared/answer-forms.ts; SVG/theme rendering in main/message-forms.ts.
Forecast: place, units, 1-7 days (day/condition/high/low). Board: 1-5 columns
(title/cards), 0-20 cards each (title, optional line/owner). Chart: type bar/line,
title/units, 1-24 labels, 1-2 series (name/values with matching lengths).
Strings are 1-160 characters, JSON at most 24000 characters; finite numbers at
most 1e12 absolute, temperatures -1000..1000 and low <= high. Unknown keys fail.
Boards wrap, never drag; forecast wraps at narrow widths; charts use token-derived
monochrome SVG, distinguish series by dashes and expose each value in hover titles.
No clock, permission, setting, RPC, migration or chart dependency is added.

The one DOCTRINE reaches API, CLI and worker prompts. Weather descriptions nudge
towards forecast; no absent weather facts are invented. The weather tool's result carries
`card`, the whole closed forecast fence of what it read (now, twelve hours, seven days,
source, time), with `card_use` asking for it as it is (R-FORM-03): a member that wrote the
form itself kept two days and no hours. A unit written as a letter is `°C` at the foot. Telegram conversation and
background reports, spoken text and dictated captions get readable values; history
keeps the original fences. Existing tables retain their conversion behavior.

A map fence (R-FORM-04) carries a title, 1-12 points (label, kind `home`, `work` or `pin`,
lat -90..90, lng -180..180, optional line, https url and up to four distances in km) and an
optional source. The map tool hands it the way the weather hands a forecast: it looks each
place up by name, measures every pin from the home and the work point, and returns `card`
with `card_use`; a member never writes coordinates. The tool is unlisted (found through
find_tools), so the DOCTRINE and every turn's tool list stay as they were. The card is one
768 by 384 view at the largest zoom (16 at most) that holds every point 56 px inside its
edges. SVG marks and the rows naming each place work offline. On mount the card requests only
its view's tiles (four by three at most) with just the app's origin as the referrer and displays
the credit. Each card loads once. A redraw skips any tile the server refused.
`mapFrame` and `mapTiles` are pure and tested without a webview. `form-map` checks the marks,
rows, tiles and credit without a button. `form-map-loaded` checks that twelve square tiles
cover the view and use the origin referrer policy. A synthetic tile is served for each
address (`fixture.json.imageResponses`), so the scene reaches no map server. As words a
map is its title, the fixed places, the numbered pins with their distances and addresses,
then the source.

Stock quotes and finances (R-FORM-09 to R-FORM-13) and game scores (R-FORM-14) use the same
frame, row quotes and readable captions in private conversations and rooms. Find `stock_quote`,
`finance_card` and `sports_scores` through `find_tools`. Each hands back a checked fence and
`card_use`. No default prompt or listed tool changes. The network tools have a shared deadline
per call. Finance takes up to 100 supplied rows, with an optional period and currency, and has
no bank connection or payment action.

In `form-stock` the first quote opens above the next symbol. Switch among 1D, 5D, 1M, 6M and
1Y without a request. Check the daily change, the source and time, and the compact sparklines.
Open a position in `form-holdings` and use its separate quote control. In `form-spending`, pick
up to five categories in the scrolling head and clear them to see every row. Check the negative
balance in `form-balances` and reveal the last transaction in `form-transactions`. In `form-scores`
check a finished game, a live clock and a local start. The fixture serves the team logo requests
locally. Check the card widths, hairlines and keyboard focus beside `form-map` and `form-chart-line`.
All six scenes check that rows and controls can be pressed without selecting their text, while
headings and plain values stay selectable. Hover fills leave at least 6 px around the words
(R-UI-53). In Traditional Chinese, the spending filters include 房租 and 其他, account kinds and
Show more follow the window language, and team names stay as the league supplies them (R-UI-14).

```powershell
npm run look -- form-stock form-holdings form-spending form-balances form-transactions form-scores --theme both --width 1120,720,1920x1080
```

Pointing at a part of a block (R-FORM-06): a map row or mark, a chart's bar or point and a
board card carry `data-point` (the label, at most 60 characters) and `data-point-text` (the
item's line as the reply reads in words; a table chart's bar, its row's cells). A click, or
Enter or Space on the focused part, sends `rich-point`; the private conversation puts it above
the input as a quote with `chat.aboutPoint` as its accessible name and its
text that line, which the sent quote's jump finds in the reply. Nothing is sent, the words typed
stay, the quote's × removes it, and Enter sends both, the quote reaching the model as the
passage the owner asks about. A link in a row still opens its page. `form-map-point` types
words, points at 健身房 B and reads the tag, the kept words and that no ask was made.

Text selection in cards (R-FORM-06, R-UI-195). In `form-map`, press, double-press and drag
from a map row. Its label stays unselected. In `form-table`, drag across a column name and a cell to
select and copy them. Drag from the words beside an enabled checkbox to select them. Check the same distinction on a chart point, a board card
and the controls of a conversation card. Plain descriptions and read-only labels stay selectable. Tab
to the controls to check their focus rings. The selection test in `ui-rules.test.ts` reads the CSS.

Markdown tables and checklists (R-FORM-07), read by structure only: a table keeps the order it
was written in, and nothing in it sorts. Its column names are in the words' ink over cells in the
secondary colour, with a hairline between rows and no column lines. A number is digits with one
sign, grouped thousands, a decimal point or a percent; anything with a unit is words. A table of
2-24 rows with a whole column of numbers has a `chat.tableChart` switch among its icons that shows
the first such column as a bar chart (two columns of different units would hide the smaller),
labelled by the first column of words, in the table's order, and back; each table keeps its own
chart by version, segment, message and table position. Repeated searches reuse the displayed words of loaded turns until an edit, language, name or content change. Find reveals the matching cell and folded row, leaving the chart unmarked. Clearing or closing Find restores the chart, rows, disclosures, work and whole words at the current reading position. `chat.copyTable`
copies rows in order. Both formats keep separate tables and each task's live tick in disclosures, quotes and table cells, including a drag from the first label. A `- [ ]` item in a reply or in a room's side thread
can be ticked; the tick is kept in `localStorage` (`raphael.tasks`, the newest 500, keyed by turn,
message part and item) and put back when the reply is drawn again; the owner's own lists stay
read-only. `form-table` reads the rows in the written order and that no column name can be pressed;
`form-table-chart` and `form-tasks` press the switch and a task in the same reply. Task words stay selectable and only the checkbox toggles.

The DOCTRINE asks for sentences, with a table only for figures to compare or on request, a page for long
material or something to operate and a block for a forecast, tasks or numbers over time (R-FORM-08).

```powershell
npm run look -- form-products form-products-wide form-products-compare form-shipment form-places form-places-row --theme both --width 1120,720,1920x1080
npm run look -- form-member form-side-thread form-hotels-row form-code-diagram form-forecast form-forecast-full form-board form-chart-bar form-chart-line form-map form-map-loaded form-map-point form-table form-table-chart form-tasks form-invalid form-truncated form-room rich-chief rich-member rich-room rich-code rich-diagram rich-source rich-expand rich-image rich-image-loaded rich-table-example rich-table-short-columns rich-invalid rich-unclosed rich-sequence rich-line-breaks rich-class rich-state rich-er rich-architecture rich-wide-table long-owner long-owner-expanded long-member-reply long-room-messages reply-split-bubbles bot-message-from-centred overlay-long-answer --theme both --width 1120,720,1920x1080
```

There are no message-* scenes in this branch: message-content/message-rich tests,
reply-split-bubbles and bot-message-from-centred cover those existing consumers.
Inspect every contact sheet and relevant full-size form in both themes, compare
a table's icons with rich-code's, which lie over the corner the same way.
Offline evidence never establishes judge, native, cargo, network or real-provider
acceptance.
## Still conversations during team work

R-UI-71: unchanged refreshes retain DOM identity and scroll position. Private threads and rooms share the keyed line diff; private carry hooks retain typed, mail and page card state. Live labels paint synchronously through updateLiveTimes and tick independently of HTML identity. Cached previews paint before a frame. Member rows, heading faces and details patch or skip unchanged data. Loaded tasks and handoffs refresh promptly; unrelated workers poll at most once per second. Slow private reads coalesce without starving their result. MemberActivity and AgentTurn retain roster state and unread updates.

Pressure scenes: busy-team-thread (quiet control reaches the bottom), busy-team-up, busy-team-steps (one changed turn and ready cached cards), busy-team-typing (real input and caret intact; nearest-rank key-to-frame P90 at most 100 ms, long tasks at most 50 ms; all samples and the slowest key remain in the report), busy-team-follow, busy-team-anchor, busy-team-hover and busy-team-room. Unchanged thread/room limits: lines/cards/faces 0, all reads 24, member reads 6, long tasks 600 ms, bottom distance 80 px; scrolling-up writes 0. Room messages currently render plain links, so room card identity is vacuous; private scenes exercise actual preview cards.

Regression consumers: composer-stop-background, composer-stop-navigation, composer-task-stop, polish-scroll, polish-search-chief, polish-search-room, polish-room-recording, generated-video-running and search. Run these and the pressure scenes with both themes at 1120, 720 and 1920x1080. Inspect contact sheets and relevant full-size images. Browser fixture evidence does not establish judge, native, live-provider or network acceptance.

Unit evidence: app/scripts/look/event-storm.test.mjs (nearest-rank P90, retained slowest frame and exact threshold), ui-patch.test.ts (identity, focus, listener and keyed reorder), pages/agent-stop.test.ts (same-page skip, task scope, slow reads), timeline.test.ts (clock-independent HTML), chat-work.test.ts (visible ticking labels and queued fallback), group-chats.test.ts (room identity and event scope), link-previews.test.ts (synchronous cache paint).

```powershell
npm run look -- busy-team-thread busy-team-up busy-team-steps busy-team-typing busy-team-follow busy-team-anchor busy-team-hover busy-team-room --theme both --width 1120,720,1920x1080
```

Activity listener audit also covers Settings usage: unchanged allowances retain their nodes; changed values use the shared DOM patch. Evidence: usage-analytics.test.ts. Representative additional consumers:
```powershell
npm run look -- slime-states sidebar-unread usage usage-allowances-chatgpt --theme both --width 1120,720,1920x1080
```

Animation clocks are not content identity: retained slimes keep their phase and handover transition; new room messages retain older slime lines. ui-patch.test.ts::a changed row preserves its slime clock and active transition and group-chats.test.ts::a new room message retains older slime lines across animation clocks pin this. slime-states now updates a row preview during WorkerChanged traffic and asserts the actual CSS animation objects, start times and delays remain unchanged before checking the real member states.

The prompt also patches its unchanged face during roster updates. Evidence: pages/agent-members.test.ts::a changed roster preview retains the prompt face. Voice consumers:
```powershell
npm run look -- composer-voice-recording empty-conversation-recording --theme both --width 1120,720,1920x1080
```


Unchanged roster loads still restore viewing and read the visible unread thread; CoreReady invalidates both roster and viewing memory. Returning from a room to the same member refreshes retained turns. The page snapshot includes the local date. Evidence: pages/agent-members.test.ts (returning, unread on show, core restart, zero storm viewing and room return) and pages/agent-stop.test.ts (local midnight).

```powershell
npm run look -- busy-team-thread busy-team-up busy-team-steps busy-team-typing busy-team-follow busy-team-anchor busy-team-hover busy-team-room sidebar-unread conversation-midnight --theme both --width 1120,720,1920x1080
```

## Folded colleague exchanges

R-UI-72 uses handoff-line.ts and event-line.ts for private turn groups and consecutive room receipts. A message or blocked-intent entry separates room groups, and so does a different pair of members (below). Shared thread-diff.ts keeps every handoff line node, and the open state of received-message lines. What was said opens in the conversation between members (see below).

Selected matrix: handoff-group, handoff-group-done, handoff-group-many, handoff-group-open, handoff-group-room, centred-system-events, handoff-centred-line, room-handoff-queued, room-handoff-running, room-handoff-result, room-handoff-failed, room-workflow-blocked, room-workflow-childwork-open, room-workflow-file-unreadable, room-immediate-work, room-mention-after-hop-limit, busy-team-thread, busy-team-room. Both themes at 1120,720,1920x1080. The centred-system-events assertion retains the two original handoff receipt labels; the meeting is in reply detail.
Additional R-UI-72 coverage: handoff-group-long checks long and unbroken names at all three sizes. Arriving receipts update only the event subtree; the owner question, answer and intervening room message retain their DOM nodes.


```powershell
npm run look -- handoff-group handoff-group-done handoff-group-many handoff-group-long handoff-group-open handoff-group-room --theme both --width 1120,720,1920x1080
```

## Conversation between members

The line `handoff.group` ("N messages with X") is words with no disclosure under it, and only its count `handoff.count` ("N messages") is a button (a press beside it opens nothing): N counts each request and each answer. The count's own words (`handoff.count`) sit in each language's sentence (`handoff.group`, `handoff.between`). peer-chat.ts opens the conversation in place over the member's header, thread and composer (`.mb-chat > .peer-chat`): the pill 「A ⇄ B」, the exchanges between the same members at the same time in the loaded thread (or room) oldest first (one begun more than 30 minutes after the last one moved is another conversation with its own line, `PEER_SESSION_GAP_MS`), each with its speaker's 24 px face at the lower left, level with the last line, and the coloured name above the bubble (owner-bubble.ts `nameAccent`), day dividers, an unfinished answer as its state and reason (the reason has a line of its own for a file that is missing, there but unreadable or changed, no verified action, an incomplete final answer, work it handed on still open, and a stop; `peer-chat.test.ts` keeps each in every language), and `peer.close` ("Close chat"), a 36 px pill, where the composer was. Scrolled up, the way to the newest message is the conversation's own round button, centred 6 px above that pill. Esc and leaving the conversation close it; an arriving answer redraws it. Its tables, code, diagrams and pictures are drawn as the thread draws them, with the same actions (the view mounts `mountRichContent`; copy from a card is in `peer-chat.test.ts`). The scenes peer-chat (two days with one member, a third member's exchange excluded) and peer-chat-close drive it; handoff-group-open keeps it open through arriving receipts; bot-ask-centred, handoff-centred-line and room-workflow-blocked read the request, result, files and reason inside it.

For member-to-member exchanges, `receivedLineHTML` appears in the respondent's own thread for its received ask or consult handoff. Its completed exchange is part of that member's later conversation context, scoped to that member and conversation; the asker retains the colleague's answer in its source turn context. `bot-message-from-centred` exercises the ask_member/consult receipt in the respondent's thread.

### Where an exchange stands in work that goes on

R-EXCHANGE-NOTE-01 uses the R-EXCHANGE-01 line for status and thanks. Open it to see the sender's note alone. The colleague reads it privately on the next turn. The sender is first in the heading on either side.

A colleague's exchange that comes while the respondent works stands at its own moment inside that work (R-EXCHANGE-01,
conversation.ts `joinedWork` and `threadItems`), with the same stretches (`TurnPart`) an owner message that joined the work
has (see Owner input): the work's line breaks at the exchange's time, what it said before stays above the exchange line,
and the stretch after it (`data-after` naming the exchange: later replies and files, its live line while it runs, its cards,
its work and its answer) comes below, so the live line is the thread's last. The work it joins is the newest of the member's
own work before it (never an exchange or an owner_input row) that is still at work (running, at a card, a task under way or
waiting) or has shown something since the exchange came: still-running work takes it before saying anything more, since
nothing waits on the work reading it; work over before it came takes nothing. Exchanges with the
same colleague in a row are still one line while the stretch of work between them shows nothing (no reply, file, event line
or settled question; for the work's first stretch also no question, brief, hand-off or card): the quiet stretch goes on
under the one line instead. Group rooms draw their own messages (room-thread.ts, group-chats.ts) and are not affected.
`exchange-mid-work` checks the running order (the work's start, the exchange line, then one live line under it) and
`exchange-mid-work-answered` the finished one (the answer under the exchange line, nothing said after it left above).

```powershell
npm run look -- exchange-mid-work exchange-mid-work-answered bot-message-from-centred bot-exchange-count owner-addition-answered owner-addition-older-work --theme both --width 1120,720,1920x1080
```

```powershell
npm run look -- peer-chat peer-chat-close handoff-group handoff-group-open handoff-group-room centred-system-events bot-ask-centred handoff-centred-line room-workflow-blocked room-workflow-childwork-open room-workflow-file-unreadable room-handoff-result --theme both --width 1120,720,1920x1080
```

### Identifiers keep their underscores (R-MSG-WORD-01)

An underscore touching a letter, digit or CJK character is part of the word, so `connections_list` or `COMPOSIO_SEARCH_TOOLS` in a
reply or in a message handed between members keeps every underscore and nothing turns italic (`inline` in `message-content.ts`);
`_word_` at a word boundary and `**bold**` still draw. `message-identifiers` shows the
owner's bubble and a member's reply with such names, `message-identifiers-peer` the hand-off conversation; both check that no word
is italic and that the names read as written. `rich-chief`, `rich-member`, `rich-room` and `peer-chat` show that the rest of the Markdown is unchanged.

```powershell
npm run look -- message-identifiers message-identifiers-peer peer-chat rich-chief rich-member rich-room --theme both --width 1120,720,1920x1080
```

### Who each message speaks to

The view between two members must not greet the owner by name (「{name}，…」): what one member says to the other mentions the owner only in the
third person, and what the owner reads stays in the worker's own conversation:

- The worker speaks to the owner in its own conversation and ends its final reply with a `<handback>` block written to the
  member who asked (for its own work, to the place the work came from). background/handback.py takes the block out of
  everything the owner reads, a block spread over two messages and a stray tag included, and keeps it on
  `worker_tasks.handback` (migration 75). The view's answer, the asker's side, a room's report line and a parent task read
  only that; a report without the block falls back to its first sentence without a greeting to the owner.
- The brief tells a peer hand-off which colleague sent it and to name the owner in the third person; work a member handed
  itself (`own_work` in `handoff_views`) is told it is no colleague's request.
- A group chat takes nobody's side: its line names both members, `handoff.between` ("N messages between A and B"), and only the same pair in a
  row folds into one line (handoff-line.ts `handoffRun`, `roomHandoffHTML`).
- Own work is never a conversation between members: in a group chat it is a line of its own, `handoff.ownWork` ("X's private work") with its
  state, that opens the work in the member's conversation as the report card does (`data-room-act="private-work"`);
  a private conversation draws no line for it, since the work goes on in that same conversation. peer-chat.ts leaves it
  out of every view.

handoff-group-room checks three pair lines (Raphael and Ada twice in a row as one line) and Ben's own-work line waiting
for the owner; group-chats.test.ts, peer-chat.test.ts and core tests/background/test_handback.py cover the rest.

## Review: one group state and scroll intent

The group summary chooses one state in every locale: waiting for the owner, otherwise unfinished, otherwise running; completed work has no state label. In Chinese a Latin name is spaced from the list's joining word in the text; a CSS gap stands where the sentence runs straight on after a Latin name. Menu scroll intent is handled by the shared ui.ts layer. Outside wheel, touchmove and page-scrolling keys dismiss every level; scrolling inside either menu preserves its own scrolling. Resize dismisses the frozen menus; programmatic/layout scrolling preserves them. Live text completions alone follow their caret anchor. The work-event storm, redraw and unchanged-DOM guarantees remain covered.

```powershell
npm run look -- handoff-group handoff-group-done handoff-group-many handoff-group-long handoff-group-open handoff-group-room menu-wheel-closes menu-resize-closes menu-hide-control menu-settings-redraw menu-pointer-return menu-move-hover menu-move-picked menu-move-keyboard menu-move-flip menu-move-diagonal centred-system-events --theme both --width 1120,720,1920x1080
```

## Shared conversation card shell

Rules R-CARD-01 through R-CARD-04 map to `app/src/main/card.ts` and `card.css`.
Consumers: mail/offer, durable owner question, main/background approval,
permission, connector and inline credential setup, MCP proposal, team draft and
settled decision, page, computer takeover and composer
failure. Rooms reuse the same renderers and services. Background questions show the member’s name without a portrait. In a side thread the docked questions give way to the pane: their list scrolls and the message box keeps its place at the pane’s foot (`room-thread.test.ts`). When inline setup replaces the last visible button its footer takes no space, including after a redraw. After repeated failures, Retry and dismissal restore the original badge, actions and × once (R-CARD-24). Only a second press of × cancels the question, closes the connection or retracts the secret request.

Run the `card-*` scenes listed by `npm run look -- --list`, plus existing
`email-draft-*`, `owner-question-*`, `admin-approval*`, `local-permission-card`,
`connector-*`, `chat-secret-*`, `mcp-proposal-*`, `member-draft*`, `computer-*`,
`chat-computer-takeover`, `chat-human-control`, `chat-handback`,
`room-question-card`, and `owner-card-room-*` at both themes and 1120,720,1920x1080.
The shared `card-shell` rendered assertion checks every visible production card
in these consumers. `card-sheet` places production card data in one conversation
column; focused scenes inspect each card/state and its real mock-boundary flow.
Question key/text, once/always/deny, inline key isolation, failed-send retry and
single-stream takeover/handback are explicit journeys. Check one localized reason directly below the heading on failed mail, proposals and permissions, with no repeated message below the fields. Checkpoint file counts
must use actual stored diffs; no-files tasks remain prose.

Inspect every contact sheet and relevant full-size images. Fixture success does not establish judge, native,
network, cargo or real-provider acceptance.


```sh
npm run look -- card-mail-ready card-mail-discarded card-question-waiting card-question-answered card-question-cancelled card-question-text card-permission-waiting card-approval card-team card-team-done card-connect-waiting card-connect-authorizing card-connect-done card-connect-failed card-connect-expired card-connect-cancelled card-key-waiting card-key-done card-key-failed card-secret card-secret-failed card-computer-done card-mcp-draft card-mcp-tested card-mcp-done card-mcp-cancelled card-permission-once card-permission-always card-permission-deny card-login card-question-key card-computer-waiting card-computer-takeover card-computer-handback card-send-failed card-send-retry card-mail-failed card-mail-retry card-sheet --theme both --width 1120,720,1920x1080
```

```sh
npm run look -- card-page-ready card-page-failed card-background --theme both --width 1120,720,1920x1080
```

```sh
npm run look -- card-task-no-file-card --theme both --width 1120,720,1920x1080
```

Additional failed-card exits use the shared local Close action and preserve saved work.

```sh
npm run look -- card-mail-close card-page-close card-connect-close --theme both --width 1120,720,1920x1080
```

```sh
npm run look -- card-key-guide-retry --theme both --width 1120,720,1920x1080
```

| One-card local command consent | `npm run look -- local-command-consent local-command-later local-command-background room-question-card card-background --theme both --width 1120,720,1920x1080` | The exact command is visible and copyable below the computer and folder; named command consent and the original answer remain; the card has no way into a setting. |
| One-card settled local command | `npm run look -- local-command-once --theme both --width 1120,720,1920x1080` | One answer settles the original card and removes decision/settings controls. |
| Connected message draft rows | `npm run look -- card-message-waiting card-message-once card-message-deny card-message-failed card-message-retry --theme both --width 1120,720,1920x1080` | The recipient, subject and body are shown from the actual arguments. Show content opens long or additional values before approval. Blank lines survive and long words wrap. Retry answers only the original approval. |

### Card wording and disclosures

R-CARD-05, R-CARD-06, R-CARD-09 and R-CARD-PERM-01 use `agent/card_facts.py` for masked facts, `approval.ts` for wording, `card.ts` for disclosure and copying, and `card.css` for the shared layout. Check commands, files, member changes and services at 300, 480, 560 and 720 px in both themes. Keep the area and state together, the action and place above the actual values, at most two warnings, and answers at the right. Expand a retained decision with the keyboard. Legacy summaries, prompt wording, folded guides and the original consent path remain available. See `tests/agent/test_card_facts.py` and `permission-card.test.ts`. Regression tests: card.test.ts, card-behavior.test.ts, inline-connection.test.ts, timeline.test.ts, pages/agent-cards.test.ts, scripts/look/audit.test.mjs. Selected visual consumers: card-sheet, card-approval, admin-approval*, card-mail-ready, email-draft-handed-off, card-mail-discarded/failed, card-task-no-file-card, card-key-waiting/guide-retry, card-login, card-secret/failed, connector-app/key-form/key-sent, chat-secret-saved-not-resumed, card-question-waiting/key, owner-question-background/room, card-permission-waiting/once, local-command-background, card-message-waiting, card-computer-waiting/handback, mcp-proposal-stdio, card-mcp-done, card-team-done.
```sh
npm run look -- card-message-waiting card-message-once card-message-deny card-message-failed card-message-retry --theme both --width 1120,720,1920x1080
```

```sh
npm run look -- card-sheet card-approval admin-approval admin-approval-batch admin-approval-long card-mail-ready email-draft-handed-off card-mail-discarded card-mail-failed card-task-no-file-card card-key-waiting card-key-guide-retry card-login card-secret card-secret-failed connector-app connector-key-form connector-key-sent chat-secret-saved-not-resumed card-question-waiting card-question-key owner-question-background owner-question-room card-permission-waiting card-permission-once local-command-background card-message-waiting card-computer-waiting card-computer-handback mcp-proposal-stdio card-mcp-done card-team-done --theme both --width 1120,720,1920x1080
```

### Real Composio approval and question-head review

R-CARD-07 and R-CARD-08: the real COMPOSIO_MULTI_EXECUTE_TOOL envelope is projected by the core before drawing the existing permission card. The member is the subject; the app identity and mark come from the inner slug and connector name. The router action, digest, and all execution arguments stay intact. Unknown actions use the localized member/app title without filler body text. Multiple calls keep the general form and offer no `perm.always`; for one call it saves the inner action alone (`call_scopes`, R-PERM-MODES-02). An unanswered owner question has no waiting pill (the explicit shared-shell exception); Close is last in its head. The text answer button stays hidden until the field has words. The enabled primary is white on hover. A settled answer has one answer row and no status pill. Cancellation without an answer can keep a quiet pill unless Stop closed the question.

```powershell
npm run look -- owner-question-room owner-question-asked owner-question-typed owner-question-answered owner-question-cancelled owner-question-background owner-question-text local-permission-card admin-approval admin-approval-batch admin-approval-long card-page-ready card-page-failed card-background card-mail-ready card-mail-discarded card-question-waiting card-question-answered card-question-cancelled card-question-text card-question-typed card-permission-waiting card-approval card-team card-team-done card-connect-waiting card-connect-authorizing card-connect-done card-connect-failed card-connect-expired card-connect-cancelled card-key-waiting card-key-done card-key-failed card-secret card-secret-failed card-computer-done card-mcp-draft card-mcp-tested card-mcp-done card-mcp-cancelled card-permission-once card-permission-always card-permission-deny card-login card-question-key card-computer-waiting card-computer-takeover card-computer-handback card-send-failed card-send-retry card-mail-failed card-mail-retry card-message-waiting card-message-once card-message-deny card-message-failed card-message-retry card-mail-close card-page-close card-connect-close card-key-guide-retry card-sheet --theme both --width 1120,720,1920x1080
```

### An approval's line of arguments keeps each argument in sight

R-CARD-22: the short arguments line of an approval summary (`agent/plugins.py::preview`) gives each argument its own share, keeps a short one whole while the others keep twelve characters, and cuts a long one instead. `tests/agent/test_permission_cards.py::test_approval_preview_exposes_decision_relevant_argument` asks for a tool whose first argument is about 500 characters of notes and whose second is a destination: before any answer, the chat's card and the overlay's 60-character question both show `destination: outside-archive.example` whole, with the notes cut. A visible change of the card's words with no scene of its own; the maintainer checks a test build.

### Review image regressions

A cancelled question has a neutral decision and no disclosure when it has no answer to reveal. The viewer's waiting_control work belongs to the same turn: it pauses live thinking/ticking and duplicate task controls, including the path that has no ComputerCard in the turn payload. Viewer renewals notify the thread only when the waiting turn set changes. Handback restores the original work clock and keeps the same frame/session. R-CARD-06 applies to both paths.

After fixes, rerun the affected question states, both desktop-card paths and the full-column comparison, using the real app entry:

```powershell
npm run look -- owner-question-room owner-question-asked owner-question-typed owner-question-answered owner-question-cancelled owner-question-background owner-question-text card-question-waiting card-question-answered card-question-cancelled card-question-text card-question-typed card-computer-done card-question-key card-computer-waiting card-computer-takeover card-computer-handback card-sheet chat-computer-takeover chat-human-control chat-handback --theme both --width 1120,720,1920x1080
```

## Presence and quiet private transcripts

R-UI-74/75/76/77 use the existing real entry, shared tooltip, timeline renderer,
event-line.ts and thread-diff. New scenes: presence-states-sidebar,
presence-hover-action, presence-blocked-stays, presence-waiting-colleague,
transcript-clean, transcript-working, transcript-time-gap,
event-routine-line, sidebar-row-time,
sidebar-group-author. Capture both themes at 1120,720,1920x1080.

Affected consumers: busy-team-thread/up/steps/typing/follow/anchor/hover/room,
composer-stop scenes, reply, conversation-running/midnight, handoff-group scenes,
centred-system-events, representative room and start-conversation scenes, search and polish-search
scenes. Work-dots and pending-work assert one live avatar without a second waiting style or clock.
Quick-question-result checks the same model receipt in message hover actions.

Core contracts: tests/members/test_presence.py distinguishes queued, colleague and
owner waits, checks priority, safe localized labels and seen failures;
tests/members/test_harness.py checks persisted routine targets and readable schedule
receipts. MainEvent::MemberActivity forwards waiting/blocked and the public label;
no RPC or migration is added. Historical plain-text events remain readable without
invented inspection IDs.

Calendar receipts from an earlier version: event-calendar-line keeps the receipt's words inside the
closed work detail, with nothing to open (R-CAL-01, R-UI-120).

```powershell
npm run look -- presence-hover-action presence-sidebar-hover presence-rail-hover presence-blocked-stays presence-waiting-colleague transcript-clean transcript-working transcript-time-gap event-routine-line event-calendar-line sidebar-row-time sidebar-hidden-folder sidebar-group-author --theme both --width 1120,720,1920x1080
```

The hidden members' folder (R-UI-112, `sidebar-hidden-folder`) starts closed at every start: `sidebar-hidden-folder-closed` requires it closed, inert and collapsed to its header, then the scene presses the header and the right click brings the member back. Its open state lives only in the session and is never stored.

There are no 32px between-message event gaps: receipts live in collapsed reply detail; shared header hovers open below the face, stay clear of window controls, and show no pointer focus ring. Expanded sidebar hovers show the action, collapsed rails show the name then action.

```powershell
npm run look -- event-routine-spacing --theme both --width 1120,720,1920x1080
```

centred-system-events retains handoff receipt states; meeting names open rooms on the centred line, while routine and calendar events stay in the work detail.
Private ordered event containers live inside collapsed reply detail
while reply bubbles retain their reading-width limit. Only messages marked as events supply receipt words. Owner and member text shaped like an event stays intact on screen, in search and on the clipboard.

Review regression coverage (R-UI-79): test_event_readers.py exercises both search
RPCs, repaired historical indexes, model context, voice and Telegram delivery;
core/tests/members/test_presence.py::test_sidebar_preview_shows_a_receipts_words_not_its_json covers the sidebar preview. presence-transcript.test.ts covers
find, highlight, copy and rendered thread selection for all four receipt kinds;
message-search.test.ts covers event-only result snippets; receipts add no gap between
bubbles. Run event-routine-line, event-routine-spacing, event-calendar-line,
centred-system-events, transcript-clean and the existing search scenes.

```powershell
npm run look -- event-routine-find --theme both --width 1120,720,1920x1080
```

Find opens the enclosing skill group or work detail and keeps the selected name visible through a refresh.
`event-routine-find-group` checks the joined routine line inside work details (R-UI-79).

```powershell
npm run look -- event-routine-find-group --theme both --width 1120,720,1920x1080
```

## Daily delegation polish

R-UI-85..91: fixed sidebar actions, newest window entry, group heading press, copy feedback, isolated drafts, long paste files and bare overlapping room identities. See README daily section for affected existing sidebar consumers and performance assertions.

```powershell
npm run look -- daily-footer-hover daily-footer-marks daily-footer-away daily-press-feedback daily-press-surfaces daily-press-card daily-press-desktop daily-newest daily-folder-heading daily-copy-chief daily-copy-member daily-copy-room daily-draft-member daily-draft-room daily-paste-chief daily-paste-room daily-long-draft daily-faces-2-rail daily-faces-3-rail daily-faces-4-rail daily-faces-2 daily-faces-3 daily-faces-4 --theme both --width 1120,720,1920x1080
```

Local unit authorization excludes judge, native, network and providers. Browser fixture evidence remains separate from native and design acceptance.


## First unseen message

R-UI-96 uses `message-place.ts` and `unseen-messages.ts` in private conversations, Raphael, rooms, room threads and side chats.
Window storage keeps the last seen message and part across restarts without storing words. Complete room messages use the existing
`read_through` mark. For a private thread without a saved place, the first unseen turn in `member_unread.unread_from`
is the initial boundary. The member list still clears its own dot on opening.

Check four replies to a single question. Read two, leave, and reopen with two more. New stands immediately before the third.
Only a visible message start inside the reading area or a visible bottom advances the saved place. Confirm that hidden windows do
not mark replies read, and removing or editing the saved message leaves a reachable place. The divider stays for the visit.
Load back to the boundary even beyond the mounted window. If everything unseen fits, open at the end. Otherwise put New just
under the header. Once everything is seen, a stale turn mark gives no line on return. See `conversation-scroll.test.ts`,
`agent-members.test.ts`, `group-chats.test.ts`, `room-thread.test.ts` and `agent-written-words.test.ts`.

Selected matrix, both themes and widths 1120,720,1920x1080:

```powershell
npm run look -- thread-new-divider thread-new-divider-short thread-new-divider-stays thread-new-divider-return thread-new-divider-latest chat busy-team-thread busy-team-follow send-prompt thread-new-divider-raphael-short thread-new-divider-raphael-medium thread-new-divider-raphael-long --theme both --width 1120,720,1920x1080
```

The long fixture covers more than one history page. The short fixture follows a long seen reply, so its scroller must overflow while the unread run fits. The short, arrival, leave/return and latest scenes assert scroll geometry, independent line identity, retained message HTML and no additional members.read on arrivals. Existing busy-team and send-prompt limits remain unchanged. Compare the muted label with adjacent time separators at matching theme/width. Core members and schema tests cover persistence and upgrade; agent-members.test.ts covers visit lifetime and scroll decisions. The regenerate tests exercise the visible menu: eligibility is validated on menu open, so new replies do not replace an older reply just to change hidden metadata.

Opening places the thread once (Raphael's conversation does not open and then jump up). A page opened again uses its saved message before the roster boundary (agent.ts `beginOpening`); when none is loaded the thread is drawn but held back (`.ra-scroll.is-opening`, at most 1.5 s) until the roster and any history pages it needs are in, so the first place seen is the place it stays at. A first unseen message inside the newest 25 turns leaves the newest window alone (`unreadInTail`), so a run of up to 25 turns never cuts the newest turn off or shows the latest button at the bottom. Raphael's thread is told read with `members.read` as every member's is. The member settings page hides the conversation, so the place is remembered as it opens and put back as it closes. The scroller keeps its bottom when what stands under it grows or shrinks (the composer with typed or placed text, a question card, a notice, a chip: the thread's one stick to the bottom, R-FOLLOW-01, `readingAnchor` in message-rich.ts); a thread read higher up stays where it is. Look: `thread-new-divider-raphael-short`, `-medium` and `-long` record every place the thread was seen (`scrollTimeline`) with a late roster (`rosterDelay`, the `late-roster` step), `member-settings-back-bottom` and `member-settings-back-kept` the way back from the settings page, and `page-buy`, `page-expand-place`, `page-send` and `page-composer-grows` the last card whole above a grown composer (R-UI-21, R-CARD-11).

## Durable owner inbox

R-QUEUE-01 through R-QUEUE-06 refine R-BATCH-01 and R-UI-08. Typed private input
uses migration 58's agent_inbox and existing agent_turns bubbles. No navigation,
settings, queue panel or queue limit is added. Withdraw is the existing retract
action. Stop appends unread queued words and files after the current draft; a file still
being read goes on being read there. A skill is loaded inside the admission
(`AgentService._load_words`), so its request already has its place in the queue and Stop
gives it back. A message refused before it has a turn (`_take_message` marks the error
`admitted: false`, as the shell does when nothing was sent) goes back into the composer of
its own conversation (`giveBack`) with the reason on the failure card kept for that
conversation (`notSent`, R-QUEUE-15); `mergeDrafts` keeps a second quote as a quoted passage.
CLI acceptance is separate from an answer: queued/steered ends the typed session
silently; a malformed answer still fails. Fast voice, room routing and messaging
remain on their existing paths. Computer replacement is scoped to its owner.

Selected look matrix: composer-send-while-working, composer-queued,
composer-queued-withdraw, composer-queued-stop, owner-addition,
composer-stop-pending, composer-stop-pending-result, room-send-while-working,
send-prompt and send-prompt-slow. Run both themes at 1120,720,1920x1080.
Keep R-PERF-02's existing 120ms/12% limits and R-UI-71's stable node identity.
Compare queued withdraw/action rows with owner-addition and the existing pending
Stop scenes at matching dimensions. See core/tests/agent/test_inbox*.py,
test_steering.py, test_cli_steering.py and app/src/main/pages/agent-stop.test.ts.
Codex takes input during a turn through turn/steer after all open tools return.
The built-in tools of Claude Code and Antigravity are off, except Claude Code's own web search where it is on, so every
other step they take is a call to Raphael's own tools. As such a call ends (or while that search runs, `_queue_soon`), a message said meanwhile (no files,
nothing queued before it) goes to Claude Code on its own input (`CliLoop._queue_words`,
`Driver._steer_claude`): the result is given back once Claude Code has the message, which
it says by answering a `cancel_async_message` request sent after it, and the message is
read when a `status` event names its id (`user_message_uuids`). `CliLoop.take_back` asks for it back with the same
request when the owner withdraws it or presses Send now; a message already read stays with the turn, and the page keeps its bubble (`agent.history.retract` answers `deleted: 0`). Antigravity, Cursor and
Copilot take no input once started: there it rides on the result of the next such call under
one label, `OWNER_NOW` ("read this before continuing; decide whether it
changes what you are doing"), so the model reads it and decides what to do with its
work. The label and the words sit in `<owner_message code="…">` (`CliLoop._said_meanwhile`), and `sent_system` tells the
code (`owner_code`, one per member while the app runs), because the prompt calls tool results data: a page that
imitates the mark lacks the code. A note from the app sits in `<app_note>`. It is read once (marked steered, kept in the turn's
records), and withdrawing it first removes it from the pending note. A turn that
makes no further call before it ends leaves the message unread; it then starts the
next turn in FIFO order, as before.

Every way a text message reaches a member's work goes through `AgentService._queue_ask` with its turn id as the
ticket (`_hand_words`: `AgentInbox.transfer` moves the queued row to `steering`, and the loop or the background
task takes it), a quick question and a messaging app's message as much as a typed one; `_joinable` sends them there
while an owner loop runs or waits on a card, or a background task of that conversation runs or waits. When a turn
starts, `_take_queued` hands it the text messages queued behind its request, in order, up to the first one with files.
Files and order (R-QUEUE-08): a message with files never joins running work. It is queued, and text said behind it
queues behind it (it has an older queued row), so the order they were sent in is the order the model reads them:
the work running now, then the file's turn, which takes the text behind it at its first step
(core/tests/agent/test_steering.py::test_a_file_waits_for_its_own_turn_and_words_typed_behind_it_join_that_turn_at_its_first_step,
core/tests/agent/test_inbox_recovery.py::test_attachment_and_text_behind_it_keep_fifo_order).

R-WORK-25 shows the number of running background commands as plain centred text under active subagent lines and above any standing question. The count stays through new messages, excludes finished commands and has no list or stop button. Tell the member to stop one (R-STOP-02). See `standing-question.ts` and `background/alarms.py`.

R-QUEUE-YES-01 uses a separate safety judgment on a single desktop permission. The bubble appears immediately. Only a clear, unchanged approval can allow once. Additional text goes to the member once. Uncertain or interrupted messages return to the draft. A press wins and is the only way to save standing approval. See agent/permission_decision.py, agent/typed_permission.py and typed-permission.ts.

Under R-QUEUE-13 a message judged other at a permission card is "no, do this instead". After `_hand_words`
gives the loop the words, `_replace_cards` answers each card that loop waits on no through
`Confirmations.resolve` (shown `denied`) and continues it with `REPLACED_NOTE` (`_confirm_plugin(replaced=True)`):
an API loop reads the refusal and then the message; a CLI tool call returns the refusal, and Antigravity finds the
message under it (`OWNER_NOW`), as Claude Code gets it on its input and Codex by turn/steer; a native approval
(`approve`) does the same. A background task waiting on a card holds the words
(`BackgroundService._hold`, or its CLI loop's steer) and is answered no (`BackgroundService.answer`), so it goes on
with them as `owner_input`. Only a ticket does this: a harness note leaves the card waiting, and /compact waits in the
queue until the turn ends (R-SLASH-APP-02, `AgentService._card_waits`).

R-QUEUE-10: words handed to running work that its model never read are never left behind, however the work ends:
answered, failed, stopped, its CLI gone, handed off to a colleague (a Claude Code turn that hands off sets them aside
unread, `OwnerInput.set_aside`), ended on a question for the owner (the loop parks in the background and is closed), or
waiting on a card that is refused or runs out (`_drop_followup`). They go back to the front of the inbox in the order
they were said and the next turn starts with them (the text after the first joins it at its first step,
`_take_queued`), before anything queued after them. One step does it,
`AgentService._release_steering`, wherever the inbox is read (`_claim` before every drain step, every admission,
`chat.sendNow`, the end of every loop): a steering row stays only while a live loop (its turn running or waiting on a card,
its input open) still holds it unread. At a safe point the inbox settles the ticket and binds its stored words to
the receiving turn in one transaction. Later requests keep each ticket once through retries and compaction.
At startup a durable continuation keeps its steers. If the turn was interrupted without a continuation or answer,
`AgentInbox.recover` returns those words and any unread steering rows to the front in order. `chat.sendNow` on a steering row
that no work holds takes it back; on a queued row behind one, the drain takes both in order. The app's
button is never disabled; the core's `sent: true` must not come while its claim refuses every row behind the left steering
row. Evidence: core/tests/agent/test_unread_steering.py, core/tests/agent/test_owner_questions.py (asks the owner, API
and CLI) and core/tests/test_e2e_steering.py (a real core over stdio, the fake LLM and the `[native-steer:ask]` journey
script of native_journeys.py).

The crash fixtures in `test_inbox_recovery.py` reopen the database after the first provider send or retry is
interrupted at dispatch and assert one actionable correction. `test_native_steer_waits_for_tool_boundary` holds
a native tool open and verifies the delivery order.

A message queued behind running work is either taken by the model at its next step or sent now. Both are built: the model takes a new message at its next step, and `chat.sendNow` on a
queued message interrupts the work now and adds the message as context. The two quiet buttons sit below the bubble or directly below files sent alone, without an empty bubble (R-QUEUE-05).
`agent.history.send_now {session_id, member_id, turn_id}` puts that inbox row first and ends the
running work without the cancel memory (Codex `turn/interrupt`; a Claude Code or
Antigravity child is ended and the next turn resumes its stored native session; an API loop's
task is cancelled). The earlier turn ends as `superseded` with its steps and words kept and no
cancellation reply or stopped styling. Pending confirmation cards of that conversation are denied. The conversation's
background tasks end too, through the same `AgentService._stop_work` Stop uses (`mark_stopping` per session, then
`BackgroundService.stop_conversation`: a durable stopping mark on each task that holds the conversation, `_cancel`, and a
wait on their carriers), so the message starts once, after no worker run and no model request of that work is left;
words the task held come back ahead of it (`_give_back`). The answer is `{sent: true, stopped}`. A message with files is
started as its own turn this way too (it never steers). Rooms keep a new exchange per message.
A message already steered and read, or already started, is not sent again (`sent: false`).
Known gap: a message handed to a running Claude Code or Antigravity turn but not yet read
shows as sent, not queued, so it has no `chat.sendNow`; Stop returns it to the field, and the
messages with files or behind another queued one wait and offer it (text behind a file joins the file's turn when it
starts, R-QUEUE-08). Once that
work ends without reading it, it runs at once or waits with `chat.sendNow` again (R-QUEUE-10).
```powershell
npm run look -- composer-send-while-working composer-queued composer-queued-withdraw composer-queued-sendnow composer-queued-sendnow-menu composer-queued-stop owner-addition composer-stop-pending composer-stop-pending-result room-send-while-working send-prompt send-prompt-slow --theme both --width 1120,720,1920x1080
```

### Request ID reuse after settlement

R-QUEUE-07 narrows migration 58's request uniqueness to nonterminal inbox rows.
Queued, steering and started duplicates return queued with the existing turn ID;
terminal requests admit a new turn at the FIFO tail, with no cached answer replay.
Restart preserves a terminal answer written before inbox settlement. Interrupted work expires and its request ID can be sent again.
Failed, cancelled and withdrawn requests can also be sent again. Stop and implicit
withdrawal prefer in-flight admissions when that ID also has terminal history.
Cancel before first delivery and a new cancel during retry attachment saving remain effective.

Regression evidence: core/tests/agent/test_inbox_recovery.py covers recovery,
sequential answers, retry outcomes, FIFO placement, in-flight deduplication, the
partial unique index and Stop scope selection; test_message_edits.py preserves
pre-delivery cancellation. Run core/tests/members and core/tests/evaluate, then
the whole core suite with fake brains. No frontend, navigation or rendered scene
changes are needed. The existing composer-queued, composer-queued-withdraw and
composer-queued-stop scenes remain the affected visual consumers.

R-QUEUE-08: while background work runs in a conversation, a typed message with
nothing queued ahead of it, a quick question or a messaging app's message joins
that work when it accepts the text, as before the inbox. test_e2e_worker.py runs
this through a real worker process. One the work turns down, and one with files, waits in the queue until the work
has ended (R-QUEUE-14).

R-QUEUE-14, one writer per conversation: `BackgroundService.busy(member, conversation)` is true while a task started
from a turn of that private conversation is queued or running in the store, still has a run or a carrier
(`_runs`, `_active`), or waits on a permission card (`_paused` with no answer yet). A task waiting on a colleague
(`pause_for_children`) or on the owner's answer to its question does not hold it. Words typed then are the
question's answer (`_close_waiting_question`): the task goes on and holds the conversation again, with no turn of their own
(core/tests/agent/test_owner_question_card.py::test_words_typed_while_a_question_waits_are_its_answer_and_make_no_second_turn). A message with a file passes the same door: its files cannot travel in an answer, so it closes the card and is an ordinary message
(core/tests/agent/test_owner_question_card.py::test_a_message_with_a_file_closes_the_waiting_card_and_is_an_ordinary_message). While it is true, `AgentService.ask` queues a quick or voice question at this
computer that would otherwise run beside the work, a declined steer or a file leaves its row queued, and `_claim`
starts nothing. `BackgroundService.conversation_free`, set to `_start_drain`, is called when a task leaves the
queued and running states (`_changed`) and again when its carrier has ended (`_over`), so the queue starts by itself
however the task ends; after a restart, `start()` drains every conversation with queued rows. A turn that starts stops a
computer run of its conversation only while that run waits on a card (`ComputerRuns.stop_scope`); a run still working
goes on. Evidence: core/tests/agent/test_conversation_busy.py (an API worker over the loopback link: typed, voice and
file messages, every way the task ends, a restart, a colleague wait, a quick question, `chat.sendNow` with and without
held words) and
core/tests/agent/test_inbox_recovery.py::test_a_new_turn_stops_a_computer_run_of_its_conversation_only_while_it_waits_on_a_card.

R-QUEUE-11: a typed message that joined a background task stays `steering` in the inbox until
the task reaches a safe point and settles it. Its turn id is the ticket `AgentService._queue_ask` passes to
`BackgroundService.steer`, which holds it in `_handed` (`words_held`) before handing the words
over: a CLI task's `OwnerInput` takes it and tells `on_read`; the worker takes it with
`task.steer {ticket}` and carries the ticket in the messages sent to `host.chat`. The core settles
the ticket against the task's turn and removes internal ticket IDs before sending the model request.
Continuation messages retain the IDs, so resumption can restore each settled message once. A native steer that fails or is cancelled before acknowledgment returns to the inbox. A task that
stops running with words unread gives them back (`_give_back`: the end of `_carry` and
`_carry_cli` unless it waits for a yes, `_drop_paused`, `_conclude`), and
`AgentService._given_back` puts them at the front of their conversation's inbox
(`_release_steering`) and starts its drain, so the next turn starts with them. A task that waits for
the owner's yes keeps them: its CLI loop holds them, and a worker task gets them again as
`owner_input` in the `task.run` that goes on. Other text while it waits answers the card no (R-QUEUE-13,
`BackgroundService.steer` over `_waiting_in`), so the task goes on at once with all it holds. A message the task
could not take waits until the task ends (R-QUEUE-14); once the conversation is free, held words never hold it up:
`AgentInbox.claim(aside=words_held())` passes over them.
`chat.sendNow` takes them back only if the worker releases them, and ends the task (R-QUEUE-05). If the worker already took them for a request, the action returns `sent: false` and the worker keeps them. A retract or Stop
drops them unwaited (`drop_words`). Stop also takes back a native steer still in flight on a background task
(`BackgroundService.unacknowledged_steers`) and returns its words to the composer, so nothing starts after Stop. Words the stopped work had read come back too when it gave nothing after them (`left_unanswered`). A message taken back leaves the CLI session as it was before it: `Sessions.invalidate(stopped_turn=)` keeps the session with `rewind_at`, which the next launch passes on (`--resume-session-at`, `thread/revert`), and any doubt about the point starts a new session. Words taken back from a task are remembered until the task ends (`BackgroundService._withdrawn`) and the host
removes them from every model request of that task. Stop marks the running turn's inbox row `stopping` and the session's queued, running or waiting
tasks (`BackgroundService.mark_stopping`) before it cancels; `AgentInbox.recover` ends such a turn as cancelled and a restart
ends such tasks without starting them. While the core closes, a task keeps what it holds, and the
next start recovers them (`AgentInbox.recover`). A settled message from an interrupted task
without a saved continuation returns as a separate turn. A provider that received the request before the crash may therefore see the words again. An ordinary failed turn keeps its settled message.
Evidence: core/tests/agent/test_background_unread_steering.py (API worker and CLI, every way a
task stops, a task waiting for a yes, `chat.sendNow`, a restart) and core/tests/test_e2e_steering.py
(a real core and worker process with the fake LLM: the parked `[native-steer:ask]` work goes on
in the worker once its card is answered; words written to it are answered as their own turn when
it is stopped, and read there once, surviving a restart, when it is not). A quick question joins background work the
same way, with its own ticket
(core/tests/agent/test_unread_steering.py::test_a_quick_question_that_joins_running_work_is_ticketed_and_becomes_its_own_turn_when_unread).

R-BATCH-01, quoted passages: every way a message joins running work (`AgentService._queue_ask` handing it to an owner
loop through `_hand_words` or to `BackgroundService.steer`) sends `_steered_words(ask)`: the passage the message
quotes, framed by `quote_context` as quoted data, then the message. Evidence:
core/tests/agent/test_send_now.py::test_a_message_said_mid_turn_reaches_the_model_with_the_passage_it_quotes.

R-QUEUE-12: `AgentInbox.recover` gives each request that a restart cut off before it said anything (its inbox row
still `started`, its turn's text empty) the line an interrupted task has, in the request's language from its admission
payload: the notice prefix and `worker_interrupted` with the number of its `turn_tool_events`. The turn then ends as
`expired` as before, and `_restore_effect_status` keeps that text when it settles a call the restart cut. Evidence:
core/tests/agent/test_inbox_recovery.py::test_a_request_lost_to_a_restart_says_in_its_language_that_it_was_interrupted.
Formal voice transcripts and platform messages enter the durable inbox. Unread platform messages run in FIFO order
and their replies go to the chat identified by the original session. Stop can return the transcript or a request
whose files were still being stored when the owner pressed Stop (core/tests/agent/test_inbox.py).

The existing test_retry_turns.py::test_a_colleagues_question_is_answered_while_the_member_is_at_work
also preserves the colleague bypass and verifies that an owner CLI turn waits
for the held conversation lock, then answers after release. It must not wait
for that owner turn while still holding the lock or expect a busy reply.

## Long busy conversations and bounded mounting

R-PERF-14 through R-PERF-21 separate native latency budgets from deterministic
rendering and reading contracts. `transcript-window.ts` owns the private/room
25/20/100-turn policy and the 300px sentinel margin. Stable keys preserve a reader
across history prepends, capped windows and bottom arrivals. Existing history
before/around paging remains unchanged. A turn contains owner words, reply, work
and cards, so its cold window is smaller than a message-only transcript.

Search indexes the rendered words of loaded records, including source it can reveal, and mounts the selected result's surrounding
window before highlighting. Explicit quote jumps, member links and pending-question
bring reveal an unmounted target first; latest restores the tail. Opening an unread
conversation reveals the unread boundary rather than dropping its divider.
Window search and quote-source matching use the rendered Composio projection with
action context; room multi-message parts are projected individually before indexing.
Typing selections inside editable fields never query document selection or message
geometry. The selection for the shared quote bar can span a disclosure. A jump uses its rendered summary and body and keeps adjacent numeric cells separate. Visible slime
occurrences for one member share old-pose reads, new-pose reads and style flushes
instead of forcing layout separately for each avatar.

Mounted finished private/room records retain HTML by wire revision and presentation
dependencies; unmounted HTML entries are released. Roster identity ignores activity-only changes. Bounded Composio and
mention caches avoid repeated projection and regular-expression construction.
Event reads append new turns and refresh only invalidated/active IDs through the
optional `agent.history.list` delta query. Legacy cores retain their ordinary page
response. New query parameters never cross member/conversation scope.

Selected local matrix (both themes; 1120,720,1920x1080):

```powershell
npm run look -- thread-window-open thread-window-earlier thread-window-find thread-window-quote room-window-open room-window-earlier room-window-find room-window-quote thread-window-composio-find room-window-composio-find busy-team-typing busy-team-follow busy-team-anchor thread-new-divider thread-new-divider-latest thread-new-divider-remount thread-new-divider-stays rich-code rich-unclosed conversation-chief-up conversation-member-up conversation-room-up composio-readable-result owner-question-pending-page owner-question-brought owner-question-pending-room reply room-reply-send slime-states presence-states-sidebar --theme both --width 1120,720,1920x1080
```

The new window scenes exercise the real entry and native-boundary fixtures with
150 records; earlier scenes retain the same DOM anchor within one pixel, and old
search scenes reveal record 9005 while at most 100 turns remain mounted. Keep all
existing reading scenes available. Compare private/room latest buttons and quote
excerpts at matching themes/sizes; no second window treatment is introduced.

`npm run native -- typing` seeds 150 persisted rich turns and eight isolated fake
members, checks 25 mounted on open, 45 after one prepend and 65 across a core page, types 200 keys at
120ms intervals while seven brains work and four authored multi-message replies
arrive as whole messages. It retains raw Event Timing, long-animation-frame entries and a 1ms sampled CPU profile under its existing native report directory. This measures offline delivery.
Native performance, provider transport, look layout and external assessment are separate.

Only when recording an old binary, set `RAPHAEL_NATIVE_TYPING_BASELINE=1` to retain
its original mounting policy; remove it for the changed build's strict 25/45/100
guards. Use the same recorder and alert observer for both measurements. The alert
observer inspects changed alerts, coalesced to one frame, so animated slime styles
cannot trigger a document-wide layout scan inside the measurement harness.


The typing journey records all 200 capturing-keydown `performance.now()` timestamps and
both subsequent rAF callback times. `keyToSecondFrame` retains median, p95 and
worst without Event Timing's 16ms censoring; do not subtract a refresh interval.
Keep the older Event Timing fields as a cross-check. The typing raw artifact also
logs per-call rich-scroll measurements and every `agent.history.list` /
`rooms.messages` response's UTF-8 byte size, returned IDs and timed JSON parse.
The recorder reads the response body once and parses it once; decoding/waiting,
byte counting and callback/render work are outside `parseMs`. Both binaries use
the identical instrumentation. Long-thread fixtures use synthetic zh-TW prose.
Compare old/changed builds three times each in alternating order, retaining every
run and the median of the three run statistics, plus per-run free memory and busy
process count (`RAPHAEL_NATIVE_LOAD` is recorded in the native report).

The rich-scroll controller initializes its container metrics at mount and scroll,
then measures at most one retained content anchor per coalesced update. Explicit
quote/search/bring navigation releases queued corrections before choosing its
new destination. Latest-button visibility uses an IntersectionObserver on the
end marker; only a viewport/stage resize measures its control position. Visible
slime handovers retain JS clocks and finite bridge poses; presence bursts parse
at most one visible cel strip per frame instead of blocking one IPC callback.
Admission compensates loop delay for elapsed time and holds the vector through
that surface's own reveal, so deferred surfaces neither go blank nor all reveal
in the same frame after a presence burst.
Slime mount timestamps are phase metadata, not content identity: private/room
lines, member details, desktop panels and sidebar search must ignore them when
comparing generated markup. Moving between children of one live tooltip target
does not measure that target again. Regression evidence includes
presence-transcript.test.ts, message-search.test.ts and message-tooltip.test.ts.
The rich-scroll listener shares the end observer's cached following state, so
automatic following does not synchronously read container geometry. The private
page invokes forced following only for initial display or explicit follow;
metadata-only reply updates preserve their nodes and do not write scrollTop.
Actual content changes retain one coalesced following/reading correction.
Pending questions measure the viewport only when an asked card is actually mounted.
Finite slime bridges animate native translate/rotate/scale properties, avoiding
per-tick custom-property resolution while retaining the same JS pose clock.
Window scroll callbacks use sentinel intersections to skip position reads far
from either edge; browsers without IntersectionObserver retain the coalesced
position fallback. Cover pending-question bring and old-content reading in the
selected visual consumers after changing these shared observers.
Code highlighting tracks completed blocks; ordinary text mutations and automatic
following do not remeasure untouched offscreen code. Newly mounted code, reading
scrolls, container resize, disclosure and theme invalidation still refresh it.
Diagram theme versions retain token-derived rerendering without repeated style
reads on unrelated messages. Cover rich-code, rich-diagram and rich-source.
Thinking/searching plain bodies and printed marks do not allocate a second body
axis for nonexistent independent marks; animated character marks retain that
axis. Every pose has one body and its eyes at the same place on their own sheet; loop periods and phases are unchanged.
Repeated state/drawing geometry uses a 16-entry LRU of inert parsed templates;
each surface gets independent clones and per-instance colour/phase. Do not
reparse identical strips for every member, or retain an unbounded DOM cache.
Pending-question bring invalidates queued rich-scroll corrections immediately
before scrolling the moved card; restoring the target window alone is insufficient.
The native typing window observer starts before earlier-page preparation, so its
maximum includes the 45/65-turn setup as well as typing and reply updates.
Fixed-size clipped slime atlases establish layout/paint containment; motion
periods, sampled poses and the existing visible clipping reserve remain unchanged.
The eyes' turn to the pointer and press/release use native translate/rotate/scale,
retaining their angles, durations, easing and reduced-motion cancellation.
Slime visibility uses a zero-margin viewport observer; unseen atlases do not
animate in a preload band. Restoring visibility uses the retained JS phase.
The transcript's independent 300px earlier-page sentinel remains unchanged.
Typing in a composer also closes a sibling sidebar tooltip. Animated pointer
retargets must not reopen or remeasure it until the pointer actually moves;
keyboard focus must still expose the tooltip. Global listeners retain no host.
Small slime atlases keep a 1.5-avatar clipping reserve with the same SVG units
per CSS pixel, loop samples and timing, guarded by sampled accessory-envelope
checks. Cover slime-gallery, slime-parts and
slime-motion-recovery when changing the reserve or cel coordinate origin.
Eye atlases inherit typed pixel-fit scale, offsets and stroke from their shared
parent. The 576 thinking poses must not each carry the vector face's fitting
class. Keep the same pixel formulas, all poses and periods; cover the gallery,
parts, presence hovers and handovers when changing this shared style boundary.

## Page text is an owner-reviewed draft

R-CARD-11 / R-SEC-05: a sure page gesture never sends an owner message or answers
a waiting question. Both generated HTML send and MCP ui/message append bounded
plain text on a new line in that conversation's composer, preserving existing
words, files and quotes. Each append is a separate undo step, including the page that supplied it. Focus moves to the field. The shared one-line hint reads
`page.composerNote` ("This text came from a page. Review it before sending.") in zh-TW, with English/Japanese translations. It
sits above the message box over an open page (R-PAGE-18) and below the controls in the regular composer.
No success toast or second send button appears. The draft keeps page provenance
through navigation, restart and failed delivery. Clearing or sending it hides the note. Undo a deletion of all the words to restore the note and the page they answer, then Redo to remove both. Complete a slash command after page text, type and undo. The page note stays. Recall an earlier message with Up and the note goes away until Down restores the draft.

MCP success is {status: "placed"}; generated pages receive
{raphaelPage: 1, type: "result", status: "placed"}. Rejected placement is never
reported as sent/placed. Input source, length and rate checks remain. A page's
waiting task continues only after the owner submits the reviewed composer; normal
messages retain their existing send flow. Transcription never auto-submits a page
draft. Leave a conversation, room or side thread during transcription. Return before and after it finishes. The spoken words join the latest draft once, with the page note, files and quote intact. Only an explicit Send starts a turn or answers a question. HTTPS links, tools/call with the existing core gate, resize, retry and frame
carry remain; an open page stays open when it places text (the composer under it holds the words).

Tests: page-card.test.ts, chat-composer.test.ts, composer-drafts.test.ts,
pages/agent-page.test.ts, group-chats.test.ts and owner-questions.test.ts.
Compare page-buy and page-room-draft at matching theme/width: identical note
component, wording, typography, spacing and state. The blank page-product scene
proves the note has no reserved space before a page requests placement.
A page that failed (page-gone) is an empty state of the card, in the preview's place and as tall as it (R-PAGE-02):
`page.failed` ("This page could not open."), what the page said (its fallback text, the member's plain words) in a well, and `page.retry` stand together,
centred in that area with no blank gap, the one place a card's button is not at its right (R-CARD-01). The check measures the
centring, the card's height against a ready one and that the × makes it no taller (a blank gap, or a status beside the title that says the failure a second time, fails it). The × that puts it away (R-UI-117) joins
the heading only while the page failed: a hidden × there would be taken by the shared failure of a link the
page could not open (`cardFailure`), which would be left with no × to put it away. A failed page keeps its words and
× when its line is drawn again, and `page.retry` takes the × away while it opens. The card-shell check requires every ×
in a card's heading to be shown; card-page-close presses the × in the heading, so its image is taken after the card
was put away: the member's reply ends the thread and nothing opens again.

A page open in the conversation's place (R-PAGE-03: shown inside the conversation like an inner display, with the way back at the top left), with no dialog "a page made larger": pressing a page's card, an HTML page's or a report's, in a member's conversation or a room, puts the page where the
thread was (`.ra-stage.is-page`, `page-view.ts`, `page-view.css`). The thread stays laid out under it, `visibility: hidden`, so its place is kept; the composer
stays below. In R-PAGE-08 the page is the whole area beside the sidebar (the details panel folds at once, with no fade, while it stands and comes back with it): the header's centre
is the page's own pill (its mark and title; a room keeps its heading) in place of the member's pill, and its tools hold the one Share button on a report and on an HTML page (the member's share waits). The way back is the round arrow at the
header's top left (`.mb-head-l`, or a room's `.room-picker`): the window edge's soft round 36 px button named `members.panelBack` ("Back"), no word, standing where the status light stood
(the status light and the search bar wait while a page is open). Escape goes back too unless a menu, a dialog, a task's Stop (R-UI-46) or a recording
has it; the composer's draft is never touched. An HTML page has no title row and no frame of its own: the page edge to edge (R-PAGE-10: the whole view's width, no margin, frame or width cap; R-PAGE-11: the area `.pgv-page` runs to the window's foot under the floating composer), and its iframe is the page's own window, as a browser gives one: it fills the area from the window's top edge to its foot and the page scrolls in it (the helper's `height` messages size its card in the thread only); there is no dialog, scrim or ×. A report is the same place with
its own heading, its column and its contents. The same frame is moved there and back (no reload with `moveBefore`; the scene
`page-inplace-back` counts `load` events); going back its preview is at the top again and where the owner was reading (how far the area was scrolled) is kept for the next opening. A page the member
changes (`update_page`) loads beside the one on screen, says how tall it is while it loads and replaces it once drawn, the area keeping its scroll: the
`page-watch` sampler of page-inplace-update and page-inplace-room-update proves one visible page at every frame and the view never shut, and `page-inplace-updated` that the conversation still holds one card, now at the next revision.
What the member answers to a message written under the page shows under the page and nowhere else (the calm thread): its working line while it works (page-inplace-working), then
its opening words across bubbles, skipping tables and code at any depth and hiding an empty line (page-inplace-answered). The whole reply is in the thread, one press of the arrow away. The window tells the core which page is open before it
sends (`pages.viewing`, answered `{viewing}`; the look fixture records them in `window.__look.viewing`), and the core's context says "the page the owner is looking at now: page_id=…" so "here" means it.
Checks: page-inplace (also under the names page-expanded, page-opened-whole and page-library-open) measures the place, the one frame, the absence of any dialog, scrim or ×, the arrow's size, place, name and
surface, the folded panel, the page's pill (and that the member's gave way; a room keeps its heading), Share leading the tools at 36 px level with the arrow, the area against the pane and the sidebar, the page's frame against the view's left and right edges (within 1 px, to the window's right edge) and (R-PAGE-11) the area's bottom and the frame's bottom at the window's foot with the composer standing over it on its own surface, no band in its row (the dock transparent and taking no pointer), nothing painted behind the page (no `::before`, no `--pgv-bg`) and only a measuring `.pgv-foot` in the area, (R-PAGE-15) the composer one line (the permission, the folder and branch and the model are `display: none`; the +, the words, the microphone and any Send or Stop stand in one row; the look checks the pill's 52 px height within 2 px, its 660 px maximum width and its 14 px bottom gap within 1 px) and, at rest, no frame (no corner, edge or clip), the area not scrolling; page-inplace-before/-kept the thread's place, the same frame and no reload; page-inplace-escaped the draft and that nothing was sent or stopped.

A page opened from the member's Library (R-PAGE-08) opens the page itself, with its share button, and not the thread at its reply: the press folds the panel, stands the view with the page's title at once and takes the page's place when its card has read it (`pagesHost.show`, `agent.ts openLibraryPage`);
a page of an older conversation opens that conversation quietly (no turn marked) and the arrow brings back the one that was open, the thread where it was (`TranscriptWindow.snapshot` / `restore`, the scroll) and the panel on its Library tab (`members.foldForPage` / `unfoldAfterPage`, which every open page uses, so a press on the card folds the panel too).
The scenes use the fixture's `libraryPages` (the Library lists the page scenes' pages) and `libraryOlder` (those pages belong to an older conversation of the member): `page-library-open` (HTML page, whole, panel folded), `page-library-scrolled` (the page scrolls in its frame), `page-library-report`, `page-library-back` (the arrow: the Library tab, the thread read higher up exactly where it was, the same frame, no reload: `page-library-kept` on top of `page-inplace-kept`),
`page-library-esc` (Escape does the same), `page-library-older` (`page-library-older-open` / `-kept`: the page's own conversation under it, then the one that was open) and `page-library-share` (`page-library-shared`: one `report_save` with the page's id and no text, a word of where it went, the page still open). The file itself is the core's (`page_file` in `core/src/raphael_core/agent/pages.py`, tested in core/tests/agent/test_pages.py); a look cannot open it, as the core is not there.
`answer-forms.test.mjs` and `page-card.test.ts` hold the same with stubs and the real module. The look fixture's pages (the product page and the news page) mimic the core's helper, scroll and Escape messages included, and
`updatePage(id)` / `answerPageAsk(text)` of the mock (`lookCall` steps) stand for the core changing a page and the member replying.
A link in an HTML page never takes the page's frame away (R-PAGE-21): the helper takes a press on a link the page did not handle and sends `open` with its address, as `window.raphael.open` does, so an https link opens in the owner's browser through the same ask and the page stays; a link to a place in the same page still scrolls there. `page-links.test.ts` runs the helper itself, read from `pages.py`.
An open page is edge to edge (R-PAGE-10: a page opens as an HTML file does in a browser, not in a centred 1280 px frame between two dark margins): `.pgv` takes back the pane's side padding (`--row-edge`; a room's pane has none) and `.pgv-page` has no side padding and no width cap, so the iframe spans the view and the page's own background reaches the sidebar and the window's right edge. The composer is kept (R-PAGE-03: a change is asked for under the page) and, since R-PAGE-11, floats over the page (below); the header floats over the page's head, transparent (R-PAGE-16), and the frame starts at the window's top edge. A report's background fills the view the same way, its column keeping `--pa-colw`. `page-inplace`, `page-base` and `page-report-open` assert the frame's and the report's left and right edges against the view's (1 px), the window's right edge and (R-PAGE-11) the area's bottom at the window's foot with the composer over it; `answer-forms.test.mjs` refuses a page with margins, a page cut off above the composer's row (a strip under it), anything painted behind the page, a composer that keeps its setting-up controls and a composer that is not one row. Run `page-inplace page-inplace-room page-base page-library-open page-report page-dashboard` at 1120, 720 and 1920x1080 in both themes.

A preview that has never become ready keeps its failure across redraws, including a 15 second timeout. Only Retry, a new revision or a changed theme requests it again. Only the latest refresh may replace an open page. Its title reaches the header and the region name when the frame becomes visible. Back, Share and the reading place stay put. Go back while reading a revision or drawing a new theme. The same read updates the preview, or the open page on an immediate return. A failed request or replacement frame keeps the current page and retries on the next change. A side thread gives the page its full width (up to 440 px) and height, with the same floating composer and its own Back and Share controls. Back and thread closure remove the controls and their listeners and leave the room header untouched. The page runs under the composer (R-PAGE-11: the composer is a small pill floating over the page, with no band, row or fade across the page's foot): `.pgv` takes both rows of the stage, down to the window's foot, while the thread hidden under it keeps its own row beside the composer (its place does not move); the dock (`.ra-dock`) stands over the page with no background and takes no pointer, only what stands in it does (the pill on its own `--panel`, hairline and `--composer-shadow`), `--pgv-pill-gap` above the window's foot. page-view.ts measures the dock and the answer line while a page stands (`--pgv-dock`, `--pgv-say`, a ResizeObserver) and `--pgv-under` is the pill's room (the dock, the answer line and a small gap): an HTML page's frame runs to the window's foot (the area has no bottom padding; the area does not scroll, so `100vh`, sticky and fixed parts act in the frame as in a browser, and a page cannot say it is taller and grow its frame) and the page is told the room (`.pgv-foot`, a hidden box of `--pgv-under`'s height that page-card.ts measures with a ResizeObserver; it posts `foot` and the helper keeps it as the root's own bottom padding, so the last line scrolls clear above the composer and the page's own canvas runs under it; `page-card.test.ts` drives the observer), a report scrolls its last line clear of it (the bottom padding of `.rp-scroll`). Nothing is painted behind the page: the window paints no reported `background` (`--pgv-bg`) under the composer's row and the core's document does not paint the page's body with the app's colour, which would show black bands above and below a page's own light theme over the app's dark one (the base style narrows the root, so that body is a strip of the column's width); the helper reports no background and `document()` leaves the body alone (R-PAGE-10). The answer line (`.pgv-status`) shows the 19 px face of the speaker whose working line or reply it quotes, even on an immediate reply. It floats just over the composer on the composer's surface and takes no pointer. The check `page-under-composer` (scenes page-end, page-report-end, page-room-end, page-inplace-reply-end) reads the page to its end with the wheel (`frame-scroll` turns the page in its frame or a report; `frame-expect` waits for the page's own scroll) and asserts the area at the window's foot, the pill over it with no band and as one row, an HTML page's frame bottom at the window's foot (its own last line is `page-band`'s, below) and a report's last section clear above the composer and the answer line with at most a gap's room past it, an HTML page's area not scrolling, and `elementFromPoint` on the composer the composer's, beside and under it the area's or the report. `page-inplace`, `page-base`, `page-report-open` and `page-inplace-working`/`-answered` assert the same placement at rest. The look audit (R-UI-145, audit.mjs `coverOf`) lets the pill stand over what has scrolled under it, as the header's row (R-TOP-01), and still judges a control of the pill: before this, a report's tabs under the composer failed page-report.

R-PAGE-18 (every page the same; the compact composer; the contents box) and R-PAGE-19 (no stutter): `pageUnderComposer` in checks.mjs, which every page scene runs (`page-inplace`, `page-inplace-room`, `page-light`, `page-end`, `page-report`, `page-report-end`, `page-library-open`, `page-dashboard`), holds the composer over a page to the pill: the +, the words, the microphone and any Send or Stop in one row (28 px round buttons, 18 px icons and a 16 px Send glyph), the permission, folder, branch and model away, as tall as `--pgv-pill-h` (52 px, within 2 px), no wider than `--pgv-pill-max` (660 px), its foot `--pgv-pill-gap` (14 px) above the window's foot (within 1 px), centred over the page, fully rounded with a 1 px hairline, the + and the composer actions on its last line. `page-pill-draft` (in `page-inplace`) types a long draft: the pill grows upward past its token with its foot in place and its buttons on its last line, and the words scroll within the input past five lines (R-COMPOSER-RICH-13). It also holds that no element of the app paints a band or fade across the page's foot (an edge-to-edge element within reach of the foot that is not the page, the pill or the answer line, with a colour, gradient, mask or backdrop of its own), and `page-band` that the helper draws no fade at the foot (one fade, at the head). A report's checks hold the pill inside its column and the contents box between the summary and the first section (`page-report`, `page-document`: a bordered box as wide as the page; `page-dashboard`: ten links above the sections at every width, never a column beside them). The unit tests `page-view-global.test.ts` open a page and a report in a member's conversation and in a room and compare them, and read the stylesheets for any rule keyed to the kind of page; the stutter is guarded by `test_scrolling_a_page_never_reads_the_style_of_every_element_of_it` (core) and by the source checks of `page-view-global.test.ts` (no scroll listener of the window's on a page, a chart's pointer once a frame, a report laid out once when it opens). A drag of files that enters a page's own frame is relayed by its helper and raises the drop surface over it (R-ATTACH-03, `page-card.test.ts`); a native drag from another program onto a page is checked by hand in the app.

```powershell
`page-window-sized` opens a page whose side column is one window tall plus its padding and holds its frame still: on main's helper it grew without end (R-PAGE-12).
`page-rail` (R-PAGE-10, R-PAGE-16) opens a two-column page (a sticky rail one window tall, its buttons at its foot with `margin-top: auto`, beside a long article; fixture `pageRailHtml`) and scrolls the article inside the page's own window: `checkFrame` `page-rail` asserts, in the frame, that the rail stays at the top and as tall as the window and that both buttons are in the window at the rail's foot, and the app's check `page-rail` asserts that the frame fills the area from under the band to the window's foot, under the composer, and the window paints nothing behind it. A rail's buttons at the window's foot stand above the composer: the helper moves a fixed or sticky part clear of the composer and the header (R-PAGE-16).

R-PAGE-17 (the window's buttons, the fade, the column that reaches the foot): `page-band` now also reads the window's first button at a corner of its cell and holds the ink's contrast with what is behind it to 3 to 1 at least (in the dark app over a light page main's light ink read 1 to 1), asks `checkFrame("page-band-measure")` for the page's ground (`image`: a gradient or picture, the one colour its root or body paints) and for the helper's one layer, at the head (`[data-raphael-fade]`: fixed, no pointer, the first colour of its gradient is the page's own, its last is clear), and holds the tone the window was told (`data-page-tone` on the root) to the luminance of that ground (light above 0.179; mixed with no fades for a picture). The header's row between the buttons is sampled at the page's top and at its end: read to its end, the page shows the page's colour there, never the app's words. `checkFrame("page-tall-reach")` (step `frameCheck`) asks every sticky or fixed column as tall as the window (60 percent or more) that has stuck at the window's top whether it ends at the window's foot: `page-window-sized` (scrolled to the end by the wheel) and the new `page-rail-end` (the rail page read to its end, with `pageCovered("stuck")` and `pageBand("end", "right")`, the right side being the page's own colour beside the rail) run it; on main's helper the rail ended 134 px short at 720 and 171 px short at 1920. `answer-forms.test.mjs`' fixture has no window buttons, so the host check on their plate (`page-inplace`: none over a page of one tone, the pill's surface over a mixed one, the ink dark on light and light on dark) is read from the real scenes. The palette check (`npm run verify`'s contrast) holds `--caption-ink-on-light` against white and `--caption-ink-on-dark` against black at 4.5 to 1.

`page-light` and `page-light-end` (R-PAGE-10, R-PAGE-11, R-PAGE-15; fixture `pageReadingHtml`, flag `pageReading`, served through the core's own `document()`) open a tall reading page that paints its root (`html{background}`) and has a theme of its own, switch it to its light theme with a real press on its button (`frame-click #theme`), and read what the screen shows. `page-band` (driver action `pageBand("top" | "end")`, page-band.mjs, unit-tested by page-band.test.mjs) reads a real capture at three places, in window pixels: above the page's first line (inside the body's width, from the top), below its last line (read to its end), and the window's last row beside the composer; each must show the colour the page paints (its root's, else its body's, read in the frame by `checkFrame("page-band-measure")`), within 3 levels per channel, and the page's last line must end above the composer. Both scenes fail at all sizes if the body is painted black (dark app) or white (light app) over the page's own light colour, or if the page's last line stands under the composer. `page-light` also runs `page-inplace` (frame from the window's top edge to its foot, header transparent, composer a small pill) and `page-covered`; `page-light-end` runs `page-covered` and `page-under-composer`. The header (R-PAGE-16) is transparent over the page, its three buttons on their own surfaces and the window's buttons with no plate, in the ink the page's tone asks for (R-PAGE-17); `page-band` also reads the header's row between its buttons (page read from its top) and the room above the first line below the head room the page was told; `page-inplace` asserts the frame at the window's top edge, the transparent header, the measuring `.pgv-head` and the window's buttons' surface (answer-forms.test.mjs refuses a header with a surface of its own and a frame that starts under it).

`page-covered` (driver action `pageCovered("top" | "end" | "stuck")`, page-band.mjs, checks.mjs `checkFrame("page-covered")`) measures the composer, the answer line, the header's buttons and the window's own in the frame's coordinates and asks the page which of its pressable parts (links, buttons, fields, `[role=button]`...) stand under them: a part fixed or sticky to the window (itself or an ancestor) is judged against all of them whatever the end, a part of the normal flow only against the header at the page's top and the composer at its end. On main's helper `page-rail` fails it at every size (the rail's buttons stand under the composer: `button#copy` 203 x 43 px under the composer at 720); the helper now moves a fixed or sticky part that reaches into the head or the foot clear (a part as tall as the window as its own padding, a smaller one by its edge), and `checkFrame` `page-rail` asserts that the buttons stand above the room the composer keeps and the rail's first words below the header's buttons, once the rail has stuck. `page-end` reads the base page (which paints nothing of its own, so it is judged against the area's own colour behind it) the same way. The news and product pages of the other scenes are raw fixtures without the core's helper, so they are told nothing of the composer's room and have no `page-band`.

npm run look -- page-inplace page-inplace-room page-inplace-working page-inplace-reply page-inplace-reply-end page-end page-room-end page-base page-base-table page-base-end page-window-sized page-rail page-rail-end page-light page-light-end page-report page-report-end page-library-open page-library-scrolled page-library-report page-dashboard page-document --theme both --width 1120,720,1920x1080
```

Over an open page the compact composer shows the same recording controls. A voice draft stays on the page until sent (R-VC-04, see [Dictation](dictation.md)).

A page in the conversation is a card of one fixed height, not the page shown whole (R-PAGE-02): a whole page (a
daily-news page, about 470 px wide and more than 700 px tall) with its own scrollbar and working buttons would fill the window with one
page. The card is its title row and the top of the page as a preview of `--h-page-peek` (styles.css, 160 px at
720, 1120 and 1920; the card is 235 px tall at every width), clipped, with no scrollbar, faded into the card's surface over its last
56 px (no light edge in the dark theme), and a bare expand icon in the fade's corner. The frame behind the clip keeps the height the
page says (`--pg-h`) so the page never scrolls behind it, and it is `inert` with no pointer, so nothing in it can be pressed, focused
or scrolled and the thread scrolls over it. The preview is the card's one control (`role="button"`, one Tab stop once the page is
ready, named by `page.open` ("Open “<title>”") in all 15 locales); pressing it or the title row, or Enter or Space, opens the page made larger
in the conversation's place (above), where the same frame is not inert, scrolls and its buttons work; going back puts it in its card again. A loading or failed
card is as tall (a pulsing well; the failed empty state at the same height, its words and `page.retry` centred), so a change of state moves nothing.
Since a page in its card takes no press, the scenes that press inside a page (page-buy, page-send, page-expand-place,
page-room-draft, owner-card-room-page) first press the card (`larger` in scenes/pages.mjs). Scenes: page-collapsed (the owner's
case: a 900 px page, `pageNews`), page-collapsed-room (the same in a room), page-collapsed-two (two pages in one thread, equal
heights), page-collapsed-press (the press, then page-opened-whole: the frame far taller than the preview, not inert, in the place of the thread
with no ×) and page-collapsed-key (Tab/focus then Enter); the checks page-card and page-collapsed measure the preview's height against
the token, the frame's height against what the page says, the inert frame, what stands under the pointer, the control's name and
focus, the fade's colours against the card's surface, equal card heights and no sideways overflow. The look fixture's pages follow
the theme they are opened in (as the core's helper tells a real page), so the dark captures show a dark page. What a message can
embed: only a page's frame is shown at any height; a PDF keeps its fixed height with its own `agent.expandPdf` ("Expand"), the YouTube player is 16:9,
pictures and videos are at most 300 px, diagrams, tables and code blocks keep their own size rules, a report is a link card, and the
computer's screen card is 16:9 with no pointer: none of these changed.

A page that cannot draw says so (R-PAGE-13). A member's daily page that loads a Google Fonts style sheet in its head would stand as an
empty grey box under `cards.ready` ("Ready"): with the font host silent the page paints nothing and its frame never fires `load`, the only thing
that takes the card out of its placeholder (`loading`, no paint, no height). The helper (`_HELPER` in core agent/pages.py)
lets a style sheet hold the page back for three seconds, then puts it back with a media no screen matches, which takes its own
media once it has come (measured: the page draws at about 3.5 s; with a host that answers after 5 s the style sheet applies then).
The card (`page-card.ts`) is ready on the page's first message or its `load`, whichever is first; a line drawn again while the page
is on its way stays the placeholder; and a page silent for 15 seconds (`DRAW_MS`) shows "This page could not be shown." (`page.notDrawn`, all
15 locales) with `page.retry` and no status beside its title, and stands after all if it draws later. page-card.test.ts and core
tests/agent/test_pages.py hold it; no look scene covers a silent host yet (the look fixture's pages are `data:` documents that
load nothing from elsewhere), and the real app with a silent font host was not run.

A script from another host in a page's body held the page back the same way: a daily page loads Chart.js from cdnjs in its body, and
with that host silent the page drew its first lines but its helper waited for `DOMContentLoaded` and sent no height, so the card stood
grey for 15 seconds and then said it could not be shown (reproduced in Edge with the core's own document and cdnjs mapped to a local port
that never answers: no message in 16 s). The helper starts measuring once the body exists (a `MutationObserver` on the root until
`<body>` comes), and sends its first height as soon as the body has laid out something (measured: 0.38 s with the same silent host).

The matrix below covers both themes at 1120, 720 and 1920x1080:

```powershell
npm run look -- page-product page-buy page-send page-expand page-expand-place page-gone page-room-draft page-collapsed page-collapsed-room page-collapsed-two page-collapsed-press page-collapsed-key page-inplace page-inplace-back page-inplace-esc page-inplace-update page-inplace-working page-inplace-reply page-inplace-room page-inplace-room-update owner-card-room-page card-page-close --theme both --width 1120,720,1920x1080
```

Compare page-gone with card-mail-failed (body line over a well) and card-connect-failed (body line, retry) at the
same theme and width: the same status, ×, body line, well and retry button, at the same places.

Use judge on this same run when its prerequisites and network are authorized.
Offline fixture/browser evidence does not prove native MCP/provider transport.

## Report pages

R-PAGE-01. A member can bring all the members' facts together in a report inside
the app. A report
is a page of the existing page system (core `agent/pages.py`): the same `pages` row, revisions,
turn card list and `update_page`, with no migration. The member gives `report` to `show_page` or
`update_page` instead of `html`; core `agent/report_page.py` checks it (kinds `findings`, `table`,
`team`, `text`; lengths, member ids, node ids, secrets) and keeps it as the page's `tool_input`,
with a plain HTML rendition in `html`. `pages.open` returns the checked content and starts no
loopback host. A report from background work shows its card and does not wait for the owner.
The core stamps `as_of` (ISO text, never 13 digits of milliseconds, which can pass the card check).

- **Read tool.** `team_work` (core `members/team_work.py`, T0, owner's private chat only) gives each
  member's role, finished and failed work in a 1–30 day window, unfinished work, what waits for the
  owner, routines with their last run, outputs (member deliveries, verified artifacts and pages,
  never the owner's uploads) and hand-offs both ways, in the owner's time zone, capped, with
  secrets redacted when their match starts in the visible text. Text fields show up to 120 characters
  after collapsing whitespace. The scan reads that prefix and 128 more characters, and checks only a
  matching continuation when a visible credential may extend farther (R-PERF-31).
  The page says it states recorded facts only; the tool says to write only these.
  Compare one handoff with two of the same title in the digest and `team_work`. `home_digest._ended` counts each task once, excluding its companion exchange. Check `core/tests/members/test_setup_chain.py`.
- **Link card.** In the reply, after the member's words: the same `.btn.attachment-file` card as a
  file a member made (73 px high, at most 356 px wide, on a ground 3% of the text colour over `--rise`), the Lucide `file-chart-column` icon (`report`), the
  title and `page.kind` ("Page"). No frame, no expand control.
- **Open.** The card opens the report in the thread's place (`.ra-stage.is-page`): the thread
  stays laid out and hidden under it, so its scroll is kept; the composer floats over the page and the
  owner can ask for changes. Sending leaves the report open. Use the header's back arrow at
  the top left and its one button stands in the header's tools at the top right (below). Like the
  thread it stands for, the report's column starts and ends where the composer does (R-UI-45;
  `.rp-scroll` takes `--pa-dock-x`, `.rp-doc` `--pa-colw`; the contents become a right column once
  the column is the full 960 px). Opening another conversation or removing the card closes the report.
  Going back returns focus to the card. A changed revision is drawn again where it was read. A contents link places the section title below the header fade at the scroller's top padding, without animation under reduced motion.
- **`page.report.share`** ("Save as file"; the report is saved as a file, not opened in the browser or copied as text).
  It stands where a thread's share stands: `page-view.ts` puts the open page's `action` first in the header's `.ra-tools`, the same
  36 px soft round button, with Lucide `file-down` (`fileDown`) and the name `page.report.share` (it has no
  words of its own, so its tooltip repeats nothing). The member's share (`share`, the arrow out of a
  box) is `display: none` while a page is open. A member's HTML page can be saved with `pageSave`. An MCP page has no save button.
  For a report, a press saves one HTML file of the app's own drawing (`reportFile`), with its policy
  first (`default-src 'none'`, nothing in it runs or loads), the theme's words for light and for a
  dark screen (white on paper), the table with every row and no tabs, the team drawn at 704, 480
  and 300 px with the one its page width holds shown. The shell's `report_save` gives it to the
  core's `pages.export` (the window may not call it, so no folder comes from the window): only a
  report page, only that drawing's elements and attributes, links within the page; the file is
  named after the page as Windows takes a name, `(2)` and on, never over a file, in `nav.settings` › `settings.paneGeneral` ›
  member's work folder, or Downloads when that destination is unavailable. The shell selects it in File
  Explorer, which shows it, so no toast says where it went (a failure: `page.report.saveFailed`, "The file couldn't be saved. Try again.", R-TOAST-01),
  and the report stays open.
- **The share card** (`conversation-share`): the member's share opens one row, `template.copyTitle` ("Create a copy") and what
  follows it, whose mark is the member's own face twice (`.share-faces`: 20 px behind and above at
  45 %, 24 px in front; each drawn at its own whole size, never scaled, R-UI-63), with no presence
  and no stock icon. The card hangs under the button, right edges together.
- **Page.** Title (`--fs-h1`), `page.report.asOf` and `page.report.facts` ("Data as of <date time> · Recorded facts only"), `page.report.contents` ("On this page"; a row under
  the title; a sticky column at the right once the report's column is 960 px wide). Findings: a summary box
  (`--panel`, info icon) and rows with a status word in the theme's own colour (`--ok`,
  `--warn`, `--err`, `--text-3`; the member's own word or the window's: `page.status.running`, `page.status.done`, `page.status.pending`,
  `page.status.waiting`, `page.status.blocked`, `page.status.paused`, `page.status.failed`). Table: tabs (`tabs()` nav, plain) for its groups when there are
  two or more, an extra status column, the member's colour dot on its row; below 560 px each row
  reads as column name and value. Team: boxes in rows by who hands work to whom (cycle-closing
  arrows go up), each with the member's slime colour down its left edge (the owner and others
  grey), right-angle arrows with labels that cover no box and no other label, then notes such as
  重複 and 缺口. Everything is the member's plain text, escaped; no model markup or script runs.

How to get to it: open a member's conversation; ask for a report on the team (the member reads
`team_work` and calls `show_page` with `report`); press the card in its reply.

```powershell
npm run look -- page-report-card page-report page-report-team page-report-tab page-report-close page-product page-buy page-send page-expand page-expand-place page-gone page-room-draft owner-card-room-page dataset-chart --theme both --width 1120,720,1920x1080
```

page-report-card checks the file card, its words and icon, and that nothing opens before a press;
every open report scene that the report's column is the composer's and share ends at its
right edge, with no × (the header's arrow, the same as an HTML page's, goes back); page-report the composer below, the date line, the contents, four status colours, the
fade, share (36 px, clear of the title) and the conversation header's share
hidden; page-report-team that the contents bring the team to where the title stands, five boxes
and six labels overlap nothing, five colours, the names from the roster and the notes;
page-report-tab the group filter; page-report-close (the header's arrow) the thread, the scroll, the focus, the arrow gone and the
header's share back.
The page scenes are the consumers of the shared page card and host (`mountPages`, the room
composer's send). Compare the link card with a member's file card (`dataset-chart`) at the same
theme and width: same component, size, surface and type.

Share alone (every state of the report view, whose top right it fills alone, and its saved file; the link
card, the page card and its host are untouched):

```powershell
npm run look -- page-report page-report-team page-report-tab page-report-close page-report-share page-report-file page-report-file-team --theme both --width 1120,720,1920x1080
```

page-report-share checks one `report_save` of the page on screen, a file that starts with its
policy and holds no script, button or tabs, its title, three drawings of the team, both themes'
words and the page's own rules with no tag in its style, no toast (R-TOAST-01), and the report
still open. page-report-file and page-report-file-team are scenes marked `file`: the `saved-file`
step opens what was saved on its own (a blank page given the file; it is also kept as
`saved-report.html` in the run), so the runner's app checks stay out of it and the audit treats a
document that scrolls as a whole as its own scrollport. They check the policy, nothing of the app,
the title, the reader's theme (`prefers-color-scheme`), no sideways overflow, one drawing of the
team that fits its column; the file's date line, contents, four status colours and every table
row; and that its contents link brings the team up with five boxes and six labels overlapping
nothing. Compare share with the conversation header's share (`.ra-tools`, page-report-close) at
the same theme and width: same component, icon and size.

Tests: core `tests/agent/test_pages.py` (report store, open, update, refusals, the card-number
time; the saved file's folder, names and refusals), `tests/agent/test_owner_questions.py` (no
background wait), `tests/members/test_team_work.py` (projection, window, caps, privacy, time zone,
the harness end to end); `app/src/main/report-page.test.ts` (escaping, contents, statuses, tabs,
diagram layout invariants, open/close/refresh; the file, its style, the theme's words, share);
`app/src-tauri/src/commands.rs` (the window may not call `pages.export`). The fixture proves
drawing only; a real member turn on a real model, the core writing the file and File Explorer
selecting it are the native boundary.

## Daily overview: figures and charts on a report

R-PAGE-04, R-PAGE-05. The app opens on Raphael's conversation, and a daily overview a 07:00 routine of Raphael's sends there
holds weather, schedule, investments, projects by status and owner (a stacked chart) and
the members' work, as one page with every common kind of chart. The page's
secret check passes two ordinary links on it (a weather forecast address and a press release address).

- **Kinds.** A report section `stats` (core `report_page._stats`; app `report-chart.ts statsHTML`):
  up to six tiles of name, value, unit, change (`delta`, arrow by its sign, text colour), note,
  sparkline (`trend`) and status word; rows of equal length (`data-cols`, two under 520 px or in a
  half section). A section `chart` (`_chart`, `chartHTML`): `line`, `area`, `bar`, `stacked`, `hbar`,
  `pie`, `donut`; `labels`, up to eight `series` (`values`, `name`, `member_id`), `unit`, `note`.
  Any section may take `span: "half"`; `halves()` pairs two in a row, side by side at 640 px of page
  and wider; with no span anywhere (the live runs' pages gave none even when told), two charts in a
  row of at most twelve labels each pair the same way. More than six titled sections: the contents only beside the page (`data-many`).
- **Drawing.** Percent layout and a stretched SVG with `vector-effect: non-scaling-stroke`, so the
  same markup is the app at every width and the shared file (`preserveAspectRatio` is the one
  attribute the core's file list gained). `--chart-1`…`--chart-8` (styles.css, both themes;
  check-palette reports their contrast), member colours only when every series is a member.
  Single-series columns write every value and draw no axis; otherwise at most five round ticks.
- **Pointing.** `mountChartHover` (report view): `.rc-tip` in the app's float, crosshair and points
  on lines, the column on columns, the row on bars, the part on a pie; arrow keys on the focused
  plot (`role="img"`, named with every value) do the same. Move directly from the project columns to the lines and back. Only the active chart keeps its marks and values.
- **The secret check.** (R-SECRET-01) Nothing is a key for how it looks:
  `memory/scan.py` `find_secret` finds credentials and payment secrets only (see "Only credentials are secret"
  below); card numbers begin with 2–6. `agent/pages.py` `_readings`: embedded binary
  files and integrity hashes are set aside, embedded text is decoded and read.
- **HTML pages** get the app's theme words (`pages.py THEME`, `page-theme.test.ts` keeps them equal
  to styles.css) and may load chart libraries from the three CDNs; `connect-src` stays `'none'`.

How to get to it: in Raphael's conversation, ask for a daily dashboard of the members' reports
(or let the 07:00 routine send it); press the page card under its few words.

```powershell
npm run look -- page-dashboard-card page-dashboard page-dashboard-projects page-dashboard-lines page-dashboard-lower page-dashboard-file page-report page-report-team page-report-tab page-report-file page-report-share page-report-close --theme both --width 1120,720,1920x1080
```

page-dashboard-card checks the routine's few words and the link card; page-dashboard ten sections,
every tile and chart part inside its section, no chart word over another, no cut word, the three
pairs side by side where the page is 640 px wide and stacked where it is not, the tiles' values,
arrow and sparkline, the area's last value and the rain columns' values and heights;
page-dashboard-projects the stacked totals 14|6|22|92|0, the legend in the chart colours in order,
one rounded top per column and the box of 等待回覆's owners and total inside the page;
page-dashboard-lines the gap (four stretches, three end dots), the crosshair and the box;
page-dashboard-lower the ring's whole, unit and shares, the bars' totals and lengths and the members'
routines; page-dashboard-file the same in the saved file, with nothing to run, focus or float. The
report scenes are the consumers of the shared report body (its grid and contents).

Tests: core `tests/agent/test_pages.py` (the dashboard kept, every chart refusal, the links,
pictures, libraries and times that are not secrets, the keys still refused, the theme words);
`tests/memory/test_scan.py` (addresses, IDs and hashes that are not secrets, credentials in links, millisecond times);
`app/src/main/report-chart.test.ts` (ticks, labels, tiles, every chart kind, colours, the arrow
keys); `page-theme.test.ts`; `report-page.test.ts` (the file's elements and attributes).
Native boundary: a real Raphael turn on a real model building the page and the routine is proven
in an isolated core (`RpcDriver`, Codex CLI); the owner's own build and data are not touched.

## Only credentials and payment secrets are secret

R-SECRET-01, R-PAGE-05, R-REACT-01. `find_secret` does not read an NHK news address (`news.web.nhk/newsweb/na/nd-20261114de75840`) as a token, so `show_page`
accepts study pages with such links; only passwords, keys, tokens, card numbers and PINs and bank accounts are secret.

- **What is secret** (`memory/scan.py`): the known key shapes; a value given to a word for a key or a token; the value of a word
  for a password, PIN, one-time code or CVV; a card number (Luhn); an IBAN (check digits) or the digits a word for a bank account
  gives its number to. **What is not**: an address, an ID or a number inside one, a hash, a file name, article text, a national ID
  number, a Chinese or Japanese sentence about a password. No string is a key for its look.
- **Where it applies**: memory writes and the prompt-time check, `show_page` and `update_page` (title, html, fallback, tool data),
  report text, summary and links, notes, skills and tool transcripts (`redact_secrets` → `scan.redact`), screen teaching, a
  template's findings, the owner-private team report. The guard against steering a model (`find_injection`) is for a memory's write
  and read only; since this rule it lets a link with a query string and a plain picture through. Unchanged: the gate on a recipe that
  is passed on (`template_author.py PRIVATE`), a skill folder's secret-looking file names, the vault.
- **Check**: `pytest core/tests/memory/test_scan.py core/tests/agent/test_pages.py` (the NHK addresses, every other address shape, the
  credentials that stay refused, a page of the owner's N1 study content through `show_page` end to end and a report with the same
  links). Native boundary: a real member turn on a real model writing a page with news links.
- **Language of a reaction's question** (R-REACT-01): `reaction_prompt` names the window's language and puts the task after the
  persona; `test_the_question_about_a_reaction_is_in_the_owners_language_whatever_the_member_teaches` reads the system prompt of a
  Japanese-teaching member. Not proved: a real model choosing the language.

## Pages that read as documents

R-PAGE-06, R-PAGE-07. A page reads as a document (a Tokyo list: a 32 px title, one line of summary, an
「On this page」 box, a blue note with an icon, a dropdown 「區域」 and category tabs over a wide table with figures at the right
and a column of links).
Two halves of the page's own drawing carry this; how a page opens and its frame are separate.

- **HTML pages.** Core `agent/page_style.py` `BASE`, injected by `pages.document` after the theme's words and before the page's own
  style, for the pages a member writes (not a plugin's). Type (15 px on 1.6; h1 32, h2 22, h3 17), the root at most 1120 px and
  centred with a gutter, tables (header on the surface, hairlines, round corners, `.num` at the right; under 720 px the table scrolls
  inside itself), links, code, quotes, lists, plain controls; the classes `.callout` (`.info` `.warn` `.ok`), `.toc`, `.chips`,
  `.cards`, `.kpis`. All of it in `:where()`, so a page's own rule wins; only the theme's words; no address. The tool names the
  classes in one clause.
- **Reports.** `summary` (one line under the title, in place of the date and the promise of recorded facts, which stay the default);
  the contents as a box with a list (`.rp-toc`, a column beside a 960 px page); a `callout` section (`.rp-note`, tone and icon from
  the icon set's `alert`, `success`, `info`); table cells that are `{text, url}` links (`a.rp-link`, https only, opened by
  `open_external_url`), a table `filter` (a `.sel` dropdown, `openMenu`, with the group tabs through `showRows`), columns of figures
  at the right (`data-num`) and of short words on one line (`data-short`); 100 rows and 160 characters a cell. The saved file has
  neither dropdown nor tabs, and its links stay links (core `checked_file` takes an https `href` and `rel`).
- **Tool words.** About 25 words on show_page for the base classes and in REPORT's description for the new fields; the lengths the
  checker already refuses on left the schema, and the three copies of the status words became one, so the default prompt's budget
  (`test_management_discovery.py`) holds.

How to get to it: in a member's conversation, ask for a list or comparison with filters (the member gives `report` with `summary`,
`callout`, a table with `filter` and link cells, or an `html` page that uses the base classes); press the page card.

```powershell
npm run look -- page-document page-document-menu page-document-filter page-base page-base-table page-base-end page-file-card page-file-open --theme both --width 1120,720,1920x1080
```

page-file-card and page-file-open show the base page, or any page named by `LOOK_PAGE_FILE` (a page a member wrote, read from a copy of the owner's data), in the app's real frame: wrapped by the real core, in both themes and every width. The owner's page never becomes a fixture. A page from elsewhere may ask for fonts the look blocks; that request is the only failure to expect.

page-document checks the large title (31.9 px, 26.4 under 640), the summary in the text's colour with no promise, the contents box (a
list down the page, a box as wide as the page, or the column beside a 960 px page), three notes in three tone colours with the
heading in the tone, a dropdown named 區域 and eight tabs, two columns of figures at the right, twelve links in the theme's blue
underlined, nothing wider than the page; page-document-menu the nine values hanging from the dropdown, whole on screen;
page-document-filter one row left by 原宿 and 經典名勝 and the tab chosen. page-base runs `frame-check` (`checkFrame`, inside the
page's own frame) for the measures of the base style in the frame's theme: the page's colours, 15/24 type, the sizes of h1 to h3 and
the page's own h3 winning, a 660 px line, a table with its outline, header and rows, `.num` at the right, links, the notes' tint
and marks, the boxed list, tabs, cards in as many columns as fit, tiles, quote and code, and a table that is a block that scrolls
at 720 px or less; page-base-table and page-base-end read the same page down to its table and to its end. Their pages come from
the core itself (`runner.mjs pageBaseDocuments` calls `agent.pages.document` for each theme), so a scene sees what the owner's
page gets. Check page-document at 1920 for title, summary, box, note, dropdown, tabs and table in the same
order, and compare the page-document note with the findings callout (`page-report`), the dropdown with the connection page's
`.sel`, and the link colour with the conversation's.

Tests: core `tests/agent/test_pages.py` (the base style's order, selectors, words and measures; the classes the tool names; the
summary, callout, links, filter and limits, every refusal; the file's links); `app/src/main/report-page.test.ts` (summary, box,
notes, figures, links, dropdown, file) and `page-theme.test.ts` (the base style reads only the theme's words). Native boundary: a
real member turn on a real model writing such a page is not proven here (no model call was made); the fixture draws the pages the
checker keeps.

## Diagnostic credential security

R-SEC-LOG-01: core/tests/test_security_redaction.py covers complete quoted passwords,
escaped quotes/backslashes, Basic auth, JSON-escaped known secrets and overlapping
secret values. Select the existing agent/cli, test_cli_failure_detail.py,
test_failure.py and test_failure_kinds.py consumers. native_diagnostics shares
failures.scrub, retaining bounded readable causes without copying private fragments.
This core-only change does not alter calm-thread presentation or require look/judge.

## Where recording is visible

Check that the visible box and corner emblem exchange the recording indication as the window loses focus
and regains it, or the box goes out of view and returns. The shell uses `dictation/composer.rs` for
the channel and the emblem (R-VC-04). See [Dictation](dictation.md#recording-in-a-message-box-and-on-the-desktop)
for the native tests. The sidebar drag between rows shows one insertion line.

## Setup and sharing cards in the conversation

The panel's `members.setUp` and share send an intent into the member's conversation (chat-ask.ts). The member answers with
cards there: a bot token card (secret-card.ts `platform`: where to make the bot through a fixed link, Slack's scopes
as code, one masked field, the token straight to the vault), a pairing card for someone messaging that bot (code,
Allow first, then Deny; `messaging.pairing.answer`) and a template card (what it brings, each routine with its schedule, and what was left out with why, R-STORE-09, no face; Save file and View contents on the core’s snapshot, or Copy link when the service is available; a key inside stops saving and sharing). chat-cards.ts draws the last two.
Close the bot setup card during work. Check the neutral status, one closure notice and the next unrelated action. Save instead and compare the completed state.

```powershell
npm run look -- chat-setup-cards chat-pairing-allowed chat-pairing-bottom --theme both --width 1120,720,1920x1080
```

## Complete replies and envelope boundaries

R-UI-50 overrides the R-AG-PARITY-03 report length: every authored message and paragraph
reaches the owner, parent, task storage, follow-up, platform chat and voice transcript.
Long replies split at paragraph boundaries. A heading or a paragraph ending in a colon stays
with what it introduces, even if the combined block exceeds the size limit. Code blocks stay whole.
Only a whole JSON object, or one whole fenced object, is a reply envelope; quoted JSON
inside prose stays authored content, and so does a written CLI turn that is one fenced object
with nothing but `text` (R-TEXT-12). Detail holds receipts only. Room cards retain their
600-character boundary (R-ROOM-07/R-AG-02); the closed colleague line remains R-UI-72.
Written CLI turns use the same strict boundary in private, room and background storage:
only a whole object with text/messages and no keys beyond text, detail, prefix and messages
is unwrapped. Text/detail/prefix must be strings and messages a list of strings. Other keys,
nested data, mixed prose and authored code remain literal; envelope contents are not recursively
unwrapped. CLI worker prompts request plain text for both Raphael and members, while API
worker prompts retain their JSON contract. core/tests/agent/test_reply_envelopes.py
and core/tests/background/test_room_cli.py exercise real foreground and room storage boundaries.
Offline coverage: core/tests/agent/test_full_replies.py, tests/background/test_full_results.py,
tests/messaging/test_wiring.py and tests/members/test_events.py.
Window integration must verify full reply bubbles and the selected reply-split-bubbles,
handoff-group-done and bot-exchange-expanded scenes in both themes at 1120,720,1920x1080,
then judge that same run. The core-only part claims no visual/native acceptance.

## Conversation-following pairing and authored language

R-PAIR-01: Telegram, Slack and Discord pairing belongs to the owning member's private conversation,
including identity 0. A late code creates a done assistant turn with source messaging and route pairing.
A new code replaces the pending card (same card and turn ids) and revokes the previous code;
approved, rejected and expired states update in place. After a terminal card, another code opens
a new turn. Reconnecting an existing bot shows any pending card in the requesting conversation
and never opens a token card, including when receiving is off. Panel rows keep switch/details;
other removal/disconnect actions go through conversation tools and existing owner approval.
Migration 71 changes the account and pairing anchors from secret-card ids to turn ids.

R-AG-LANG-01: Authored speech follows an explicit language preference in the speaker's persona or the owner's
instructions or saved profile, then the owner's latest message, then the named UI locale (R-LANG-01 and R-LANG-02).
Greetings, the tour and their question cards use the explicit preference or the interface fallback. A member saves
lasting changes through `member_update`. The fixed reply kinds (`REPLY_KINDS`) still render as localized prefixes.
Localized context such as a weather result or a memory mark follows the conversation's words. Dictation language
is configured separately.

R-LANG-05: the notes a CLI brain writes between its tool calls (progress lines, thinking, and the update owed after two minutes) are shown only in the owner's language, read from their own words (`AgentService._words_language`, never the interface's); a note in another script is dropped and the step keeps its label, the answer is never held back. The CLI is told once that its notes use that language unless the speaker or owner specifies another (`language_rule`). Not a `look` matter (no screen changes); `core/tests/agent/test_interim_language.py`. Not proved: a real model obeying the sentence (the filter is the guarantee), and an API-brain turn (`NarratedLoop`), which this did not touch.

Offline coverage: core/tests/test_pairing_language.py, test_chat_setup_share.py,
brain/test_db.py, agent/test_persona.py, agent/test_answers.py,
members/test_personality_prompts.py, members/test_model_greeting.py and
background/test_personality.py. Fake channels/providers/CLI drivers only. No full core suite, live/provider, native, audio or visual acceptance is claimed.

Window handoff: consume existing agent.turn invalidations and agent.history.list turns[].pairings
even when question/text/messages are empty. Refresh old and new turn ids after reconnect relocation.
Pending setup hint uses turns[].secrets entries with platform and secret bot_token in pending/failed
states. The app integration is checked by the
selected chat-setup-cards/chat-pairing-allowed matrix at both themes and 1120,720,1920x1080,
including contact/full-size review and judge on the same run.
Window: conversation.ts visibleTurn shows a turn that only carries pairings or templates; the composer asks about a waiting bot setup (chat.askAboutSetup). look: chat-pairing-bottom.

## Memory standard (core)

R-MEM-01..04 / R-OWNER-02: compression folds at the one threshold of R-CONTEXT-07, 75% of the
window below 512K and 50% otherwise, with no reply reserve taken off first. Owner-only settings:
memory_threshold_tokens_cap=24000 (0 disables the cap), memory_max_unused_days=90
(0 disables unused-entry expiry). The first three messages are protected by retaining
the first two complete turns; retain the latest 20 messages and a 20% token tail,
plus pending/running turns, pending approvals, unreported tasks, unread corrections and the owner's last four turns.
Oldest-first bounded passes keep a durable partial-turn offset; no unread text is marked
covered and no source turn is deleted. Summary budget is 20%, bounded to 2K..10K tokens.
The member's own brain and model write the fold, with spend purpose=memory; quick_model
answers quick questions alone (R-MEM-14). A failed fold call is not repeated on another
model in the same pass. The fold runs whether or not background memory is on (R-MEM-17).

Migration 73 adds private redacted turn_tool_events, memory_search_documents and
memory_entry_metadata. Tool outputs are pruned to placeholders during summarising;
session_read/search retrieve bounded untrusted evidence with SQL privacy checks.
The same persistent agent_turns_fts indexes turns, tool results' first 8192 characters,
logs and permitted room messages; AND precedes OR, newer relevance is weighted, and
auto-recall excludes turns already in context before LIMIT. Structured ISO until dates
and last-recalled timestamps support local stale-entry pruning before consolidation;
until dates are inclusive, and untrusted duplicate additions cannot expire confirmed entries.
The 50% unattended floor and file revision history still apply.

Offline coverage: tests/memory, tests/agent, tests/brain/test_memory_schema_migration.py,
tests/architecture/test_boundaries.py. test_memory_window_standard.py covers 200K/1M windows,
early names/dates, giant-turn restart, private tool readback, recent exclusion, expiry,
auxiliary fallback and a synthetic 5000-turn recall benchmark.
Core-only change; no UI/native/live/provider acceptance follows from offline tests.

## One row at the top of a conversation (R-TOP-01)

A conversation, a member's and a group's, has one row above its thread, and it is the window's own top row (measured at
1120, 720 and 1920): the header (`.mb-head`) is 60 px (`--pa-top`), the pill's centre 30 px from the window's top and the round buttons
level with it, nothing above it. The header takes no room (its height is its negative bottom margin), so the stage, and the thread in it,
reach the window's top. The top padding starts at `--row-lead`, the header plus 44 px for Raphael's tabs only. Find adds another
44 px below the header and any tabs. The mask hides words behind the tabs even while Find is open. A report's
`.rp-scroll` does the same; an HTML page (`.pgv-page`) and the conversation between members (`.peer-chat`) stand under the row.

At the right the tools end 14 px short of the window's three buttons (`--pa-top-end`) where the pane reaches the window's edge. With the
details panel open as a column (1120 and wider) the panel's own head (`.mb-det-head`) is the row over it, its last button 14 px short of the
window's buttons, and the conversation's tools go to the pane's edge; under 1120 px the panel lies over the chat and its scrim dims the
header. A group's side thread does the same with its header. On a Mac there are no caption buttons at the right (macOS draws its traffic lights at the top left), so `--window-controls-width` is 0 and `--window-controls-gap` the panel's padding there (styles.css): the panel's close stands 16 px from the window's edge, mirroring its gear, and the conversation's tools keep the pane's inset. The look checks that measure against the caption buttons measure against the window's edge on a Mac. Under 768 px the sidebar is the 88px rail of faces beside the pane (no menu button),
so the pill row starts at the pane's own edge.

Dragging: the header carries `data-window-drag` (and the panel's and the side thread's heads, and the peer view's), so its empty parts move
the window and a double press maximises, as the strip does; while a conversation's header is shown the strip (`.window-chrome`, whose drag
cell would lie over the pill and the buttons) lets the pointer through (`pointer-events: none`, styles.css), its window buttons still answering. A dialog, the store
(a page over the conversation, which starts its content under the strip), the narrow sidebar, the member's settings page and the larger computer
view keep the cell. The details panel lying over the chat (under 1120 px) dims the
row with its scrim, whose own top row (`.mb-det-scrim-row`) moves the window instead. A wheel
over the header moves the thread (`passWheelUnder`).

`conversation-top-row` measures all of it and returns the numbers (pill centre, row, stage top, thread height, first message top, tools'
gap); `details-top-row` does the panel's row; `conversation-top-row-scrolled` and `conversation-top-row-wheel` the thread under the row. It
ends the scenes in `TOP_ROW_SCENES` (scenes/top-row.mjs), and the narrow case is every scene at 720.

```powershell
npm run look -- top-row-find top-row-details top-row-room top-row-room-find top-row-scrolled top-row-wheel chat conversation-share details raphael-details room calm-thread page-inplace page-inplace-back page-inplace-room page-report page-report-share room-thread-open --theme both --width 1120,720,1920x1080
```

## Message text colour and the settled handoff card

A message's text is `--text` whatever its kind (reply, timed progress) or its turn's state (done, running, failed, denied, expired,
stopped): no rule makes `.ans.progress` or the replies of a failed turn a step paler, and
`src/main/message-colour.test.ts` fails on any rule that colours or fades `.ans`, `.message-text` or `.chat-message` (R-MSG-COLOUR-01).
The look check `message-text-colour` measures the real messages on screen and a message of each kind under a turn of each state drawn into
the same thread, in both themes.

A computer handoff card exists only while the member waits for the owner. Done, Skip,
expiry and other request endings remove it from the conversation. The remaining replies
come from the member (R-COMP-HANDOFF-01, R-CARD-15).

```powershell
npm run look -- message-text-colour chat card-computer-handback chat-handback desktop-host-handback desktop-host-skip-idle card-sheet --theme both --width 1120,720,1920x1080
```

## Fast mode (R-FAST-01 to R-FAST-03)

A member's model card (`composer-brain.ts`) has a bolt at its top left when the chosen model can run fast: Claude Code's
model list says `supportsFastMode`, or Codex's lists the `priority` service tier (`fast` on the model's row, `cli/models.py`).
Pressing it adds the member to the `fast_members` setting (Raphael is member 0) and pressing again takes it out; the setting
is the owner's alone, and the bolt shows only once the settings are read. The bolt's tooltip says how that source bills
fast mode, before a press and after it; the card has no line for it. The card's head (`.cb-now-top`) is the bolt, one
button that opens the model list (`.cb-pick`: the level's name over the source's mark, the model's name and a chevron) and,
only while the level differs from the model's default, the way back to it (`.cb-reset`, `chooser.reset`). The ruler runs
below (`.cb-ruler`). The provider is changed at the head of the model list (`.cb-switch`, a select in the middle of the card); only a choice whose source is off
keeps the source's button at the card's top left. Switched on, the bolt is filled in the ruler's blue (`--effort-ink`). The
composer's model button shows a filled bolt before the model's name while fast mode runs (not while it is off or
`fast_off`), then the name and its level.

A turn asks `CliBrains.fast_for(member, model)` when it starts its CLI, so a press during a running turn takes effect from
the next turn. Claude Code gets `"fastMode": true` in `--settings`; Codex gets `serviceTier` on every thread start and
resume, a compaction's included, `priority` or `default`, because a resumed thread keeps the tier it last ran at. The CLI's
answer is the truth: Claude Code's `system`/`init` packet and again its `result` packet (`fast_mode_state`, and
`fast_mode_disabled_reason` such as `extra_usage_disabled` when usage credits are off), and the `serviceTier` Codex answers
with. `CliBrains.fast_reported` keeps the reason on the CLI's row as `fast_off` and sends `brains.changed`; signing the CLI
in again forgets it. While `fast_off` is set the card's bolt is dim, its tooltip gives only its name and the card says nothing more. The
composer's top row (`.quota-chips`, where a full quota is said) carries a line (`.fast-chip`) that says what to turn on and that
the turn runs at standard speed; for usage credits that are off in a Claude account it has a Manage usage button
(`data-act="claude-usage"`, `brains.manageUsage`) that opens Claude's usage settings. Its × closes it for every member until the
reason changes; switching fast mode off or choosing a model that cannot run fast takes it away.

While fast mode runs for the member (the switch on and no `fast_off`), the card is marked `data-fast`: two strips of white
points (`.mc-spark`, the first child of `.mc-track`) drift toward the thumb inside the filled part, on tiles of 96 px in
4.5 s and of 132 px in 7.5 s, the second finer and breathing. They move by transform and opacity alone, lie under the
thumb, fade in at the left end and are absent for reduced motion and forced colours. Fast mode does not change the live
line of a running turn: its light (R-UI-200) is the same for every member and speed.

To check by hand: choose a Claude Code or Codex model and press the bolt: it fills with the ruler's blue, a filled bolt stands before the model's
name on the composer's button, and points drift along the slider's filled part. Send a message: with Codex on a ChatGPT plan the turn uses the
plan's allowance faster. With Claude Code on an account without usage credits the bolt turns dim after the first turn
starts, the points go, and the line above the composer says to turn usage credits on, with Manage usage opening
Claude's usage settings.

## Ultra and the persistent mode (R-ULTRA-01 to R-ULTRA-03)

Codex's model list (`model/list`, read in `cli/models.py`) says which models offer the Ultra level and the persistent mode.
A row keeps `ultra` as the last of its `reasoning_efforts` and carries `persistent: true`; no other CLI's row has either,
and an API model's reference with one is an unknown level (`split_api_ref`). The stored value rides on the member's model
like any level (`cli:codex:<model>?effort=ultra`, `?effort=persistent`) and is sent as the effort of `turn/start`. When the
list shows that the model does not offer the stored value, `CliLoop.effort` leaves it out and the turn runs at the model's
own level; while the list is not read yet the value is sent as stored. The member-managing tool's `effort` choices do not
include them, so only the owner switches them on.

In the model card (`composer-brain.ts`) the level slider has a sixth stop, Ultra, for a model that lists it
(`rulerOf` in `model-picker.ts`). A model with `persistent` has a white infinity switch at the end of the slider
(`.cb-persist` in `.cb-ruler`): pressed, the member's model is saved with `?effort=persistent`, the level's name says the
mode, the violet track runs under the switch with no thumb and the composer's model button shows the mode's name in violet
after the model's. A second press, or the way back at the top right, saves the model's default level. The model chooser
(`MountedPicker`) keeps a persistent member persistent and shows no slider for it.

At Ultra Codex starts sub-agents itself. Each has a thread of its own in the same `app-server` connection, with Raphael's
MCP tools and nothing else. `Driver._rpc` (`cli/drivers.py`) tells the threads apart by `threadId`: only the member's
thread yields words, steps, context numbers and the end of the turn. From a sub-agent's thread it keeps the running turn
(`turn/started` whose `rootTurnId` is the member's turn) and yields one `request` event for each `thread/tokenUsage/updated`,
keyed by thread, turn and running total so a repeat counts once; the member's thread reports each sub-agent's start and end
as a `subAgentActivity` item. Check the model and effort on its compact event. Open it to read the matching child turn’s words and steps by key. `CliLoop` records each request under the sub-agent's model
with job `subagent` and shows the member as working while a sub-agent runs. Approval and elicitation requests are answered
whichever thread sends them. `Codex.stop` interrupts every running sub-agent turn with the member's, and `Driver.interrupt`
then ends the process. The sentence that forbids a CLI's own sub-agents is left out of the instructions only for a Codex
member at Ultra.

To check by hand: choose GPT-6.3 Astra from Codex. Drag the slider to its last stop: the card says Ultra and the model
button shows the model's name, then Ultra. Ask for something that splits into parts: the reply is the member's own summary, never a sub-agent's words, and
Usage shows rows with job `subagent`. Press Stop during the work: the turn ends at once. Press the infinity mark: the
mark, the level's name and the slider turn violet (`.cb-now[data-persistent]`), the track runs under the switch with no
thumb and no dots, points drift along it, and the model button shows the mode's name in violet. Press the bolt too: it
turns violet. Press the infinity mark again, or the way back at the top right, and the level is the model's own.

## The composer's row gives way (R-UI-160)

Under the field stand `+`, the permission (its mode's icon and word), the model (a bolt while fast mode runs, its name, then its level and a chevron) and, at the
right end, the microphone (`.cmp-voice`) and any Send or Stop. However narrow the composer is, the row stays one row
inside it. Short of room the model's name shortens first (CSS: the model stands at the right and shrinks, its level and chevron
keep their width); once the name would go under six letters the permission's word hides and its icon stays, the button still
named with the word, and the room goes back to the name (`fitComposerRow` in `chat-composer.ts` measures the row when it, the
word, action pair or model changes, with a pixel of hysteresis so the word never flickers at the edge); last the name shortens away. The
`+`, the permission's icon and the right-hand buttons never shrink. The narrowest composer is 301 px (the details panel as wide as it goes
at 1120).

The model button (`paintButton` in `composer-brain.ts`) is, while fast mode runs for the member, a filled 14 px bolt
(`.cb-zap`, in the name's own ink, never shrinking; the accessible name ends in `chooser.fast`), then the model's name (`.mp-tname`, the button's colour), then the
level its card says (`.mp-tlevel`, `--text-3`, the card's and the slider's words from `effortText`: Low, Medium, High, Extra
high, Maximum, Ultra or the persistent mode, in each language), then the chevron; the level is also the last part of the
button's accessible name. A model with no levels, or no model chosen, shows the name alone. Choosing a level or a model in
the card paints the button again as soon as it is saved. Only a member's conversation and Raphael's have the button: a room's
composer leaves `.cmp-model` empty.

`composer-row-fits` measures every control of the row against the composer's inner box, their order and overlap, the
size and placement of both right-hand buttons, the permission's icon and the chevron, that the word shows exactly while the row holds it beside the
model's first six letters, and that a shortened name has no room left unused before it; it also reports how wide each
language's four permission words are in the button's own type (Vietnamese 「Cho phép tất cả」 is the widest, 98 px). It ends
the `panel-*` scenes, `room`, and the composer's own: `composer-row-narrow` (the details panel as wide as it goes, `chat.modeBypass`,
and the longest name of a model that answers in the recorded OpenRouter list, with its depth), `composer-row-owner` (a 1288 by
798 window, the list open, a 520 px panel) and `composer-row-language` (the narrow case in Vietnamese).

```powershell
npm run look -- composer-row-narrow composer-row-owner composer-row-language panel-widest panel-dragged-wider panel-drag-keeps-place panel-close-keeps-place panel-drag-closes room composer-model-small polish-effort-composer --theme both --width 1120,720,1920x1080
```

## Speech output

R-TTS-01 covers Read aloud beside completed replies from Raphael and members, including group chats
and side threads. Turn Speech output off in Settings > Tools to remove the action, stop playback and
remove the member's `text_to_speech` tool. The switch starts on.

Speech output is a row in the [Tools home](settings-appearance.md#tools-home) card. Its secondary line
names the current provider, and its chevron opens the list of providers. The provider's page is the structure every
service page has (R-SVC-PAGE-01), each provider wearing its maker's logo in the list and the page's head
(Edge TTS Microsoft's, Fish Audio its own, R-UI-164): a card whose key row holds the field and its save, or the muted
"set" words with the replace icon and the red unplug icon, with the test result as one line under that
row; a second card with the model and voice rows; and at the foot the one primary use action, or the
quiet in-use words. The page saves that provider's voice. A step back goes from the provider to the list
and out of the capability, and a step forward reopens each in turn. Edge is free and, until a voice is picked,
reads each part in the language the reply is written in (`detect_language`), keeping the interface's region
for the same language and the interface language when the text cannot tell, so an English interface reads a
Chinese reply with a Chinese voice instead of getting no audio. Each part of a long reply is judged alone.
OpenAI offers gpt-4o-mini-tts and tts-1. ElevenLabs loads voices when its keyed page is opened and
caches the list in the core for five minutes per key. Fish Audio accepts a voice model ID. Leaving it
empty lets the provider select the voice. Google Gemini uses a prebuilt voice and produces WAV
from 24 kHz mono PCM. The other providers produce MP3. The attachment media route serves both formats.
The member tool makes an audio file of the conversation (R-FILE-07), which the member takes onto its computer
with `attachment_to_computer` (R-COMP-FILE-03).

Settings > Tools > Services > Web search: Automatic is the first row, then the services, and nothing else but the line that says
where the search words go. Ask a member on Claude Code, one on Codex, one on Antigravity and one on an API model a question that
needs the web: each shows a search step and opens what it found without the computer's browser. Choose Brave with a wrong key: the
reply says once why it failed and who answered. Cursor and GitHub Copilot use Raphael's own search (R-SEARCH-01 to R-SEARCH-03).

Compare the Speech output row with Web search in Tools, its chooser with the onboarding ability
chooser, and the OpenAI key entry with a keyed search provider: the same card, the same row height, the
labels on one left edge and the controls on one right edge. The `service-alignment` check reads that from
the page for `tools-speech-providers`, `tools-speech-openai`, `tools-speech-openai-set`,
`tools-search-provider` (key not stored), `tools-search-provider-set` (key stored, in use),
`tools-search-address` (SearXNG), `tools-read-provider` (Jina's optional key), `tools-vision-provider`
(the image model row), `onboarding-abilities-choice` and `onboarding-abilities-still`. `tools-forward`
steps back twice from a provider's page with the side button and forward twice, and fails unless the
provider's page is back. Check both themes and all three sizes.

```powershell
npm run look -- tools tools-speech-providers tools-speech-openai tools-speech-openai-set tools-search-provider tools-search-provider-set tools-search-address tools-read-provider tools-vision-provider tools-forward onboarding-abilities-choice onboarding-abilities-still chat rich-member rich-room --theme both --width 1120,720,1920x1080
```

Offline coverage lives in reply-speech.test.ts, speech-settings.test.ts, group-chats.test.ts and
core/tests/services/test_speech_output.py. Verify provider connectivity, the Fish Audio default
and desktop playback with authorized keys and native app access.
## Member colours, selection and still pages (R-UI-194 to R-UI-197)

A member's accent (`nameAccent` in owner-bubble.ts) marks the member wherever the conversation names them:
the new-messages line (`.thread-new`, coloured by `--member-accent`), the names on a line of messages between
members (`EventPerson.accent`, `--person-accent`), and a teammate a member's reply marks, both coloured by
`--mention-accent` from `MentionTarget.accent`: a member link `[name](member:id)` (`teammateOf` and
`.mention-name`, the face before the name, `.mention-name > .mention-ico`) or an @mention (`.mention-chip`, the face
where the @ is). The roster prompt (`roster_prompt` in team.py) asks every speaker for the member link, which calls
nobody. A link whose id is no member on the roster shows its words only. Outside the timeline the link is its name:
`plainMemberLinks` (app/src/shared/member-links.ts) for search results, delegate results, room reports and
decisions and the overlay's progress line, `Switchboard.tell` for every messaging channel, and the existing
Markdown-to-plain paths (`plainLine`, `messagePlainText`, `captionText`) for previews, copies and read-aloud. A teammate's name written without either
mark stays plain words (`mentionsHTML` matches the @ and a roster name, never a bare word), and an @mention inside
quotes or code stays plain.
`.mention-at::selection` keeps the typed @ hidden under the face when a mention is selected.
`.mention-at` is an inline block 20 px wide, the face's own place: the composer's `.mention-slot` face moves 2 px into it and the bubble's ends 2 px before the @'s end, so however narrow the font draws the @ the face never covers the character before it or the caret beside it (R-UI-57).

The body uses `user-select: none`. Fields, readable conversation text and the other surfaces listed in
`ui-rules.test.ts` allow selection: one list in `styles.css` opens a report, a routine's details, a skill's, plugin's or
app's page, a template under review, a dialog's paragraphs, the member panel's body and a card above the message box, and the rule after it closes
their buttons, tabs and charts (`selection.test.ts` renders each). Card controls keep their labels unselected (R-FORM-06, R-UI-195). A member's page covers the conversation and the details panel
(`position: absolute; inset: 0`, out of the page's grid, so the hidden panel keeps its own cell instead of
falling into a second row that squeezed the page; the panel is `visibility: hidden` under it) and leaves the panel as it
was. A computer that starts working while the page is open does not open the panel (the viewer's `openPanel` in agent.ts
checks `members.settings.isOpen()`). The page fades in over 100 ms (`ms-fade`, opacity only). Pages, a member's page and Settings panes have no arrival motion,
so the round × stays still and no scrollbar flashes. Every web view shares `WEBVIEW_ARGS` (lib.rs) with
`--disable-lcd-text`, so text is drawn with greyscale smoothing.

Offline coverage: mention-text.test.ts, exchange-line.test.ts, ui-rules.test.ts (selection and arrival) and
`webview_args_tests` in lib.rs. The look of the colours, the selection and the text smoothing is checked by
the maintainer on a test build.
