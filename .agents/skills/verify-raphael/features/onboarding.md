# Onboarding

R-GUIDE-02. Edit an own server in `onboarding-services`. Search for a different service and return. Check the address, masked token and caret.

R-UI-35. In `onboarding-abilities` choose a speech service and change both model and voice. Check both choices in Settings.

R-GUIDE-02. After completing `onboarding-abilities`, edits on the reused guide root no longer change service buttons.

R-GUIDE-02. Change another connection during an `onboarding-services` sign-in or server write. Finish, fail, cancel or revisit the step. Its check must follow the latest inventory.

R-GUIDE-02. In `onboarding-services` compare expired sign-in, missing key, failure, unchecked, duplicate and no tools with the connected list. Renew a sign-in on the same server.

## Sub-features

While the guide is up the window is the card itself: guide-window.ts
sizes it to 1080 x 720 under the control strip (on a screen
whose free area is smaller it takes that area less a 32 px edge, never below 720 x 480), centres it,
turns off resizing and maximizing (no maximize
button, no resize edges, a double-click on the strip does nothing) and, when the guide ends, gives back only the resizing and
maximizing: the window keeps the size and place the guide had, so the step into the app is a step into a page and not a new
window (R-GUIDE-04). A first run opens at that size already (lib.rs `opening_size`: 1080 x 752, centred), and the window's
backdrop is painted with its theme (`backdrop`: black in dark, the sidebar's grey in light, never the webview's white) from
the window's creation and again whenever its theme changes, so no light strip shows at its edge while it is shown or resized.
`guide-window-fixed` in the onboarding scene checks the requests while the guide is up, `guide-window-kept` in
`after-onboarding` those at its end: one size and one place request in all, none after the guide.
The welcome's language is a quiet button at the card's top left (globe, the language's own name, chevron; its
name is its aria-label) that opens the language picker (language-picker.ts: each language in its own script, a
search field once there are more than eight, the check at the right end of the chosen row).

A welcome, the first slime (its look and its name), then three steps that are each a choice, then entry into the usable
app with first-run state saved. There are no practice lessons, no microphone step and no completion screen. Everything sits in one card of a designed size (at most 1080 x 720) in the middle of
the window, with no progress bar and no side: every
step is one calm centred column, a title (three of the team's slimes float by it, aria-hidden,
others on every step and in other places; gone below 640px wide), the choice, and under it two round buttons
together in the middle of the card: the way back at the left and the way on at the right, the shared 36 px round back button and a 48 px forward circle holding a filled right-pointing triangle, 12 px apart. Neither has words: each is named for assistive tech and in its tooltip, `onboarding.back` ("Back") and `onboarding.next` ("Next"; `onboarding.finish`, "Start using Raphael",
on the last step, whose way on holds a check instead of a triangle). The way on is a circle of the
solid accent; the way back is on a quiet grey, one step lighter under the pointer, takes the app's focus ring
from the keyboard and comes before the primary in the tab order; neither has an edge. The guide's primary action is
the one exception to the shared button height. The pair is neither two stacked pills (the stack takes room the AI tools
and services steps need), nor a round arrow beside one wide pill, nor a worded pill at each end of the row: it is two
round buttons together in the middle, without words. The pair stands in the same place on
every step and never stacks, and the height a second pill would take belongs to the step's content. The welcome has
no foot: its one small pill stands under the name (step 0); a status in a tile
wraps inside it in every language. There is no back arrow at the top: the welcome has nothing but `onboarding.start` ("Start") under its heading; a close mark shows only for someone who has been
through the guide before, never on a first run. The guide is the first run's only:
Settings has no tour entry;
`settings-owner` checks that General has no way back into it.

