# Members and sidebar

## Reads while the panel is closed

Close Details, switch members and refresh connections. There are no Library, routine, side chat or chat status reads until the panel reopens. Read the side list on Details for the current member and conversation only. Check one Library and routine read and one status read per platform for the current member. Repeat on leaving and returning to a conversation. Finish a chat switch after changing members and check that the earlier member stays idle through two polling intervals (R-PANEL-01).

## Retrying a messaging status

In member-panel-details fail one messaging read, initially and after connecting. That platform has a connection status error and Retry. Set up appears only after a read confirms the platform is disconnected. Retry shows a spinner, then the returned state. The other platforms stay usable (R-PANEL-12).

## Focus near a fading edge

Scroll the member page 77 px and reach the cover button by keyboard. The whole button clears the 60 px strip. Check both ends of the panel, colleague chats, read-only routines, model chooser, background questions and template dialogs with Tab and Shift+Tab (R-FOCUS-FADE-01).

## Template focus

From a Store entry, starter or file, close the preview and check that its button has focus again. Cancel the file choice or fail a read and check the same result. Move focus during the request to keep the new place.

## Library picture names

From member-panel-library choose Media, leave the conversation and return. Thumbnail loading stops while away and the filter stays selected on return. Open a picture. The viewer and image both carry its displayed file title, including punctuation (R-PANEL-02). With a failed thumbnail the picture mark opens the same viewer. Retry there restores both the picture and its thumbnail.

## Choosing a picture

Choose a damaged file with a supported extension for a face, a server icon and a cover. The unreadable file message appears and no crop or positioning controls open. With a valid picture the first frame already contains the picture. Drag a corner, a face and the cover with a second finger on the screen. Only the first moves the picture. Losing capture ends the drag and removes the crop grid (R-UI-191).

## Saving members and routines

In member-maker and member-template-preview, hold a save open. The name can be read and copied, while choices, submit and dismissal wait. On failure the draft and open disclosures stay. In member-template-name-empty, submit from the bottom. The field and its error return to view with focus in the name. In member-panel-details and proactive-details, refuse a switch. Its check and accessible state return together even if the list has not changed (R-MEMBER-SAVE-01).

## Store navigation and preview origins

In store-home, go Back during loading, resize the list and go Forward after the reply. Entries appear without another read, with the store starting at the list's new edge. Press a featured entry twice, choose another or leave. Only the last choice on the same visit opens. In member-template-starter the bundled recipe has no third party notice. Local files and catalogue recipes keep it, and scan warnings remain for all sources (R-STORE-04).

## Reading a routine or a template

In details-routine-view and template-review-pages, open a dialog with no field or footer action. Its named container takes focus, Tab reaches its first control, Shift+Tab its last and Escape returns to the opener (R-MEMBER-FOCUS-01).

## A member's colour on its switches

R-UI-147: a member's theme is not only its message bubble; the toggle buttons take its colour too. A member's colour is its slime's (`owner-bubble.ts` `memberColor`; the first member's is that of the slime the owner dressed it in, the first blue slime's until then). The conversation
already wears it on the owner's bubble and on send, stop and the computer (`--member-bubble`, `--member-accent` on `.mb-chat`).
`memberSwitch` (owner-bubble.ts) turns the same colour into the track of a switch that is on and its knob:
`drawFaces` in pages/agent.ts sets `--member-switch` and `--member-knob` and the mark `data-member-switch`
on the member's panel (`.mb-det`) and its settings page (`.ms-pane`'s host), and styles.css gives
`[data-member-switch] .tg[aria-checked="true"]` those. The track is the bubble's colour, the colour the composer's round button wears too, with no outline (on the black theme a slime
so dark that the fill stands less than 3:1 off the panel takes the lifted shade of `memberAccent`), and
the knob is the bubble's words: white, dark on a yellow or white-ish slime (whose bubble takes dark words). A switch that is off is the grey of `--tg-off`, and the Settings
dialog, Home, the store and Connect apps carry no mark: theirs are blue when on (`--tg-on`). A routine is only read in the panel (its view has no switch), so
no routine editor has switches to colour.

The scenes: member-switch (the panel's routine), member-switch-yellow and member-switch-white (light slimes, with the
check `member-switch-light`), member-switch-raphael, member-switch-tools, member-switch-tools-yellow,
member-switch-skills, member-switch-notify and member-switch-notify-off (the settings page) and settings-switch-neutral (Settings keeps the ordinary blue).
`member-switch` asserts the track is the conversation's bubble colour with no
outline, the knob stands 3:1 off the track and follows the white-or-dark rule, and an off switch is as before
(`member-switch-off`).

```powershell
npm run look -- member-switch member-switch-yellow member-switch-white member-switch-raphael member-switch-tools member-switch-tools-yellow member-switch-skills member-switch-notify member-switch-notify-off settings-switch-neutral member-panel-details details raphael-details member-settings-tools member-settings-notify --theme both --width 1120,720,1920x1080
```

## Member settings page

The first tab is Computer for every member, including Raphael (R-COMP-CHOICE-01). It holds the computer choice, state and virtual machine maintenance in grouped cards. The gear opens Computer from every panel tab. A route without a valid tab opens Computer, and an explicit tab in a navigation link or history entry opens that tab.

A member's settings are a page of their own, where the conversation is (R-PANEL-05).
The panel keeps Details / Library / Computer and its bots (Settings › `models.usage` › `usage.analysis`'s `analysis.detailed` ("Detailed analysis") switch adds `analysis.tab` ("Analysis") last, the open conversation's
context: [Usage](usage.md), R-USE-04); its head is the gear on the left and the
close on the right, apart. The gear opens `member-settings.ts` over the conversation (the panel folds
away at every width while the page is open, and comes back as it was when the page is left
for the conversation; member-settings and member-settings-back check both); the page's × at the top right
and Escape go back to the conversation (from a skill or a command the arrow at the top left and Escape
step back to the page first), and
the page is a place of the navigation history (`Place.member`, `member-settings:<id>`). Memory, skills, commands, voice, the edit dialog, hide and share are
not inside the panel: share belongs to the conversation's header, hide to the sidebar's menu.
  What is being written there when the page is left (a skill, a command, a source to import, words that could not be saved) stands there again when it is opened (R-WORDS-03).

