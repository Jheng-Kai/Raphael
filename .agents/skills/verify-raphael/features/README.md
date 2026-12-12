# Raphael feature map

## Red action controls

R-UI-184 makes every destructive action red: the confirmation of every delete, removal, disconnection, clear or
reset (`.mb-delete`, whose primary is the solid red) and the menu item, trash icon, unplug icon or button that opens it.
Compare the confirmations in `member-delete-ask`, `room-delete`, `vault-entry-remove-dialog`, `mode-bypass-confirm`,
`computer-maintenance-reset`, `cli-account-disconnect-ask`, `accounts-remove-ask`, `accounts-remove-last`,
`connections-delete`, `safety-rule-delete-dialog`, `model-choices-local-menu` and `skill-library-page-remove`. Menu and
icon scenes include `accounts-menu`, `accounts-relogin-menu`, `server-menu`, `member-row-menu`, `room-menu`,
`computer-maintenance-menu` and `safety-rules-icons`. The `automations-delete-own`, `raphael-skills`,
`connector-uninstalled` and `project-folder-remove` journeys exercise the red confirmation before removing.
The recent folder's × uses the ordinary menu icon colour and opens this confirmation (R-UI-184).
`messaging-paired-aligned` checks the red Telegram unplug and its placement, `telegram-disconnect-ask` checks its
confirmation, and `telegram-disconnected` checks cancellation and return to setup. `work-messaging-pairing` shows
Slack and Discord pairing.
`missing-provider-repair` shows the provider's Remove button.
`window-hover-close` and `window-hover-modal` check the caption's own hover colour.

Run the selected scenes in both themes at 1120, 720 and 1920×1080.

## Project folders