0. **Welcome** (`onboarding`, check `onboarding-welcome`): Raphael's blue slime (76 px) and the name "Raphael", the
   same in every language, on one line (the step's heading, which takes the focus), and under it one small pill,
   `onboarding.start` ("Start"), the two together in the middle of the window. There is no foot and no foot fade, and
   nothing else but the language at the top left.
1. **The first slime** (`onboarding-slime`, checks `onboarding-slime-waits` and `onboarding-slime`, R-CHIEF-01, R-RAPHAEL-UI-06): the owner's
   first slime, their chief of staff from then on, is a slime of their own, not Raphael. Its slime stands large in the middle (112 px,
   wearing the chief's crown), under it its name in the app's ordinary field (at most 16 characters, centred), and under
   that the members' own slime picker (slime-tabs.ts, the one `members.newMember` ("New teammate") and the member settings open) without the popover's
   chrome; its look starts as the first blue slime and a press dresses it at once. The name is the one thing the guide asks
   of everyone: the built-in name is never put in the field, and the way on (and Enter in the field) waits for a name. The
   way on makes the slime (`members.create {name, avatar}`: a real member, which the core makes the chief of staff) and writes nothing as Raphael's; a refusal is said and the step stays
   (so does Raphael's own name, which no slime bears); going back and on again with nothing changed sends nothing, a changed name or look updates the slime it made (`members.update {id, name, avatar}`) and never makes another. A chief slime the owner already has (the guide shown again)
   stands in the field and is the one updated. No floating
   slimes on this step: the slime being made is the picture.
2. **AI tools** (`onboarding-tools`): a store (every
   tool equal, never ordered by what one owner set up). A search box (typos forgiven, R-FIND-01),
   then `onboarding.agents` ("AI agents"), all five in one order for everyone (Claude Code, Codex, Antigravity,
   Cursor, GitHub Copilot), then every provider under its kind (official, gateways and clouds, this computer), each kind
   by name except that the official ones start with OpenAI, Anthropic and Google Gemini (`LEADING_PROVIDERS`). OpenRouter is a gateway among the others. The two store steps use a 900 px column.
   CLI tiles share the Settings sign-in status. An unconfirmed account has its own wording. A metered
   Claude or Codex key discloses billing before Connect and stays labelled after connection (R-CLI-SIGNIN-12,
   `app/src/main/onboarding/screens.test.ts`).
   Every tile is one row, as a store's app is (a tile is never tall, an email never
   breaks over two lines and OpenRouter's heavy mark does not sit unevenly): the mark at 20 px in a 36 px soft
   square, the name over one quiet line that ends in … instead of wrapping and the controls on the right.
   ChatGPT has no tile of its own: OpenAI's tile says `providers.openaiWays`, is found by searching ChatGPT, counts a plan
   that allows Raphael as connected and always opens the two ways (R-ACCT-10). Only a ready tile gets the check (black edge in
   light, lifted fill in dark; the check carries the word a reader hears). Three tiles to a row where
   each gets at least 256 px, two in a 720 px window. Every provider, OpenRouter included, has `providers.connect` ("Connect"),
   which opens the same editor as Settings › `providers.title` ("Models") › `providers.add` ("Add a provider") (`onboarding-provider-editor`: Connect tests the setup form, saves on success and shows the models, R-PROV-TEST-01); the guide has no key tile of its own
   (R-COPY-02). ChatGPT is driven by the same provider controller as Settings > Models (`createProviders`), the
   command-line tools by the same account controller (`createCliBrains`).
3. **Services** (`onboarding-services`, `onboarding-service-waiting`, `onboarding-services-composio`,
   `onboarding-composio-key`, `onboarding-composio-saved`, `onboarding-services-n8n`): a search box,
   then Composio's card across the step (Composio is connected first, and only
   without it are the connectors that need no Composio shown). Without a key it recommends connecting it first, names apps it
   brings and shows the marks of four of them; `providers.connect` opens its
   masked key field with `common.cancel` ("Cancel") and `common.paste` ("Paste") in the card, its line says where the project key is, and
   `onboarding.composioSite` ("Open Composio") at the card's top right opens that page in the browser (`COMPOSIO_KEYS_URL`; without a sign-in
   Composio asks for it first and then goes on to the page); a
   refused key is told beside the field in the store's own words, a saved one reads the store again with
   Composio's apps. Once it has a key the card stays with a check and says how to use its apps; until the core has said which it is there is no card. Under it `onboarding.connBuiltin` ("Works without Composio"; `onboarding.popular` once Composio is set up)
   and up to eighteen popular apps that ask only a sign-in, from the built-in catalog plus the
   Composio-managed apps once it has a key. A search looks through every app the guide knows,
   whatever it asks (typed letters first, near spellings only when nothing matches, at most thirty):
   an app that wants its own key or developer app has `conn.join` ("Add"), which opens the store's own form
   (connection-setup.ts); n8n, which runs on the owner's own server (connections.ts `ownServerApps`),
   has `conn.join`, which opens its address and access token across its tile with `common.cancel` and `providers.connect`, and Enter
   adds it through `integrations.add` with the store's header.
   A tile that only signs in is one whole button with `onboarding.connLogin` ("Sign in") on its right; only an app the current inventory reports as connected has a check.
   While the inventory is pending, an existing service has a spinner in its tile.
   A newly saved server awaiting its first read and a switched-off server say `cards.templateSaved` ("Saved"). An unreadable entry says so and offers `onboarding.retry`.
   Retrying reads the inventory without saving or signing in again.
   Cancel on either a managed or a built-in tile calls `integrations.connect_cancel`. Start the same sign-in
   again and let the earlier one answer. Only the new attempt can change the waiting tile.
   A waiting tile keeps its words inside it in every language and its `common.cancel` stops the wait at once, even
   when the login never answers. A cancelled sign-in never leaves the step spinning. If the core has not returned
   the service list after ten minutes (`SERVICES_WAIT_MS`), the step offers `onboarding.retry` ("Try again").
4. **Abilities** (`onboarding-abilities`, `onboarding-abilities-choice`): the shared abilities
   of Settings > Tools (web search, reading web pages, images, PDFs and speech output) in the guide's
   list of rows with icons. Each says which service it uses, keeps its switch and
   opens, inside the card, the choice of service with its key, the model picker for images and the voice controls for speech output. That choice dims the whole
   window like every dialog, the caption strip included (R-UI-141); the window buttons stay on top of the dim.
   The choice's list and a service's page are the Settings pages (R-SVC-PAGE-01): `onboarding-abilities-choice` and
   `onboarding-abilities-still` run the `service-alignment` check on them.

When the last step ends with an answer model chosen, Raphael begins its own welcome in its own conversation without being opened
(R-RAPHAEL-05), and the first look around for ideas to begin with follows a minute after it (R-PROACTIVE-12).

R-GUIDE-02: the store's apps (the built-in catalog, Composio's state and Composio's apps) are read in the background from the
welcome on, so the services step opens on its tiles and never on a lone spinner (`onboarding-services` checks
`onboarding-services-ready` the moment the step is drawn); the spinner stays only for a read that has not answered yet.
Composio's key field is on this step already (`onboarding-services-composio`, `onboarding-composio-key`,
`onboarding-composio-saved`); a saved key reads the store again behind the tiles already shown.