The page, top to bottom: a cover the owner can change:
a pattern in the member's own slime colour (dots by default, grid, lines, glow, plain; tokens only) or
the owner's picture (`members.set_cover`, `members.update {cover}`), changed from one soft round image
icon at the cover's lower right whose menu shows the patterns as small covers and `members.fromPc` ("From this PC…"); the picture
stays put under the pointer and cannot be dragged out of the window, as no picture in the app can (R-UI-119).
Over the picture, the window caption uses the shared square buttons and their usual hover fills, including red for Close (R-UI-141).
The face (64 px) sits across the cover's lower edge with the panel's dim-and-pencil edit (the same picker), the
name and the role typed in place (Raphael's name is the language's own and its face the first blue slime: shown, not typed, with no role and no picture to change, R-RAPHAEL-UI-03). Under them the settings are kinds in one
row of 28 px pills, each its name alone, and only the chosen kind is shown under the row; on a page narrower than
680 px the pills wrap. The page is one column of 859 px, and its round buttons float over what scrolls under
them. What the panel beside the page shows (routines,
messaging) is not here. The kinds are the same for every member and for Raphael, in the owner's order
(memory is not among them, see [No memory on screen](#no-memory-on-screen)): Computer, Tools (the mail and Slack drafts switch,
then the final connector card, with each app's own mark and its switch over the member's `tools` list),
`members.profile.skills` ("Skills & commands"; skills as names with switches, a press opens the skill's own view, a plus adds one from a link, delete
is the red trash beside the view's name and asks in the red dialog; commands), `members.profile.soul` ("Personality & instructions"; personality and instructions, R-PANEL-07: two quiet rows of
their words, whole, each with a pencil; a press opens a field in the row's place. The card keeps its frame and its
line lengths, keyboard focus follows the card edge, and an empty field leaves room before its hint for the caret. Enter on
one line, Ctrl+Enter or leaving it saves without a word (a spinner for the pencil meanwhile), Escape restores; nothing written is one quiet line of
what could stand there; Raphael's too), `memberSettings.notify` ("Notifications"; one switch, R-NOTIFY-01, finished only when it is, R-NOTIFY-02). The model is chosen at the composer
alone, members have no voice (the release has none), and the group is the sidebar's. A cover picture moves up and
down: `memberSettings.reposition` ("Reposition") in the cover's menu, then the picture follows the pointer and `common.cancel` / `memberSettings.savePosition` ("Save position")
stand where the change icon was (`members.update {cover_position}`, 0 to 100, 50 by default).
While a save waits, try dragging, Cancel, Back and Escape. The chosen position stays until the write succeeds.
Refuse the write and check the reason, then retry without dragging again.
Once a new picture is stored, a refused position ends the placing with that picture and says
`memberSettings.positionNotSaved` ("The position of the cover could not be saved."). Raphael's
name and role are not typed. A kind with one section has no name over its list. There is no Edit button anywhere: edits are
pencils, adds are pluses.

Inspect every contact sheet and, at light 720 and dark 1120, the full images of member-settings,
member-settings-skills, member-settings-tools, member-settings-cover-picture and member-settings-back-hover. Compare the dropdowns with
Settings' rows (words and a chevron, no box), the grouped cards and hover layer with Settings (R-UI-187), and the
face edit with the panel's. The scenes keep their names and drive the page: details-skills,
details-commands, details-notify, raphael-skills, member-edit, speaker-draft-member,
speaker-draft-chief, member-draft-switch and primary-contact-set.

## Raphael is apart from the slimes; the chief of staff is a slime (R-CHIEF-01, R-RAPHAEL-UI-01 to R-RAPHAEL-UI-06)

Member 0 is Raphael only: the app's guide and keeper. Its name is the language's own (`agent.title`, raphael.ts `raphaelName`) and
its look the first blue slime (`RAPHAEL_SLIME`), never a picture and never the owner's own photo; the roster flags it `raphael: true`
and sends it no role, picture, place or folder. It is not a row of the sidebar (no row, tile, hidden-folder entry or menu), not a
choice of any picker (the narrow dropdown, the command palette's numbers, the search card, the chief's hand-over, a pinned tile's
replacement, a group chat's) and not a room member. It has a button of its own in the sidebar's top row, just before search (the account menu has none; see
[Automations](automations.md#raphaels-proposals-and-tasks)) that opens its conversation space in the same chat view (`go("agent", "raphael")`): the
details panel lists no conversations (it has the one, like every slime; what is said at its shortcut is a turn of it), the
share button is hidden and nothing stands in its place in the header (R-UI-183), and its face and name in the panel and on its settings page are shown, not edited. Its settings page keeps
tools, skills and commands, personality and instructions, notifications and the cover. Raphael stays the app's and the voice's name
(dictation, the bottom-right voice, hotkeys, the app's own messages), and its names still reach it by @ (last
among the people the menu offers).

The chief of staff is a slime of the owner's like the others: the first slime ever made, or the one handed the role (`members.set_primary`),
or nobody when there is no slime (`team_context.primary_id` null). Its row leads the sidebar with the crown; its panel and page are
every slime's, except that its role is labelled `rooms.chief` ("Chief of staff") where the owner's text would stand. The app opens on
Raphael's conversation; the conversation of a slime that goes (hidden, deleted) is replaced by the chief's, else
the next slime's, else Raphael's.
Scenes: `raphael-entry` (the account menu has no entry of Raphael's), `raphael-space` (Raphael's space: its one conversation, no ⋯ and nothing to change),
`chief-space` and `raphael-route-back` (the chief's view, the crown, the share button), `no-slimes` (the empty
boot: Raphael's conversation, an empty list with its plus, no crown) and `no-chief` (slimes without a chief: none leads); the checks
`raphael-not-in-sidebar`, `raphael-entry`, `raphael-space`, `chief-space`, `no-slimes` and `no-chief`. The fixture lists Raphael as
member 0 with `raphael: true`, the slimes from id 1, the chief in `team_context` (the first slime unless a scene's `primaryMember` says
another, or null), one conversation for member 0 and rooms of slimes only; every scene begins in Raphael's space (the runner
enters it through its entry at the sidebar's top) unless its fixture says `start: "app"`.
```powershell
npm run look -- raphael-entry raphael-space chief-space raphael-route-back no-slimes no-chief --theme both --width 1120,720,1920x1080
```

The core keeps the same line (R-RAPHAEL-01, R-RAPHAEL-02, R-RAPHAEL-08, R-CHIEF-02; offline tests `core/tests/members/test_raphael_apart.py` and `test_primary.py`): `members.list` flags member 0, lists slimes from id 1,
and sends `team_context.primary_id` null with no slime; `members.update` (only personality, instructions, tools, notify, draft, cover),
`members.delete`, `members.set_primary` and `members.set_avatar` refuse id 0 with kind `raphael`. An install from before is upgraded by schema
101 (R-RAPHAEL-03; `core/tests/brain/test_raphael_split_migration.py`, `core/tests/members/test_raphael_files.py`): the member 0 the owner
made their own becomes a new slime with its conversations, routines, memory, bot and computer folders, and Raphael starts again beside it; older
builds cannot open that data.
`member-settings-raphael-slime` opens the chief's settings, presses its face and the red horned slime, and checks
(`member-settings-raphael-restyled`) that the core kept it and that the settings face and the sidebar row wear it.

The chief's slime wears one gold crown, drawn once on its head wherever its face is drawn (`crownMark` in `slime.ts`). Its points
are worked out into the drawing's own units and written as plain coordinates inside `.slime-crown`, which carries no `transform`
of its own. A nested rotated and scaled transform would let the marker float to the right of a brown headband slime on a Mac while the dark rim's copy of it stays on
the head, so the slime would seem to wear two; the crown has no such transform and is not part of the dark rim, so there is one copy to place. A character with no crown of its own takes the crown
where its spot says (`CROWN_SPOTS`); no character draws a crown as part of its art, so none is replaced. Scenes: `slime-crown`
(every character at 72 px, a row for each colour of the picker), `slime-crown-small` (every character at 40 and 28 px),
`slime-crown-states`, `slime-crown-states-more` and `slime-crown-states-last` (five characters at 96 and 40 px in each state), `slime-crown-moves` and
`slime-crown-moves-more` (a headband slime at 56 px through the motion of each state) and `slime-crown-change` (each change of state);
each board fits the window at every width, and the check `slime-crown` fails unless the board holds exactly the faces it was asked for (`data-samples`), each with a size and inside the window, `member-settings-raphael-crown`
(the settings face and the sidebar row after the chief is dressed in the brown headband slime) and `onboarding-slime-crown`
(the guide's large first slime); the checks `slime-crown` and `chief-crown` require exactly one crown on the painted drawing, no
transform of its own, none in the rim, its middle within the body's width and on its upper half, and no crown on a face that is
not member 0's. The look harness draws in Chromium, which never showed the displacement: the cause is reasoned from the
owner's screenshot (the crown moved by what a rotation and scale about the middle of the drawing would give), and the placement
has to be looked at once in a WKWebView.

```powershell
npm run look -- slime-crown slime-crown-small slime-crown-states slime-crown-states-more slime-crown-states-last slime-crown-moves slime-crown-moves-more slime-crown-change member-settings-raphael-crown onboarding-slime-crown --theme both --width 1120,720,1920x1080
```

```powershell
npm run look -- member-settings-skill-row-hover member-settings-switch-hover member-settings member-settings-raphael member-settings-raphael-slime member-settings-skills member-settings-tools member-settings-notify member-settings-field member-persona-empty member-persona-filled member-persona-mixed member-persona-long member-persona-editing member-persona-editing-long member-persona-saved member-persona-escape member-settings-skill member-settings-command member-settings-cover member-settings-cover-picture member-settings-back-hover member-settings-back member-settings-back-bottom member-settings-back-kept details member-panel-library member-face-hover --theme both --width 1120,720,1920x1080
```

`member-settings-skills` waits for the assigned team skills section to appear, then checks the order of the skills,
team skills and commands sections and the read-only list of assigned packages.

R-UI-157: a skill's row, and every member settings row that opens something, is lit as one under the pointer with its
switch on the fill; the details panel's routine rows too. The look audit fails a row whose button lights alone beside its switch.

## No member voices

Members have no voice settings and there are no voice calls: see [Conversation](conversation.md#retired-voice-features).
A member is heard only through Speech output: Read aloud and its `text_to_speech` tool ([Speech output](conversation.md#speech-output)).
Members have no voice-memo or read-aloud switches, no reply Play/Pause control and no transcript; a member's
notifications are the settings page's `memberSettings.notify` switch. Off keeps completion and reply requests in the
conversation: no overlay caption, notice or moved approval card, no app reminder toast, and no OS
toast. Unread and sidebar status still update. That includes a question said with a conversation's
composer microphone, whose answer stays in the conversation with the window behind (its switch is read
like a typed question's). Raphael's shortcut (the global key) is not covered: it is greeted and answered on
the overlay whatever the switch.
Raphael and other members default to off. Selected scenes: details-notify and member-settings-notify.
Unit coverage checks the delivery gates. Native delivery and WebView2 recovery need Windows acceptance.

## Member panel tabs

Open member settings over Details with a connected channel or over filtered Library pictures. No panel reads or thumbnails run while covered. Close settings to restore the same tab and filter with one refresh.

Leave Analysis open, turn off detailed analysis in Settings and return. Details opens and all three messaging rows finish loading.

Open a group from Library or Computer. Return to the same member to keep the tab. Choose another member to see Details, including on Back and Forward.

R-PANEL-01/02/03/04 require the existing member identity followed by shared Details / Library / Computer tabs. Details shows routines, including Raphael’s presets, then messaging channels and any saved side chats. Library shows delivered items and Computer holds the screen. Gear opens the member's settings, including the location and lifecycle controls. See [Member computer](member-computer.md#three-tab-member-panel-and-local-engine-recovery) for the complete selected matrix and deferred native acceptance.

Check Side chat (R-SIDE-CHAT-05) with no saved questions, then with a long question and several saved chats.
Align the round two-bubble mark, single-line question and time with the two lines of a routine row. Check just now,
today with the clock, yesterday and an older date. When a card waits, its state takes the time’s place in normal text ink.
At 300, 480 and 720 px, check permissions, choices, plans, keys, connections and drafts in both themes.
A card fills the column up to the conversation maximum. Actions and labels wrap without horizontal scrolling.
Check the shared renderer and handlers in `side-chat.ts`, `timeline.ts` and `conversation-card-actions.ts`.
Hover and Tab reveal the bin at the right, centred vertically.
Cancel deletion, then confirm through `confirmDelete`. Removing the last row removes the section. Switch members
and private tasks during a list read and check that a stale result never fills the new panel.

A side chat behaves as the main conversation through shared code: `thread-actions.ts` (messages: take back, send now,
edit, versions, regenerate, continue, rewind, Stop returning unread words), `thread-lines.ts` (lines and presence),
`next-message.ts` (suggestion) and `composer-member.ts` (slash menu, plus menu). In a side chat
send while an answer runs, take a waiting message back, edit the last one, rewind to the first, use `/` and the
plus menu, and drag the panel to 300 px. The box has no folder, permission mode or model button: these are the main conversation's. Check
`side-chat-messages.test.ts` and `pages/agent-written-words.test.ts`.

Open a row. The region has the accessible name `chat.side`. Its header has only the round back button.
Back returns focus to the row. The member bubble closes the panel and reopens Details. Check both themes,
narrow and wide at 140% zoom. Compare the question and round composer button with the main member colours.
Answers and the thinking line start at the same inset. Only thinking shows the face. The composer spans both
insets, uses `chat.sideAsk` with the member name and has the main composer's slash menu, plus menu and suggestion (R-SIDE-CHAT-05). Check `member-details.test.ts`,
`pages/agent-written-words.test.ts` and `agent-sizing.test.ts`.

A routine row of Details opens the routine to read; an address in its instructions is a link to the owner's browser, while the row itself (a button, its status line cut short) stays words (R-LINK-01, `urls-member-routine`, described with the other linked surfaces in [conversation](conversation.md)).

## The same eyes in WebKit (macOS)

On a Mac, WebKit loses the angle unit of an `atan2()` whose length is relative (`cqw`), so `tan()` would read degrees as radians and the eyes of faces of 48 px and under would take every size, some upside down, changing with the window. The face's size
reaches `tan(atan2())` as the registered length `--slime-size` (`slime.css`). WebKit also has no CSS `d`, so the shapes
of the eyes live in the drawing alone: `EYES` in `slime-eyes.ts` holds each state's paths, the vector and the strips write
them into the `d` attribute, and slime.css holds none. Neither engine eases one shape into another: a change is a blink
(R-SLIME-04, below), the same in both.
The look harness renders in Chromium, so a WebKit change is checked in a WKWebView by hand.

The window's zoom (⌘+ and ⌘-, `window-zoom.ts`, remembered; 50 % to 300 % in steps of 10 % on every screen, R-UI-13)
is a page zoom, and WebKit multiplies the lengths of an SVG
element's CSS `transform` and `transform-origin` by it, while the `transform` attribute and the separate `translate` and
`scale` properties keep the drawing's units. A CSS transform on the eye cels against attributes on the body cels would put the eyes of cel n n tenths of a cel off at 110 % and slide a working slime's eyes out of its body and back in
every loop (at 100 % nothing shows). Each eye strip has a group per body cel whose `transform` attribute holds the
cel's place and pose; a path holds its gaze and blink in its own attribute and wears the face through
`translate` and `scale` (`.slime-cel-eye`, `slime-cels.ts`). The small face's fit (`--slime-face-dx`, `--slime-face-dy`, `--slime-face-scale`, `--slime-eye-stroke`)
is plain numbers made into pixels only where they are worn, since WebKit hands a registered length on already zoomed and
zooms it again where it is used; for the same reason the unit is the registered size over the registered drawn size
(`--slime-drawn`), never over a plain 92px. The vector's small face takes `translate` and `scale` too. Checked in a
WKWebView with `pageZoom` 0.8, 1, 1.1 and 1.3 (working and searching strips, still faces); `slime.test.ts` checks that
every eye cel stands exactly where its body cel stands and that no face or eye cel takes a CSS transform.

A moving slime's cels lie on sheets of six columns, one body for each pose (`celPlace` in `slime-motion.ts`: each row is
walked there and back, so the next cel is always one step away). `.slime-turn` moves the sheet across and `.slime-cels`
down, both with `steps(1, end)` over keyframes that stand still. The eyes of a searching slime are four sheets (open,
half, shut, wide) and those of one at the computer two (its second look), shown one at a time by opacity
(`.slime-sheet`). On macOS these loops run on the page's own thread, as do the light over the live line, the thinking
dots and the spinners (`linear()` with points): handed to the system they stop for a few tenths of a second and jump
ahead on some Macs. A long task of the page therefore holds them, so nothing that repeats while a member works may
hold the page (R-PERF-39, R-PERF-40). Look at working, searching and at-the-computer slimes at 28 and 40 px while a
long reply is drawn, at 100 %, 140 % and 250 %: none stops, jumps or misses a part.

## Quiet resting poses

[Performance](performance.md) holds the idle-strip and droplet behaviour.
Idle and sleeping use one still original vector at every size, without animation
strips or a breathing loop. Sleeping keeps its closed eyes and resting pose. The
pointer turns the eyes and nothing else (R-SLIME-05). No state draws a detached
droplet or bubble, and there are no elements, keyframes or sampled data for them.
Working retains its 900ms body loop with 24 cels, its eyes in the same beat; other body timing is unchanged.
Hidden documents pause animations in phase; offscreen surfaces and descendants
retain `animation: none !important` to avoid long-thread freezes.

MembersShell's column is global, with a same-sized chief
conversation row, folders and group chats. No face strip or separate Team page.
Folders support add/rename/delete, persistent collapse, member drag/drop and folder
drag reorder using existing groups/members position fields. Member brain selection
stays in details. The plus opens the existing member profile and group chat creation.
The chief of staff leads the list and keeps the member's own menu; Raphael is not in the list (R-RAPHAEL-UI-01).
Selection follows the visible page, independently of the remembered conversation.
Hiding the conversation clears member and room selection immediately; opening it
restores only its active member or room. Away from the conversation no row is selected.


## Sub-features

Persistent folder collapse, the shared chief conversation row, identity/personality, profile editing, avatar selection, memory, routines, skills,
commands and voice settings, and the switch at the top of the settings page's Tools: write mail as a draft for the owner to send
(`draft_first`, on by default; see the P08c section of [Conversation](conversation.md)). A member asks another member with no
question to the owner, and no setting adds one (R-DELEGATE-09). Members have independent conversations.
The owner's primary contact (P15b-1, the last section) takes the top display slot, with the chief role. Details and pickers remain badge-free. `memberRole` uses the single three-language `rooms.chief` key for the current chief in the sidebar, pickers, participant tooltips and member usage; ordinary profiles retain their role text. This does not write profile data; the unique primary contact also holds the chief capability and coordinates rooms.

## How to get to it (user POV)

The fixed sidebar is present on every page. Only the open conversation is current, including Raphael's own entry. `sidebar-shell` and `sidebar-selection` check that the mark leaves with the conversation page and returns to its one row (`sidebar-room-away`, `daily-footer-away`, `start-conversation`, R-SIDE-11). Its chief uses the same compact row as colleagues. Folders preserve their collapsed state; drag members between folders or reorder folders. Below 768px the list is not hidden behind a menu button or a drawer: it is the 88px rail of faces (see Rows, width, rail and foot below). No separate Team page remains.

Both sides are resized by dragging (R-UI-110): there is no fold button and no handle is drawn, only the cursor changes over the edge and a thin line shows while it moves. The list's right edge drags it from 240 to 400 px (on a Mac in a window at a zoom under 100% the least is wider, so that the top row's buttons stay clear of the window's own: 316 px at 50%); it folds to the 88 px rail below 150 px and opens again above 170 px. At either boundary the current state holds, including with an off-centre grip at fractional zoom. Both edges write their width as a property that is not inherited, on the elements that read it (R-PERF-25), and hold the window's cursor with one shield element (R-PERF-26); `sidebar-resize-smooth`, `sidebar-resize-reading`, `panel-resize-smooth` and `panel-resize-reading` drag them with a real pointer over a long conversation (read at its bottom and in its middle) and measure the frames; while an edge is held the conversation takes the width it has, keeps its left edge in its pane and keeps the line read where it stands, so no word is covered by the panes (R-PERF-27). The details panel starts at 301 px, rounded to the nearest pair of screen pixels at each zoom, until a saved width takes its place. Its left edge drags it from 300 to 720 px; narrower than 240 px it closes, and the header's name opens it again at its kept width. The panel is limited to 60% of the window. Under 1120 px it overlays the conversation and leaves at least 16 px clear. The two separators report their actual width and range. Start at 720 px, widen to 1120 px and check the unsaved list returns to 300 px on a 1× grid, leaving at least 424 px beside the panel. Release an edge at a different position without an intervening move and check that position is saved. Drag each to its limit, narrow the window and widen it again. The fractional widths return, including after restart. Arrows move each edge 16 px from its visible position, snapped to the grid (Enter folds or restores the list or closes the panel); Ctrl+B still folds the list. On the rail the update button is a 28 px circle like the plus and the Connections icon.
Opening a side chat or going back keeps the current Details width and main conversation position, before and after a drag. Check `pane-widths.test.ts` at 140% and in a narrow window.

```powershell
npm run look -- sidebar-rail sidebar-rail-dragged-open sidebar-dragged-wider panel-dragged-wider panel-drag-keeps-place panel-close-keeps-place panel-drag-closes --theme both --width 1120,720,1920x1080
```

The drags and toggles are measured too (R-PERF-25, R-PERF-26, R-PERF-27): frames, style work, elements restyled per write, how far any text reaches past the conversation's area, how far the line read moves, and whether a word jumps and comes back.

```powershell
npm run look -- sidebar-resize-smooth sidebar-resize-reading sidebar-resize-busy sidebar-toggle-smooth panel-resize-smooth panel-resize-reading panel-resize-busy panel-toggle-smooth --theme both --width 1120,720,1920x1080
```

### Rows, width, rail and foot (R-SIDE-01)

Measured at 1120 x 900: a row is a 54 px highlight with 12 px
corners, 12 px in from the list's edges and 58 px from the next. A 36 px face sits in the middle vertically, 10 px from
the 14 px name and 13 px preview. A pinned face measures 60 px in the open list. A folder's 13 px label sits 32 px below the row above it and 18 px above its first row. Only a folded folder at rest shows its count. Changing the count leaves a rail card in place. Inserting a row above its face moves the card with it. Hover or focus on its heading reveals the controls instead. The hidden folder counts both members and group chats. Open a hidden room's menu in `sidebar-hidden-folder` and update another preview. The same row, faces, menu and focus remain in place. The list is 300 px wide at every window width from 768 px up, and the conversation keeps at least 424 px
while a side is dragged; a dragged width (240 to 400 px) keeps winning. Under 768 px the list is the rail of faces,
88 px wide, with no menu button, drawer or scrim: each face 36 px on a 54 px square (lit for the open conversation) 58 px apart, a faint line
under the pinned faces or the first member and between folders (Raphael's face stands in the row at the top), the unread dot on the face's corner, a card beside the face under the pointer (below), a right click opens the row menu,
and at its foot the plus alone (the plus opens the list's own menu; the rail has no search), the Connections icon
and the owner's 36 px face on a 54 px button (the account menu). The plus, Connections and update buttons are 28 px circles. Folders folded in the list stay folded in the rail, and a folder's heading and the hidden folder are not reachable there
(an open hidden folder takes no room on the rail and draws no line, and is open again when the list opens)
(widen the window). The wide list's foot is one row (R-SIDE-01): the owner's 36 px face starts 20 px from the left. The 36 px Connections pill starts 8 px after it and ends 20 px from the right. Neither has a tooltip. Tab follows the row from the face to Connections. On the rail it visits any update first, then the plus, Connections and the face.
`sidebar-metrics` records the numbers (width, pitch, highlight, type, foot, rows that fit), `sidebar-air` asserts them (and the rail's),
`sidebar-air-foot` the same foot on a list dragged narrow, `panel-widest` (the details panel dragged as wide as it goes beside the conversation: at 1120 the conversation keeps at least 424 px), `sidebar-rail-menu` the right click, `sidebar-drag-row` a dragged row at the new height.

```powershell
npm run look -- sidebar-metrics sidebar-air sidebar-air-foot sidebar-rail-menu sidebar-drag-row panel-widest sidebar-rail sidebar-drawer sidebar sidebar-many sidebar-unread --theme both --width 1120,720,1920x1080
```

### The card beside a face of the rail (R-SIDE-10)

On the rail, rest the pointer on a face for 150 ms, or reach it with Tab: a card opens 12 px right of the rail, level with the
face and at least 8 px inside the window. It fits within 264 px including its edge and padding, with the name and under it the latest line of that conversation, in the words the open list shows (words not yet sent and a
question that waits for the owner come before the last line, in that order). The next face shows its own at once. A working member's public
action appears even on a newly drawn photograph. A waiting light suppresses the action, including while a draft is shown.
Raphael and pinned members announce the waiting state once and describe just the question. A waiting member or room row speaks for its visible dot. A draft leaves the waiting state audible. Typing or clearing a draft updates the entry once per change. When there are no words or action, only the name appears. It closes on leaving, a press, a non-modifier key, a
scroll or a drag. The open list keeps the ordinary activity tooltip. Touch and held buttons open no card. Moving the pointer
anywhere in the window releases the keyboard card without changing focus. A stationary pointer leaves it alone.
After a scroll the focused face can show its card again after 150 ms if the face is in view. Insert a row above it and check that the card follows the face by 58 px. With only the button padding in view the card and accessible description disappear.
`rail-card.ts` draws it from the row under the pointer; `rowWords` (`member-column.ts`) makes the line for the rows, the pinned
tiles and Raphael's entry alike. `rail-card.test.ts` holds its words, times, place and what a screen reader hears;
`presence-rail-hover` measures the gap, one 20 px name line, one 18 px action line with an ellipsis and two 18 px preview lines in a window.
Folding clears the ordinary tip. The card shares one place with other tips, chart readings and link previews. A menu or popover
cancels even a pending tip and keeps that place until it closes. Native HTML and SVG titles give way too, with a chart point's value still available to a screen reader. The window audit counts a menu and its submenu together (R-UI-26).
The card measures a new preview once and ignores unchanged labels and updates to other faces. Scrolling a focused face out of view clears both the card and its description.

```powershell
npm run look -- presence-rail-hover presence-sidebar-hover sidebar-rail --theme both --width 1120,720,1920x1080
```

### Reordering the sidebar follows the pointer (R-SIDE-03)

Reordering follows the pointer: a drop does not send one `members.update` for each member of the folder (or one `groups.update` for each folder), wait for
each, and draw the panel, the settings page and the conversation again for every change the core announced. `dropMember` and `reorderGroup` in
`members-shell.ts` work out the list the core will answer (`member-order.ts`: `movedMember`, `movedGroup`, the numbering of `store.py _move`), draw it
at once (`place`: only the column is patched), and save with one request through `reorder`. While a save is out no roster read is drawn (`saving`; a read
that began before is dropped by `loads`); afterwards one read confirms, and a roster that differs only in places, folders and the roster's order or revision
(`withoutPlaces`) is followed by the column alone. A save that fails puts the previous list back and toasts the error.
Facts to keep: `position` counts every member but Raphael across all folders; the core numbers them again from 0; dropping on the hidden folder is not a drop;
a row that would stand where it stands asks nothing.

`sidebar-reorder-members` (a row down its folder), `sidebar-reorder-across` (a row into another folder) and `sidebar-reorder-folder` (a folder above another) run the
`drag-probe` step (`app/scripts/look/drag-probe.mjs`) with a real pointer on fifteen members in three folders (`sidebarDrag`, a mock core that answers in 16 ms
and numbers places as the core does) with the slimes moving. It keeps a Chrome trace of the press beside the report
(`drag-probe-*.trace.json`) and fails on: the row standing later than 150 ms after the drop (`orderMs`), more than one distinct order shown, more than one save or two
roster reads, a main-thread task over 100 ms, any element made new or removed in the conversation, and any row, folder or face of the list that is another node afterwards
except the moved row. Measured (mock core at 16 ms per call, light, 1120 x 800, the row standing after the drop / saves / roster reads): row down its folder 9 ms, 1, 1;
folder above another 12 ms, 1, 1; row into another folder 48 ms, 1, 1 (the longer one is the style recalculation of the moved row's new
nodes and the focus the list gives back to it; its slime node is the one that was there). At 4 x CPU slowdown (`LOOK_CPU_SLOWDOWN=4`): 83, 367 and 65 ms.
The same press has a task of about 350 ms at 4 x (24 ms at 1 x) at its first hover and drag start, from restyling the list (983 elements): it is not the drop, and
`limits` is read at 1 x. The real core takes about 16 ms for each members.update or groups.update (a fresh database with fifteen members: `sync_homes` rewrites every member's home on each change) and 3 ms for members.list.
Read the report's `assertions` for `dragPhase`, `dropPhase` (script, layout, style and task ms),
`dragoverMaxMs`, `longTasks`, `orders`, `replaced` and `trace`.

The line is drawn only where the drop changes something (R-SIDE-07): `landingAt` in `member-column.ts` asks `movedMember` / `movedGroup`, the check the drop is saved by,
so a row over its own place (before the row that follows it, last where it is last) has no line and no allowed drop. `sidebar-drag-nowhere` rests a row over its own place
and requires no line, `sidebar-drag-folder` carries a row over another folder and requires one line at the row it lands before, inside that folder, and
`sidebar-reorder-before-primary` drops a row with a real pointer before a row of the chief's folder when another member is the chief (`primaryMember`; the chief leads outside the folders): it lands there, not last in the folder.

```powershell
npm run look -- sidebar-reorder-members sidebar-reorder-across sidebar-reorder-folder sidebar-drag-row sidebar-drag-nowhere sidebar-drag-folder sidebar-reorder-before-primary --theme both --width 1120,720,1920x1080
```

### The sidebar's lights: one dot, one meaning (R-SIDE-04)

A member that is only thinking has nothing to show, so it must not light the list; only a message it really sent does, and the colour tells what kind of news it is. `MembersService.turn_arrived`
marks a thread unread at an `agent.turn` event of a private turn that is written, whatever its status, and a running turn is written when it starts and again at each
step (a routine's turn the moment the routine starts), so a turn that is still running marks its thread
only once it has sent a reply (`_has_reply`; a progress line is not one), and a member that only thought has no dot.

One dot per row (a member, a group chat, a pinned face; on the rail the face's corner), the strongest of: orange `--wait` (a question or an approval waits for the owner: `waiting` or the
activity `blocked`; it stays until answered), red `--err` (`unread_kind` `failed`, or a run that failed unseen: the activity `error`), green `--ok` (`done`: a task or routine that ended well, a group
chat whose meeting ended), white `--text` (`message`), none (a member that is thinking or working: its slime shows the work). The core says what the unseen news is (`unread_kind`, `members.list` and `rooms.list`;
`unread_kind()` in `members/service.py` ranks failed over done over message over the unseen turns); `sidebar-light.ts` `lightOf(row, open)` picks the light and `lightHTML` draws it, for the list, the
rail, the pinned tiles and group chats alike. The open conversation has read white, green and red (the core clears them with `members.read`) and keeps only orange. The dot keeps its size and place, never
animates, has no tooltip and names itself (`members.waitingShort` "Waiting for you", `members.lightFailed` "Needs a look", `members.lightDone` "Finished", `members.unread` "New messages"). The header's member picker shows the strongest light of the other members.
`sidebarLightRules` in `checks.mjs` runs inside `sidebar-shell` in every sidebar scene (at most one dot a row, one of four lights, named, still, and no dot for a member that only thinks). `sidebar-lights` draws
a thinking member, a message, a task that ended, a failure, a question that waits and three group chats (a message, a meeting that ended, a question) and checks each against what the roster earns, in the
colour of its token; `sidebar-lights-rail` the same on the rail, `sidebar-lights-pinned` on pinned tiles, `sidebar-lights-thinking` four members that only think (no dot at all), `sidebar-lights-open` opening the
white, the green and the orange row (white and green go, orange stays). `sidebar-lights-hover`, `-hover-room` and `-hover-pinned` put the pointer on a
member's row, a group chat's row and a pinned face: `sidebar-light-steady` holds the light and the end of the words as far from the row's edge as every other
row's (a face's light where the other faces' stand) and no 「more」 drawn: rows have none, so nothing makes room. The palette check holds the four colours at 3:1 on every row surface in both themes. Gotchas: a fixture gives `unread_kind` per member
(`sidebarLights` in `mock-ipc.js`, which also says what each row must earn in `data.expectedLights`), and the real core's `members.read` clears it, not the app alone.

```powershell
npm run look -- sidebar-lights sidebar-lights-rail sidebar-lights-pinned sidebar-lights-thinking sidebar-lights-open sidebar-lights-hover sidebar-lights-hover-room sidebar-lights-hover-pinned sidebar-unread sidebar-rail --theme both --width 1120,720,1920x1080
```

Select a member, then click the stacked header title for details.
At compact width press a member's face in the rail to select a member first. The same title
closes the panel; its close button updates the same remembered session state. Details holds the face (a press shows
every picture and colour at once; under the pointer the face dims along its own outline with a white pencil in its middle, as on the owner's photo in Settings), the routines, for Raphael its proactive settings, and `settings.paneMessaging` ("Messaging"; each Telegram, Slack and
Discord bot not set up is one row with `members.setUp` ("Set up"); a connected one expands to show its pairing rows in the same card). The saved side chats of the selected conversation come last. The member's other settings (computer, tools, skills and commands, personality and instructions, notifications)
are on its own page behind the gear, not in the panel. A bot's
`members.setUp` and the header's share send the typed words into that member's conversation with an `intent` (chat-ask.ts): the
member sets it up there, with a card for a token, and share answers with a template card. Settings holds no bot. Scenes: details, raphael-details,
member-avatar, slime-picker, slime-picker-tab, work-messaging-setup, work-messaging-pairing, messaging-paired-aligned, telegram-disconnect-ask, telegram-disconnected. The sidebar plus is the member creation entry; verify the
complete flow for creation changes.

`work-messaging-pairing` measures the Slack and Discord pairing codes and controls inside their Details card,
including a long unbroken code, and checks that each row offers a copy action for the whole code (R-PANEL-12).

Telegram, Slack and Discord each show one button with the platform mark, bot name and dot beside an independent switch.
An established pair starts closed. Check focus and `aria-expanded` after opening and closing. A new code or a bot without a pair opens the details.
Errors remain visible when closed. Keep each code, its copy control, the time left and the Refuse and Allow buttons.
Disconnect sits beside the sole person or the pairing instruction. With multiple people each has a bin and Disconnect stands alone below.
The red confirmation explains that messages stop and the bot token is deleted. Confirming returns to setup (R-PANEL-12, R-UI-56, R-UI-184).

A member's face is a slime (R-UI-116, R-SLIME-PICK-01): its picker in
the details panel, on the settings page and in the maker shows the slimes alone, with no generate tab and no picture drawn by an image
model. It is laid out as a colour picker (`slime-tabs.ts`): the open colour's slimes, four across and large, and under them
eleven colour swatches in two centred rows of six and five, one chosen with a ring, each named by its colour only in its
tooltip and accessible name. The 88 faces share a dome. Horns, hair, hats and markings identify the character. Opaque masks cover the eyes in both static and animated poses; the two with eyes painted on them (silver butler, turtle) turn those by about a third as far, and they stay in every state.
The resting drawing and every body cel carry the same rims. In the dark theme a thin light rim follows a dark slime or the dark
things a brighter one wears. In the light theme only near-white parts get a thin dark rim.
Each label gives the slime's colour and place, and each saved avatar key keeps both. A member wearing a plain
colour opens the picker on the nearest colour. The colours stand on one another in one cell, so the picker is one size and a press on a swatch moves nothing; Left
and Right move between swatches, Up goes into the colour and Down to its first slime. Scenes: `slime-picker` (slimes above the
swatches, one chosen, inside the window, no heading), `slime-picker-tab` (presses another swatch and compares the picker's, the
place's and every swatch's box before and after), `slime-characters-large` (every slime at 72 px, a row per colour),
`member-avatar`. A picture
drawn earlier still shows where it is the face (`mb-av-pic`, from `avatar_url`). Under the pointer the
face itself dims along its outline (a slime's base and hat included, never a circle that leaves corners) with a white
pencil in its middle. Scenes: member-face-hover, slime-picker, slime-picker-tab.

R-UI-221: scroll the list until a member with a white or green dot is out of view: `unread-more.ts` shows the button at
that end, and a press brings the row to the middle. Look at both ends, at a folded folder and at the narrow sidebar.

### Words not yet sent stand in the row (R-SIDE-05)

A conversation's sidebar row shows what the owner is writing there before it is sent, as messaging apps do: the second line reads
`members.draft` ("Draft: <the words>") in place of the last line, for a member and a group chat alike, the open conversation's row too. The words come from the kept
draft (`composer-drafts.ts` `writeDraftWords`, which the composer calls 300 ms after the last key and again when the draft is sent, emptied or
given up) and every write tells its key (`DRAFT_EVENT`); the member column and the group rows redraw on it, and `patchHTML` touches only the line
that changed. `unsentWords(scope, id)` reads a member's main conversation's draft first, else another of its conversations', or a group's
(`room:<id>`); it parses the kept drafts again only when they changed, since every row of every draw asks. A quote alone or spaces are no words.
A draft stands in place of a waiting question's gold line. `sidebar-draft` types in a member's composer and waits for the row's `members.draft` line,
`sidebar-draft-cleared` empties the composer and waits for the last line to come back, `sidebar-draft-room` does the same in a group chat.
Gotcha: the line follows the kept draft, so it changes 300 ms after typing stops, not on each key.

The last-message preview in both kinds of row uses `plainLine` to remove Markdown and HTML even if the source was cut
inside an emphasis span, code span, link destination or tag. It keeps the link or image label and any truncation ellipsis.
`members.test.ts` covers clipped previews, HTML text and literal punctuation in words.

```
npm run look -- sidebar-draft sidebar-draft-cleared sidebar-draft-room --theme both --width 1120,720,1920x1080
```

## Driving it with look

```powershell
npm run look -- members-expanded sidebar-folders --theme both --width 1120,720,1920x1080
npm run look -- details member-avatar member-edit details-routines details-routine-view details-routine-hover details-skills details-commands details-notify --theme both --width 1120,720,1920x1080
npm run look -- sidebar-folders member-text --theme both --width 1120,720,1920x1080
npm run look -- member-delete-ask member-delete member-conversation-sections --theme both --width 1120,720,1920x1080
npm run look -- member-maker member-maker-chosen member-maker-made member-maker-enter member-maker-greeting member-maker-taken member-maker-escape member-maker-x member-maker-cancel opener-toggle-member-maker shortcut-new-in-composer --theme both --width 1120,720,1920x1080
npm run look -- slime-states slime-picker slime-sizes slime-gallery slime-motion-idle slime-motion-busy slime-motion-moments slime-motion-change slime-sharp slime-pointer slime-cost --theme both --width 1120,720,1920x1080
npm run look -- member-face-hover slime-picker slime-picker-tab slime-characters-large --theme both --width 1120,720,1920x1080
npm run look -- slime-places slime-places-settings busy-team-calm --theme both --width 1120,720,1920x1080
```

These walk the owner's flows to their end: `member-delete`
deletes 小森 from the row's ⋯ menu after the confirmation (the menu offers `members.sideDelete` ("Delete"); the question is a name, one sentence about the member and its conversation, Cancel and
Delete, and the call carries only the id: `member-delete-ask` checks it, the computer is the core's to remove,
see [Member computer](member-computer.md#deleting-a-member-removes-its-computer), and what colleagues did for it stays theirs, R-DELEGATE-10); `member-conversation-sections` checks that a member's details have no
conversation list and nothing that makes one (one conversation per
member, R-UI-103);
`member-maker*` is `members.newMember` ("New teammate") as one small dialog (R-MAKER-01), slimes only (no pictures, for copyright; other people's bots come from the
store). It is centred over the dimmed window, 442 px wide like the small dialogs
and about 540 px high at most 600, nothing scrolling inside. Top to bottom: the title and ×, the large slime
(96 px), the name (centred placeholder `members.name`, "Name", the only field), the same tabbed picker as a member's face popover
(`slime-tabs.ts`, one component with two consumers: the dialog stands it in a `.menu.mb-avpop.cr-picker`
wrapper and takes off only the popover's chrome), and `common.cancel` / `members.create` ("Create") at the right (`members.create` disabled until a name).
It opens on the colour of the character chosen at the start by the number of members.
It asks only for a name, with no template button or store tab (the store and the
templates are reached from the sidebar's + › `store.title` ("Store"), R-STORE-08). `member-maker-box` and `member-maker-tab`
measure it before and after a tab press, `member-maker-enter`, `-escape`, `-x`, `-cancel` and
`opener-toggle-member-maker` (the + pressed again) are the ways it ends, `member-maker-taken` the refusal of a
name another member has. The member opens and speaks first, typing while its own model writes the greeting
(R-COLLEAGUE-02: its own line and ONE question card, the only tool it may call; a
failed one is an ordinary failure line whose `chat.regenerate` ("Regenerate") calls `members.greet`), and the
owner's answer to the card starts the set-up (R-COLLEAGUE-08, below) that saves its job through
`set_my_job`, offered only while it has none. Whoever makes a
member greets the same way: the
`member_create` tool Raphael or a member uses starts the greeting (core tests
members/test_model_greeting.py, test_management.py; look admin-approved), and a member's conversation that is
still empty when it opens (one made before) asks `members.greet` once (agent.ts `greetIfSilent`;
agent-members.test.ts), so a member's empty conversation is only the ordinary layout until it comes (R-UI-183); Raphael's empty conversation begins its guided
tour (R-RAPHAEL-05). Conversations are never deleted and no menu clears one; messages are deleted one at a time.

Keep details/resource-pane/avatar-menu/edit-dialog PNGs; check layering, focus and
scroll access. Current scenes open editing but do not save. For creation work extend
shared scenes to create a synthetic member, open its avatar picker while the dialog
is open, save, open its conversation and reopen details. Assert identity/avatar and
selection. Native proof must also relaunch the isolated dev instance and confirm
persistence, then remove test data.

Routine, skill and command rows put edit/delete in their overflow menus
(R-UI-11). Routine switches remain on their rows. Existing edit and approval
behavior remains in the shared editors and controllers.

## Gotchas

Fixture member 1 is 小晴 with conversation 11, the chief of staff unless a scene says otherwise; member 0 (拉斐爾 in the fixture) is Raphael, flagged, wearing the first blue slime always.
Skills/commands/voices have empty fixture collections. Seed resources before claiming
populated-resource flows. Native avatar picking/cropping, files, audio output and
provider behavior need native evidence. A dialog screenshot does not prove saving.

## Where a slime moves (R-SLIME-01, R-SLIME-02)

A slime moves in two places only: a member's row or tile in the left list while that member works, and the thinking or waiting line of the open conversation. Every other slime is a picture (`data-slime-still`: its resting pose with its colour, hat, crown and accessories; no strips, no animation, no clock), of which only the eyes turn to the pointer. `faceHTML` and `slimeFaceHTML` take `moving` for the two places; the default is a picture, and the header's (`moving: "eyes"`, `data-slime-eyes`) is one whose eyes show what the member does. `slime-places` opens a working member's conversation with the panel and fails on any slime outside those two places that is not a picture or has anything running on it but its eyes' blink or turn (`slime-places.mjs`); it asks for a moving slime in the list only while the list is on screen (`listShown`), so at 720 px, where the list is a closed drawer once a conversation is open, the list is not demanded (an off-screen face pauses by design); `slime-places-settings` does the same on the member settings page. `busy-team-calm` is the event storm for a screen that flashes when it updates: a member's steps and words arrive for five seconds while a MutationObserver over the list, header, thread and panel fails on any replaced element, any text emptied or blank at a frame, any scroller that moved and any slime moving outside the two places. Judge the contact sheets at both themes and three sizes: the header (its eyes aside), panel and cards show the slime at rest, and the list row and the thinking line show it moving.

## What a slime's eyes say, and where they look (R-SLIME-04, R-SLIME-05)

`slime-eyes.ts` holds both. The body, the colour, the hat and every mark are one slime in every state, and every state has two eyes, never a sign:

| State | Eyes |
| --- | --- |
| idle, arriving | two open eyes, resting ones to the side |
| sleeping | two lids; open while the pointer is on what holds the slime |
| thinking | no face: the slime turns into three dots (below); the header's picture keeps its open eyes, raised and to a side |
| working | narrowed eyes |
| searching | open eyes that go from side to side and blink now and then |
| computer | open eyes that look down |
| waiting (for a colleague or a task) | two short lids |
| blocked (waits for the owner) | eyes wide open |
| done | two happy arcs |
| error | two sad arcs |

Each change is a blink of 220 ms (`changeEyes`); with reduced motion the shapes change at once. Open eyes also blink on their own (`slime-blink.ts`): one face at a time, each about every five seconds, never with reduced motion or in a hidden window.

Thinking (`slime-dots.ts`, `slime.css`): a slime that moves stays as it is for 400 ms, then its body shrinks into a dot that parts into three (360 ms), and the three rise and light one after another in one wave, one round in 1.3 s. A step of work, search, computer or waiting shorter than 700 ms leaves dots that show as they are. When the thought ends, at whatever moment, the dots go back into the body (320 ms). The dots are three HTML elements over the resting vector, so thinking has no strips; a redraw or a return to sight carries on from the same moment. A very dark body in the dark theme and a very pale one in the light theme have their dots mixed with the text's colour (`data-shade`). With reduced motion the dots stand still. A press does not squash a thinking slime. To see it: send a message and watch the member's row and the line under the message; a reply that comes within 400 ms shows no dots.

Where they look (`CHOICES` and `AREAS` in `slime-eyes.ts`): a row or tile of the left list, the first member's button beside the search, a picker choice, a starter and a row of the palette or the member search look up and to the right at rest and working, and straight ahead while the pointer is anywhere on them; the open conversation's slime and a search card's lit row always look straight ahead and stay awake. A sleeping one only opens its eyes. The details panel's and the settings page's face follow the pointer anywhere in the panel or page. Elsewhere (the header's pill, a group chat's heading, a message, the line of a reply, a card) the eyes turn to the pointer while it is on what holds the slime. Only the eyes move. `slime-pointer` checks one row of the list: aside at rest, straight ahead anywhere on it, aside again.

## How a slime moves, and why it stays sharp

The slimes are the app's core: they must be sharp and their motion fine and cute. Judge them on a 1920x1080 screen at 100%.

Sharpness (R-UI-63). At DPR 1 in software Edge, an SVG-group `transform` animation broadens the antialiased fringe compared with the same pose drawn without animation, and pausing keeps that blur. The compositor/resampling explanation is an inference from pixels, not a successful layer trace; GPU and WebView2 remain separate acceptance.

Active states deform vectors through individual `translate`, `rotate` and `scale` properties. Arriving has no opacity animation: combining its fade with a squash broadens the fringe. Idle at up to 72px uses two seven-cel vector strips: the body and the eyes. CSS steps slide HTML strips by three whole avatar widths, with a fixed three-box paint reserve, avoiding both raster resampling and per-frame SVG layout across the sidebar. Larger faces repaint a breathing path and eye motion directly. Small faces fit eye spacing, centre and stroke to the pixel grid. Avatar sizes are rounded to whole pixels. A 120px outer paint reserve prevents a wide landing from contributing scrollable overflow without cutting horns or wings. The surrounding control never changes geometry.

`slime-sharp` captures a nearly stationary running animation and then cancels every animation, preserving only its computed animated properties inline. It covers nineteen idle sizes (18-120px, including the 19px room face), all nine active states at 40/96px, and a transition at 40/72/96px. It records changed pixels and each size's antialiased pixel counts. A wider fringe (over 5% plus two pixels) fails; a different coverage value on the same antialiased edge is retained as evidence, not mislabeled as blur. The four-times nearest-neighbour enlargement includes the entire specimen area, running above static. `LOOK_SLIME_BASELINE=a47aa935` runs the same check on the original local commit and must fail. This is a diagnostic environment override, not a product setting. No network is used.

Motion is CSS keyed on `data-state`; JavaScript runs only at creation, state changes and pointer events. Idle's 23.3s body and 9.7s eyes share no beat, with per-member `--slime-tempo` and clock-based `--slime-delay`. `--slime-since` preserves one-shot progress through redraws. Active states have anticipation, squash, landing and delayed marks; done and arriving play once, error holds its deflate, and sleeping has two separated Zs. `handOver` preserves the current pose through registered numeric transitions. A pair of rotations around a signed scale preserves shear without animating a cached CSS matrix. The first 320ms returning to idle uses that continuous vector before the cel loop takes over. Motion capture waits a rendered frame before freezing a newly created transition. The pointer turns the eyes alone; a press squashes the whole surface, so body, marks and eyes stay together, and it springs back on release. Reduced motion disables the whole surface, including the idle strips.

`slime-sizes` compares actual sizes with the shared search glyph at 20/40px. `slime-gallery` shows every state at sidebar and large sizes. `slime-motion-idle`, `slime-motion-busy`, `slime-motion-moments` and `slime-motion-change` retain timed strips. `slime-pointer` drives real pointer hover/down/up and checks a stationary control. `slime-cost` measures the same twelve-slime sidebar for 12 seconds per variant, original commit then working tree, preserving colours, hats and layout; it records main-thread/style/layout/script and whole-browser CPU as percent of one core, without a machine-dependent pass threshold. R-UI-54 permits an explicit full-box clip margin; the maker additionally checks the visible paths against ancestor clipping bounds.

The selected consumer matrix is sidebar, sidebar-many, sidebar-rail, sidebar-group-avatar-four, details, member-text, member-avatar, member-maker-chosen, member-maker-made and home, plus the eleven slime scenes above, at both themes and 1120/720/1920x1080. Inspect every contact sheet, the state strips and full-size consumers. The native `slime-sharp` journey is implemented for a later isolated WebView2 check; its existence is not a passed native result.

## Sidebar administration

Raphael and every member can administer the sidebar from their own conversation: overview, member creation
and editing, groups, any member's routines, skill imports and command templates (everyone's abilities are the same; Raphael is the default member and the chief role only decides who the owner brings work to
without authority over who speaks in a group). The owner still confirms every change at the end of the turn.
Management tools, including the legacy create_member alias, are offered to every speaker, never to one that another member asked. Both creation names share the same ten-per-turn limit and member service. Creation uses distinct available
presets, then the neutral silhouette, and the create dialog defaults.

```powershell
npm run look -- admin-approval admin-approval-batch admin-approval-long admin-delete-approval admin-delete-approved admin-delete-many admin-delete-many-approved admin-approved admin-denied --theme both --width 1120,720,1920x1080
npm run look -- member-draft member-draft-edit member-draft-done --theme both --width 1120,720,1920x1080
```

The scenes retain full approval fields, allow long instructions to scroll by
keyboard, keep actions below the details, select the member after approval and
assert that rejection leaves the roster unchanged. Deletion uses the existing T3
held approval even in Direct mode. The boundary fixture does not prove model
selection or persistence: core tests drive API turns and authenticated HTTP MCP
turns through the real member service. Live provider/CLI and native relaunch
checks remain separate.

Where the owner's setting asks first (`chat.modeAsk` "Manual" or `chat.modePlan` "Plan") every brain collects the entire turn's reversible
member/group changes in one card, including eight-member requests across multiple model
rounds or sequential CLI MCP calls (a safety rule that asks does the same in `chat.modeDirect` "Auto"). In `chat.modeDirect` the
changes are made at once, like any other tool of their tier, and the model has the real IDs in
the tool results. Every member lists name, role, blurb and group. Approval applies the entire
transaction; rejection or expiry applies none. An invalid operation rolls everything
back without publishing partial roster changes. Deletions retain per-member T3 cards.
Chinese and Japanese labels use full-width colons; English uses colon-space.
The admin-approval-batch scene checks all eight entries, internal keyboard scrolling
and the one pair of actions in both themes and widths. When structured `drafts` are
present on `team_admin_batch`, the conversation renders `.draft-panel` with an
editable `.draft-card` per proposed member (face/preset picker, name, role, blurb,
group dropdown, expandable personality/instructions, remove button) and primary
count CTA (`members.draftCreateCount`, "Create N"), then settles into an expandable `.draft-done` summary
(`Created COO, PM, RD`) once confirmed (`member-draft`, `member-draft-edit`, `member-draft-done`).

## Codex subscription isolation

Codex brains use a private home and empty working directory for each conversation.
Only Raphael's MCP server is configured; its tools are direct, with personal apps,
plugins, hooks, skill discovery, memories and project documents disabled. Existing
personal Codex rollouts are not imported. Isolated sessions resume independently.

Offline proof: core/tests/agent/test_cli_brains.py checks the actual fake child's
command, environment, login snapshot, cleanup and session migration. The login
snapshot has no refresh token; an expired access token requires the owner's Codex
to refresh its login before the next Raphael turn. Browser fixtures cannot prove
this boundary. For live acceptance on a Codex brain, ask Raphael to create members
and check the turn's MCP steps show team_overview and member_create, not other tools.

A subscription turn that ends with HTTP 429 (Codex "Too Many Requests", Claude Code
`api_error_status` 429) is rate-limited unless the quota windows say the plan is used up.
A turn that has not started a tool, asked a permission or called Raphael's tools runs again
after 20 s and 60 s with one progress line per outage (a room or background turn, which no one sits
waiting on, after 30, 60, 120 and 240 s); turns that already
acted end at once with a specific rate-limit message, and a background task keeps that message
with the reason `cli_rate_limited`. Offline proof: core/tests/agent/test_cli_brains.py,
core/tests/background/test_room_cli.py and core/tests/members/test_cli_brains.py.

## The primary contact (P15b-1)

The owner chooses which member is their primary contact, the Bot that new work is brought to and that hands it to the colleague it belongs to.
The first slime ever made is the primary until another is chosen, and exactly one is at a time (nobody while there is no slime; Raphael never is). As R-UI-107 says, only the primary's own menu (the
row's more button or a right click) hands it on: its last item, after a hairline, is `members.sideReplacePrimary` ("Replace with another"; the arrows icon), offered while another slime exists. It opens `members.primaryTitle` ("Choose your main contact"),
a list of real buttons (the other visible slimes, not the primary now, never Raphael) with nothing chosen, `common.cancel` and the primary `members.sidePrimary` ("Make primary"), which waits for a
choice. Tab reaches the chosen row once, or the first visible row before choosing. The four arrows move the check and focus together, wrapping within the filtered list. Position alone identifies the primary: no star badge is drawn in the column, face strip or details, and the menu uses the arrows icon instead of a star.

A member's row menu is grouped, with hairlines between the groups: `members.sidePin` ("Pin"), `members.moveTo` ("Move to group") ▸, `members.sideUnread` ("Mark unread") | `members.sideEdit` ("Edit") | `template.export` ("Share as template") | `members.sideHide` ("Hide"), `members.sideDelete` ("Delete") (red, last).
The primary sits in the top slot, so its menu has no `members.moveTo`: `members.sidePin`, `members.sideUnread` | `members.sideEdit` | `template.export` | `members.sideHide`, `members.sideDelete` | `members.sideReplacePrimary` (the core hands the role to the next slime when it is hidden or deleted). Raphael has no row and no menu. Clearing a member's conversation, duplicating a member and marking every member read are not in the menu
(one conversation per member, R-UI-103; fewer choices).
The primary takes the large top slot in the member column, collapsed strip and sidebar board. The same chief-first order lists member/conversation pickers, mentions (Raphael last), room membership/responder choices, room participant faces/role choices, and routine choices, all of slimes only. It never mutates stored groups, pins, identities, current conversation, default recipient or the core roster.
A pinned tile (the large faces at the top; R-UI-122) has the same family of menu, each row with a Lucide icon: `members.sideUnpin` ("Unpin"; unpinned pin), `members.sideUnread` | `members.sideEdit` | `template.export` | `members.sideHide`, `members.sideDelete` (red) | `members.sideReplacePrimary`, which is offered only while a member that is not pinned remains. There is no `members.moveTo` on a tile (its folder is where it returns to). `members.sideReplacePrimary` opens the same window as the primary's, under its own title and without `members.sidePrimary`: one press on a member (not Raphael, nobody hidden, not the primary) writes that member as pinned at the tile's `position` and then unpins the old one, so the new face stands exactly in the old tile's place and the old member is a row of its own folder again. `sidebar-tile-menu`, `sidebar-tile-picker` and `sidebar-tile-replaced` (fixture `pinnedTiles` over the long roster; the IPC double lists the pinned first and numbers positions again as the core does) assert the menu's shape, hairlines, icons and red `members.sideDelete`, the picker's candidates and buttons, and the end state with exactly two writes. Not covered: the owner's real roster order and a live core. Unit proof: member-actions.test.ts, member-column.test.ts, primary-picker.test.ts.

The primary holds the chief capability, is required in new or edited rooms and writes their single wrap-up; with no chief there is no room to make. Existing rooms missing a newly selected chief require membership adjustment; in-flight work is not replayed. Opening the Conversation page keeps its thread behavior; Raphael's shortcut always speaks in Raphael's conversation.

```powershell
npm run look -- members-expanded sidebar-folders member-row-menu sidebar-tile-menu sidebar-tile-picker sidebar-tile-replaced primary-contact-column primary-contact-menu primary-contact-picker primary-contact-picker-long primary-contact-set primary-room-picker primary-room-members primary-room-chief --theme both --width 1120,720,1920x1080
```

`primary-contact-column` and `primary-contact-strip` check the exchanged positions, Raphael's emblem and localized name tooltips; only the sidebar chief has a star. `member-row-menu` asserts the grouped row menu, its hairlines and the red `members.sideDelete` last. `primary-contact-menu` opens Raphael's menu while it is the primary and asserts `members.sideReplacePrimary` last, after a hairline; `primary-contact-picker` opens it from 小晴's menu while it is the primary, excludes it while offering Raphael, and after 小森 is clicked has one checked choice, `common.cancel` immediately before `members.sidePrimary` and no write before confirmation. `primary-contact-picker-long` opens the same window over fifteen characters, more than its list shows at once: every row keeps its face, name and words inside it and starts under the row before (R-UI-181), as `sidebar-tile-picker` asserts for the tile's picker. `primary-contact-set` asserts one `members.set_primary` call, the updated top row, badge-free details and no room/task/conversation mutation. The board scene also checks top-card visibility before/after fit, natural panel heights and no overlap. Member/new-conversation/mention/routine/room scenes assert the exchanged order; room choices require the current chief and routine selection stays unchanged. The member-picker driver uses the compact picker when available and the real new-conversation picker at wide widths.

The IPC double keeps `primaryId` as the core keeps the flag: the list's `team_context.primary_id` says it, a hidden or deleted primary is Raphael again, and a hidden member cannot be chosen. Unit cases cover default/explicit Raphael, valid and absent primary IDs, grouped/pinned/ungrouped slots, source immutability, details drafts, picker identities and restricted mentions.

The core keeps the flag on the member's row (schema v39, a unique index) and the roster is the one place it is read from: the snapshot's `primary_id`
(and equal `chief_id`) is in its revision, and every prompt (an API turn, a resumed CLI thread's per-turn sidebar block, a background task or
routine, each room turn) is built from it fresh. Offline proof: core/tests/members/test_primary.py (one at a time and its persistence, hide and delete hand it
back to Raphael, nothing else changes, each room reads the current chief without an automatic conclusion, a roster that kept the old one
is told apart on each path), core/tests/background/test_primary.py, and Guardian S02 (every Bot names the new primary as the chief after the
owner changes it; a brain that keeps the old one, never says it or names a different chief fails on both brain paths), S03.primary-dispatch (the primary hands
the work to 信件助理 itself) and S07.meeting (held with a primary that is not Raphael). Live brains and the native shell (the persisted choice
after a relaunch, the allowlisted `members.set_primary`) need their own acceptance.

## Editable member proposals (P05)

Where the owner's setting asks first, API and sequential authenticated CLI/MCP calls queue the
same turn-end proposal. Pending tool responses have no created IDs and explicitly prohibit
claiming success. Owner confirmation rechecks edited arguments against current safety rules and
applies the transaction once; the turn then goes on in the same turn (the API brain's own
conversation, a CLI brain's native thread) told what now exists with the real IDs, so a chief
asked to create a team and start it can hand the new members their work after the yes. A taken
name is shown when the card opens and checked again on approval. A conflict changes
nothing and keeps the submitted edits on the card. After a restart, Try again opens
the saved proposal for fresh approval. Cancel and a superseding turn discard it. Repeated
updates to one target merge their fields into one card. Nested member work cannot
administer the roster; deletion retains its separate held T3 confirmation.

The conversation creation picker offers Create from description for a nonempty
search. It opens the chief's ordinary composer with a proposal request. Raphael's
conversation has no naming/personality/work setup step. Editable
proposals and explicit profile updates remain protected by normal confirmation.
Group proposal names are editable and follow the existing native confirmation route.

```powershell
npm run look -- admin-cli-draft-edit admin-draft-cancel admin-draft-apply-result no-naming --theme both --width 1120,720,1920x1080
```

Core evidence: tests/members/test_admin_proposals.py covers both fake API and
sequential HTTP MCP paths, edits, the turn going on after the yes with the real IDs, the
automatic mode creating at once, a safety rule that asks, cancellation, expiry, resend,
atomic rollback, target scope, current safety, saved first Bot identity and replay.
Guardian S01 runs the production loops for both fake brains. Its team comparison checks the
roster configuration as drafts open, wait and are cancelled. Unread threads and waiting cards
continue to feed the status light. Browser IPC fixtures prove rendered interactions only;
live brains and native persistence remain separate.

## Right click is the ⋯ (R-UI-44)

Every row, card or item that has a ⋯ opens that button's menu when it is right-clicked anywhere on it, at the pointer: member rows and group headers in the column, conversations and routines in a member's details,
the notes, routines, skills and commands of a member's profile, rooms (the sidebar's rows and the room's header), the sidebar board's group headers, a custom
server's header and a subscription account's card in Settings, safety rules, computer apps, History rows, dictionary words and Raphael's answers.
The menu is the very one the ⋯ opens, because the button is pressed and its own handler runs, so a menu that replaces the first from the same button
(`members.moveTo`) stands at the pointer too. Shift+F10 and the Menu key open it at the focused row, including a group header pill. Escape returns focus there. A right button dragged more than a few pixels opens
nothing, so that a drag (the sidebar board's pan, later) is not a click. Anywhere else there is no browser menu, and a text field keeps its own. A left click on a conversation row
still opens that conversation: it is the row's own action, and a menu on it would leave no way to open one from the list.
Bot and pairing rows have no overflow menu. `messaging-paired-aligned` opens the bot and right-clicks its name,
the person and Disconnect. None should open a menu or confirmation.

`OVERFLOW_ROWS` in app/src/main/context-menu.ts is the one table of every ⋯ and its row. A ⋯ drawn without a line in it fails app/src/main/context-menu.test.ts,
and the audit of every look scene (`R-UI-44`) fails a rendered ⋯ that no row reaches.

```powershell
npm run look -- context-menu-member context-menu-conversation context-menu-routine context-menu-key --theme both --width 1120,720,1920x1080
```

## What destroys waits in the ⋯ (R-UI-56)

Clear, clear all, delete and remove never stand open on a page. They wait in the ⋯ of the row or section title they
act on, and its right click: the clears of Settings' data section in their rows (clear all dictation history,
clear all conversation history) and a downloaded local model's deletion in its row of the chooser.
Every item that destroys or disconnects (`ask` of `openActions` in app/src/main/member-column.ts) closes its menu on a press and opens the shared
confirmation dialog (`confirmDelete`, app/src/main/member-dialogs.ts): a title that asks about that one thing and names it, a sentence of what
happens, `common.cancel` and a primary button with the item's own word (R-UI-184). The action waits for confirmation; `common.cancel`, Escape and the scrim do nothing, and the focus goes back to the ⋯.
No item, button or row turns into a question in its own place: a downloaded local model, an app's `conn.disconnect` ("Disconnect"), Telegram's `msg.tg.disconnect`, a provider's `providers.remove` ("Remove"),
a project folder and a skill or command all ask in that dialog. A clear of data still gives its ten seconds of `ui.001` ("Undo").

The audit of every look scene (`R-UI-56`) fails a button named for clearing, deleting or removing, in any of the three languages, unless it stands in a menu, in a
dialog about that one thing (`.mb-dialog`, `.cs-dialog`), or in what is being composed (`.composer`, `.draft-panel`); a question that replaces a row in its own place is rejected. The Settings window is a page: it is
not excepted. A chat platform's disconnect word is a direct action like the subscription account unplug: both open the same red
confirmation. The Telegram journey checks that cancellation keeps the pairing and confirmation sends the disconnect once.

```powershell
npm run look -- dictation messaging-paired-aligned telegram-disconnect-ask telegram-disconnected model-choices-local-menu context-menu-local-model --theme both --width 1120,720,1920x1080
```

Each context menu scene presses the real right button (the `right-click` driver step, which keeps the point it pressed) and its `context-menu` check asserts that the menu is open, starts
at the pointer, does not cover it, and has the same items as the menu a click on the ⋯ opens. It closes the menu on the way, and the scene presses again so that the picture
shows it. `context-menu-key` presses Shift+F10 (`key` with `shift`) on the focused member row and asserts that the menu stands at the row when its ⋯ is hidden. The connection and message
scenes are in [Connections and MCP](connections-mcp.md) and [Conversation](conversation.md).

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.

## Deleting the selected member or resource

R-UI-47: deleting the open member selects Raphael before repainting. Missing roster
entries also fall back to Raphael with the existing success notice. Deleting a
saved resource or routine refreshes its containing list and uses the shared toast;
unsaved draft removals stay local. The selected member scene deletes the member
whose conversation is open, not an unrelated roster row.

```powershell
npm run look -- member-delete --theme both --width 1120,720,1920x1080
```

## Recording Stop regression

Start dictation beside Send or Stop. The microphone becomes recording Send. Toggle mode adds a neutral Stop for a draft.
Check [Conversation](conversation.md#one-recording-row-in-every-message-box) through task redraws, navigation and recognition.
One Escape cancels recording or recognition. Two presses stop a running task.
Pointer regression tests cover Raphael and another member in agent-members.test.ts.
Native voice-conversation proves local WAV transcription and persisted turns with
a fake brain; it does not prove a physical microphone or live-provider behavior.

## Overlay scrim, inset and card cap in conversations

member-text and the shared details scenes cover conversation consumers of the overlay scrim, single inset and card cap. Existing compact rail badges, selection backgrounds and conversation placement stay as they are.


## Bot homes, phase 1

Every member, including Raphael, owns `members/<id>/SOUL.md`, `MEMORY.md`, `memory/log/`
and `skills/<skill>/SKILL.md`. SOUL.md is written by the core from the member's details;
the database remains authoritative and no bot can write it. `skills.json` records enabled
state, provenance and document revision. Atomic, bounded, allowlisted document writes
redact secrets, check optimistic SHA-256 revisions and keep undo journals outside
bot-writable homes. The owner's profile is one file, `shared/USER.md`.

The first move of the folders copies every source and then removes verified sources,
keeping private/shared placement; conflicts abort without overwriting. Tests use a copied
synthetic tree, never owner data. Search/read never cross another member's private memory
or thread; `ask_member` returns the asked member's own answer, or a failed result with the
failure's words when that member's turn ended as an error (R-LOOP-03).

Member details uses the existing model picker once, with inherit-global plus API/CLI
choices. Empty `members.model` inherits global; otherwise private turns, routines
and background work honor that brain, including CLI. Raphael's global brain remains
in Settings. Raphael has the ordinary Skills tab. Native CLI memory/skills stay
disabled; the host provides the member's own memory/skill context and tools.

```powershell
npm run look -- details raphael-details details-skills raphael-skills member-brain-saved primary-contact-column primary-contact-set sidebar-folders primary-room-picker primary-room-members primary-room-chief --theme both --width 1120,720,1920x1080
npm run native -- bot-homes
```

`member-brain-saved` saves the CLI model on that member and never on Raphael (R-MODEL-01), reopens the chooser,
then checks the stored selection, selected row and one boundary write. `model-sync-member` walks to another member
and to Settings to see that neither moved. The offline
native `bot-homes` journey migrates
three copied notes plus a skill, checks hashes, then answers through a fake Codex
child using the production CLI loop/MCP boundary. It borrows no owner login and makes
no provider calls. Fixture/native/real-provider/judge evidence remain separate.
Phase 2 adds automatic capture, recall/folding and owner pending review below. Learned skills remain phase 3.


## Memory as living files (not shown anywhere)

Rows of 待確認 notes could repeat each other, so memory is a file that keeps being edited.
Each member has `members/<id>/MEMORY.md` (the member's memory pane), which no other member
reads, and all read the one `shared/USER.md` (the shared memory). Both files use a 100,000-character prompt budget with a counted omission notice. Edits can exceed that prompt budget, subject to the home storage bound.

Every API/CLI brain edits them through one tool, `memory_update {target: memory|user, operations: [{action:
add|replace|remove, content?, old_text?}]}` (and an API brain's reply field `memory`, the same edits). Useful
durable facts and preferences are recorded without a remember phrase. Reusable task lessons belong in skills;
progress and completed-work logs belong in session_search/memory_log. All writers, including skill review, use
`memory/doctrine.py` and forbid negative capability claims and transient failures. The same fact keeps one line: the same words
are not added again, more words take the place of fewer, another wording is refused with the entry to
replace. A batch is atomic and its limit is checked on its result; a refusal says how much to free and shows the
entries; past three failures in a turn the model is told to stop and answer. `old_text` is a short unique part of
one entry; `replace` changes that span and keeps the rest. Two members writing at once lose nothing.

A model chooses the file from what the owner means. In a turn that read outside content, and most turns do because
recalled conversations that used a tool count, a new entry reaches USER.md only when `said` quotes a message of the turn
(R-MEM-12). Without the quote it stays marked in the member's own file and the answer tells the model how to share it. Check
it after a web read: say "write this to the shared memory"; the fact stands in `shared/USER.md`, unmarked. A room's turn
writes there whatever it is about. Every entry that reaches USER.md through a member ends with which member it was told
to and when.

There is no review queue, so the owner does not approve rows one by one. Instructions and secrets
are refused at every write, and a line that reaches the file by hand is blocked from the prompt and stays for the
owner to remove. Each outside claim (a web page, a file, a connected service, a colleague) goes in with
「（待確認）」 at its start and changes only other marked entries; the model reads it as a claim. In the same
atomic batch, an operation whose `said` holds a passage of the owner's current private request stays trusted
(`store.owner_quote`); without it the mark stays. Exchanges, rooms
and routines do not supply owner evidence. Clean own-history search is not external ingestion; a recalled web
claim or marked log still is. Only that evidence, the same claim typed again in private, or removing the mark through the existing document
editor confirms a claim; model rewrites, remove/add batches and moves between files retain its mark.
A refused change of the reflection pass keeps the facts beside it, and is asked for once more (R-MEM-19). The reflection pass reads only what the owner typed in a turn that read outside content, so
what it writes needs no mark.

The owner's own correction is the exception to "outside claims never change confirmed entries" (R-MEM-12; an address typo had
stayed in memory after five refused corrections): in a private turn that read outside
content, a `replace` or a `remove` whose `said` is found in a message typed in that turn changes the confirmed entry and
leaves it theirs; a passage nobody typed there, a room, a colleague's work and a routine are refused as `unconfirmed_only`. Check it in a private turn after a web read: say the street was wrong and
the right one; the entry changes and carries no 「（待確認）」. When they correct a fact that a member's own
instructions state, the doctrine has the member propose `member_update` on its own id (R-MEM-13); memory never edits
the instructions, and the owner's card decides.

A turn reads both files once, at its start, in a form nothing it writes changes (`snapshot`), with how full each
is; the tools see the live file. API brains read them in the system prompt. A resumed CLI session keeps the
instructions it began with, so CLI brains read them in every turn's message. A room's turn and work a colleague
handed over read USER.md alone. FTS5 search covers logs, turns and rooms from permitted sources only, without disk
or state writes. Auto-recall precedes the user question, never the system prompt, capped at 6000 characters with
at most four log and four conversation hits. All read paths remain silent.

After quiet time or six answered owner turns, a tool-less pass on the member's own selected brain (including CLI
subscriptions) reads both files whole and answers with edits at confidence >=0.6; a full file sends it back once
with the refusal. Once a day a file past 80% of its limit is consolidated the same way. A pass nobody watches may
not empty a file or take more than half of it, and the journal keeps what any edit replaced. Capture skips
exchange/routine turns.

CLI memory checks the loop's failure state before parsing its final text: an owner-facing quota/login message
is not a successful JSON answer. Claude uses its native JSON schema output without a permission callback absent
from the tool-less catalog. Failures log a known kind and fixed short reason, never model text, stderr, notes
or provider excerpts. A failed reflection retains that member's watermark while the other eligible members
reflect within the same pass. Consolidation waits for a later pass. A member retries after 15, 30, 60 minutes,
doubling up to six hours, and its success resets its pause. Clearing its conversation discards late results from
those turns. `core/tests/memory/test_service.py` covers independent retry timing and the cleared conversation.
A pass cut off after its edits and before its watermark reads the same turns again; the file refuses the entry it holds,
so the repeat keeps one copy and then moves the watermark (`test_reflection_crash_before_watermark_is_safe_to_repeat`).
Claude member and memory turns use empty
`--setting-sources` and `--disable-slash-commands` (verified with installed CLI help offline).

Core-only regression scope: `tests/memory`, `tests/agent`, plus `tests/background/test_memory_tools.py` and
`tests/members/test_skill_growth.py`. No UI markup/navigation changes require additional look scenes for these
contracts (R-MEM-06–09, R-CLI-04). Live subscription acceptance remains separate and requires authorization.

At every start `memory/legacy.py` moves what the old store left (note files, the review queue, derived documents)
into the files, merging exact and near duplicates, after copying everything to `members/<id>/state/notes-backup/`. What
waited in the queue enters marked; a note past its date keeps it in its words; a file over its limit stays whole.

The app shows none of these files (see [No memory on screen](#no-memory-on-screen) below).
`core/tests/memory/test_files.py` covers every contract above, `test_reflection.py` the pass, `test_growth.py` silent
reads and bounded recall, `members/test_cli_brains.py` a resumed session and MCP edits. The native fake-brain journey
sends 25 real app turns and checks the member-written file and zero spend. It proves host plumbing, not real-provider
inference or design-judge acceptance.

## No memory on screen

Memory is managed behind the scenes: the member page has no memory kind (cards, some marked 待確認) and Settings has no memory tab.
No page, tab, card or count shows a member's memory or the shared memory (R-MEM-10). The core keeps both files, the
memory tools and the `MemoryChanged` event as before; the app neither reads nor draws them. When a memory is wrong the
owner tells the member in the conversation and the member corrects its own file with its memory tool. The member page's
kinds are `settings.paneTools` ("Tools"), `members.profile.skills` ("Skills & commands"), `members.profile.soul` ("Personality & instructions") and `memberSettings.notify` ("Notifications"); Settings' tabs are `settings.paneGeneral` ("General"), `providers.title` ("Models"), `models.usage` ("Usage"), `settings.paneTools`, `settings.paneSkills` ("Team skills"), `settings.paneDictation` ("Dictation & shortcuts"), `settings.paneSafety` ("Safety") and `common.about` ("About"); a link to a removed memory tab
lands on `settings.paneGeneral`. There is no `memory-view.ts`, no style or scene for a memory view.

A command's or skill's own view titles itself at the page title's size; its fields wear the field edge, its trash is red, and its save ends at the right of the last field.

```powershell
npm run verify -- --contract
npm run look -- member-settings member-settings-raphael settings-owner --theme both --width 1120,720,1920x1080
npm run native -- memory-growth
```

`member-settings` (also run for `member-settings-raphael`) refuses a memory kind, card or word on the page; `settings-owner`
refuses a memory tab and any memory element in Settings. `member-settings.test.ts`, `settings-view.test.ts` and
`pages/agent-members.test.ts` (a `MemoryChanged` event reads nothing and draws nothing) hold the same in vitest.


## Skills that grow, phase 3

Every member, including Raphael, receives skills_list, skill_read and skill_manage through
one shared team-tool definition and the production API/CLI paths. Skill indexes contain
only names/descriptions; complete documents and bounded references are read on demand as
untrusted guidance. Generated documents require When to use / Procedure / Pitfalls /
Verification sections, name/description frontmatter, <=128 KiB and <=8 references of
<=8000 UTF-8 bytes each. Updates check the current document SHA-256. Bot tools never
change enable switches or another member's skills.

The existing memory background scheduler serializes tool-less review with capture/tidy.
Skill review works by a nudge (R-SKILL-09..11). Each member has one
count and a persisted failure count. Steps of real work (not reads of skills, memory, the time or
the team) since the last review or `skill_manage` reach `NUDGE_INTERVAL` = 10, decided at the end of
a normally finished owner turn (never a routine's, an exchange's, a stopped or failed one); then the
selected member brain, shown every skill's name and description, proposes <=3 changes. Nothing
saved is the usual answer. Limits: one new learned skill per member per 24 hours, six hours between
reviews, a near-duplicate becomes an update (`skill_names.similar_skill`). Every creation and update
is logged (member, skill name, created/updated, source) without content. Three consecutive failures
pause that member's review across restarts. Cleared/deleted work and stale document revisions are
rechecked after the brain returns. No tools, provider fallback or normal CLI resume session are
used for review. `skill_manage` is offered for a request about skills and on the CLI brains' and
workers' fixed tool set, not merely because a skill is enabled.

The existing member Skills pane shows provenance and learning date, opens an editable
document and deletes through existing RPCs. Nothing restores a skill: there is no
"undo last change" button, no `undo` field in `members.skills.list`, no `undo` parameter of
`members.skills.update` and no `member_skill_undo` tool, so a delete (asked twice) is final.
The owner editor supplies its read revision to prevent overwriting a background update.
The host journal/mirror records revisions outside bot-writable homes; read/list/index
discovery never mutates or notifies. A learned skill adds one localized conversation
event line without exposing its internal event payload. zh-TW and Japanese memory headings
join the member name directly to the possessive particle.

```powershell
npm run verify -- --contract
npm run look -- details-skills raphael-skills member-text details-commands --theme both --width 1120,720,1920x1080
npm run native -- skill-growth
```

The selected scenes cover learned provenance, silent reading, a final delete, conversation
notices and the ordinary command editor comparison. The native journey checks the real
heading, ten persisted tool calls, a background-generated home skill, and a successful
skill_read on the next similar request, with zero fake-provider spend. This proves host
plumbing, not real-provider inference. Core behavior tests are in
core/tests/members/test_skill_growth.py and test_harness.py. Guardian S21.skills.list and
S21.skills.manage are explicitly mapped; live coverage remains unverified until authorized.

When changing the learning notice, also capture member-text and centred-system-events
at the same themes/widths to compare the shared eventLineHTML treatment.

## Group prompt truth

R-AG-02 applies with or without room roles. Every participant reads every message
and decides whether to speak. The meeting tool selects the current chief from the
snapshot, never a mandatory Raphael (0), and posts only the owner agenda. No role
creates rounds, dispatched speakers, a template or an automatic conclusion. Roles
stay room-only; assigned work uses handoff and reports its actual result.
Offline evidence: core/tests/members/test_room_listening.py, test_room_intents.py,
test_primary.py and core/tests/evaluate/test_p02_scenarios.py. No UI changed.

## Menus beside their rows

R-UI-73 keeps the member Move to group menu beside its own action row using the shared ui.ts submenu behavior. openActions passes that actual row to member-actions.ts. Hover waits 120 ms, click/Right opens, Left/Escape closes only the child, the safe triangle protects diagonal travel, direct sibling travel switches immediately, and leaving both waits 250 ms. Opening rectangles survive background redraw; live caret completions retain their explicit anchorRect. It has no setting or toggle. Hide keeps its eye-off action icon without a navigation chevron.

In `menu-move-keyboard` and `room-menu`, open from a visible row and move the row during a refresh.
Escape closes one level at a time and returns to the moved row. Only the overflow button controls the menu.
A folder's fold button keeps the folder's own expanded state.

Selected scenes: menu-move-hover (real hover plus MembersChanged/WorkerChanged redraw, keeping the row highlighted and its trigger linked to the menu until close), menu-move-picked (existing members.update call and group result), menu-move-keyboard, menu-move-flip (real right click beside the rail with a long group name: the child opens on the side that has room, right at every supported width since the rail is 88 px and the window is at least 720 px; ui.test.ts::it flips left only when the right side has no room holds the flip itself), menu-move-diagonal (real mouse motion across the neighbouring row), menu-hide-control. submenu-placement checks both menu levels, row highlight/aria-controls, first-row alignment, touching sides, viewport containment and checked choice. Representative existing consumers: context-menu-member, context-menu-conversation, room-menu, polish-effort-composer and local-command-settings. Run both themes at 1120,720,1920x1080. Tests: menu-submenu.test.ts, member-column.test.ts, member-details.test.ts, ui.test.ts and menu-keys.test.ts. The menu-key stand-in learns the shared submenu selector; its keyboard ordering assertions are unchanged. ui.test.ts pins touching edges, with no 4px gap.

menu-settings-redraw (the dictation history's retention menu on Settings > Dictation) also emits SettingsChanged through the fake IPC boundary, waits for the keyed control to be replaced and its new checked value to arrive, and asserts the open menu keeps its coordinates in both themes at all three sizes. menu-submenu.test.ts reproduces the replaced-control case with a moved rectangle.


```powershell
npm run look -- menu-hide-control menu-settings-redraw menu-move-hover menu-move-picked menu-move-keyboard menu-move-flip menu-move-diagonal --theme both --width 1120,720,1920x1080
```

menu-pointer-return protects a fresh real mouse press on a drawn ⋯ (a message's: a row's own ⋯ is never drawn, R-UI-44) after a right click; its menu returns under that control instead of retaining the pointer rectangle. context-menu.test.ts retains its existing trusted-click assertion.

```powershell
npm run look -- menu-pointer-return --theme both --width 1120,720,1920x1080
```

## Review: shared menu scroll intent

Outside wheel/touch scrolling and page-scrolling keys close all open menu levels. Inside input retains menu scrolling and navigation. Resize closes all levels; work-event storms and programmatic/layout scrolling preserve frozen placement. Live completion anchors continue following their caret. See conversation.md for the full selected review matrix.

```powershell
npm run look -- menu-wheel-closes menu-resize-closes menu-hide-control menu-settings-redraw menu-pointer-return menu-move-hover menu-move-picked menu-move-keyboard menu-move-flip menu-move-diagonal --theme both --width 1120,720,1920x1080
```

## Shared presence and sidebar previews

R-UI-74/77: slime-states, slime-gallery, slime-motion-idle/busy/moments/change,
slime-sharp and slime-cost accompany presence-states-sidebar, presence-hover-action,
presence-blocked-stays and presence-waiting-colleague. The same SVG parts serve the
sidebar, header and 28px live thread. Reduced motion keeps the three dots of
thinking, the wide eyes of a wait for the owner and the lidded waiting eyes recognizable, all still.

`sidebar-row-time` checks that rows carry no time or role pill, sit 58 px apart and show no menu button on hover. A right click opens the row menu.
`sidebar-group-author` checks the latest public author prefix. A draft comes first, then a question waiting for the owner, then the latest line. Names stay on pinned tiles and roles remain in the
header/details panel. Run both themes at 1120,720,1920x1080. See conversation.md's
presence section for the associated transcript, event-line and core contracts.

```powershell
npm run look -- presence-states-sidebar --theme both --width 1120,720,1920x1080
```

Hidden theme emblem alternatives defer loading until visible (avatar.test.ts).
Presence effects avoid composited opacity animation so the animated SVG keeps
the static pose's edge (slime.test.ts; slime-sharp). Re-run slime-cost after paint changes.
The rail's controls start below window controls (sidebar.test.ts); the actual
room-group-menu, room-required-chief and room-generated-name journeys click the
plus button and open group creation at all three mapped widths.

```powershell
npm run look -- room-group-menu room-required-chief room-generated-name --theme both --width 1120,720,1920x1080
```

slime-board.test.mjs guards the static sharpness comparison: freezing animations
retains resolved SVG fill/stroke opacity when registered animation variables are
absent from keyframes. The existing pixel and soft-edge limits remain unchanged.


Review regression coverage (R-UI-78, R-UI-80): slime-parts samples eyes and hats
against body bounds throughout each state loop at 19, 22, 26, 28, 30, 40, 48 and
72px and in the group's 20x19px cell. Run it with slime-sizes, slime-gallery,
slime-motion-idle, slime-motion-busy, slime-motion-moments, slime-motion-change,
slime-sharp, slime-cost and sidebar-group-author, both themes and mapped widths.
core/tests/members/test_presence.py checks viewed/unviewed failures and counts
waiting/task queries through members.list, including queued labels.

```powershell
npm run look -- slime-parts slime-characters-at-rest sidebar-characters-at-rest --theme both --width 1120,720,1920x1080
```


## Our liquid body language

These poses replace the symbol-based presence poses and the sleeping Zs, under
R-UI-74, R-UI-78 and R-UI-SLIME-01. The body and costume remain in every state;
only its shape, eyes (R-SLIME-04) and own-colour liquid props change; a thinking slime turns
into three dots (R-SLIME-04). working kneads every .9s with alternating droplets over 1.8s, blocked shivers over
1.8s with a lighter own-colour sweat drop, and error holds a .62-height puddle
with one slow drip. Sleeping uses a crown bubble. Done throws two droplets during
one happy jump, then the existing state timer hands it back to idle.

`slime-liquid-sheet` shows every state at 22, 28 and 40px at four phases of its
loop, including a horned character. `slime-liquid-still` exercises reduced motion
with plain, horned and hatted slimes at the same sizes; it checks eleven distinct
poses, no animations, visible liquid props and an 8% minimum prop width.
`slime-parts` samples droplet/bubble bounds as well as attached eyes/hats,
including keyframe boundaries and the group's non-square third cell. The
slime-state assertions require kneading, searching and the dots' pulse. The step `slime-eyes`
(`slime-places.mjs`; slime-states, presence-blocked-stays) asks that every slime
in the list, the live line and the header has the eyes of its state, that the
three dots of a thinking one in the list or the live line pulse one after another, and that the header never has dots.
Idle strips and state handover continue to protect R-UI-63/71 and slime-cost.

Selected matrix: slime-states, slime-motion-idle, slime-motion-busy,
slime-motion-moments, slime-motion-change, slime-gallery, slime-parts,
slime-sharp, slime-cost, slime-liquid-sheet, slime-liquid-still,
presence-states-sidebar, presence-blocked-stays, presence-waiting-colleague,
transcript-working and sidebar-group-author, both themes at 1120,720,1920x1080.
Compare the sidebar/header/live-thread consumers at matching theme/width.
Product strings and navigation are unchanged.

The R-UI-63 regression test and the slime-sharp pixel limits keep the moving SVG
from being resampled.
The presence-transcript test protects
the same body and colour, and its owner/dependency state-priority tests
stand as they are. No timeline or work-detail implementation depends on it.

```powershell
npm run look -- slime-liquid-sheet slime-liquid-still slime-states slime-motion-idle slime-motion-busy slime-motion-moments slime-motion-change slime-gallery slime-parts slime-sharp slime-cost presence-states-sidebar presence-blocked-stays presence-waiting-colleague transcript-working sidebar-group-author --theme both --width 1120,720,1920x1080
```

## Motion cost

R-PERF-01 extends R-UI-63/71/74/84 and R-UI-SLIME-01. The keyframes in
slime.css remain the vector source; `node scripts/slime-cels.mjs` regenerates
the checked pose data. At 72px and below every loop uses whole-frame HTML cels;
independent axes retain body, props, marks, gaze and blink periods. Each axis has
twelve sampled poses (four lid shapes retain the short blink's boundaries); thinking
has no strips, only its three dots; the
working body keeps 900ms while its droplets keep 1800ms. Only the current state's
strips are mounted. Finite transitions, done, arriving and touch stay vector.
The named `large-avatar-vector` exception applies only above 72px.

`motion-cost` audits running infinite animations and repeats Performance.TaskDuration
under a synthetic eight-working/two-sleeping load. Every sample must stay below
3 percent of one core. It runs on slime-states, presence-states-sidebar,
busy-team-thread, busy-team-room and running. The separate
motion-cost-details scene isolates the unchanged animated emblem against its still
and measures one 96px working vector. It is measurement, not native acceptance.
motion-idle-cost repeats twelve resting members against the starting revision
twice each. slime-motion-recovery protects error/blocked handovers.

Selected matrix: those six scenes plus slime-gallery, slime-liquid-sheet,
slime-liquid-still, slime-parts, slime-sharp, slime-motion-change,
slime-motion-busy, slime-motion-moments, slime-motion-idle, slime-pointer,
slime-characters-at-rest and the affected question/pending-work consumers,
both themes at 1120,720,1920x1080. Inspect every contact and the full-size small
faces beside the before run and external reference. `slimeParts`, handover and
sharpness inspect the actually painted cel, with their existing geometry/pixel
limits. The transform allowlist allows whole-frame
translations for active strips as well as idle ones. Event freshness assertions remain intact.

Event reads follow ConversationsChanged/AgentTurn for conversation metadata and
history, MembersChanged for capabilities, RoomsChanged for room metadata/messages,
MemoryChanged for memory, and relevant WorkerChanged for loaded work history.
The common event reader shares simultaneous consumers, limits starts to 300ms
and always delivers an invalidation that arrived during an in-flight read.
The existing event-storm checks assert no work-triggered rooms/skills/commands
reads, preserved faces/scroll/input and bounded total reads.

No new RPC, migration, product text, preference or navigation is introduced.

The final selection is 33 scenes, both themes,
1120,720,1920x1080. This includes the six additional busy-team variants, recovery, picker,
sizes and pending composer. Benchmarks repeat two 2.5-second windows after
6.5 seconds of warmup, explicitly loading eight visible small working avatars
and two sleeping avatars. Idle comparison records avatar DOM counts. Admission
uses elapsed performance time, independently of the fixture or system wall clock.

Working samples its 900ms knead once, with no second axis to multiply it by.
The representative character DOM budget is protected in slime.test.ts.

```powershell
npm run look -- slime-states presence-states-sidebar busy-team-thread busy-team-room running slime-gallery slime-liquid-sheet slime-liquid-still slime-parts slime-sharp slime-motion-change slime-motion-recovery slime-motion-busy slime-motion-moments slime-motion-idle slime-pointer slime-characters-at-rest slime-picker slime-sizes busy-team-up busy-team-steps busy-team-typing busy-team-follow busy-team-anchor busy-team-hover admin-approval room-question-card composer-stop-voice composer-stop-pending motion-cost-comparison motion-cost-details motion-idle-cost --theme both --width 1120,720,1920x1080
```

Generated surfaces with unchanged identity, colour, member, tempo and state are retained before parsing their cel markup. Newly parsed subtrees are inserted directly without a duplicate clone. ui-patch.test.ts guards allocation, keyed reorder and changed identity/state. The mixed-load setup changes each selected avatar directly to its measured state once; it does not inject an intermediate idle handover. The same setup applies to the baseline and current implementation.

A light over words (`shimmer.ts`) is a copy of the words at full colour (`--text` on the
live line and a step) inside a clipped mask, seen through a moving band; the words beneath are dimmed. R-UI-55
audits that the copy's colour differs from the dimmed words and that the band has
its mask, except where reduced motion hides the mask. `shimmer.test.ts` checks
that the dimmed `--text-2`/`--text-3` keep 3:1 on the neutral surfaces. The native recognising-light check reads the same copy and band. Home's
four-second event storm is bounded to 27 total reads. After the 33-scene matrix,
the local shimmer/limit corrections are rechecked in composer-stop-voice,
composer-stop-pending and running at both themes and all three sizes.
## Sending a prompt

R-PERF-02 times what the owner feels when they press Enter, in `app/scripts/look/send-probe.mjs`: the frame after the key, the longest task and the main-thread share over a whole turn, on a sixty-turn thread, at normal speed and at a quarter of it. Core reads for a computer nobody watches are remembered in `DesktopViewer.unwatched_status`, and a closed details panel neither reads nor draws.

```powershell
npm run look -- send-prompt send-prompt-slow --theme both --width 1120,720,1920x1080
```


## Team skills

Settings > Team skills manages shared packages. The owner can import a plugin,
a repository, a selected folder or file, an uploaded archive or Markdown, or pasted
Markdown. A single skill defaults to every member. A multi-skill import defaults to
an empty audience. Each member's details summarize assigned, switched-on packages
under `members.skills.list.library`. Private skills keep their own edit controls.
A plugin opens on a page of its own in the tab (R-SKILL-17), with the head an app's page has: tile, name,
one quiet line (source and version) and, at the right, the latest mark or Update button just before the trash
(R-SKILL-42). The bar holds the way back, and the name once the head has scrolled away. A skill's page has the
same head (its line names its package, or `template.review.skill` ("Skill") for a skill alone) and its description in plain words.
See [the Settings feature map](settings-appearance.md#team-skills-r-skill-17) for the layout and Details scenes.

The owner RPCs are `skills.library.list`, `import`, `update` and `delete` under the
same prefix; `delete` with `skill` removes one skill of a package, and an import of several skills
leaves out those whose names are taken and lists them as `skipped`. Refresh replaces the source snapshot, preserves retained switches
and removes obsolete files. A deleted skill stays out of updates to that package or plugin (R-SKILL-46).
An edited document stays in place. A waiting update names the skill and offers to replace that version (R-SKILL-47).
A plugin refresh preserves direct edits and stops if a changed document would be lost.
Local import and refresh copy files without execution.
A skill imported by its own link stays in Skills even when its repository is a plugin (R-SKILL-44).
Press Update in Team skills to refresh an installed package; several update at once (R-SKILL-41). A member's request
to refresh or reimport one needs the owner's approval in every permission mode,
including Allow All (R-SKILL-30).
Member prompts, slash expansion, native skills and document/reference reads share
the same package and skill visibility check. See R-SKILL-15 and R-SKILL-16.

When the owner chooses a project for a member, the skills in its `.agents/skills`
and `.claude/skills`, from the chosen folder up to the repository root, join the
member's skill list and its command-line brain's skills (R-SKILL-40). Member and
plugin skills win a name clash; a project skill reads only its own folder.
The project's `AGENTS.md` and `CLAUDE.md`, from the repository root down to the chosen
folder, are given to the member on every brain, read again each turn (R-SKILL-45).

Single-skill discovery opens only bounded SKILL.md documents; plugin-set discovery
also opens bounded plugin manifests. Package fingerprints use relative
file paths, sizes and nanosecond mtimes, without reading scripts/references/assets.
Discovery stops below a skill folder, skips node_modules/dot-folders, and shares a
20,000-entry budget across all roots and metadata walks, with depth at most 12.
Metadata fingerprints skip those ignored folders too; full import still copies
the selected whole package under the existing size/file limits. Plugin entries
collapse by marketplace/plugin/relative skill path, using SemVer precedence then
version-folder mtime (build metadata does not change SemVer precedence).
Source-change checks inspect only that skill's sibling versions and file metadata.
Import validates the chosen folder against installed roots without listing other
plugins, follows the newest version, and preserves identity/grants across versions.
Regression coverage is in test_large_cache_listing_opens_only_skill_documents,
test_import_resolves_only_the_selected_folder,
test_plugin_versions_select_latest_and_reimport_keeps_grants,
test_semver_prerelease_and_build_ties_use_version_then_mtime,
test_source_change_checks_read_no_installed_file_bodies and
test_discovery_walk_is_bounded in core/tests/members/test_skill_library.py.

Migration 92 groups existing plugin components and gives each other shared skill
a package of its own. A previously restricted package includes only member rows
with no disabled component. Copying a member copies its explicit package access
and deleting it removes that access. Raphael (0) receives packages open to all.
The shared owner stays internal (`member_id = -1`).

Raphael gets the same import, command-template, slash discovery and expansion
paths as any member; the chief role adds no skill privilege. Local skill_read
includes the imported folder and directs scripts to local__local_exec. The
ordinary command consent, setting, dangerous-command and outside-content gates
remain authoritative; skill guidance never grants execution permission.

Every brain sees its member's skills in the team roster and reads them through
Raphael's skill_read tool. Claude keeps its CLI-managed login, empty setting
sources, disabled hooks and isolated command tools. Codex keeps its private home
and skips host skill discovery. Skill calls use text on private, room and
background runs.

Offline tests: core/tests/members/test_skill_library.py,
core/tests/agent/test_cli_skill_packages.py,
core/tests/agent/test_local_commands.py::test_an_imported_skill_script_is_not_run_by_an_ordinary_turn,
app/src/main/connections.test.ts (connectors only), member-profile-resources.test.ts and member-details.test.ts.
The existing app/scripts/look/mock-ipc boundary also models shared scope, local
source selection/import and individual grants; mock-ipc.test.mjs covers that contract.
All package/credential fixtures use temporary synthetic homes. Installed CLIs are
inspected with --help only; fake protocols do not prove installed native loading,
login refresh, provider behavior or rendering.

Affected scenes to list now and capture during authorized integration:
raphael-skills, details-skills,
details-commands, completion-slash, completion-plugin, completion-clash,
slash-commands, local-command-consent and local-command-background. Capture both
themes at 1120,720,1920x1080, then judge the same run. Shared rows/buttons/dialogs
must be compared with the ordinary Connections rows and member resource controls.
The selected offline look matrix is below. Native, network and
paid API acceptance remain outside it.

### Member skills and the shared library

Connect apps lists connectors only (connected-apps-only and its `connectors-only` check): it has no skills
section, import dialog, library rows, grants dialog or plugin sets. Skills belong to each member and are
managed in that member's right panel. raphael-skills and details-skills list only the member's own skills
as rows (R-SKILL-17): a team skill is never one, and its package stays read-only under
`skillLib.fromLibrary` ("From Team skills").

The core keeps the shared library and plugin sets (R-SKILL-06/07), covered by
core/tests/members/test_skill_plugins.py, test_skill_library.py, core/tests/brain/test_db.py and
core/tests/agent/test_cli_skill_packages.py. skill-source.ts formats a skill's source in member details and
the member settings: known home skill roots become ~ paths with forward slashes, plugin cache sources become
the plugin name plus version, and internal local: prefixes and cache paths never appear as source copy.

npm run look -- raphael-skills details-skills details-commands completion-slash completion-plugin completion-clash slash-commands local-command-consent local-command-background --theme both --width 1120,720,1920x1080

## Shared abilities and movable coordination

[Speaker parity](speaker-parity.md) refines R-AG-01: the primary contact coordinates,
while every speaker retains the same executable abilities with its own model and grants.
The details settings pane exposes the shared default-on draft preference for Raphael
and members; no naming/job setup is introduced for identity 0 after a primary change.

The selected matrix below is deferred: no look or native run covers it yet.
Compare the shared draft switch in both details panes with the existing profile Soul row.

```powershell
npm run look -- speaker-draft-chief speaker-draft-member speaker-draft-profile --theme both --width 1120,720,1920x1080
```


## Localized skill origins

R-SKILL-08 shares skillOriginLabel across member details and the shared member resource editor. Learned rows have exactly one
localized origin/date line. No origin text or title exposes learned/owner/imported,
local:/github:/plugin: prefixes or plugin cache paths. The source fixture includes a
GitHub transport prefix. The growing-skills check asserts the learned line exactly;
the shared source guard checks source labels and row paragraphs, including titles.
Run the twenty-scene skill matrix above in both themes and all three sizes, inspect
every contact sheet and relevant full-size member/detail/source views. Unit evidence
is the three localized learned-origin cases in
member-profile-resources.test.ts. This presentation change adds no migration or RPC.


## Colleague recipes and goal-first greeting

R-COLLEAGUE-01..03: New member > Start from a template opens eight shipped slime roles; Open template file uses the system file picker and previews profile, skill names, paused routines and one disabled connect card per app. Import creates the colleague without grants; only subsequent per-app Connect requests sign-in and member access. The member row menu exports one .raphael-member file without memory, pictures, credentials or model choices.

A new member's greeting and question card use its explicit language preference or the owner's, with the named interface
language as the fallback (R-LANG-02). The model starts from Raphael's connected model or a connected source's
recommended answer model. The model greets with `send_message` before ONE question card (R-COLLEAGUE-02: a choice form, one thing set up at a time); the card is the ordinary `ask_owner` card, and there is no idle clone (`member-greeting.ts`). Greetings stored with locally computed suggestions read as the plain line they were. The shared API/CLI prompt puts the one outcome question rule beside owner input before set_my_job saves the goal. Fake-brain tests prove routing and persistence, not a real model's judgment.

### A new member sets itself up by cards (R-COLLEAGUE-08)

One chain, one card at a time, no progress mark and no summary at the end:

1. The greeting: one line in the member's own words and one question card (what to take on first: three or four options from what is known, else mail, schedule and reminders, research, documents; plus their own answer). `member-greeting-choices`, `member-maker-made`.
2. Their answer (or their own words) is the card's: it stands in the card, not as a bubble, and starts a turn of its own (`setup`). The member saves its job (`set_my_job`), says it in one sentence, and the thread shows one centred quiet line `members.jobSetNotice` ("Role set to …", `job_set` event). There is no label place for the role in a sidebar row (R-UI-77), so none is added.
3. If the job needs an app that is not connected: the existing connect card for that one app with one quiet line under it (`cards.connectYes`, "Nothing is sent or changed without your yes."). A connected app is never asked about. `member-setup-connect`.
4. One more card: which first task (two or three concrete options plus their own answer). `member-greeting-goal` shows steps 2 and 4.
5. The member starts the task they choose. A clear job and task in the answer skip 3 and 4; a new name given in so many words is taken with `member_update` and shown as “Renamed to …” alongside the role, separated by a middle dot. `member-setup-collapsed`.

Typing instead of answering closes the card and is an ordinary message; closing the card (×) ends the set-up quietly. Core: `core/tests/members/test_setup_chain.py` (fake API and CLI brains; a real model following the chain is unverified until tried on a Codex member and an API member).

The shared team mount /home/cua/team creates context/, meetings/ and projects/ on first computer use. Existing contents survive. Handoffs and requested wrap-ups may cite successful file writes there.

```powershell
npm run look -- member-template-gallery member-template-preview member-template-imported member-template-export member-greeting-choices member-greeting-goal member-setup-connect member-setup-collapsed team-folder-handoff --theme both --width 1120,720,1920x1080
```

Core fakes cover export/import, no-side-effect preview, no grants, disabled routines, local suggestions, goal question/save and first-use directories. Native save/open dialogs, real VM/SSH mounts and real model behavior need separate authorized acceptance.

A template preview shows, over the name and role, the face the member will be created with.
Template previews keep one quiet no-grants/privacy notice immediately above the Close/Import actions in the fixed footer. Skills and paused routines use the shared compact list rows with names and muted detail. Templates have no status pill; a connection gains its own signed-in status only after a successful explicit connection. The member-template-preview scene asserts these contracts; compare it with member-panel-details and calm-thread after merging.
Each skill, routine and app row leads with a 32 px icon slot, and a row with full text has its disclosure at its right end.

## Member store

R-STORE-01 through R-STORE-04 extend the existing raphael-member v1 recipe, not a
second package format. The sidebar's + › `store.title` opens the store, a page of its own where the conversation
stands (R-STORE-08; it is no tab of `members.newMember`), and browses a signed
catalogue; `template.gallery` ("Start from a template"), the eight starter templates and the open-template-file button, is one button beside its search. Featured rows, eight categories and local search reuse existing slime
characters and shared buttons. Preview shows full instructions, personality, skill
documents/dependencies, routine schedules and one card with a row and a disabled connect button for each app.
Adding installs skills and routines off and grants no apps; only subsequent per-app
Connect can request login. The template card offers View contents and Save file, plus Copy link when the share service is configured.
A secret finding disables saving and sharing.

The catalogue uses Ed25519 over exact index bytes, two compiled trust roots for
rotation, a monotonic sequence, permanent revoked IDs and per-package SHA256. Reads
are HTTPS without redirects, capped at 256 KiB/512 KiB and ten seconds, with ETag and
verified disk cache. Installs revalidate the catalogue and recheck revocation after
download. Offline cache proves last verified state, not current remote revocations.
No production key or account is needed by fake HTTP or the signed synthetic fixture.

npm run look -- store-home store-category store-search store-empty store-offline template-preview template-preview-warning template-export-review template-review-pages member-template-gallery member-template-preview member-template-imported member-template-export sidebar-plus --theme both --width 1120,720,1920x1080

A template card's `cards.templateView` ("View contents") and the export review share one review (template-review.ts): a
first page of the face, the name and what it is for, then one
tinted card of rows `template.review.context` ("Content" lists the role, instructions, personality and skills present.
Try a personality alone, then a reply style alone, which needs no row), `template.review.routines` ("Routines") and `template.review.integrations` ("Integrations"), each opening a page with a
back arrow and its title in the head; a skill page is its description and text (no front matter) and its files, a routine page
its content and its trigger in words with "starts paused". Back returns to the opening row on the previous page. Forward reopens each page in turn. The review footer offers `cards.templateCopyLink` ("Copy link") when the template can create a share link. The import preview keeps its own layout.
R-COLLEAGUE-01 and R-STORE-04: the review shows every field of a raphael-member and no other: a template
carries no memory (so there is no memory row), no last-updated line, and a routine holds only its title, prompt and trigger (no
description, fires_on or ask: an importer is asked nothing). `template-contract.test.ts` reads
`core/tests/fixtures/member-template/full.raphael-member`, the one recipe the core and the catalogue schema also accept.
The conversation header’s share line reads `template.copyHint` ("Save a file or share a link when available"). Inspect
template-export-review, template-review-pages, chat-setup-cards, member-template-export and conversation-share at both
themes and the three widths.

Inspect every contact sheet and each new scene at light 720 and dark 1120. Compare
store chips/buttons with the starter gallery (reached from the store page) and sidebar-plus, and preview/export cards
with member-template-preview at matching dimensions. Run judge on that same run;
missing external reference images/login are blocked, never design acceptance.
Native file picker, persistence across desktop restart,
public catalogue hosting, production trust-root provisioning and GitHub CI remain
separate acceptance. No live provider calls, public repository creation or tokens.

## Recipe preview polish

R-COLLEAGUE-01 and R-STORE-03: local recipes, store previews and export review share
one renderer. Known connection ids use the existing SERVICE_ICONS catalogue's
brand titles (including Gmail, GitHub and Google Calendar); unknown custom ids
retain their exact spelling. Presentation never changes connection ids or grants.
Show all appears independently for each clipped instruction, personality, skill description and schedule. Resize the preview with one open and verify the whole text remains available. Skill rows show plain name/description metadata; the existing card disclosure
reveals the complete body and dependency files without the opening frontmatter.
Quoted and folded scalar metadata and CRLF files follow the skill store's forms;
missing/incomplete frontmatter preserves all text. Export still retains source bytes.

The routine editor uses shared mp-label field rows with labels above controls,
equal control heights and a bottom-aligned confirmation action. Vault's Traditional
Chinese owner hint is shortened without changing typography (R-VAULT-01).
The existing look checks guard metadata leakage, disclosure state, service names,
Slack control geometry and a single-character final line in the vault hint.

npm run look -- member-template-preview member-template-imported member-template-export member-template-starter template-preview template-preview-warning template-skill-expanded template-export-review member-panel-details calm-thread vault-list store-home member-greeting-choices reaction-row room-thread-open local-permission-card --theme both --width 1120,720,1920x1080

Inspect every contact sheet, full-size light 720/dark 1120 views of the seven
review consumers, the Slack row at all sizes and the folded/expanded previews.
Compare Slack fields with the event selector and ordinary routine fields;
compare preview rows with member panel rows and disclosures with existing cards.
Run the selected tests and frontend verify once at the end. Judge uses the same
selected run; missing external reference images are blocked, never design PASS.
No core, Rust, native, OS vault or live-provider acceptance is implied.

## The member's own model writes its template

Share (the conversation header's share, or the member's own share_template) waits inside the original turn while the
member's own model reads the recipe allowlist only (public fields, skills with their text files, routines, the names of
connections used), with credential-shaped text masked first and never MEMORY or conversation text. It writes the profile
(a short introduction, general instructions) and lists the private texts with the words that take their place. The app
copies the skills, their files and the routines with their schedules and triggers, and replaces only those texts
(`public_copy` in template_author.py, R-STORE-09): a routine is never written by the model. The result passes the recipe
validator and the secret/injection gate (emails, account labels, private paths and addresses too); a blocked draft goes
back to the same model once. After that a skill, a file or a routine that is still blocked is left out, and a blocked
profile field keeps its finding on the card with save and publish refused. The card lists each routine with its schedule
and names what was left out with why; a routine that runs a file of this computer is always left out, since the file has
to be in a skill to travel. The tool's answer tells the member the same, so it can offer to move the file into a skill.
There is no copy of the raw settings as a fallback. The card stays an immutable snapshot; the extra calls are
charged to the turn's ledger. Tests: core/tests/members/test_template_author.py and tests/test_chat_setup_share.py;
Guardian S21 checks the public snapshot.

## Conversation setup and sharing: backend contract

The panel sends one owner message with optional agent.ask intent: setup-telegram,
setup-slack, setup-discord or share-template. The trusted panel step sits beside
the owner message, like R-JOB-01; visible history retains the owner's original text.
Raphael supports platform setup, while sharing is members-only. The named
member_recipe parity exception documents that restriction; all remaining work
tools retain speaker parity. The four new card RPCs are owner-only boundaries.

connect_messaging is a T0 owner card. The existing secret-card save validates the
speaker's account through the shared messaging service, keeps tokens only in its
existing vault keys, and resumes once with the bot name and pairing instruction.
Close setup during the opening turn. Check the quiet `ownerQuestion.left` status, one notice to the member and continuation of unrelated work. Compare a successful save (`cards.done`).
Failed tokens remain editable; offline checks report offline. Only card-connected
accounts attach pending/approved/rejected/expired pairing cards to the original
turn. agent.turn invalidation carries those updates through the history delta.
Member Telegram, Slack and Discord accounts use member:<id>:<platform> keys and
sessions; omitted platform keeps the Telegram default.

share_template saves a recipe snapshot and findings on a draft card. Review,
export and catalog-publish RPCs use that snapshot even after the member changes.
Secret findings block export and publishing. Optional version-1 description is
trimmed and bounded to 280 characters, and imports become the member's blurb.
Catalog publishing prepares the existing local package and review URL; it does
not upload or approve a catalog entry.

Offline acceptance: core/tests/test_chat_setup_share.py, messaging member-account
and background owner-card/snapshot tests, the full core suite, Rust library tests
and warning-free Clippy. Core/Rust-only ownership leaves frontend scenes, real
app journeys, look/judge and live provider verification to the window integration.
In the window, chat-setup-cards, chat-pairing-allowed, member-template-export and
template-export-review drive the cards (see conversation.md and the panel notes above).

Guardian maps connect_messaging to S14.messaging.telegram/slack/discord and
share_template to S21.templates.share. These production-loop contracts check
panel intents, owner text, secure-card metadata and immutable snapshot read-back;
they do not save platform credentials or prove a real platform connection.

## Subscription memory recovery

MemoryBrain checks Outcome.status, not its optional failure kind. Tool-less CLI reflection,
consolidation and skill review retain the structured schema and never cross providers.
The direct ChatGPT provider validates a single unambiguous schema-matching object, including
fenced JSON or surrounding prose. Failure logging retains classified causes without content.
Persisted memory failures and skill-review failures appear in self_check.memory; attention
begins at three consecutive failures. Skill review pauses for six hours rather than stopping
forever; pre-existing counters without a retry timestamp can recover immediately.
Offline tests: core/tests/memory/test_subscription_passes.py, tests/members/test_skill_growth.py
and tests/agent/test_self_diagnosis.py. Live evidence is recorded separately;
only the documented route is live-verified. Memory provenance and owner-only permissions remain.

## One press closes what is open and acts

R-UI-121: a press outside an open menu, picker, popover or dialog closes it
and is delivered to what was pressed in the same press, so a member in the sidebar opens at once even while the avatar
picker, a row menu, the composer's model menu or a dialog is open. One shared policy does it (`app/src/main/dismissals.ts`):
a press on a control closes the panel without being stopped; a drawer's scrim closes the panel and the element under the
pointer receives the focus and one click; a dialog's scrim (Connect apps, Settings, the member creator, the model chooser, the
delete question) only closes it and the press is spent: nothing behind it is pressed, focused or right-clicked; a menu open over a dialog is closed first and the dialog by the
next press. Unit proof: `app/src/main/dismissals.test.ts` and `app/src/main/dialog-outside-close.test.ts`.

Each scene presses once with the real mouse on a control that is not part of what is open and fails if either half is missing;
`checks.mjs` `press-through-*` waits only for the page to draw the result, never presses again. At 720 the list is the rail of faces, always on screen, so the press on a face is one press.

```text
npm run look -- press-through-avatar-picker press-through-row-menu press-through-right-click press-through-delete-dialog press-through-scrim-settings press-through-scrim-connect-apps press-through-scrim-member-maker press-through-scrim-model-chooser press-through-model-menu press-through-page-frame --theme both --width 1120,720,1920x1080
```

`press-through-delete-dialog` and the four `press-through-scrim-*` scenes press once on something behind a dialog's scrim (a member, the
sidebar's +, a tab of Settings) and fail if anything behind it moved: no member opened or focused, no menu opened, nothing deleted or
made, and the dialog closed (the chooser closes alone and leaves Settings on its tab). `opener-toggle-*` still prove that the opener is
the toggle.

## The control that opened a thing is its toggle

R-UI-124 (after R-UI-121): with `nav.apps` ("Connect apps") open, a press that lands on `nav.apps` itself (it lies under the
scrim) must close the dialog and not be handed down to the button, which would open it again, forever. The press on the opener closes
and does nothing else, for every opener. `app/src/main/dismissals.ts` keeps it: a panel records, when it registers, the control the
last click activated (a menu item that has closed stands for the menu's own opener; a list drawn again is matched by its key; a field
that takes typing is none), and `closeAndPress` is given the opener of a drawer's scrim. A press on that control closes the panel and its
click is spent: through a scrim the press is not delivered to it, beside a popover or on a menu's anchor the click is swallowed, and
Enter or Space on the focused control closes at the key's press (Space would otherwise act at its release, after the panel had gone).
Every other control is pressed as before, and Escape is unchanged. A right click opens a row's menu from the row's ⋯, so the row is not
its opener: a left press on that row closes the menu and opens the row, and a second right click takes the menu to the new point.

Openers audited (a second press on each closes it and it stays closed): the sidebar's `nav.apps` and account button (Settings is a
scrim dialog), the sidebar's + and search button, the composer's model and permission buttons, a room message's react button and the
emoji picker opened from the reaction bar (a private message's ⋯ is not drawn, R-UI-189), the slime picker's face button, a page card made larger, the header's conversation button
(its scrim), row ⋯ menus (the ⋯ is not drawn until the row is right-clicked,
so its toggle is proved in `dismissals.test.ts`), and every other `openMenu`, `openPopover`, `openDialog` and `registerDismissal` user
by the same mechanism. The composer's + opens the system file picker, which no page can press behind.

Each scene opens the thing once from its control, presses that control again with the real mouse at a point the pointer reaches (on the
scrim for a dialog, on the control for a popover) and fails unless the thing is closed, stayed closed past a fade, and was opened exactly
once (`watch-opens` counts the openings as the page makes them, so a close followed by an opening is seen). At 720 the
sidebar's `nav.apps` is an icon in the rail's foot and is pressed the same way.

```text
npm run look -- opener-toggle-connect-apps opener-toggle-settings opener-toggle-add-menu opener-toggle-search-card opener-toggle-model-menu opener-toggle-permission-menu opener-toggle-slime-picker opener-toggle-member-maker opener-toggle-reaction-bar opener-toggle-emoji-picker opener-toggle-details opener-toggle-row-menu opener-toggle-row-again opener-toggle-keyboard --theme both --width 1120,720,1920x1080
```

## A member shared by one link

R-SHARE-01. With the owner's share service set (`SHARE_URL`, share-template/), the template card's primary button is `cards.templateCopyLink`: the core
sends the recipe to the service and keeps the link and its key; the page copies the link, and no toast says so (R-TOAST-01): the card shows it. The shared card shows its
link, `cards.templateCopyLink` again (nothing is sent) and `cards.templateUnshare` ("Stop sharing"). With no service the card offers `cards.templateSave` ("Save file") as primary and `cards.templateView`, including legacy published cards. Whoever opens the link
sees the service's preview page and downloads the .raphael-member file, which opens in the import review.

npm run look -- member-template-shared --theme both --width 1120,720,1920x1080

Inspect the contact sheet and, at light 720 and dark 1120, the shared card: the link wraps inside the card and `cards.templateCopyLink` is the one primary button.
Only a deployed service shows the link's own page and a real download; the offline tests drive the Worker with an in-memory store.

## Sharing templates as files

R-STORE-05, R-STORE-06, R-STORE-07, R-COLLEAGUE-07. Sharing is finished end to end, remote computers included.
What it does, and how to see it:

- A save dialog the owner cancels leaves the template card a draft (member-template-save-cancelled): the core's `members.template_card_export`
  gives the text only, and the page sends `saved: true` after the dialog wrote a file.
- A legacy published card opens with `cards.templateSave` and `cards.templateView` (member-template-published).
- A file Notepad saved (byte-order mark) opens (member-template-notepad-file); a file cut short, or no template, or from a newer Raphael, says so in
  words (member-template-bad-file); an empty name is marked in the field (member-template-name-empty). The name field takes the core's NAME_MAX.
- A store with no catalogue key says it is not open yet (store-closed). The app holds the key of the owner's catalogue
  `Jheng-Kai/SlimesStore` (catalog-template/README.md), so the real store opens; offline tests give their own keys and never reach it.
- `.raphael-member` files are registered by the installer (tauri.conf.json `bundle.fileAssociations`); `template_file.rs` and `template-open.ts` carry a double-clicked
  file to the import review, and `verify-windows-install.ps1` checks the registry entry and the hand-over on the disposable runner. Only an installed release shows the double-click itself.

npm run look -- member-template-save-cancelled member-template-published member-template-bad-file member-template-notepad-file member-template-name-empty store-closed member-template-export member-template-preview member-template-imported store-empty store-offline chat-setup-cards --theme both --width 1120,720,1920x1080

Inspect every contact sheet and, at light 720 and dark 1120, the legacy card’s primary save action, the toast of a bad file, and the empty name's red edge and line.

Starting a meeting validates the posting member and room membership before writing. Its room, agenda, roles and first exchange commit together. New group names are unique after case folding. An ambiguous legacy group mention asks the sender to use its displayed name followed by `#` and the group ID. The room tests cover rollback and routing, and `team-mentions.test.ts` checks the qualified chip.

A library refresh keeps local edits and shows the available version beside the affected skill. Replacing it requires an explicit choice. A renamed skill keeps its switch and matches its original source spelling (R-SKILL-25).