See [Member computer](member-computer.md#the-owners-files-read-everywhere-write-in-the-owners-folders-r-pc-04-r-pc-05)
for the composer's folder and branch menu (R-PC-05, R-OUTPUT-01, R-COLLEAGUE-06) and the Docker mount rules
(R-COMP-PROJECT-01 and R-COMP-PROJECT-03). [Settings and appearance](settings-appearance.md#project-folder-management)
maps the General regression check.

## Where the app's data lives

See [Member computer](member-computer.md#where-the-apps-data-lives) for the inventory of every kind of data the app
writes, with its folder, its size on the owner's PC and what bounds it, and for the layout: R-COMP-PLACE-01 (the
members' computer folders in the machine-local folder, an earlier install's moved once by rename), R-CLI-12 (Claude Code's
records of the members' runs swept once a day) and R-MEM-15 (the memory journal keeps thirty days). No scene changes;
the move's real-engine proof is the computer acceptance's `folders move` step.

## Designed for everyone, pass 1

R-COPY-01 to R-COPY-05 and R-DEFAULT-01 to R-DEFAULT-04 (RULES.md, "Designed for everyone"). Words and defaults that fit only the first user, changed
where no control a person chose moves: every "Settings › …" path (`nav.settings` followed by a page name) names a place Settings has
(`settings-paths.test.ts`, which also reads the core and the shell's notices), an OpenRouter key is managed on its provider card
like any other and nothing shows milliseconds, prices are counted in words, a failed connection and a stopped program are told
without MCP or CLI, a model is named by its catalogue name, `auto.awake` ("Stay awake") has its line, and a new person starts with no city,
no search service that needs a key they have not got, the dictation language of the language they picked in the guide and
no shipped model shown as chosen while its connection is missing. Selected scenes: usage, usage-empty, usage-allowances-chatgpt,
usage-owner, quick-model-menu, model-sync, model-choices-local, settings-chatgpt-row,
missing-search, missing-search-repair, missing-vision, missing-pdf, missing-card, missing-card-repair, missing-provider,
missing-model-list, automations-calendar, automations-tools-awake, calendar-week-fit, onboarding-tools, onboarding-abilities,
connect-apps-categories and plugins-store (the store rows check knows a connected app's `conn.tab.installed` ("Connected") lives inside its one
button), both themes at 1120,720,1920x1080. Not changed, and open for a decision: the monthly limit
(it has no field, and `chat-usage-limit` still points at the usage page), the key beside the usage page, the guide's
first screens, the computer tab's wallpaper and the Composio, Connect Apps and dictation-shortcut entries.

## Every app wears its own mark, at one size

See [Connections and MCP](connections-mcp.md#connect-apps-one-view-read-this-first) (its marks) for R-UI-164: every app, tool server and service wears its own
mark in one square wherever it is listed (Google its G, Outlook the catalogue's picture no larger than the rest, a server nobody drew
the generic app mark, never the plug). Selected scenes: member-settings-tools, mention-menu-open, connect-icons, connect-apps-connected-marks,
connect-apps, connect-app-oauth, connector-slack, connector-key, connector-google-steps, foot-apps-three and foot-starter-apps, both
themes at 1120,720,1920x1080.

## Delete dialog and the member's colour on switches

See [Conversation](conversation.md#the-delete-dialog) for R-UI-146: the one delete
dialog is a small box (title, one sentence, two equal pill buttons, a red Delete button, no × and no lines). See
[Members](members.md#a-members-colour-on-its-switches) for R-UI-147: a switch that is on in a
member's panel or settings page wears the member's colour. Selected scenes: the delete scenes listed in both
sections, member-maker, member-maker-taken, member-panel-details, details, raphael-details, the member-switch
scenes, member-settings-tools and settings-switch-neutral, both themes at 1120,720,1920x1080.

## Deleting a member removes its computer

See [Member computer](member-computer.md#deleting-a-member-removes-its-computer): the delete
question is the small box (name, one sentence, Cancel and Delete) and asks nothing about a computer; the core
removes the computer afterwards in the background and never starts Docker for it. Selected scenes:
member-delete-ask, member-delete-ask-computer, member-delete, press-through-delete-dialog and room-delete,
both themes at 1120,720,1920x1080.

## Subscription quota warning

See [Usage](usage.md) for R-QUOTA-01: a subscription window with 10% or less left is told once per
provider, window and reset (core `quota_warned` setting, `MainEvent::QuotaWarning`), above the open
conversation's composer for a notice's reading time once the owner looks, then goes, with no toast,
and changes no model. Selected scene: quota-warning, both themes at 1120,720,1920x1080.

## The Keychain is asked once, and a Deny stands

See [Settings and appearance](settings-appearance.md#the-keychain-is-asked-once-and-a-deny-stands) for
R-PRIV-KEYCHAIN-01: secrets go through `core/src/raphael_core/keychain.py`, a "has key" never asks the macOS
Keychain, a secret is read once in a run, and the owner's Deny stands until `keychain.askAgain` ("Ask again"). Selected scenes:
keychain-refused and keychain-asked, both themes at 1120,720,1920x1080.
On macOS the secrets live in `secrets.bin`, sealed with one master key item, and old items move on first use (R-PRIV-KEYCHAIN-02).

## External-input security boundaries

See [Agent and external-input security boundaries](security-boundaries.md) for current allowlist checks, bounded messaging/webhook/MCP ingress, nonce-bound tunnel probes, OAuth callback admission and the offline verification limits.

## Member panel tabs

R-PANEL-01 through R-PANEL-04 cover the member panel. See [Member computer](member-computer.md#three-tab-member-panel-and-local-engine-recovery) for Details / Library / Computer navigation, shared file/work controls, truthful local Docker recovery, the selected scene matrix and native/judge limits. [Conversation](conversation.md#member-panel-destinations) and [Daily work](daily-work.md#work-and-files-in-the-member-panel) map the affected consumers.

## App updates and attachment limits

See [Settings and appearance](settings-appearance.md#signed-updates)
and [Conversation](conversation.md#streaming-composer-files) for the selected
matrix, signed-version requirement and native/dependency acceptance boundaries. The newer-data startup
journey is `start-newer-data` under [Member computer](member-computer.md#where-the-apps-data-lives).

## Toast feedback

R-UI-177 uses the visible result as feedback for local changes. `member-delete`, `room-delete`,
`automations-delete-own` and `skill-library-imported` exercise deletion and import.
The window's toast allowlist covers unseen results, failures and recovery actions, including Undo.

## Settings by purpose

See [Settings and appearance](settings-appearance.md#settings-by-purpose)
for moved shared settings, member-owned voice/memory, grouped draft preferences,
legacy agent links, computer location search and the selected offline UI matrix.

## Commands, routine limits and owner output

See [Daily work](daily-work.md) for R-NAV-01, R-ROUTINE-01/02 and R-OUTPUT-01,
the selected deferred scenes, existing native journeys and remaining native/live
acceptance. The selected look matrix and image review apply;
native/live and network-backed judge remain deferred.

## Plugin sets and GitHub marketplaces

See [Members](members.md#member-skills-and-the-shared-library) for
R-SKILL-06/07, which the core holds: one installed plugin entry, bounded whole-set import/update/removal,
pinned GitHub marketplace sources, inherited member grants, commands, and explicit
MCP setup cards. Migration 62 follows rooms 60 and shared grants 61. The Connect apps scenes cover connectors only (R-SKILL-05).
Synthetic HTTP/CLI tests do not establish GitHub, installed-CLI or live acceptance.

## Primary-contact owner management

See [Owner management](owner-management.md) for R-AG-MGMT-01 through 03,
primary-only interactive offers, server authorization, firm destructive cards,
UI RPC/settings coverage and the selected deferred card scenes. Only
fake offline core checks apply: no look, native, network or paid API.

## Long busy conversations

See [Conversation](conversation.md#long-busy-conversations-and-bounded-mounting) for R-PERF-14 through R-PERF-21, shared private/room window scenes, bounded event reads and the isolated native typing journey. Native latency, selected look and judge evidence remain separate.


## Shared installed skills

See [Members](members.md#shared-installed-skills) for R-SKILL-01 through
R-SKILL-05, shared/member scope, whole local package import, source refresh,
one shared package row with member grants in its dialog, readable source labels,
Raphael command parity and native CLI skill delivery. The Connect apps scenes cover connectors only (R-SKILL-05). The Members
entry maps actions, IPC outcomes and visual comparisons. Native and live acceptance
remain separate; judge requires external references and authorized subscription use.

## Meetings and private work

See [Team and rooms](team-and-rooms.md#meetings-and-private-work)
for R-ROOM-01 through R-ROOM-07, concurrent snapshots, private work/report destinations,
status/decisions/cursors, restart close-out and the selected deferred look scenes.
Verification is offline only: no look and no network.


## Responsive member computer

See [Member computer](member-computer.md#responsive-computer-tools)
for R-COMP-PERF-01 through R-COMP-PERF-06: 45-second preflight confirmation,
bounded targeted reads, browser_open, resource/image limits, cancellable timed
reads and the full offline offer. These checks are fake-only (no
Docker, network, look or native), so they leave real container timing unverified.
The kept tool list is the driver's own (R-COMP-DRIVER-02). Timings on real
containers are in [Member computer](member-computer.md).

## Pending questions and readable Composio results

See [Conversation](conversation.md#pending-conversation-questions-and-readable-results)
for R-OWNER-03, R-CARD-09 and R-CARD-10, page-independent pending questions, the existing
bring RPC in private/room scope, one-line permission labels and readable result
projection. The selected seven new scenes and representative shared consumers
are listed there. The selected look matrix and visual review apply; native and
live-provider acceptance remain deferred. Judge requires external references and
authorized network access.


## Startup room recovery

See [Startup rooms](startup-rooms.md) for R-PERF-13, failed first-read recovery,
subscriber readiness replay, manual first-show protection and the twenty-launch
native journey. Offline tests do not establish native before/after acceptance;
the integrator retains normal/slow counts and pre-first-show suspension evidence.

## Delegated work and run endings

See [Work truth](work-truth.md) for R-WORK-06 through R-WORK-15: private/exchange history, earlier files, local commands, task recovery, existing room posts, search cooldowns, CLI progress, routine steps and capability inventory. This core-only unit uses offline tests; no UI, native or live-provider acceptance is implied. R-WORK-16 through R-WORK-20 add how a member treats what its owner asks (in full, no repeated reservation or disclaimer, its own browser before giving up), the pages it made in its later turns and what a routine's report names.

## Idle native runtime

See [Idle native runtime](idle-runtime.md) for R-PERF-09 through R-PERF-12:
computer status/leases, blocking hotkeys, suspended main webview and off-thread
floating-control cursor sampling. This scoped unit uses fake core tests and
offline Rust/frontend checks. Look, judge and native journeys are deferred
to integration; those boundaries remain unverified here.

## Quiet idle and visibility

See [Performance](performance.md) for R-UI-99/100 and R-PERF-03 through R-PERF-08,
the affected scene selection, hidden-window polling and native visibility boundaries.

## Three computer levels

See [Member computer](member-computer.md#three-computer-levels) for
R-COMP-3-01 through R-COMP-3-04, the selected matrix and replaced scene contracts.

## Polish of Settings, Data and conversations

See [Polish of Settings, Data and conversations](owner-polish.md) for R-MP-01 through R-MP-06 and their selected matrix.

## Calendar navigation review

See [Automations](automations.md#calendar-navigation-review). Scenes: calendar-remember, calendar-view-reload, calendar-week-fit, calendar-today-controls, both themes at 1120,900,720,1920x1080,480. The date lives only in the page instance; view choice survives reload. Seven columns use the actual calendar width, with a dated fallback only below 520px.

## Calendar rhythms and Composio readings

See [Automations](automations.md#calendar-rhythms-and-composio-readings). Selected scenes:
calendar-rhythm-week, calendar-rhythm-day, calendar-rhythm-month,
calendar-rhythm-popover, calendar-rhythm-hidden,
automations-google-composio, automation-window, automation-window-menu,
automation-window-saved, automations-calendar, automations-all-day,
automation-edit and details-routines. Run both themes at
1120,720,1920x1080. Fixtures do not prove network, live/provider, cargo,
native-journey or judge boundaries.
## Work channels, file restore and private login

See [Member computer](member-computer.md#work-channels-file-restore-and-private-page-login) for the selected
13-scene matrix, shared-component comparisons, privacy/gate tests and acceptance
boundaries.
## Member media and datasets

See [Conversation](conversation.md#member-media) for explicit paid model
selection, image-only choices, work-step billing, repair and CLI/API/background consumers.
See [Member computer](member-computer.md#named-datasets) for datasets.
The selected media matrix and its shared-component comparison scenes are listed there.

## Connected-app event routines

See [Automations](automations.md#connected-app-event-routines).
Conversation routine tools accept when instead of schedule; existing member
routine rows/editors show the condition, check/fire times and existing switch.
Selected scenes: routine-event-row, routine-event-edit, routine-event-saved,
routine-event-missing, routine-event-reconnect, routine-event-profile,
details-routines and automation-edit. Use both themes at
1120,720,1920x1080.

## Owner-PC commands

Every turn and task runs them hidden, with the card; only a quick question shows anything on the owner's screen
(R-PC-01, R-PC-02, R-PC-06): see
[member-computer.md](member-computer.md#the-owners-screen-is-a-quick-questions-hidden-commands-are-every-turns-r-pc-01-r-pc-02-r-pc-06), and
[member-computer.md](member-computer.md#owner-pc-commands-hidden-every-turns-with-the-card-see-above) for the
stored command mode, first consent, subsequent approvals and background job gate.
Settings has no control for the mode.
Selected scenes: local-command-consent, local-command-later,
local-command-background, local-command-once, local-command-always,
local-command-never, local-command-deny, local-command-settings-gone
and the existing local-permission-card consumer. Run both themes at
1120,720,1920x1080.

## Mascots and the composer

Members are slimes drawn in code (`app/src/main/slime.ts`), not pictures: one body plus colour, costume and a
seasonal hat by date (Halloween and Christmas weeks). A member's `avatar` is `slime:<id>`; a member without a
picture gets a colour from its id; the owner's own pictures and presets still win. Raphael keeps its emblem.
Idle slimes stand still; motion in other states says what they are doing (`slime.css`, see [Members](members.md#how-a-slime-moves-and-why-it-stays-sharp));
all of it stops under reduced motion. The picture menu shows them bareheaded so a costume stays visible.
The composer is the words above a bar: plus attaches a file at once, a named control sets the action policy, and
the open conversation's model sits beside send (`composer-brain.ts`). Groups have no model control.

```powershell
npm run look -- chat member-brain-saved member-avatar sidebar-group-avatar --theme both --width 1120,720,1920x1080
```

## Rich replies

One parser in `message-content.ts` returns ordered text, table, code, diagram and
image blocks for chief, member and group replies, stored/streamed content, search
and copy. Text keeps its authored bubbles; rich cards are siblings outside
bubbles. Owner content stays plain with its existing collapse. Tables wrap first,
copy as TSV and preserve Markdown in whole-reply copy. Code scrolls locally, never
executes, and loads only eight small highlighting grammars when needed. Mermaid
loads on demand with strict security, SVG labels, no directives, HTML, clicks or
external resources. Invalid/unclosed diagrams retain escaped source with a quiet
note. Source, copy and expand use shared controls and dialogs. A drawn diagram also
opens from a press, Enter or Space on its whole chart, and its larger view fits,
zooms (wheel, pinch, − +), drags and resets, with one hint line (R-UI-173,
conversation.md "Rich replies"). Colors derive only
from theme tokens, including a future black palette. Markdown images initially
have no src; only Load image assigns a source, always without a referrer.

```powershell
npm run verify -- --contract
npm run look -- rich-reply-html rich-chief rich-member rich-room rich-code rich-diagram rich-source rich-expand rich-image rich-image-loaded rich-table-example rich-table-short-columns rich-invalid rich-streaming rich-sequence rich-class rich-state rich-er rich-architecture rich-wide-table reply-split-bubbles conversation-chief-up conversation-member-up conversation-room-up long-owner long-owner-expanded long-room-messages chat --theme both --width 1120,720,1920x1080
```

Native regression: `npm run native -- rich-content` reads a synthetic persisted
reply from the existing history store, verifies the same rendered checks at all
three widths and retains source/expanded captures. It makes no provider request
and leaves Markdown image consent unclicked. Build offline with two Cargo jobs;
copy the completed binary immediately and select it with RAPHAEL_NATIVE_BINARY.

Inspect every contact sheet and full-size table, code, diagram, source, image and
expanded dialog. Compare rich controls with link/media cards and shared dialogs at
the same theme/width. The rendered rich-* checks reject page overflow, rich cards
inside bubbles, active SVG content and image requests before consent; the runner
records consented image referrer headers. Parser tests cover alignment, code pipes,
unclosed fences, cut tables and escaped cells. Diagram tests enforce strict settings
and fail-quietly behavior. The shared doctrine advertises blocks to every brain;
offline core verification does not establish live provider acceptance. One heavy
process at a time, Vitest maxWorkers=2, explicit process checks, and shared Python
apply.

## Sidebar redesign

One sidebar (280px, R-SIDE-01) has no brand. Search and plus stand side by side at the top as two
36px soft round buttons; search opens a card in the middle of the dimmed window, across and down (R-MENU-04), with the
field, every member as face, name and last line, message results once words are typed, and `members.newMember` ("New teammate")
at its foot (Enter opens the first row). The edge drags the list down to an 88px rail of faces (hover
names a face; the plus moves above the owner, with no search on the rail), which is also what the list is under 900px. The chief, without a star, is the first ordinary row; any pinned member leaves the
rows for a larger centered face above its name at the top, over one continuous list of member rows and unframed group face grids (up to four faces).
Each folder heading shows how many members it holds (the hidden section how many it hides), and the
count gives way to the chevron on hover; once the owner has a folder, members in none get the ungrouped heading. Times
appear on hover, and current-page selection remains unique. The footer is a list without a
separator: one row, the owner's face (the account menu, [Navigation](navigation.md)) and the Connections pill. Native `owner-face`
proves a window that loaded before the core still hears it and shows the saved photo.
Groups are the owner's own: there is no everyone entry, and an empty former team room is not listed.
Below 900px the same list is the 88px rail of faces. There is no team route or canvas. Settings > Connections owns apps;
the account menu's `overview.calendar` ("Calendar") owns calendar navigation. Owner avatar upload reuses the
existing picker/crop component and presets; footer and owner messages share identity. Every picture taken from this PC
is placed before it is kept (R-UI-191): Raphael's face, the owner's photo and a custom server's icon go through the
same frame dialog (`pickFramedPicture`), and a member's cover opens in place to be moved and is sent only on `memberSettings.savePosition` ("Save position").

Selected acceptance: sidebar, sidebar-folders, sidebar-folded, sidebar-many,
sidebar-unread, sidebar-drawer, sidebar-air, sidebar-air-foot, sidebar-rail-menu, sidebar-drag-row, sidebar-drag-nowhere, sidebar-drag-folder, sidebar-reorder-members, sidebar-reorder-across, sidebar-reorder-folder, sidebar-reorder-before-primary, sidebar-metrics, sidebar-search, sidebar-search-rail, sidebar-chief-pinned, sidebar-rail, sidebar-plus, sidebar-group-avatar,
sidebar-group-avatar-pair, sidebar-group-avatar-four, sidebar-owner, sidebar-owner-upload, sidebar-owner-crop, sidebar-owner-crop-held, chat, details, profile, plugins-installed,
the calendar scenes (including full/sparse/empty, edge-only hover and month gestures), both themes at 1120,720,1920x1080,1280x800. Check these scenes in black at 1120,720,1920x1080 too.
Run `npm run verify -- --contract`, then the selected look matrix and inspect every
contact sheet/relevant full-size image. Native readable-layout, locale-sweep and
delete-conversation cover navigation in an isolated fake-brain app. No judge,
OpenRouter or Claude session search; one heavy process at a time.

## Connected apps and the chosen model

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

Conversation and routing fallback controls are absent from the UI. Only the chosen
model is called; there are no fallback-model settings, and a failing helper retries once on the member's own model and provider (R-HELPER-01).
Agent, tool-selection, computer and
memory consumer defaults have no implicit CLEANUP_FALLBACKS. Dictation cleanup retains its separate documented retry
contract and saved fallback behavior. Each provider attempt receives the complete
caller timeout. A failed answer names the selected model, a localized failure and
an actionable next step; successful history records the actual answering model.

Focused evidence: core/tests/agent/test_composio.py (21), test_persona.py (121),
test_model_choice.py (11), test_service.py (174), test_routing.py (111),
core/tests/test_connectors.py (91), core/tests/brain/test_provider_registry.py (26),
test_providers_more.py (48). All use fakes or mock transports. No live owner
Composio, Gmail, OpenRouter, judge or live verification was exercised.


## Message previews, scrolling, learned words and stable controls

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
monitor's horizontal center, 16 px above its taskbar. It expires after five seconds
without hover. The ordinary overlay remains click-through. Fixture pill evidence
does not establish native hit-testing, positioning, paste or persistence.

`stable-click` records the clicked view control and persistent content above it,
then rejects position/size changes over 1px after settling. Normal look clicks on
tabs, switches, pressed filters, Settings panes and view controls automatically use
it (sidebar and Home excluded). Explicit scenes cover
Connections tabs/categories, Dictionary filters and Models/Settings tabs. Existing
Calendar, member and Plugins scene clicks inherit this check. Connections search is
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


## Start view, calendar hours, reply envelopes and the orb

The app has no Home page (R-UI-114 is retired): it opens on Raphael's conversation, and the calendar opens from the
account menu; see [Navigation](navigation.md). Day/week working hours
fit the viewport below a pinned all-day row; see [Automations](automations.md).
CLI envelope parsing is shared by
normal, quick, resumed, failure, room and background routes; see
[Conversation](conversation.md). The ordinary orb has no Stop; focused double-Escape
and permission/question actions remain. See [Dictation](dictation.md).

Native readable-layout includes the start conversation, the account menu, compact week/day and long owner expansion
(there is no Home page and no allowance-timing journey). Run these with self-diagnosis and memory-growth after an offline debug
build, one heavy process at a time.

## Details controls, conversation mask, toasts and dictation overview

Details controls, including the shared brain picker, fill the same panel content width.
The conversation mask has a fully transparent top band before its fade in both themes.
Compact dictation
orders totals, activity, then a column-filling shortcut card; that card is a page-level
overview section, exempt from the generic short-card cap, with exact column alignment
checked by dictation-overview. Conversation toasts reserve the bottom composer's space; when
details are open, the shared toaster also reserves the panel's responsive width,
including for long or stacked notices. They never cover resource/conversation rows
or the composer. A toast shows only in the place it was raised in: one from a conversation hides
on another conversation, a room, a page, member settings, an opened page or settings, and shows again
if that place is back before it ends; one raised in settings or a dialog shows on it (toast-layer). A core that
stopped and could not start again is one line at the top of the main area until it is ready again (`showCoreDown`,
missing.test.ts); a refused Keychain is a line at the top of Settings › Models; a dictation with no tidying model
or no Accessibility is said by Raphael on screen, never in the window. Learned-skill
notices follow the producing reply; member skills and memory provenance use formatDate
from format.ts, with explicit zh-TW, ja and en expectations.

The existing details-alignment, conversation-scroll-edge,
dictation-overview, dictation-layout, skill-learned-notice and growing-skills checks
cover these contracts. toast-clearance covers composer-learn
and member-delete. Native deletion audit uses the same
rendered clearance check at every member checkpoint. Native skill-growth rejects a
notice before its producing reply and checks the learned skill's Chinese date.
No brain, tool, core or Rust behavior changed.

```powershell
npm run verify
npm run look -- details member-conversation-sections connector-reconnected dictation-overview member-text details-skills raphael-skills centred-system-events composer-learn conversation-delete-main member-delete --theme both --width 1120,720,1920x1080
$env:RAPHAEL_MODELS_DIR = '<a folder holding the local speech models>'
npm run native -- skill-growth readable-layout locale-sweep voice-conversation delete-conversation
```

Keep one heavy process at a time and Vitest at --maxWorkers=2.

Use [the verification workflow](../SKILL.md) first. Commands run from `app/` and
request both themes; local UI handoffs select affected scenes at 720/1120/1920x1080.
Reserve the full scene matrix for integration/release acceptance, explicit
requests or genuinely app-wide changes. Shared components select representative
affected consumers rather than unrelated features. Scene definitions in `app/scripts/look/scenes/`
are the executable source. `node scripts/look/index.mjs --list` (from `app/`) prints one line per
scene, so count its lines for the current number; a full run is that number times the two themes
times the three default sizes 1120, 720 and 1920x1080. Explicit viewport heights use the shared `options.heights`
parser; a plain width retains the default 900px height. Native journeys cover
behavior the fixture cannot prove.

| Feature | User-facing scope |
| --- | --- |
| [Navigation](navigation.md) | The app's start on Raphael's conversation, the sidebar's foot (the face and the Connections pill), the account menu with its usage submenu, the rail's foot and the shortcuts (the app has no Home page) |
| [Conversation](conversation.md) | Threads, details panel, replies, progress status, search, composer and the cards a task pauses on (an app, a key, the owner's turn at the computer, the owner's yes) and an email draft they edit and send |
| [Member computer](member-computer.md) | Optional Docker sandbox, curated tools pinned outside the plugin cap, shared/per-bot tools without per-action approval, outward-action approval contract, owner-control lease, side-panel live desktop and native fake-brain journey |
| [Members](members.md) | Identity, resources, voice, Raphael apart from the slimes (its account-menu entry and its own space, R-RAPHAEL-UI-01 to R-RAPHAEL-UI-06), the chief of staff and its chooser, and the right click that opens the ⋯ menu of any row (R-UI-44) |
| [Automations](automations.md) | Day/week calendar opened from the account menu, schedules, advanced options and deletion |
| [Group chats and folders](team-and-rooms.md) | Sidebar folders, Everyone room, group identity and mentions |
| [Dictation](dictation.md) | Overview, history, dictionary, shortcuts, microphone and paste |
| [Settings and appearance](settings-appearance.md) | Profile/preferences, black and white themes, languages, models and app information |
| [Connections and MCP](connections-mcp.md) | Connect apps as one view (chip of the connected apps, search, category chips, `conn.recommendedFor` ("Recommended for you") and sections, an app's page), the one colour of everything that floats, connected apps and their count, an app's accounts and tools, members' private skills, managed catalog, MCP setup/discovery and the calendar's private Google calendar read |
| [Usage](usage.md) | Settings › `models.usage` ("Usage"): `usage.overview` ("Overview": this month's spending with the monthly limit's gear, CLI allowances read unseen at each opening of Settings, no refresh button), `usage.analysis` ("Analysis") with its `analysis.detailed` ("Detailed analysis") switch for the member panel (a period's charts from `usage.analytics` and where the spend went from `usage.by_tool`), the open conversation's context for the member panel's `analysis.tab` ("Analysis") (`usage.context`), the once-per-window 90% warning, and the core's per-request accounting (work ids, context window, prompt make-up; `usage.context`, `usage.by_tool`) |
| [Onboarding](onboarding.md) | Welcome, optional setup and immediate conversation |

Keep entry points, prerequisites and observable end states current. If data is
missing, add it at the existing fixture boundary or report the failure; do not drop
the journey. Native/manual steps remain pending until exercised. This map alone is
not verification proof: a run's report and images are.


## Repository Guardian coverage

All feature scenes participate in the three-size, two-theme look matrix. Each scene's
entry above is included with judge rules in the design review prompt. Product and
architecture rule references run through normal Vitest/pytest. Brain/tool changes
also need the live matrix; the API-only matrix cannot establish CLI
subscription acceptance. See the parent skill's Guardian hand-off gates.

The standalone `--harness-live` check runs implemented Guardian RPC scenarios with
the ChatGPT plan provider in Raphael's loop. The isolated profile and per-run scorecard
are described in the parent skill. Offline checks in `core/tests/evaluate/test_harness_live.py`
cover sign-in isolation, local admission, the scorecard and threshold failures.

## Content width

R-UI-45: no page becomes a stripe at any window size.
`styles.css` owns the content measures, derived from the existing spacing scale
(`--sp-6 = 32px`, `--sp-5 = 24px`). They do not grow with viewport width:

| Token | Measure | Consumers |
| --- | --- | --- |
| `--layout-word-min/max` | 7 / 10 spaces = 224 / 320px | Dictionary auto-fill grid; a sparse grid keeps empty tracks |
| `--layout-card-min/max` | 9 / 12 spaces = 288 / 384px | Short cards, totals, store cards and calendar events |
| `--layout-reading-max` | 20 spaces = 640px | History, shared lists, aligned settings panes, connected apps and routines |
| `--layout-thread-max` | 28 spaces = 896px | Raphael/member/room threads and composers; outer sidebar group column |
| `--layout-page-max` | 3 card maxima + 2 grid gaps + 2 page gutters = 1264px | Ordinary pages and the calendar's own container |
| `--layout-workspace-max` | 55 spaces = 1760px | Spatial sidebar workspace; its member cards still obey the short-card cap |

The word minimum rounds the previous 220px track to seven existing spaces. Its
ten-space cap leaves room for a short term and its actions. A twelve-space card
holds a compact summary; a twenty-space reading column holds about forty CJK
characters at the existing 15px body type size. Three capped cards plus
existing gutters set the ordinary page measure. The spatial workspace keeps its
previous 1760px capacity, expressed on the same scale.

Available width may shrink any measure. Home uses a 1080px page (including 40px
gutters), a borderless full-grid emblem/date/headline lead, two rows of two equal
blocks, then an adaptive six-week month. Blocks retain size and position for
empty/sparse/full data, including at 720px. This composition uses page-level
summary containers instead of the generic short-card cap. Short inbox rows remain
reading-capped; checks reject unequal blocks, overflow and a narrow/reordered lead.
The 896px thread measure is 28 existing 32px spaces, adding room for conversation
content while prose keeps 20 spaces. The fixed 280px sidebar holds chief, folders
and group chats; below 900px the same list is an 88px rail of faces. Settings retains its 1000px modal and uses one
640px content measure for every pane header, toolbar, row and grid. Charts and
heatmaps contain several data columns inside their capped containers.

A conversation's column starts and ends where its composer does (measured before the fix: the
messages at 20 px and the composer at 32 at 720, and 29 against 43 at 1120). The column is a box: the thread's
(`.ra-col` in `.ra-scroll`), the search field over it (`.ra-find`) and the members' conversation laid over it
(`.peer-thread` in `.peer-scroll`) each take the composer's sides, `--pa-dock-x`. The members' conversation keeps the
conversation's own sides (`.mb-chat`'s, 16 px under 900 px), and a group's side thread holds its composer at the sides
of its messages and header (24 px). Inside the column the owner's messages end at its right edge and a reply begins at its
left edge. In a group's side thread the faces stand inside that column, the owner's at its right and the member's at its
left with its words beside it; in the group itself they hang in the gutter outside it, so its words, its
cards and the owner's bubble begin and end where the composer does (the judge read the face's 32 px slot as
the messages starting inside the composer, page-room-draft and owner-card-room-page). The group's scroll holds the pane's
own side padding for this (`--room-pad`), and its faces are 24 px, 20 px under 900 px, so they fit the gutter. A reply's
words run as wide as the column, so a reply that wraps ends at the composer's right edge (its actions stand beside the
words, inside the message's box), and a date stands across both edges. Only the owner's bubble keeps a 60 ch measure. `checkRendered("thread-edges")` runs on every main-entry scene
beside `content-width` and measures exactly this within 1 px: each column box, the owner's last mark and the leftmost
reply against their composer, in the thread the right edge of each reply that wraps and each date; in a group also its words and cards (`.ra-body`), and that each hung face stands beside the
column, inside the scroll (it measured the reply's box, which held the face's slot, and passed while the judge failed it). A chat wide enough holds both in the same centred 960 px column; 1280x800 is the
designed window, where the `max-height: 860px` block holds the thread's sides too. The selected scenes are under
[Conversation](conversation.md#one-column-with-the-composer).

The look runner invokes `checkRendered("content-width")` on **every main-entry scene**
after its interactions (overlay entry is separate). It measures rendered border boxes,
including list rows and offscreen items in a visible scrolling page, and records the
limits and all measurements in `report.json`. Explicit sidebar pan/zoom is normalized
to layout size so 50/100/150% does not masquerade as responsive stretching. Hidden
pages are excluded. A 1px tolerance covers fractional layout rounding. Limits are
calculated from the spacing tokens, not copied from a potentially stretched element.
Appearance uses the shared theme/language dropdown rows; dictionary entries retain their own grid contract.

Representative main-page acceptance (all consumers of the shared layout):

```powershell
npm run look -- chat details details-routines sidebar sidebar-folders dictation-overview dictation-history dictation-heat-hover dictation-dictionary dictation-keyboard profile appearance models dictation agent about plugins-installed plugins-store usage automations-calendar automations-day --theme both --width 1120,720,1920x1080
```

The dictionary scene uses twelve words to expose column count and wrapping; the
keyboard scene retains the two-word fixture to expose sparse-grid stretching.
Compare same-theme card surfaces between Home/dictionary/store and reading columns
between history/conversation/settings. Unit checks reject the measured
word (694px) and Home card (618px) geometries; baseline browser evidence must also
show those failures before CSS changes. Native zoom, live data and design judge
remain separate acceptance boundaries.

## Native journey coverage and next assignments

These entries specify the native driver and assertion boundary. Planned journeys
are assignments, not coverage claims. Current executions live in app/.native/run-*.

| Feature | Native journey needed: drive, assert, brain |
| --- | --- |
| Navigation | The sidebar-foot journey measures the foot and the account menu; start/restart opens on Raphael's conversation (the app has no Home page). |
| Conversation | readable-layout checks shared details edges and compact identity; locale-sweep, voice-conversation, delete-conversation; drive locale/composer/sidebar, real member consultations and room reports, delete recipient conversations/source member; reject old rows/date/exchange chrome in replacement defaults and new named threads, compare actual history IPC with read-only production SQL and NULL conversation rows; native fake brain. Planned conversation-cards: approvals, attachments, Stop and reconnect; fake or signed-in Codex CLI. |
| Members | delete-conversation creates/deletes members through UI and checks orphan exchange rows/deleted source names. Planned members-persistence: edit/hide/duplicate/primary/resources/voice and right-click menus, restart; assert member/resource/primary state and shared agent path; fake brain, Codex CLI for administration. |
| Automations | Planned automations-worker: create/edit/delete schedule, trigger worker, cancel/restart; assert schedule, task and report persistence and no late writes; fake brain. |
| Team and rooms | readable-layout checks the fixed sidebar and folded folders on a persisted roster; locale-sweep visits the current main pages; delete-conversation creates a room, mentions Raphael/member, waits for reports/wrap-up and checks room rows stay out of private history. Legacy quarantine rows cannot be created through current UI and are not fabricated. Planned rooms-routing: group management and stop; assert routing and cancellation; fake brain, Codex CLI for reasoning. |
| Dictation | locale-sweep visits all tabs; voice-conversation uses WAV/local STT. Planned dictation-paste-learning: injected hotkeys in an isolated target, microphone/WAV, paste and correction; assert target text, history, dictionary learning and overlay focus; fake brain/local STT. |
| Settings and appearance | locale-sweep drives every locale/settings section. Planned settings-restart: change theme/model/mic/preferences and restart; assert device/core persistence and window behavior; fake brain. |
| Connections and MCP | gmail-connect (explicit opt-in only): ask/connect card, assert final state/error and redacted CLI event/stderr diagnostics in the run log; configured signed-in Codex model, run-local workspace/state, fake API clients, declared Composio only, stop at authorizing without Google consent approval. Restricted-network failures before a card are not OAuth acceptance. Planned MCP lifecycle/permissions/private skills: assert discovery and real tool gates; local fake server/CLI. |
| Usage | Planned usage-ledger: complete/cancel local fake turns, open grouping/export and allowances; assert SQLite totals, CSV and CLI status classification; fake brain, signed-in Codex CLI for allowance acceptance. |
| Onboarding | Planned onboarding-native: empty data, complete profile/ability steps, hotkey practice and speech exercise, restart; assert completion gating and persisted first-run choices; fake brain/local STT. |

## Shared Escape, deleted-object fallback and desktop confirmation

The conversation, dictation and team/rooms entries map the shared two-step Escape
contract (R-UI-46), deleted-object fallback (R-UI-47), opaque desktop confirmation
(R-UI-48), and recording-only global Escape (R-AG-16). Desktop scenes record their
actual native-sized viewport as well as the requested matrix size; see dictation.
The judge runs locally, never in CI. Its request count is bounded by `max_requests` (default
`DEFAULT_MAX_REQUESTS`, hard cap `MAX_REQUESTS`, both in
`core/src/raphael_core/evaluate/design_judge.py`) and its monetary limit is unchanged.

## Designed window size acceptance

The designed default is 1040x760 with the 512x520 minimum; every launch opens at it,
centred, and window-state restores nothing. The unspecified look viewport reads the main-window size
from tauri.conf.json. Plain --width entries still use a 900px height. Candidate
comparison covers every main page at 1180x780, 1280x800, 1280x840 and 1366x860 in
both themes. 1040x760 leaves room for a taskbar on a 1280x800 desktop; 1280x800 leaves 64 logical pixels on a 1536x864 desktop;
840/860 heights leave only 24/4px. Long Settings catalogs intentionally scroll.

```powershell
npm run look -- chat details details-closed member-text room-text no-naming sidebar dictation-overview dictation-history dictation-dictionary profile appearance models dictation agent about plugins-installed plugins-store appearance-menu appearance-black theme-clarity usage automations-calendar onboarding --theme both --width 1120,720,1920x1080,1180x780,1280x800
```

Dictation, thread-measure, settings-alignment, sidebar-shell and welcome
checks extend the ordinary scenes. Details checks pointer focus before separately
exercising keyboard focus. The first-bot scenarios are covered by no-naming.
This is local acceptance; the full matrix is every scene at both themes and the three default sizes.


## Details inset and compact conversation headers

There are no Team Fit/card checks (the app has no canvas);
sidebar-shell covers chief and folder rows. The details scroll container owns the single horizontal inset.
Compact conversation headers show identity once; caption/identity lines cannot
flex-shrink. Shared checks cover these contracts in browser and native WebView.
The full-line guard against a half-line clipping at 1920 is preventive coverage only.


## Details scrim, label wrapping and the Fit button

These contracts add no scene. Affected-scene acceptance adds 1280x800 to both themes at 1120,720,1920x1080. The shared checks below extend existing journeys; they do not introduce another harness. Details overlays have a click-to-dismiss scrim; model/source labels wrap fully; explicit Fit restores one automatic group column.


## Memory growth native acceptance (phase 2)

`memory-growth` sends 25 turns in the real isolated app with the fake brain,
checks turn-one recall on turn 25 and an entry in only that member's MEMORY.md. Its implementation is mapped in
[Members](members.md); no memory page exists (R-MEM-10). This is separate from live provider and design-judge acceptance.

## Calendar chips, the sidebar shell and onboarding abilities

The affected journeys include onboarding-abilities (beside onboarding-tools and onboarding-services) and conversation-scroll-edge. The sidebar is covered by the sidebar-shell and group-avatar checks. calendar-chips requires two title lines and a visible fixed 20px avatar without time overlap. Run the selected scenes in both themes at 1120,720,1920x1080,1280x800.

## Connect and Docker acceptance

The judge groups three images per request by default (`batch_size` in `design_judge.py`), so a
full matrix needs a third as many requests as it has combinations. This acceptance selects only
the affected connections and member-computer scenes.
See member-computer.md and connections-mcp.md for the lifecycle and native steps.
The host adapter is the sole OS-specific Docker launch boundary. Native catalog
journeys disable the computer adapter, so they cannot start Docker incidentally.

The OpenRouter model chooser uses the existing settings/quick/member
chooser scenes and the explicit native `model-picker` journey. See
settings-appearance.md for model identity, effort, price and fake-provider boundaries.
Only a public model-list read is authorized; no paid OpenRouter request is accepted.

## Theme and computer side panel

See settings-appearance.md for the single system/light/dark selector and clarity
evidence. See member-computer.md for the persistent
side-panel noVNC stream, click-to-input timing, nonce handback and Docker journey.
This global-token change authorizes one final --all two-theme/three-size look matrix,
plus black Home/sidebar/chat/settings/calendar/dictionary representatives. Use
RAPHAEL_CORE_PYTHON set to the core virtual environment's python.
One heavy process at a time; check other worktrees with Get-CimInstance Win32_Process
before every heavy step. Vitest uses --maxWorkers=2, native CARGO_BUILD_JOBS=2 and the
shared .worktrees/.target.

## Backend: Sign in with ChatGPT

`@chatgpt:<slug>` uses Raphael's shared guarded API loop. The backend RPC contract
is `chatgpt.status`, `chatgpt.sign_in`, `chatgpt.cancel`, `chatgpt.sign_out`,
`chatgpt.models`. `sign_in` accepts optional `account_id` (empty adds an account),
`enable_plan` (explicit consent) and `timeout_s` (greater than 0, at most 540, default 180).
Status reports signed_in, account_id, email, plan_scope_granted, models,
signing_in and separate saved registrations. Models preserve server ordering and
only visibility=list. Sign-out reports whether remote revocation was confirmed. Signing in after
signing out offers the last account's registration with no hint of who it was, so the same person
keeps one registration (ChatGPT lists Raphael once) and another person gets their own.

The sign-in ends on a page of `core/src/raphael_core/sign_in_page.py` that says what really became of it,
served by the one-shot listener with a strict CSP and no external load. The listener answers only its own
`Host` and path, one state, once. The ID token allows five minutes of clock difference (the owner's PC ran
3 s behind OpenAI, which failed every sign-in and signed the account out at the next renewal). Tokens are
forgotten only for a refresh error OpenAI's docs call terminal. Failures log their step and kind, never a word
the server or the owner sent. The chooser and Settings say `Continue with ChatGPT`, what it means, and why it
stopped; the composer's card says `Using ChatGPT plan` with Manage usage (OpenAI's UI/UX requirements at
developers.openai.com/siwc/ui-ux-guidelines).

Every source is proven by a real turn: `npm run native -- every-source` (the CLIs, on their subscriptions),
`npm run native -- openrouter-turn` (the owner's key, a free model, nothing else paid). ChatGPT needs the
owner's own consent click once; a sign-in in the real app, then one tool round, is its proof.

Offline evidence lives in `core/tests/brain/test_chatgpt.py`: loopback callback,
JWT validation, account separation, rotation-before-use, Responses tool round trip
through NarratedLoop/run_task, gate rejection, terminal stream errors, classified
turn failures, redaction and revocation. Select these core tests plus the existing
provider, worker and architecture consumers, then `npm run verify -- --contract`.
No UI/look/judge scope applies. Real sign-in, OS vault/browser, plan inference and
live tool round trips require separately authorized acceptance; fake HTTP is not
live proof. Never run the owner probe or borrow another application's credentials.

## Host browser tabs and popups

[Member computer](member-computer.md#host-browser-toolbar) maps the Computer panel
and enlarged viewer for watch-only selection and close, address navigation and scoped
popup following. [Owner control in either size](member-computer.md#owner-control-in-either-size)
maps first input, collapse, handback, the member's waiting reply and the selected scenes. It names the local Chrome test and the affected look scenes
in both themes at 1120,720,1920x1080.

## Member computer hosts

[Member computer](member-computer.md) maps the per-member default, shared team
folder, local/SSH selection and resource policy. Local UI scope is its 17 listed
scenes in both themes at 1120,720,1920x1080. `computer-host-remote` verifies settings
through the existing shared menu/input; `desktop-frame` guards a dark frame
and top-right collapse in both themes.

## Missing prerequisites

See [conversation.md](conversation.md#missing-prerequisites) for the shared failure data, localized note, affected scenes and explicit native/judge limits. Rule R-UI-69 rejects reasons held only in a disabled control title.

## Durable owner questions

See [Conversation](conversation.md#durable-owner-questions-and-background-cards)
for ask_owner, background card completion and the selected question-card matrix.


## Owner input and Telegram files

See [Conversation](conversation.md#owner-input) for the selected owner input, exchange and Send Now scenes,
including owner-sendnow-order. A member makes an audio file only with `text_to_speech` while Speech
output is on ([Speech output](conversation.md#speech-output)).


## CLI failure recovery

See [Conversation](conversation.md#cli-recovery-after-recorded-work)
for shared conversation/background CLI recovery, receipt context, bounded retries,
answered-card continuity and fake-subprocess tests. Core-only; no new UI scene.
## Group and background tool truth

See [Members](members.md#group-prompt-truth) for R-AG-02 roles without
fixed rounds or automatic conclusions, and
[Conversation](conversation.md#background-app-discovery) for background
find_app, owner sign-in and same-task resumption, plus localized routine events.
This is a core-only contract change; no rendered scene or frontend is changed.
## Passive floating controls

See [Dictation](dictation.md#passive-control-hit-regions) for R-UI-70,
physical hit rectangles, held-button release, revision invalidation and the selected
existing overlay/learned scene matrix. Fixture acceptance does not prove OS clicks.
# Composer discovery

[Composer discovery](composer-discovery.md) covers grouped @ and / completion in conversations and team rooms, including enabled skill invocation on API, CLI and background paths.

## Conversation connection management

See [Connections/MCP](connections-mcp.md#connections-from-a-conversation) for the editable proposal, shared secret/local consent cards, dynamic API/CLI/background offers and selected look matrix. R-MCP-CHAT-01/02 extend the existing allow-all and durable owner-card contracts.


## Answer forms

See [Conversation](conversation.md#answer-forms) for R-FORM-01/02, schemas, scene coverage and external-text boundaries.
## Still conversations during team work

See [Conversation](conversation.md#still-conversations-during-team-work) for R-UI-71, the shared keyed line diff, synchronous cached previews, preserved face nodes, bounded event reads and the busy-team scene matrix.

The still-thread map adds conversation-midnight to the conversation map: shared look clock rollover with unchanged history and retained conversation nodes. Viewing, unread-on-show, core restart and room return are covered by pages/agent-members.test.ts.

## Exchanges and menus

R-UI-72: [conversation.md](conversation.md#folded-colleague-exchanges) and [team-and-rooms.md](team-and-rooms.md#folded-room-receipts) cover folded colleague receipts. handoff-group-long adds long and unbroken names to the selected matrix.

R-UI-73: [members.md](members.md#menus-beside-their-rows) covers shared submenu hover, keyboard, diagonal travel, flipping and anchored redraw. Run the selected scenes in both themes at 1120,720,1920x1080.

Also: conversation.md and members.md map the single highest-priority group state, CSS list-join spacing, outside scroll-intent dismissal, frozen programmatic placement and resize dismissal. The selected matrix includes all handoff-group and menu scenes plus centred-system-events.

### Shared conversation cards

R-CARD-01..75: see the appended shared-card section in `conversation.md` and
`app/scripts/look/scenes/cards.mjs`. The common `card-shell` assertion applies to
new and existing card consumers. Run only the mapped card matrix, both themes,
1120,720,1920x1080; inspect sheets and full-size controls.

R-CARD-05..77: conversation.md also maps exact connected-message previews and the card wording and disclosure rules (localized action titles, meaningful disclosures, one state, per-kind prompt words and one-line credential hints).

Conversation review: R-CARD-07 covers single-call Composio draft projection and localized member/app identity while preserving approval semantics. R-CARD-08 exempts unanswered owner questions from the waiting pill and covers the rightmost Close plus visible empty/typed submit states. See conversation.md for the selected card, question and approval matrix.

R-CARD-06 review coverage also includes neutral cancelled questions without redundant disclosures and viewer-driven computer waits without a second live work line. conversation.md records the selected 21-scene recheck and the unchanged-renewal/same-stream regression tests.

## Slime town and computer preparation

See [Member computer](member-computer.md#slime-town-and-computer-preparation)
for R-UI-92/93/94, deterministic period fixtures, preparation in all three viewing
locations, retained motion and wallpaper-to-stream continuity.

## Daily delegation polish

R-UI-85..91: sidebar.ts owns the existing Connections door and inventory marks;
conversation-list.ts owns window-entry ordering, without changing core routing.
member-column.ts keeps heading fold, keyboard, search and drag semantics together.
ui.ts owns copyButton feedback for all existing copy consumers. composer-drafts.ts
persists only words/quotes under raphael.composer.drafts; member and room composers
retain files in memory. attachments.ts intercepts long paste in capture before
mention-field.ts. composer-links.ts preserves full restored URLs and avoids quadratic overlap scans. sidebar.css and automations.css share bare character composites
and the single participant row. No new page, setting, RPC or migration.

Selected look scenes: all existing sidebar.mjs scenes; busy-team-typing;
daily-footer-hover, daily-footer-marks, daily-footer-away, daily-press-feedback,
daily-press-surfaces, daily-press-card, daily-press-desktop, daily-newest,
daily-folder-heading, daily-copy-chief, daily-copy-member, daily-copy-room, daily-copy-setup, daily-copy-webhook,
daily-draft-member, daily-draft-room, daily-paste-chief, daily-paste-room,
daily-long-draft, daily-faces-2, daily-faces-3, daily-faces-4,
daily-faces-2-rail, daily-faces-3-rail, daily-faces-4-rail.
Each uses both themes at 1120,720,1920x1080. sidebar-selection remains an assertion
in sidebar-rail and daily-footer-away, daily-press-feedback. Composer performance steps retain long-task,
storage-write, field-length and chip-count evidence in the existing look report.
The footer word alignment and square icon checks protect sensible name
insets and equal 36px icon actions. The round face grid check
protects bare overlapping clusters, fixed bounds and one header row. The
emblem audit includes composite faces; only sidebar controls have a scoped soft
surface exception to the general transparent icon policy. Service marks are 18px,
and the emblem scales to its composite slot, as explicit requirements.

Press feedback follows actual pointer down/up on the real controls, recording
computed colors and fixed bounds. Source audit preserves working default,
primary and calendar states; explicit hover overrides receive a distinct pressed
state. Representative consumers include the sidebar, composer, connections,
calendar, model sources, event receipts, conversation cards and desktop preview. Button surfaces
that delegate painting to their parent are measured with that parent too.

Run npm.cmd run verify and the targeted attachment core tests.

Long draft profiling keeps the owner's focus: unchanged member controls keep focus
without another layout, and newest-page reads skip the earlier-page scroll anchor.
## Motion cost

[Members](members.md#motion-cost) maps R-PERF-01, bounded event reads, sampled loops and the mixed-state main-thread budget.


## First unseen private turn

See [Conversation](conversation.md#first-unseen-private-turn) for R-UI-96, migration 57, visit lifetime, paging, scroll and unchanged-line contracts. Selected scenes: thread-new-divider, thread-new-divider-short, thread-new-divider-stays, thread-new-divider-return, thread-new-divider-latest, chat, busy-team-thread, busy-team-follow and send-prompt, both themes at 1120,720,1920x1080.

## Durable owner inbox

See [Conversation](conversation.md#durable-owner-inbox) for R-QUEUE-01
through R-QUEUE-06 and refinements to R-BATCH-01/R-UI-08. See
[Team and rooms](team-and-rooms.md#send-while-rooms-work) for the shared
room composer. The send-prompt and send-prompt-slow scenes keep their performance limits.

## Speaker capability parity

See [Speaker parity](speaker-parity.md) for R-AG-PARITY-01 through R-AG-PARITY-03,
actual API/CLI/worker offer guards, private self-work, owner instructions, draft preference
and role/coordination separation. This unit allows offline tests only: look, judge, native,
live subscriptions and network are not authorized. The selected deferred UI scenes are
listed in that entry.

R-SKILL-08 also covers localized skill origins in member details, Connections,
discovery and document dialogs; see [Members](members.md#localized-skill-origins).
The same selected twenty-scene skill matrix checks raw-source leakage and one learned
origin/date line.


## Shared owner vault

See [Settings and appearance](settings-appearance.md#shared-owner-vault)
for R-VAULT-01..05, Safety navigation, shared Credential Manager entries, transient
CSV import and mandatory payment consent. The merge follow-up maps all nine vault
scenes plus calm-thread in the ten-scene selected look matrix; the feature entry
contains the executable look command used by judge context discovery.

## Calm conversations

See [Conversation](conversation.md#calm-conversations) for R-UI-101 and R-CLI-07, the selected eleven-scene matrix and offline/native boundaries.


## Colleagues

See [Members](members.md#colleague-recipes-and-goal-first-greeting), [Connections](connections-mcp.md#named-connected-accounts), [Automations](automations.md#owner-provided-external-webhook-tunnels) and [Daily work](daily-work.md#native-output-folder-choice) for R-COLLEAGUE-01..06 and the selected scene matrix. Recipe preview, imports, account labels and probes reuse existing owner UI/store boundaries; native/OAuth/SSH/live outcomes stay separate from fakes.

## Desktop security and release path

[Security boundary](security-boundary.md) maps R-SEC-01 through R-SEC-05 and R-CARD-11, native
attachment associations, release path validation, publication commit binding and
the reviewed shell/webview/IPC/update surfaces. Follow-up 1 adds composer-only page text
placement; see conversation.md for the selected scene matrix.


## Offline storage and diagnostic security

R-SEC-FILES-01..03 and R-SEC-LOG-01 are core-only boundaries. See the appended
security sections in member-computer.md, settings-appearance.md and conversation.md.
Use the normal pytest suites for computer, services, memory, CLI diagnostics, vault,
member homes/panel, database and architecture. No rendered UI changed, so look/judge
are outside this local scope. Live/provider/SSH/native checks remain unverified.