R-GUIDE-03: an ability's dialog opens and closes over a page that does not move. At each change only what the abilities
hold is drawn again (`swapHTML`, as Settings does), so the rows play no entrance again under the dimmed page and after it (no flash),
and the title, the floating slimes, the column and the foot stay the same
elements. Scene `onboarding-abilities-still` (motion on) opens `services.vision` ("Images"), closes it with × and again with Esc, and checks that every
part is the same element at the same place, the page is not scrolled, and no row, title or slime is coming in (checks
`onboarding-abilities-still-before`, `-open` and `-closed`; it fails if the step is drawn again whole).

While the first member is saved, the name field is disabled. A failure leaves the same name editable for another try.

Every choice can be gone past without choosing; the first slime asks only for its name. The last step's primary button finishes; a first
run then saves the device setting `onboarded`, a rerun from Settings does not.

## How to get to it (user POV)

Launch with a fresh isolated data directory. Press Start, name the first slime (and choose its look), then Continue
through the three steps and finish on the third to land on the conversation of the slime you named. Never reset an installed user's onboarding
state.

## Driving it with look

```powershell
npm run look -- onboarding onboarding-slime onboarding-tools onboarding-provider-editor onboarding-back-hover onboarding-back-focus settings-owner onboarding-services onboarding-service-waiting onboarding-services-composio onboarding-composio-key onboarding-composio-saved onboarding-services-n8n onboarding-abilities onboarding-abilities-choice onboarding-abilities-still onboarding-slime-press after-onboarding --theme both --width 1120,720,1920x1080
```

