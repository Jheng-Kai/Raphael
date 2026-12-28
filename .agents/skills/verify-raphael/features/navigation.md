# Navigation: the start, the sidebar's foot and the account menu

## Sub-features

In a private conversation use `/btw` or the side chat shortcut. Select a passage and use Ask in side chat to quote it in the open side chat or a new one. Check the main draft is unchanged. In Details reopen the saved row. Leave an approval waiting and switch conversations. Check the sidebar, the card state in place of the time and the notification that reopens this same panel. Jump to the card with the panel’s own waiting button and check that its answer stays there. Add a file with the side composer’s plus menu, paste and drop, then go back and return. Check each draft and open the sent file. Have it ask the main conversation and open the exchange line on both sides. Ask the side chat from the main conversation and do the same (`exchange-line.ts`, `peer-chat.ts`). Exercise `side-chat.ts` with `app/src/main/pages/agent-written-words.test.ts` (R-SIDE-CHAT-04 and R-SIDE-CHAT-05).

Raphael's Feed, Ideas and Tasks tabs have one Tab stop. Left and Right wrap, Home and End reach either end. Open a group from Tasks or Ideas. Its messages, waiting card and way down work as usual. Returning to Raphael keeps the tab and reading position.
An ordinary menu cycles through names by their first letter. Fields keep typing and the model range keeps its own keys.

While Undo is visible, trigger two different failures. The ten second deadline stays fixed. Each failure then appears alone, with no tooltip or link card. Switch places and return before the deadline. Only the original place shows its notice. A conversation notice follows the right edge of its own composer, 8 px above it, including a side reply (R-TOAST-01).

### Product contract (R-SIDE-01 and R-SIDE-02)

There is no Home page. The app opens on Raphael's conversation, with nobody named and no thread read until the roster
has been read (R-RAPHAEL-UI-05). A conversation, room or settings page
opened before the roster arrives stays open, a message sent meanwhile goes to the conversation the roster opens, and the
navigation history starts at that place. The app has no calendar of its own (R-CAL-01). A daily
report is something the owner asks Raphael for, not a page. The foot of the sidebar is the owner's face and the Connections
pill; dictation sits beside it in the account menu, and the pill has an effect on hover.

- **The start.** The app opens on Raphael's conversation, its button in the sidebar's top row the open place and no slime's row selected
  (R-RAPHAEL-UI-05), at start and on a first run after the guide (`START_PAGE` in `navigation-pages.ts`). The tray's first item,
  "Open Raphael", returns to the conversation page with the conversation that was open. The
  guide itself has its own flow (onboarding.md). There is no house button and no page button in the sidebar: the only places a row stands selected are the
  open conversation's own (away from the conversation page none is).
- **Desktop shortcuts (R-TRAY-01, native).** Check the plain blue slime and its two white eyes in the macOS Dock and menu bar
  and on the Windows taskbar and notification area on light and dark backgrounds. Click the menu bar icon or right-click the
  notification icon. Check the current conversation, search (`chat.searchAll`), new teammate (`members.newMember`), settings
  and quit in order. A running background task adds a stop action above settings. Change the interface language and check the menu again.
  Start a draft and open search or the new teammate form from the tray. Its field has focus. Repeating the action keeps the
  field's contents and the draft. Neither action bypasses the first-run guide. Dictation history and the dictionary stay in Dictation.
  Microphone selection stays in settings.
- **The foot (list).** One row at the bottom of the list: the owner's round face (32px; a real button named by the owner;
  it opens the account menu) and, taking the rest of the row, the `nav.apps` ("Connect apps") pill (36px, fully round, `--rise` with a faint rim, the field's edge in the light, no
  tooltip): its words (medium weight) and the connected apps' marks (up to three) are one group centred in it, the marks right after the
  words, each on a white tile (`.sidebar-app-mark`, 14 x 16px, radius 4px, `--marks-tile`) with the tiles 2px apart at rest, each with its own edge (`--tile-edge`). The update notice stays above
  the row. The words never wrap; the marks that do not fit are dropped, last first (`fitMarks` in `sidebar.ts`, on every resize of the
  pill); only a translation longer than the whole pill is cut, with an ellipsis.