Keep the welcome and each step's PNGs, the contact sheet and the report. Each scene presses the
real Next button from the welcome and names the first slime 小藍 in the red horned slime on the way (`after-onboarding`
checks `first-slime-named`: one `members.create` kept both in a new member, the chief of staff, Raphael is unchanged, and the sidebar's first row wears them); `onboarding-services` signs in to Gmail through the managed
connector and `onboarding-abilities` switches reading web pages off, so the rendered checks see a
changed state. The Composio scenes start without a key: `onboarding-composio-key` types a consumer
key (refused beside its field), `onboarding-composio-saved` a project key (the card keeps a check and
Composio's apps join); `onboarding-services-n8n` searches n8n and opens its address field (check
`onboarding-composio` for the card). Check that each tile is one row with its mark in its square,
its name, one line and its control on the right inside it, that the tiles stand in three columns
(two at 720), that the controls are real buttons and switches, that the foot is the pair (two round buttons
together in the middle, the shared back chevron and a forward triangle pointing right, a check on the
last step, in the same place on every step, never stacked at 720) and the
grid fades out over it, that the steps' content ends above the foot, that nothing is cut off at 720 wide
and that the dark theme has no light edges. `onboarding-back-hover` hovers the way back (a lighter surface than at rest)
and `onboarding-back-focus` presses Shift+Tab from the primary (the way back takes the app's focus ring, so it
is before the primary in the tab order). Native proof needs an authorized fresh `RAPHAEL_DATA_DIR`: finish the
steps, relaunch and verify onboarding stays dismissed and the chosen tools, services and switches
persist. Keep sanitized readback and stop the owned dev process.

## Raphael's guided tour of the window

Raphael's blue slime offers a tour after the first-run guide or on an ordinary launch
with an unanswered offer. It waits for the main conversation to be uncovered. When another page or a dialog covers it, the offer fades out in 150 ms and its buttons immediately leave the tab order. Returning to the uncovered conversation plays one pop-in and keeps the offer unanswered. The tour's own confirmations sit above it. Start and confirmed Skip save `tour_offered`. Escape on
the offer leaves it unanswered. The account menu has no route to relaunch the tour.
`app/src/main/tour/` contains the controller, placement and view. Titles, short spoken
lines, progress labels and confirmation copy come from fifteen `tour.*` catalogues.

- **The offer** (`tour-offer`, `tour-offer-returning`, `tour-offer-skip`, `tour-offer-escape`):
  Raphael grows from the face in its own button at the sidebar's top (from the account button while there is no button) and touches down under it at 250 ms, revealing its blue light.
  The bubble appears after the landing settles, at 430 ms. The offer says about two minutes. Start begins immediately.
  `tour-offer-settings-open` opens Settings over the offer and checks its portrait, light and
  buttons are hidden, its controls are inert and the answer is still unwritten.
  `tour-offer-skip-ask` shows the Skip confirmation over the unanswered offer.
  Cancel, Escape or a press beside it returns focus to Skip. Confirming saves the answer
  and dismisses the offer in `tour-offer-skip`.
- **The walk**: every step is one framed action. When the app reacts, a step that opened something
  worth a look lights it inside a resting frame with one plain line and waits for `tour.gotIt` ("OK"), for as long
  as the owner reads. `tour-step-N` captures the instruction; `tour-step-N-seen` captures what
  the action opened, lit and explained. A new slime comes first, then what sets the app apart; the composer and the permission
  chip are not steps. What is lit can be used while it is explained, and closing it by that use moves on.

  | Look scenes | Action | What is lit and explained |
  | --- | --- | --- |
  | `tour-step-1`, `tour-step-1-seen` | Press the sidebar plus | The member maker: a slime can really be made; `tour.gotIt` cancels it |
  | `tour-step-2`, `tour-step-2-seen` | Press the slime's name at the top (an already open panel is closed first) | Its panel, with routines and messaging apps |
  | `tour-step-3`, `tour-step-3-seen` | Press `members.panelTab.computer` ("Computer") in the lit panel | The computer it works on |
  | `tour-step-4`, `tour-step-4-seen` | Press the panel's gear | Its settings: tools, skills, personality, notifications |
  | `tour-step-5`, `tour-step-5-seen` | Press Connect apps | The dialog |
  | `tour-step-6` | Press the model chip | (its menu opens and the tour moves on into it) |
  | `tour-step-7`, `tour-step-7-seen` | Press the model name inside the lit menu | The model list |
  | `tour-step-8` | Press the account avatar | (its menu opens and the tour moves on into it) |
  | `tour-step-9`, `tour-step-9-seen` | Press `nav.dictation` ("Dictation") in the lit account menu | The dictation page, beside the dimmed sidebar |
  | `tour-step-10`, `tour-step-10-seen` | Press Raphael's slime beside search | Raphael's own conversation, which stays open to the end |
  | `tour-step-11` | Hold the keys of Raphael's shortcut together (practised: they start nothing) | Each large 3D key sinks and lights while held; all down makes the real shortcut's corner say Raphael's introduction as a notice and vanish (nothing recorded), and Finish shows |

  A missing action is skipped at entry. Nothing moves on by the clock: a press the app does not react to leaves the step
  as it was. `tour.gotIt` closes what the step opened through the window's own path; after the dictation page it
  brings the conversation back for the next step, and a resize that closed a menu opens
  it again. No line of the tour ends with a full stop. The keys are practised while the last step shows (`hotkeys_practice`), and the practice ends however the tour ends.
- **Ending early** (`tour-end-ask`, `tour-close`): every step has the shared round End tour
  button at the top right and in the Tab order. End tour and Skip use the compact shared
  confirmation with the red primary button and shared Cancel. The confirmation
  catches presses above the dim and takes keyboard focus. Cancel, Escape and a press
  beside it preserve the same step and open layer and return focus to End tour. Confirm closes the step's layer and removes the tour
  immediately. The saved answer stands. The farewell and its hops belong to Finish.
- **The motion** (`tour-hop`): the scene enables motion and waits for the hops to settle. The motion is the shared
  `app/src/main/slime-hop.ts` library (plans as numbers, `playHops` on a ground, body and glow), so any slime can travel the same way.
  Raphael never appears elsewhere at once: a step's move and one the layout forces (a resize, a layer that opened) are
  hopped along one straight line from where it stands. 80 ms of crouch, then two to six hops (the square root of the
  distance over 40 px), each 240 to 420 ms in the air and rising 14 to 80 px (never above the window), 70 ms on the
  ground between them and a 180 ms landing. Hops under way keep their course to the landing; a move the layout forces
  meanwhile is hopped from there afterwards. In the air its eyes turn toward where it
  goes, as a face seen from the side, and it faces the person again on landing. A nudge of a few pixels only shifts where
  the hops land. Its blue light follows the ground and narrows and dims at the top. At rest the shared portrait sits on
  whole pixels, and only the light breathes over 2.6 s. The words being left fade where they stand; the new ones appear
  after landing. Reduced motion places both immediately.
- **The goodbye** (`tour-end`, `tour-end-closed`): Finish clears the dim, Raphael returns to
  its button at the sidebar's top and hops twice as the farewell appears. Each hop is 12 px high and
  takes 150 ms. The farewell fades 4.5 s after it appears. Reduced motion skips both hops.
- **The checks**: `page-unshifted` checks the app root and the zero scroll offsets in
  `after-onboarding`, the offer scenes, `tour-step-1`, `tour-step-5`, every `-seen` scene and
  `tour-end`. The dim covers the window edges and opens on the action. The full group stays
  inside the viewport and clears the ring and every visible pressable element in the open
  layer, including connection buttons. The window's own dialogs, menus and pages never move or
  get padded for the tour at any size: the group tries the space beside the layer (its bubble
  narrows to no less than 200 px to fit a strip), the open part of its header, then the dim above
  or below it. Only while a dialog that leaves no such strip is looked at does Raphael stand on
  its lower right, clear of its title; the check then proves no strip could hold the group. Check
  the apps, maker and page scenes at the owner's 1080 × 640 size as well as the usual sizes.

```powershell
npm run look -- tour-offer tour-offer-returning tour-offer-settings-open tour-offer-skip-ask tour-offer-skip tour-offer-escape tour-step-1 tour-step-1-seen tour-step-2 tour-step-2-seen tour-step-3 tour-step-3-seen tour-step-4 tour-step-4-seen tour-step-5 tour-step-5-seen tour-step-6 tour-step-7 tour-step-7-seen tour-step-8 tour-step-9 tour-step-9-seen tour-step-10 tour-step-10-seen tour-step-11 tour-hop tour-end tour-end-closed tour-end-ask tour-close --theme both --width 1120,720,1920x1080,1080x640
```

Native verification still needs the real window. Look exercises the app with fixture data.

## Gotchas

Each scene begins fresh. The onboarding variant overrides the ordinary onboarded device setting.
The look mock signs no one in to ChatGPT, has all three command-line tools ready and the
OpenRouter key set; `integrations.connect` is cancelled there, so only a managed app proves a
completed sign-in. Credentials, real browser logins, command-line sign-in and native persistence
remain separate checks.

## Every slime answers a press

R-GUIDE-01: each slime of the guide (the one being made, the welcome's, each picker slime, the three floating by a title) is pushed down
by a press and springs back, as the sidebar's slimes do (`slime.css`, "a squish that follows the press and the release";
the guide's pictures are given back only the transition their still rule stopped, in the motion-allowed block, so reduced
motion keeps them still). The welcome's slime, a floating slime and the large one only squish: they take no focus and change no step. Scene
`onboarding-slime-press` (motion on) presses each with the real mouse (`slime-press` in driver.mjs: scale while held, back
after, the press reaches the slime, the step unchanged) and once more with reduced motion, where nothing squishes.

## UI audit regression coverage

R-UI-35: the choice is tiles in a grid of three (rows for the abilities) with each tile's control
inside it and clear of its name; the card keeps its designed size and sits in the middle. The
rendered checks enforce this on `.ob-tile`: one row of at most 64 px (a wrapping status excepted),
the 36 px mark square, the line on one line and the control on the right of the name, centred (the
`.ob-item` hook of audit.mjs matches no element of the guide).
R-UI-37: a headline of at least 22px per screen (`.ob-col > h2`; the welcome's is 60 px; the dialogs of the abilities keep
their own size). The welcome's one action is a small pill under its heading; every later step
has the two round buttons together in the middle, the way back on a quiet grey and the way on in the
solid accent (R-UI-16 lets the way back keep that grey).
`onboarding-tools`, `onboarding-services` and `onboarding-abilities` carry the rendered check of the
same name (`onboarding-welcome` for the welcome): the expected tiles in three columns, the control
inside its tile, whole names, a headline, the floating slimes clear of the title, the pair centred
(the foot one control tall plus its padding, the content ending above it) and no purpose line. Vitest
(`onboarding/mount.test.ts`): the welcome draws its start button and no foot, and every later step a pair of round
buttons, the way back before the way on, each named for assistive tech; the way back goes back one step.

UI hand-off also runs these named scenes at 1920x1080 in both themes, as required by the shared
guardian hand-off gate.

## No conversation setup

Raphael is usable immediately, including fresh installs and cleared conversations. The frontend
does not use profile_ready to hide the ordinary empty thread/composer. There is no naming/personality/
work wizard. The ordinary editable member proposal
is available from Create from description.

```powershell
npm run look -- no-naming onboarding after-onboarding --theme both --width 1120,720,1920x1080
```

The welcome stands in the middle of the card. Manual initial and
second launches reveal/focus the main window; only --autostart stays hidden. Every launch opens
at the designed 1040x760, centred; window-state restores nothing, not even a last maximized
window. Rust policy regressions live in first_run.rs and window_state_tests in lib.rs.