- **The hover.** Under the pointer the marks fan out like a hand of cards, with measured values: the outer ones move 3px away
  from the middle one and turn 8deg outward, the middle one lifts 1.5px, all grow to 1.1, in 180ms ease-out and back in 280ms ease-in-out;
  the fill takes the hover token and the words do not move. Tile `transform` only, finite, none under reduced motion. The values are
  `--marks-spread`, `--marks-lift`, `--marks-scale`, `--marks-turn`, `--marks-time-in`, `--marks-ease-in`, `--marks-time-out` and
  `--marks-ease-out` on `.sidebar-apps`, retuned in one place.
- **The account menu.** If readings arrive with the pointer resting on Usage, its submenu opens after 120 ms. Later readings appear in that open submenu without moving focus away from Manage usage. Scrolling the parent closes the child. Pressing the face opens it above the face, left edges together (beside the whole rail, 8px past its right edge, ending where the face ends): `models.usage` ("Usage"; a chevron and no number: one provider's figure under the bare word would read as everyone's; pointing at it or pressing it opens a submenu at its right
  edge with a block for every provider the owner uses, in a stable order: the subscriptions the reading returns (Claude, Codex, Antigravity, in its order), the ChatGPT sign-in, then OpenRouter. A subscription: its tightest window's name such as the provider and `runs.weekly` ("Codex Weekly") and its `overview.used` ("Used N%"), with no reset time;
  one that reported no percentage says what it reported (`runs.allowanceAllowed` "Available", `runs.allowanceWarning` "Approaching limit", `runs.exhausted` "Allowance exhausted"); a reported window past its reset is `account.reset` ("Reset") with no number; one that cannot be read keeps its block and says `account.unreadable` ("Can't be read"; the ChatGPT sign-in has no usage to read). OpenRouter: the name and `account.thisMonth` with the spend ("OpenRouter This month US$3.21"), and what is left of the key's limit under it. Every provider in use is shown, unless it cannot be.
  Then a hairline and `brains.manageUsage` ("Manage usage"), which opens Settings at its usage section; with no provider known the row has no chevron and opens that section directly), `nav.dictation` ("Dictation", the dictation page), a hairline, `nav.settings` ("Settings"). Enter or Space on the face opens it with the focus on the first row, the arrows move, Esc closes it (the submenu alone
  first) and returns the focus to the face, a press outside closes it, the face again closes it (R-UI-124). It uses the app's menu tokens.
- **The member search.** Late messages leave the chosen member or command focused. The search button, Ctrl+Shift+F and the palette's Search (on the rail, which has no button, Ctrl+Shift+F) open one card in the middle of the dimmed window, across and down at every size (R-MENU-04): 563 px wide (the window's less 24), 643 px tall (the window's less 96), so the words typed never move it, always below the window controls and inside the window. Its rows stand in groups with a quiet name (the members, the messages found, and last the command that makes a new member, while the words match it); a message's row is its own words over who said it and when, and nothing found is one line in the middle of the card. One row is lit and Enter runs it: the first after opening or typing, then the last one the pointer moved onto or the arrows or focus reached, and it stays lit when the pointer leaves. `sidebar-search` (button, typing never moves it), `sidebar-search-rail` (Ctrl+Shift+F on the rail) and `shortcut-search` (the palette) each check it with `search-card-middle`.
- **The rail.** Under 768px, or dragged narrow, the foot is a column: the plus alone (no search on the rail; Ctrl+Shift+F still opens it), the apps icon (Lucide `grid-2x2-plus`, accessible name
  only, no tooltip), then the face (its name in the card the other faces of the rail have, R-SIDE-10). The menu is the same, opening beside the rail and covering none of its buttons.
- **What the numbers are.** `usage.allowances` (`api.usageAllowances()`), `chatgpt.status` and `status.get` (OpenRouter's own reading of the key), each read at each opening of the menu, shown at once from
  the last readings and landing as they arrive (a slow Codex read never holds back the others); a reading that fails changes only its own provider's block. What each reading means is decided once in `usage-blocks.ts`,
  which Settings' usage cards read as well, so the menu and the cards cannot disagree. Another unit owns how the allowances read refreshes.

## How to get to it (user POV)

Open the app: Raphael's conversation. Press the round face at the bottom left (the bottom of the rail): `models.usage`, `nav.dictation`, `nav.settings` (the guided tour presses the dictation row, onboarding.md). The
pill beside it is `nav.apps` ("Connect apps").

## Driving it with look

```powershell
npm run look -- start-conversation start-startup-order foot-rest foot-starter-apps foot-apps-one foot-apps-one-starter foot-apps-two foot-apps-three foot-account-menu foot-usage-submenu foot-usage-two foot-usage-credits foot-usage-default foot-usage-owner foot-usage-none foot-usage-manage foot-account-keys foot-usage-keys foot-account-outside foot-account-dictation foot-account-settings foot-pill-hover foot-pill-reduced foot-pill-narrow daily-footer-away sidebar-air sidebar-air-foot sidebar-rail opener-toggle-settings opener-toggle-account-menu after-onboarding --theme both --width 1120,720,1920x1080
```

The Connections pill always shows three marks beside its words, read by `foot-pill-marks-<ids>` in the order the scene's apps must give: the connected
apps' own first (most recently used first), then the starters that are not connected (Gmail, Notion, Google Calendar) up to three. foot-starter-apps has no app
connected (gmail, notion, googlecalendar), foot-apps-one has Slack (slack, gmail, notion), foot-apps-one-starter has Notion (notion, gmail, googlecalendar: the
starter stands once), foot-apps-two has Slack and GitHub (github, slack, gmail) and foot-apps-three has three apps (linear, github, slack: no starter stays). On the rail
there are no marks.
start-conversation and foot-rest measure the foot at rest in both shapes (the list's one row: face 32px, pill 36px and round on
`--rise`, 8px between, the pill to the foot's right edge, one row of two, words whole; the rail's column with the 36px icon button
and the face) and fail on any Home, house, microphone or page button; foot-account-menu measures the menu (three rows, 用量, 聽寫 and 設定, with distinct Lucide
icons, one hairline between 聽寫 and 設定, placement above the face or right of it on the rail, inside the window, the chevron at the
right and no number, menu tokens); foot-usage-submenu and foot-usage-two the submenu (its place at the menu's edge and level with its row, one block per
provider of the mock (the subscriptions in its order, the ChatGPT sign-in when signed in, OpenRouter with a key), in a stable order, each with name and its words (a number with no reset line, `account.reset`, `account.unreadable` or OpenRouter's spend), then a hairline and `brains.manageUsage`; the first with Claude, Codex and Antigravity (the fixture's Gemini CLI) and OpenRouter, the second with the two the owner has connected and OpenRouter;
foot-usage-owner the owner's own mix (Codex live at 65% used, Claude whose reported window has reset, the ChatGPT sign-in, OpenRouter with its own spend: exactly those four blocks, in that order, Claude with no number);
foot-usage-default the same with the fixture's own windows; foot-usage-none the row with nothing connected (no key either: no number, no chevron, no submenu); foot-account-keys and foot-usage-keys the keyboard
(focus on each row, ArrowRight, Escape closing the submenu alone and then the menu, the focus back on the face); foot-account-outside a
press inside the conversation closing the menu and its submenu; foot-pill-hover the marks' translate, turn and scale against the named values after the
motion settles (nothing to move on the rail) and foot-pill-narrow the narrowest list with the pill's words whole and the marks dropped.
sidebar-air checks the foot with the list's other geometry. Inspect every sheet and the full-size images in both themes.

Native readable-layout inspects the start at 720, 1920x1080 and 1280x800 and opens the dictation page from the account menu after a
group chat; the sidebar-foot journey measures the foot and the menu in the real WebView. The native
journeys have not been run.

## Gotchas

### Data and refresh boundaries

There is no `home.overview` and no calendar of the app's own (R-CAL-01). The daily line Raphael's own model wrote for Home
(`today_plan`, `DailyNarratives`, `home.changed`), the health check, the charts, the spend, allowance and dictation figures and the
status report are not built or sent: the model is not asked once a day for nothing. The owner's time zone comes with
`members.viewing` (the open conversation) and reaches the computers' clock through `members.timezone_seen` (`DesktopZone.note`).

Google Calendar is a connected app like any other: a member reads and adds events through the direct Google sign-in's
calendar tools or the `composio:googlecalendar` toolkit, and nothing in the window draws them.

## First start-up

The first start of the app must not be slow. The first view (the roster, the rooms, the open conversation) is asked for first;
the model, app and Settings read-ahead (`models.catalog`, `brains.cli`, Connect apps, Settings) wait until the first view is answered and
then run one at a time (`app/src/main/startup-reads.ts`, R-START-02). Scene: `start-startup-order` gives the mock core a 60 ms answer time
and fails if `models.catalog` or `brains.cli` began while `members.list` or `rooms.list` was still waiting for its answer, if those two
overlapped, or if a first-view read was never asked for. The roster carries no pictures (`members.picture`, R-START-06): the look mock
inlines `avatar_url`, so the picture path is covered by vitest, not by look.

## Back and Forward

Mouse Back (XButton1), Mouse Forward (XButton2), left Alt+Left/Right and Command+[ / Command+] in the main window use R-NAV-03 and R-NAV-04. Place history retains fifty visits and skips deleted destinations. Each Back press closes the current menu, goes up one level, closes an opened layer at its root, or retraces a place. Forward reverses the Back steps of a layer from the place where it was left, until a new choice. Tabs and sections are not steps. Each place visit remembers how many layers had been bound when it was reached (`layerMark`), so a panel that stayed open across a change of place is older than that change: Back retraces the change first and closes the panel only at the place where it was opened, and Forward redoes the change.

| Surface | Back | Forward |
| --- | --- | --- |
| Member conversation, older conversation, group room | Previous retained conversation or room. An unanswered card or unsent composer draft keeps the current place. | Next retained place. The same guard applies. |
| Dictation | Previous place. Overview, History and Dictionary are sibling tabs. A date filter, search or pagination does not add a stop. | Next place, with the current Dictation tab. |
| Settings | Close Settings over the current place from General, Models, Usage, Tools, Team skills, Dictation, Safety or About. | Reopen the selected Settings section. |
| Settings ? Usage / Overview / Analysis, period and chart controls | Close Settings. The usage tabs and filters stay within the section. | Reopen Settings on the selected Usage tab. |
| Connect apps / Connectors / categories, search, recommendations | Close Connectors over the same place. | Reopen its list and selected category. |
| Connectors ? Connected apps ? app or server, including Slack; tools and audit disclosures | Return to the list that opened the app or server. From Connected apps return to Connectors. Disclosures stay within the app page. | Open the list or app or server that Back left. |
| Connectors ? Add or edit server; Composio key | A clean editor returns to its source page or list. An unsaved or busy editor keeps its input. | Reopen the editor after a clean exit. |
| Connection setup / device sign-in / CLI welcome | Keep the setup or sign-in and its own actions. | Keep the setup or sign-in and its own actions. |
| Models ? provider directory ? provider setup; configured provider | A clean new provider goes to the directory. From the directory or a configured provider go to Models. Busy, dirty and confirmation states stay open. | Reopen the directory or provider setup that was left. |
| Tools ? search, read, image, PDF or speech provider list ? provider setup | A clean setup goes to the service list. From the list go to Tools. A dirty or busy setup stays open. | Reopen the service list or selected setup. |
| Team skills ? plugin ? skill details; standalone skill details | Close skill details to the plugin or list, then leave the plugin for Team skills, then close Settings. Import fields with unsaved text stay put. | Reopen Team skills, then plugin, then skill details in that order when each was closed. |
| Member settings / Computer, Tools, Skills and Commands, Persona and Instructions, Notifications | Close member settings to the same conversation. Profile fields which save on blur use that save path. | Reopen member settings on the selected section. |
| Member settings ? skill, command, cover repositioning or inline import | Return from a clean skill or command to its section. Exit an unchanged cover adjustment. Keep edits, a changed cover and a nonempty import field. | Reopen a skill or command that Back left. |
| Member side panel / Details, Library, Computer; Library filters | Close an owner-opened panel to the same conversation. A column shown by default leaves Back to the place or a more specific layer. Tab and filter changes stay in the panel. | Reopen the panel on the same tab. |
| Computer location / local or SSH host | Close the clean picker. Keep a changed SSH alias and let its normal save finish. | Reopen the location picker. |
| Computer watch and teaching review | Return from a clean review or fold the enlarged watch view. Owner control and in-progress or dirty review keep their own actions. | Restore the review or enlarged watch view that was left. |
| Group side thread | Close the clean thread to the room. Keep unsent content and pending questions. | Reopen the same side thread. |
| Peer conversation, opened HTML/plugin page, report or readable stored file | Return to the surrounding conversation or room. | Reopen the same peer conversation, page, report or stored file if it is still available. |
| Conversation Find | Close Find. | Reopen Find. The waiting count jumps directly without adding a navigation layer. |
| Conversation picture, picture draft and fullscreen video | Close the viewer. The place, draft chips and video playback position stay with their source. | Reopen the same viewer. |
| Routine view, routine template review | Close the read-only view over its source. A preview of a routine or template field returns to the review. The top-level review closes over its place. | Reopen the view or review level. |
| Member maker and avatar picker / slime tabs | Close the clean maker or the avatar picker. The maker keeps unsaved name and avatar changes. Tab choices stay within the picker. Photo crop keeps its edit controls. | Reopen on the selected tab. |
| Model chooser / source tabs, filter, effort; composer model card ? models ? sources | Close the chooser from any source. From a composer model card inner page go to its parent, and from its root close it. | Reopen the chooser on its selected source or replay the composer model card levels. |
| Primary contact or replacement, emoji, working folder and action mode pickers | Close the picker over its opener. | Reopen with its current selection or emoji search. |
| Member store, template gallery and review / summary, profile, skills, routines, connections | Close a clean top-level dialog over its opener. A skill returns to Content and a routine to Routines. Each section returns to the summary. Focus returns to the opening row. | Reopen the preserved dialog or review detail with its controls. |
| Member/group forms, shortcut editor, MCP import and Settings/vault/safety inline forms | Close a clean dismissible dialog. Keep edited fields or follow the existing cancellation and recording policy. | Reopen a clean reversible dialog. Recovery and recording controls keep their own actions. |
| Confirmation dialogs, menu confirmations, dictionary import review and inline permission / yes-no cards | Keep the question open for its answer controls. | Keep the question open. |
| Dictionary add word | Close the empty add form. Keep entered words in the form. | Reopen the empty add form. |
| First-run and replayed setup guide / welcome, tools, services, abilities | Return to the previous step within the guide. At the first step stay there. | Advance only to a guide step just left. |
| Transient menus and popovers | Dismiss the top menu or popover only, as Escape does. Includes account and usage submenu, member/group/sidebar context, composer + and its submenus, slash/mention, reaction bar, link preview, message selection bar, dropdowns, actions, language/time zone. | While open, consume Forward. Dismissed transient menus are not destinations. |
| Other sibling controls / library filters, categories, usage periods, emoji categories, room meeting views | Use the containing surface's action. Changing the sibling adds no step. | Restore the containing surface where supported. |
| Native file and OS dialogs, external browser, separate dictation / quick overlay windows | They own their own input. The main-window place history is not used. | They own their own input. |

## Verification

```powershell
npm run look -- nav-steps-member-settings nav-side-member-settings nav-steps-skill-arrow nav-steps-settings nav-steps-conversations nav-side-members nav-side-panel nav-layer-settings nav-side-settings nav-layer-plus nav-layer-picture nav-layer-maker nav-side-slack nav-side-plugin --theme both --width 1120,720,1920x1080
```

The scenes use the real main-window entry. Conversation checks keep the selected member and header in agreement. The member settings, side panel, maker, Settings and Usage scenes assert the selected sibling after Forward. The Slack and plugin scenes assert each nested level and the unchanged conversation beneath it. The composer menu checks one dismissal per Back; the picture journey keeps both group attachments. Native side buttons and macOS navigation chords remain separate acceptance.
