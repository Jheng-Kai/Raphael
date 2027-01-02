# Connections and MCP

R-SKILL-17. Follow a link to a packaged skill. Check the package page, the focused skill button and Enter to open its document.

R-SKILL-42. Update a standalone skill on its page. Check the changed text, then reopen it with a failed read and check that only the failure appears.

R-CONNECT-21. Reopen the key dialog during a save. Type a second key and check its value and Save after the first write completes.

R-APPS-02. In an account page start a sign-in and check Add another account while waiting and after cancellation.

R-APPS-01. Remove the last app from `connect-apps-connected`, page through search results, then open an app and return in one step.

R-APPS-01. In `connect-apps` hover a clipped description while a notice, menu or other tip is visible. Only a fresh hover after it clears may show the description.

R-CONNECT-19. In the server import dialog edit during preview and try another preview immediately. Fail a long import and check that the error is visible, the choices remain and a change clears the error.

R-APPS-02. On `connect-app-connected` fail an account refresh. The page notice with Retry replaces every account status, including a prior failure.

R-APPS-01. In `connect-apps` scroll before the first visit to an app, then return and try a second app. Repeat from `connect-apps-connected`. Each new page starts at the top and each Back restores its list.

## Approval for a new or changed MCP tool

R-CONNECT-08. The model reads only descriptor text that was approved or that the app ships; a call never runs on a changed
descriptor without a yes, except the one call of a draft the owner sends and a call under Allow All; nothing pins a
descriptor the owner has not seen. The initial list and the saved list on upgrade establish the accepted fingerprints. A
refresh, a new sign-in or an edit that keeps a server's address keeps a changed tool's approved text and inputs and stores an
added tool with its new text, held and never offered with it; the model reads only a tool that matches what was approved, and a
held tool is a stub in the app's own words under a neutral name (the server's name and a number), so no word of it, its name
included, reaches a model, the harness's tool list or the words of a refused call. The app's page in Connect apps lists a held
tool apart from the switches with the whole card (never cut) and one Allow button that approves exactly the version the card showed (the
button sends the card's fingerprint; a version that changed since is refused), with no conversation turn. A call to a stub
asks on the same card; after a yes it is offered with its approved text. A file saved by a release keeps every tool and asks
nothing.
Dispatch checks the live descriptor on the connection that sends the call, including on a warm session and on the one a
background task keeps. The shared permission card names the app and tool, shows the new description and every word a model reads of its inputs
(each input's name, description, values and default; nothing else of the inputs is offered) and says what changed: its
description, its inputs, or what the tool says about itself. A yes pins the descriptor the card showed; a wording-only
drift after the yes still runs once and pins nothing. A call under Allow All, and the owner's own Send of a mail or Slack
draft, runs the live tool once, pins nothing and is audited as a plain call, never as an accepted change, and the error it tells
lists no input of the live tool; a Never still refuses the send. A call with nobody to ask (a routine's trigger or precheck, a plain read) is held with a
reason the owner sees: the routine's error keeps the detail, the thread names the app and invites a reply to try again, a later change is told again, and the next run passes once the change is reviewed or
undone. A call refused for another reason (a tool turned off, a read of Raphael's database without consent) is told as that
reason. The bundled Google tools that the app ships are pinned again from what the app ships when they sync and when Connect
apps is opened. Composio's three router tools are offered with the descriptions and inputs the app ships, whatever a listing or a saved
file holds, and a listing is accepted without asking when its inputs are the shape Composio serves today or a part of it (the
words are the app's own either way); any other change, or a router tool of an unknown shape, keeps the approved tool and asks. Editing a custom server to another place drops its old pins. The recent
actions list an accepted change in its own words, never as a failure. Allow All still respects an explicit Ask First rule.
Check the foreground and background permission journeys and the fifteen card locales.

## Closing cards by choice or by sending a message

R-CARD-CLOSE-01, R-CARD-CLOSE-02 and R-CARD-SKIP-01. The owner's close RPC dismisses a waiting connect, credential or computer
handback card and settles a linked background question with a null answer. A new message leaves those cards waiting, and the
member reads in its context that they still wait. The core checks use the production RPC
and capture the actual next-turn prompt with a fake model. In the window a card that asks a yes or no (a permission,
a background question, a mail hand-over, a pairing) shows both as buttons and no ×; every other waiting card's way out is the × at
its top right (card.ts `waitingCloseHTML`, `cardCloseHTML`), with no decline button in its footer. Scenes: `local-permission-card`,
`card-permission-waiting`, `card-permission-deny`, `connector-authorizing`, `connector-server`, `chat-connect-gmail`,
`connector-google-authorizing`, `chat-handback`, `member-draft`, `email-draft-handed-off`, `chat-setup-cards`,
`chat-pairing-allowed`, `computer-key-card-work`, `room-question-card` and `card-message-deny`.

## A card's sign-in starts like Connect apps, and says when its page cannot open

R-CONNECT-07. A connection card's `card.connect` ("Connect") calls the same `connectors.connect` Connect apps does and shows `card.authorizing` ("Waiting for you to sign in in the browser") only while the core is setting the page up or waiting in the browser; a page not opened within `START_S` ends the card as `no_answer` (retry), a browser that cannot be opened as `browser`. Core checks only (fake Composio, fake browser), no scene draws a stalled start: the card's words for both causes are those of `connector-card.ts`, drawn by the scenes above.

## A connector's argument shape, and a failure repeated

Core behaviour only (R-TOOL-01, R-TOOL-02; `tests/background/test_argument_shape.py`). A call of a
connected app's tool with a required top-level argument missing is not sent: the model is told the shape that fits (kind
`bad_arguments`), as is a server's own refusal of arguments. A connected app's call that has failed twice with the same error is not made a third time: the model is told what it said, the shape and to try another way, and the run goes on (only its step budget ends it). No scene draws either; the refusal is a tool result inside the run.

R-TOOL-11 checks the rest of the declared shape before the server is reached (`worker/argument_shapes.py::shape_problem`, the schema's own validator on what would be sent): a value of the wrong type, one outside the listed choices and a required name missing inside an object, at any depth. `tests/integrations/test_service.py::test_malformed_mock_tool_arguments_are_refused_before_executor` connects an in-memory server whose tool takes an integer and a choice: `"3"` for the integer, and a wrong choice, open no connection and run nothing, each comes back as one `bad_arguments` result naming the argument and what it must be (never the value), and the right call then runs. Unions and bounds stay the server's to refuse.

R-KEY-06: what a connected app's tool returns passes the computer hub (`computer/vm_tools.py::VmTools.call`, the hub every gate call goes through, which holds the login vault) and has every credential value of every member (a secret key's value, a login's password, a card's number or security code) replaced by 「[private]」 by the rule of command output, one of four or five characters only where it stands alone; user names and other saved details pass through. `tests/computer/test_computer_keys.py::test_short_secret_absent_from_mock_tool_result` saves a five-character synthetic key and a login and has an in-memory server's tool echo them: the key and the password become `[private]`, while a longer word that only contains the key and the login's user name stay.

R-TOOL-08 sends a stable `raphael/idempotencyKey` in MCP request metadata for
side-effecting calls. The key uses the turn or task, the tool, the argument digest,
and the occurrence number for those arguments. A consecutive retry with
the same arguments after a definite failure keeps the key. Changed arguments
or a new call after a success get a new key. A resumed foreground turn returns
the saved result of the same occurrence of a completed tool call with those
arguments, even if the provider reorders calls or issues a new call ID. The
resumed turn retains the receipt for its next resume. Google Calendar derives
its event ID from the key.
Raphael accepts committed or not-applied effect metadata from its local Google
adapter. External MCP response metadata remains tool data. Dispatch is tracked
at the tool request's transport. Connecting, refreshing a token and listing tools
precede dispatch. HTTP tracing leaves streaming request bodies for the transport
to read and logs tracing failures at debug level. When a write is sent and its reply is lost or unreadable, the
model must check the destination before repeating it. For an email or Slack draft
send, the card withholds the retry action for that saved revision.

A tool whose schema is longer than the kept 16000 characters keeps its shape and loses only the words that explain it
(R-TOOL-04; `tests/integrations/test_config.py`), so a model is never shown such a tool as "an object" while its shape could
fit. A tool that itself takes `data`, `input` or `params` is never advised to send its arguments outside it, and a refusal
naming an argument that holds an object or one of several shapes is told those shapes. To check on a live install, read a
`find_tools` result in `turn_tool_events`: a connected tool's `parameters` should list its arguments, not
`{"type": "object", "additionalProperties": true}` (the tool list is read again on the next call or refresh).

A connected tool whose service answered that the account's plan does not include it (kind `plan_excluded`) is not sent
again for a day, or until the owner refreshes or signs in to that app again; one whose allowance is used up
(`allowance_spent`) is held only until the time the service named, and not at all when it named none (R-TOOL-05;
`tests/integrations/test_held_tools.py`). The member is told, whole, what the service said, until when, and the app's other
tools not refused so; the step reads `agent.reason.plan_excluded` ("Not included in your plan with this service…") or `agent.reason.allowance_spent` ("This service's allowance for this tool is used up for now…"). A router
that reaches many apps (`managed_by`) is never held. To check on a live install: after such a refusal the next call of the
same tool has no `HTTP Request` line of its service in the log and a step with that reason.

A plain-text answer cut to its limit keeps its head and tail, and the mark between them gives the exact count of characters
left out and how to read them again (R-TOOL-06; `tests/worker/test_guards.py::test_a_cut_result_says_how_much_was_left_out_and_how_to_ask_for_the_rest`).
That cut applies only to a call with no conversation. In a member's turn, a room thread, a task or the computer loop, a
successful answer over its limit is saved whole as a text file of the conversation after the same redaction
(`worker/loop.py` `preserve_result` decides; the core hands it `services/attachment_store.py` `keep_tool_result` through
`keep_results_with`, so the isolated worker process never imports the store or the database;
`AttachmentStore.save_tool_result`, `attachment_owners.result_call`, migration 117), and the model is given its head and one line naming the file's ID: `read_attachment {id, offset, limit}` reads 4,000 characters at a time
(`agent/tools.py` `read_result_attachment`), or `attachment_to_computer` copies it. A connected tool's answer is then read
whole instead of cut to its server's size, with the server's own secrets taken out first (`integrations/client.py`). The
same call shown again reuses its file. Offline evidence: `tests/worker/test_loop.py`,
`tests/agent/test_connection_management.py`, `tests/agent/test_cli_mcp.py`, `tests/background/test_run.py`,
`tests/integrations/test_client.py`. Not covered: a real connected service's large answer
read back by a live model.
`connections_list` gives one compact row per connection: ID, name, kind, enabled, status (and its error), each account's
public id, status, label, alias and display name, and `enabled_tools` / `disabled_tools` name lists that `manage_connection`
takes as they are (R-COLLEAGUE-04).

Every tool definition offered to a model, in eight real snapshots (Raphael, a member, a routine with management, a child,
each with the member computer and the Chrome catalog), is one root object schema with no root anyOf, oneOf or allOf
(Anthropic refuses those with a 400), valid Draft 2020-12, and each of the six adapters sends it unchanged. room_meeting's
choice of room_id or member_ids is checked by `rooms.meeting`, not by its schema (R-TOOL-10;
`tests/brain/test_tool_schemas.py::test_all_offered_schemas_validate_across_adapters`).

## Connect apps, one view: read this first

This section supersedes every later paragraph that speaks of the `conn.tab.installed` ("Connected") and Store tabs, the tab counts, the pager of 18-card pages,
the chip row that scrolls sideways (`plugins-store-wheel`), the store that lists only the apps not added yet, the need words on a
row, the recommendations section under a list of the connected, and the dialog of a connected service (`.cs-dialog` over the list). The connected and the
recommended apps are in one place, not split into `conn.tab.installed` and a store: the connected ones on top, recommendations under them, then the
categories (`conn.all` "All", `store.group.communication` "Communication", `store.group.productivity` "Productivity", `store.group.development` "Development" and so on), with no count of what the catalogue holds (R-APPS-01, R-APPS-02, R-FLOAT-01).

- The dialog is one view: the title at the left and, before the round close, a quiet chip with the marks of up to four connected apps and
  `conn.have` ("N connected", N is the core's count. Saved apps with zero or unknown count have a neutral `conn.apps` button. With no saved apps there is no button);
  a search `conn.searchApps` ("Search apps") over the whole catalog with `conn.addMenu` ("Add") beside it; one row of chips (`conn.all`, the first five categories, `conn.moreCategories` ("More") with the
  rest; a chip that does not fit moves into `conn.moreCategories`, the row never wraps or scrolls); then, under `conn.all`, `conn.recommendedFor` ("Recommended for you") and a section of six apps for each
  category, each with `common.showAll` ("See all") (which chooses that chip). A chosen chip lists all its apps, drawn 24 at a time as the list scrolls; a
  search replaces the sections and ignores the chip; no count of the catalogue is anywhere.
- A row is the app's mark on a white 40 px tile, its name with one line under it saying what the app does (a tooltip only while the line is cut), and `conn.connect` ("Connect") (a round button filled `--float-ctl`) or `conn.tab.installed` in quiet words. The row opens
  the app's page; `conn.connect` runs the existing flow (sign-in, key form, the conversation for n8n, own Google and developer apps).
- The chip opens the management list in the same dialog. Each row has a tile, name, line and switch under the headings from the first reading.
  A positive count on the chip gives the list the title `conn.tab.installed` ("Connected"). Otherwise the chip and list both say `conn.apps` ("Apps").
  Check the 17 px title over the rows and the same name in the middle of the bar after scrolling. In `connected-apps-unreadable`, both titles stay neutral and the list offers Retry.
  Mouse Back and Esc step back from an app's page, then from that list, then close the dialog at its root.
- A connected row is pressable: the mark, the name, the line and the gap open the app's page (the page the main view's row opens),
  the switch only turns the app on or off; a row under the pointer has the pointer and a 5 percent fill 12 px clear of its words, in the main view's rows too (scene `connect-apps-row-hover`). The back chevron (the
  list's title row and every app's page) uses the shared back button, a 20 px chevron in a 36 px place, at the left of the page's bar (R-UI-182), on the ✕'s line. Scenes
  `connect-apps-connected-rows` (a real press on each part of a row, the keyboard, the switch, the hover) and `connect-app-from-row`; the check
  `connect-back` is on every scene that shows the chevron.
- The owner's own list (Gmail, Google Calendar and Google Drive from Composio, an MCP server of their own, Notion, Hugging Face and GitHub built in,
  all on, no heading) is the fixture `OWNER_LIST` in `scenes/connect-apps.mjs`: `connected-owner-rows` presses the line, the name, the mark, the empty end and the top edge
  of all seven (real `page.mouse` presses, each must open that app's own page), `-loaded` after every app's tools were read and after a `ConnectionsChanged`, `-late` and
  `-failed` with the tools slow or failing (`toolsLate`, `toolsFail`), `-straddled` with the core's event arriving between the button going down and coming up
  (`pressThrough`). A page that draws itself again from under a press loses it, so `load()` draws only when the reading changes what the dialog drew (`drawn`). Repeat after searching, choosing a category and scrolling
  beyond the first 24 rows. An unchanged reading leaves the pressed row and focus in place. Scrolling through
  cached results never repeats matching or ranking, and reaching the end stops even the scroll measurements.
- The words `conn.tab.installed` of a main-view row is pressable (the row opens the app's page from anywhere but `conn.connect`): `connected-owner-state-press`, check `app-state-press`.
  On an app's own page it stays words: its destination would be the page itself.
- An app's page replaces the view. The way back stands alone in the page's bar, on the line of the dialog's close; the bar takes the mark, the name and `conn.connect` once the page's own have scrolled away (`data-late-title`). On the row under it are the mark on a 56 px white tile, the name and,
  ending the row on the same centre line, `conn.connect` (white, round) or, when connected, `conn.tab.installed` in quiet words and its ⋯ before its rightmost switch; a paragraph; the accounts card with a badge for each status; for a connected app
  a `conn.toolsHeading` ("Tools") card (kind switches, the folded tool list); a `conn.info` ("Information") card (`conn.info.provider`, `conn.info.category`, `conn.info.signIn`, `conn.server`, `conn.toolsHeading`, and for a server of the owner's own `conn.form.command` and `conn.form.env`) of 38 px rows, each card a hairline with no fill under a small label; the latest actions and
  the `conn.tryIt` ("Try it"), sign-in and refresh buttons. A sign-in keeps its page. Its state, the row and the marks follow the current inventory.
  Turn off a working app, then return to the catalog. Its mark and Connected badge must be gone. A duplicate or an
  app without tools has neither. If details or inventory fail, open the app. Check the error and Retry with no Connect
  action in the page or bar. Retry restores the current state in place. `conn.tryIt` opens the conversation with its
  example after whatever waits in the composer (R-WORDS-01).
- Open the menu on a built-in app and on a managed app. Both have Disconnect with a matching confirmation.
  A custom server has Test, Edit and Delete. During a slow refresh, keep the list expanded. The previous tools
  stay visible with both kind and individual switches disabled. Refresh reads `conn.refreshing` until the read ends.
- The colour rule for everything that floats (R-FLOAT-01, with the dialog layer `--dialog` of R-FLOAT-03): `--float`, `--float-edge`, `--float-ctl`, `--float-hover`, `--float-sel`,
  `--float-on-sel` in styles.css, one scope (`:where(.menu, .modal, .mb-dialog, ...)`) that points the ordinary tokens at them, and the
  `float-surface` check appended to the scenes of its consumers: delete question (`member-delete-ask`), a context menu
  (`context-menu-member`), the composer's model menu (`composer-model-small`, `composer-model-sources`), the member maker (`member-maker`), the
  model chooser (`model-choices-answer`), the theme menu
  (`appearance-menu`), the settings dialog (`profile`), and the menus of this dialog (`connections-add-menu`, `server-menu`,
  `connections-delete`, `connect-apps-more`).

```powershell
npm run look -- connect-apps connect-apps-scrolled connect-apps-category connect-apps-more connect-apps-search connect-apps-connected connect-app-oauth connect-app-key connect-app-connected connectors-slack-detail connect-apps-connected-rows connect-app-from-row connect-apps-row-hover connected-owner-rows connected-owner-rows-loaded connected-owner-rows-late connected-owner-rows-failed connected-owner-rows-straddled connected-owner-state-press --theme both --width 1120,720,1920x1080
npm run look -- member-delete-ask context-menu-member composer-model-small composer-model-sources member-maker appearance-menu profile connections-add-menu server-menu connections-delete --theme both --width 1120,720,1920x1080
```

Marks and inner cards:

- Marks keep their owners' colours on the tile and in the chip (R-ICON-01): `connect-icons` shows a row for every mark of `SERVICE_ICONS` (fixture
  variant `iconMarks`) and `icon-colours` compares the computed colour of each with its brand hex (Simple Icons) in the real browser;
  `service-icons.test.ts` pins the table and the rule that wins on the tile.
- Every app, tool server and service wears a mark of its own at one size wherever it is listed (R-UI-164): the Tools tab of a member's
  settings, the @ menu, `nav.apps` ("Connect apps")'s list, connected list and app pages, the Connections pill and the cards all draw from
  `service-mark.ts`. The owner's Google account wears Google's G; an app with no mark of ours wears the catalogue's picture; a server
  nobody drew wears the one generic app mark (`genericMark`), never the plug. A mark is a square as tall as its `.mono` box, so the
  catalogue's 128 px picture (Outlook's) is no larger than the marks beside it. The fixture variant `appMarks` adds Outlook with that
  picture (`assets/catalog-square.svg`, synthetic) and lists the managed connections in the tools tab; the look checks
  `app-marks-tools` (`member-settings-tools`), `app-marks-mentions` (`mention-menu-open`), `app-marks-apps` (`connect-icons`) and
  `app-marks-connected` (`connect-apps-connected-marks`, its own scene) measure every row's mark (visible, one, square,
  inside its box, one size for the list) and require Google's four colours and Outlook's picture. `app-marks.test.ts` fails when an
  app the app knows has no mark, when the plug stands for one, or when a stylesheet draws a mark wider than it is tall.
- Inside a floating surface a card is the surface with a hairline and a control the control fill (R-FLOAT-02): the check `float-cards` is
  appended to every tab of Settings and to the dialogs, menus and popovers that hold cards, fields or rows (`FLOAT_CARD_SCENES` in
  `scenes/index.mjs`); it fails on a near-identical grey without an edge or a darker hole. The model chooser is one tone with a hairline
  between its columns and no light edge on the chosen row (`model-choices-cleanup`, `model-choices-stt`).

Three layers in every dialog (R-FLOAT-03): the outermost, outside the dialog, is the deepest colour, then the inner layer, then the content:

- The window under the scrim is the darkest, the dialog and its nav (`--dialog`: dark #121212, light #f8f8f8) the middle, and the cards
  and groups on it (`--panel`, with a `--chip-edge` hairline: dark #393939, light #d6d6d6, and 16 px corners) the lightest, in the same order of lightness in both themes.
  Menus, popovers and the small dialogs (`.mb-dialog`, `.cs-dialog`, 442 px wide) stand on `--float` (dark #1f1f1f, light white). Settings' groups (`.slist`) and an app's `conn.info` and `conn.toolsHeading` boxes (`.cs-box`) are the cards; the `conn.connect` buttons and
  chips of the list are `--float-ctl` on the dialog itself.
- The `dialog-layers` check (`DIALOG_LAYER_SCENES` in `scenes/index.mjs`: `profile`, `appearance`, `models`, `usage`, `safety`, `connect-apps`,
  `connect-apps-connected`, `connect-app-oauth`, `connect-app-connected`) reads the computed colours of the scrim over the page, the dialog, its nav and a
  card (or, on the list that has none, a control) and requires outside < dialog < lightest in lightness in both themes. `float-surface` says which layer a
  dialog, a menu and a popover stands on, and `float-cards` fails on a card that is not the card fill with a hairline on a dialog, and on the dialog's own
  colour dug into a card. Palette contrast on `--dialog` is in `check-palette.mjs`.

```powershell
npm run look -- connect-icons --theme both --width 1120,720,1920x1080
npm run look -- member-settings-tools mention-menu-open connect-icons connect-apps-connected-marks connect-apps connect-app-oauth connector-slack connector-key connector-google-steps foot-apps-three foot-starter-apps --theme both --width 1120,720,1920x1080
npm run look -- profile appearance models dictation tools safety about usage model-choices-local cli-account-disconnect-ask member-maker template-preview template-review-pages connections-command --theme both --width 1120,720,1920x1080
```

Scene changes of the same round: the scenes of the connected list start with `[data-conn="connected"]` (`plugins-installed`,
`plugins-detail`, `connections-hover`, `connected-apps-only`, `connections-app-switch`, `connector-*`); the scenes of the apps start
on the view (`plugins-store*`, `store-n8n`, `plugins-setup-*`); there are no `plugins-store-wheel` or `missing-store-repair` scenes (nothing scrolls
sideways, and no notice sends the owner to a store tab). `plugins-store-needs` proves a row says
nothing of what an app asks for; `plugins-store-needs-page` proves its page asks nothing either, its info row saying how it signs in, and `plugins-setup-key` that `conn.connect` hands it to Raphael.

Settings > Connections is the only connected-app entry.
The sidebar has no app entry or badge. The installed tab retains the shared inventory
count and its unknown/loading state; connection and permission behavior is unchanged.

## Accounts of an app, and a sign-in that waits: R-ACCT-01, R-ACCT-02, R-ACCT-03

A sign-in cancelled half way can be removed, so no useless accounts pile up, and most people can connect.

- An app's accounts card (a Composio app): each row is a person, a name, a status and a quiet ⋯ (no `account.label` ("Account label") button). The ⋯ opens `members.rename` ("Rename")
  and then `account.remove` ("Remove"). A row that is not connected (`conn.acct.waiting`, `conn.acct.expired`, `conn.acct.revoked`, `conn.acct.failed`, or not enabled) is removed at once; a connected one asks the app's
  delete question first (`account.removeConfirm`, "Remove <name>?", one sentence, `conn.cancel` and a red primary `account.remove`); the last connected account is the app, so its `account.remove` is the app's own
  disconnect (the red dialog asks `confirm.disconnectTitle` ("Disconnect Gmail?") with `conn.cancel` and a red primary `conn.disconnect` ("Disconnect"); no menu changes its words). `account.add` ("Add another account") stays as it is.
- Check Save in the Composio key and account name dialogs (R-CONNECT-21) with an empty field, spaces alone,
  a restored or existing value and a failed save. Only a nonblank value enables Save, and it stays disabled during a write.
  A stored key closes the dialog at once; its field is never empty while the dialog still stands.
- For R-ACCT-05, sign in to two Gmail accounts, open the Gmail page from Connect apps and check that each account row
  shows Gmail and its provider address. Use the first row's menu to remove it and check that the second remains connected.
  In a member turn, `connections_list` and the Composio execution tool identify both active accounts by their IDs and
  display names or aliases. A request for both mailboxes uses two execution items with distinct `account` values and
  `user_id: "me"` in each. Report any failed item with its account name. Offline coverage is in
  `core/tests/test_connectors.py` and `app/src/main/connections.test.ts`. The existing `accounts-card` and
  `accounts-remove-yes` scenes cover the account row and removal controls with fixture responses.

- Accounts with no address and no name (an app added with a key) say when each was made, and with several the newest says so: `conn.accountN` ("Account N") followed by ` · month/day hour:minute`
  and ` · ` plus `picker.sortNewest` ("Newest") on the newest (`accounts-dated`; the core marks it, `core/tests/test_connector_accounts.py` proves the marking and the reads). The page also
  reads Composio's accounts once after it draws (`connectors.status` with `accounts`, at most twice a minute) and draws again only if one changed, so an
  account removed elsewhere is gone from the list; the mock core of `look` has nothing to read, so only the row words are checked there.
- A sign-in that was given up leaves no account: the core gives back (Composio and the list) the account of a flow that was cancelled, closed,
  failed or ran out, and any waiting one older than ten minutes when the list is read. `look` cannot prove that (the core is a mock there):
  `core/tests/test_connector_accounts.py` does, and the scene `accounts-card` shows the list after the core gave the old one back.
- Let a sign-in time out from the catalog, then from the page. In the catalog the app's own second line says
  `conn.loginAgain` in red and the rows around it do not move (R-FAIL-PLACE-01); the page says
  `conn.loginFail.timeout`. Neither shows a toast, and a new sign-in clears it immediately.
- A waiting sign-in holds nothing back: the waiting row says `conn.loggingIn` ("Sign in in your browser…") with an enabled `conn.cancel` (a Composio one too), every other `conn.connect`
  stays pressable, and pressing another one ends the waiting one at the core first (`integrations.connect_cancel`).
- `account.remove` of a waiting row works while its sign-in waits (R-ACCT-03): the core ends that sign-in and removes the row at once, and another account's `account.remove` does not queue behind a waiting sign-in. The mock core of `look` cannot prove it (it holds no connector lock); `core/tests/test_connector_accounts.py::test_removing_the_account_whose_sign_in_is_waiting_ends_that_sign_in_and_removes_it_at_once` does. The window's `account.remove` on a not-connected row is a plain call that waits for the core's answer. Nothing else the window sends queues behind a waiting sign-in either (disconnecting another app, `members.rename`, a switch, reading tools): the sign-in holds the connector lock only to set up and to finish, and disconnecting the app it waits for ends it (`test_nothing_else_of_the_connections_waits_behind_a_sign_in_that_waits`). The built-in Google sign-in takes the lock the same way (to set up and to finish, never for its two minutes in the browser): a second one asked for meanwhile is told it is busy, and a cancel, a timeout, the core closing, changing the Google settings and disconnecting Google each end it with nothing half written (`test_cancelling_a_google_sign_in_ends_it_and_leaves_nothing_half_written`, `test_closing_the_core_ends_a_sign_in_that_waits_and_leaves_nothing_half_written`).
- Driving it: open Connect Apps (`#nav .sidebar-apps`), the chip `conn.have`, the app's row; the ⋯ is `[data-conn="account-menu"][data-account]`.
  Gotchas: the menu's items are `account-label` and `account-remove`; a stale account is a fixture row with `stale: true` that the mock
  drops on `connectors.status`; a waiting sign-in is the fixture flag `pluginsConnecting` (the mock holds the connect call until
  `integrations.connect_cancel`).

```powershell
npm run look -- accounts-card accounts-dated accounts-menu accounts-relogin-menu accounts-remove-ask accounts-remove-yes accounts-remove-waiting accounts-remove-last account-labels account-label-edit sign-in-waits sign-in-replaced sign-in-cancelled --theme both --width 1120,720,1920x1080
```

A connection that drops (R-ACCT-04): the core reads the accounts a minute after start and every twenty minutes (`watch_once`; on a Mac only once the key
was read in that run) and tells `connectors.lost` once; the window shows it on the app's row, as Claude does, with no toast: an open Connect apps page reads the
list again on `ConnectionLost`, so the row says `conn.status.relogin` ("Sign-in needed") and its `conn.relogin` ("Sign in again") signs in again (`again: true`). Which accounts the new one replaces is the core's choice from what it holds, never the window's list, which may be older
than the last read: every account that stopped, and the app's only other account even while Composio still reads it connected; no name is asked. A dead
row's menu has `conn.relogin` first (`accounts-relogin-menu`) and names that row; `account.add` replaces nothing and asks a name. The replacement itself is the core's (`test_connector_accounts.py`), not the mock's.

## The code of a device sign-in (GitHub): R-APPS-DEVICE-01

GitHub signs in with a code typed at github.com (the device flow), not with a browser login. The code has one place: the window's
own dialog (`device-login.ts`, the shared compact dialog) over whatever is open, with `cards.connect` ("Connect GitHub"), `conn.device.hint` ("Paste this code on the page that opens"), the code
in keycaps, `conn.cancel` and the one button `conn.device.open` ("Copy code and open GitHub") (it has the focus; it copies the code and opens the page, and the code stays
while the sign-in waits). It comes up wherever the sign-in began: GitHub's page in the store,
the connected list's `conn.relogin`, a chat's connector card, the guide and a template.
The core sends `integrations.device_code {catalog_id, name, user_code, verification_uri, expires_in}` and, however the sign-in ended,
`integrations.device_done {catalog_id}`; the shell turns them into `DeviceCode` and `DeviceDone`. The dialog goes on `DeviceDone` (or a
core that started again) and cancels nothing; `conn.cancel`, Escape or a press beside it end the sign-in (`integrations.connect_cancel`).

- Driving it: Connect Apps, search 「github」, GitHub's row, `conn.connect` on its page with the fixture flag `pluginsConnecting`, then the
  synthetic main event `DeviceCode`. A real code needs a person at github.com: the device flow, the token and the GitHub MCP server
  are covered by `core/tests/integrations/test_device.py`, not by look.

```powershell
npm run look -- device-code device-code-done device-code-cancelled device-code-chat --theme both --width 1120,720,1920x1080
```

## Setup in the conversation

Every setup that is not one click, Composio or otherwise, is done with Raphael in the conversation (R-CONNECT-CHAT-02). In
the store a direct sign-in is still one click; `conn.connect` on anything else (an app that asks for a key, a developer app of the
owner's own, a server of theirs such as n8n, the private Google), and its `conn.relogin` or adding an account once connected, close
Settings, open Raphael's conversation and send `store.setUpInChat` ("Help me connect <name>") with the intent
`connect-app:<slug>` (`chat-ask.ts`, `connections.ts` `askConnect`); its page asks nothing it would have to explain. The member answers with a connect card (`connect_app`): a server
card has `needs: "own_server"` and carries its own `fields` (n8n: `url`, `token`), which the card's inline form shows
with no catalog read; `integrations.card_connect {id, fields}` takes them, the token field keeps what was typed until it is saved, and
the member explains each field in its reply. Scenes: store-n8n and plugins-setup-own-app (`store-in-chat`).

What a Composio app asks for has one source (R-CONNECT-CHAT-03): the app's own page, `GET /toolkits/<slug>` read by `plan_of`,
the page the connection itself follows. The store list's guess (`needs_of_row`, from the list's auth schemes) is only a first
answer: `ConnectorsService._plan` remembers each page it reads (`connectors.toolkit`, `connect`), `needs_cached` answers from it
first, and `connect_app` reads the page (`setup_guide`) before the card is shown, so the card's title, button and inline steps
agree. Composio's own toolkit `composio` (its search and run tools, which the session's router already gives) is left out of the
list (`ROUTER_TOOLKIT`); the saved list is `CATALOG_VERSION` 2, so a list saved before is read again (R-CONNECT-CHAT-04).

```powershell
npm run look -- store-n8n plugins-setup-own-app plugins-store-needs --theme both --width 1120,720,1920x1080
```
## The store is only what is not added yet; n8n is a preset

The store is one list, `conn.all` (or the chosen chip's name), of the apps not added yet: no Connected tab and no Popular section
sections. Popular apps still lead it while browsing, in bounded 18-card pages. n8n is offered as the owner's
own server (`PRESET_FORMS` in `connections.ts`): it runs at each owner's own address and has no Composio
toolkit, so the built-in catalogue (fixed official addresses only) cannot carry it. Its row says `store.needsOwnServer`
("Needs your own server"); `conn.join` ("Add") opens the server form with type http, name n8n and `Authorization=Bearer ` filled in and the
address field focused (placeholder `https://n8n.example.com/mcp-server/http`). A connection whose name or host
is n8n takes it out of the store.

```powershell
npm run look -- store-n8n plugins-store plugins-store-key plugins-store-all --theme both --width 1120,720,1920x1080
```

`plugins-store` requires the single section and no Installed state; `store-n8n` and `store-n8n-form` check the mark,
the need words, the filled form and the focus.


## Connected apps and chosen models

API and CLI brains receive Composio discovery and execution guidance in the offered tool descriptions.
COMPOSIO_SEARCH_TOOLS returns a tool slug and schema; execute that slug through
COMPOSIO_MULTI_EXECUTE_TOOL with its arguments. Discovery alone does not establish
that the requested app is unavailable. The execute envelope accepts the documented
optional string fields thought/current_step/current_step_metric/session_id and a
boolean sync_response_to_workbench that must stay false. Unknown fields, malformed
per-call objects, disabled slugs and draft-only violations are blocked. The actual
contained slugs use the same read/write classifier as Connections (the provider's tag in
the toolkit's catalogue, loaded before screening after a restart too; no tag is a write): all enabled
reads are T1 and run without a permission card; any write is T2 and requires one.
Production agent/gate/MCP flow is exercised with a fake MCP and synthetic email.

A member's apps (its Tools tab and the composer's Apps switches, one setting) name a Composio app `composio:<toolkit>`
and the owner's own Google `google` (R-CONNECT-06). A member given any Composio app keeps the router in conversations,
tasks and routines. An execution runs only the tools of its own apps: switching Google Sheets off takes Sheets alone away,
and a Gmail call of a member without Gmail is refused with the app named. A member whose list is null keeps every app.

```powershell
core\.venv\Scripts\python.exe -m pytest core/tests/test_connectors.py -k "given_composio_apps" core/tests/members/test_connection_floor.py core/tests/background/test_member_security.py
```

Conversation and routing fallback controls are absent from the UI. Only the chosen
model is called; there are no fallback-model settings, and a failing helper retries once on the member's own model and provider (R-HELPER-01).
Agent, tool-selection, computer and
memory consumer defaults have no implicit CLEANUP_FALLBACKS. Dictation cleanup retains its separate documented retry
contract and saved fallback behavior. Each provider attempt receives the complete
caller timeout. A failed answer names the selected model, a localized failure and
an actionable next step; successful history records the actual answering model.

Focused evidence: core/tests/agent/test_composio.py (21), test_persona.py (121),
test_model_choice.py (11), test_service.py (174),
core/tests/test_connectors.py (91), core/tests/brain/test_provider_registry.py (26),
test_providers_more.py (48). All use fakes or mock transports.


## Message previews and reply bubbles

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


## A connected service's own tools come first: R-CONNECT-10

The shared contract, the page-reading step of a task and the `find_tools` description all put a connected app's own tools before the
browser or the computer, and say what to do when those tools fail on a sign-in: tell the owner the app needs signing in again, never
move to the browser silently. Offline text tests cover it; no screen shows it. A real turn that shows it needs a connected app whose
call answers 401, and is not part of the offline checks.

## Sub-features

Settings > Connections contains one connected view (the tab `conn.tab.installed`) for Composio
toolkits, private Google and custom MCP servers: connectors only.
A member's skills, their sharing and their import are managed in that member's own
panel, never here; the dialog has no skills section, no import button and no skill
rows. Every row has a bare service mark (or a generic plug),
name, one-line description, switch and detail chevron. Managed bridge
servers are not duplicate rows. Tool switches are grouped by write/read in the
detail. Disconnect (a custom server: delete) lives in the detail overflow and asks in the red dialog (`connections-delete`, `connector-uninstalled`).
Custom MCP add/edit/test, command/HTTP, JSON paste and local discovery stay reachable.
In `connections-test`, the result comes into view without scrolling by hand. Start at a fractional scroll offset,
keep a field focused, and check that the field and caret stay visible. Change any input during or after Test. The result
must disappear until a new test of those values. Test and Save send the same fields and argument list (R-CONNECT-20).
Try Command with Arguments on the next line. The result can move above Command to keep both visible.
Start Test with the keyboard. Focus stays with Test unless the owner moves it to another control.
In `connections-paste-preview`, edit the JSON during or after Preview. The choices disappear and Import stays disabled
until another preview has checked candidates. In `connections-discover`, deselect one server and fail the import.
The choices remain, with the error beside them. Try again and check that only the checked IDs are sent (R-CONNECT-19).
An edit to another server needs its headers typed again, as a model provider moved to another server needs its key (R-SECRET-02).

The first reading groups the rows under `conn.apps` ("Apps"), `conn.notConnected` ("Not connected") and
`conn.off` ("Turned off"). Empty sections have no heading. When all apps work the list needs no section title.
Turn on the last app under Turned off. Its switch and line update in place. Once the inventory confirms
the connection, the line reads `conn.tab.installed` ("Connected"). The rows and headings keep their order
until the list opens again.
An unreadable inventory keeps one list and offers Retry. An app is connected only when its tools
can be called now, and the core defines that once (`integrations/inventory.py`); the
Settings > Connections tab's number and its installed rows
all show that one count. An unreadable inventory leaves the management button neutral with no number, and an app whose state cannot be read
says `conn.state.unknown` ("Cannot be read") on its row.
An app's detail shows its account(s) by status, `conn.tools.enabled` ("N/M tools on") with a switch per
tool, signing in again and, in the overflow, disconnect. Sharing an app is not offered
until members can share across users (P13).

The Store always reads Raphael's built-in services from integrations.catalog, with
popular/all sections, local search and the existing integrations.connect join flow.
Composio is optional. Without a key, a final row opens the small connection-style
password dialog; it never replaces the service list. With a key, one connectors.catalog call supplies the complete Composio
list and its categories. Core follows cursors up to 3,000 raw entries and caches an atomic snapshot
in memory for one hour; a failed refresh returns the last good snapshot. Changing or
removing the project key invalidates it. No Load more control remains. Nine broad category chips filter both sources locally through the shared finder vocabulary.
Matching normalized slugs or names appear once, as Raphael's built-in service. Search
covers both sources; the Store badge and pager count the same addable apps under
the current filters. Connected entries remain separate context, outside that count.
Popular and other available apps share bounded 18-card pages. Failure/loading of Composio leaves the built-in catalog available.
Both catalogs render through the same compact row component: a bare mark, a name,
one summary line, a right-aligned outlined Add button and a bottom divider. Added,
connecting and needs-a-key states use the same row/action slots, with no managed
card CSS or primary Add variant. Every row's name opens the shared store detail;
managed entries omit unavailable example/server sections. Managed sign-in does not
expose a cancellation RPC, so its shared Cancel control is disabled while waiting;
built-in cancellation still uses integrations.connect_cancel.
Known mismatched key types fail before
any request: sk-or- is an OpenRouter key and ck_ is a Composio consumer key, not the
project key Raphael needs. Other non-empty keys are probed without a prefix allowlist.
Errors distinguish both mismatched key types, Composio refusal and network/timeout
failure, with generic copy otherwise; keys never enter view state or error copy.
Consumer-key errors point to Composio Settings > Project Settings > API Keys in
zh-TW, en and ja; the refused key stays in its field, to check with the eye and fix.
Remote logos accept only HTTPS Composio domains under the existing image CSP;
bundled marks/generic plug cover absent artwork. The fixture uses installed marks
and does not prove remote image availability.

## How to get to it (user POV)

Open Settings > Connections from the account footer. Use `conn.tab.installed` to open a service
detail, change its switch or open an overflow. Add offers custom command/URL, pasted JSON and import.
Use Store to search and Add a built-in service without configuring Composio;
complete its existing login, then return to `conn.tab.installed`. Optionally use the setup row at
the end to save a Composio project key and add its extra apps.

Under the `conn.tab.installed` list a recommendations section (so the page never looks empty) shows up to six popular store apps not
added yet as the store's own cards with `conn.join` in place; an app already there is never recommended, however it was added
(matched by id, name, description and its store entry: Notion directly, Gmail through the Google connection). It hides
while searching; the store tab keeps the whole catalogue. Scene: connections-recommended.

## Driving it with look

```powershell
npm run look -- connections-recommended connections --theme both --width 1120,720,1920x1080
npm run look -- plugins-installed plugins-detail plugins-store plugins-store-category plugins-store-key plugins-store-key-openrouter plugins-store-key-consumer plugins-connecting --theme both --width 1120,720,1920x1080
npm run look -- connections connections-hover server-menu connections-add-menu connections-command connections-test connections-url connections-edit connections-delete --theme both --width 1120,720,1920x1080
npm run look -- connections-paste connections-paste-preview connections-discover connections-empty connections-discover-empty --theme both --width 1120,720,1920x1080
npm run look -- connect-apps-categories connected-apps-only connected-apps-unreadable connections-app-switch connector-many-tools connector-account-tools connector-uninstalled --theme both --width 1120,720,1920x1080
```

For this local store change, the selected acceptance matrix is:

```powershell
npm run look -- plugins-store plugins-store-category plugins-store-key plugins-store-key-openrouter plugins-store-key-consumer plugins-connecting --theme both --width 1120,720,1920x1080
```

`plugins-store-rows` runs in all six selected store scenes and checks identical
Add classes, main/text/action slot structure, flex layout and bottom dividers. Its
regression test rejects primary Add variants, static managed main slots and card
grid styling. Unit tests compare the sources in all four service states.
`plugins-store` checks both sources, count and deduplication; `plugins-store-key`
checks built-ins plus the optional setup row without issuing connectors.catalog.
Both error scenes open the small password dialog. `plugins-connecting` joins the
built-in GitHub entry without a Composio key and checks integrations.connect.
While no Composio key is set the view ends with one row (Composio's own logo from `service-logos`, `plugins.moreApps` ("No Composio key yet…") and its button); `composio-foot` runs in `plugins-store-key`,
`plugins-store-key-openrouter`, `plugins-store-key-consumer` and `plugins-connecting` (R-CONNECT-04) and measures that the whole row and every line of its
sentence are inside the dialog's visible part without scrolling, and that the list's last app is above it at the end of the list. At 720 wide the sentence is
two lines; inspect it there and in `--locale fr` (the longest sentence) and `--locale id`.

A saved Composio key is kept and replaced in Settings › `settings.paneSafety` › `vault.title`, not in Connect apps (R-CONNECT-05).
A new key keeps every app whose connection it reads (`set_key` reads the accounts with it at once; settings, account
names and tools stay) and lets the others go; any read of the accounts takes back an app the list lacks that has a
working connection (`_read_accounts` adopts it with its toolkit name, logo, own auth config and tools).
Connect apps keeps only its row that adds a first key. The vault lists the key first as 「Composio」 of the whole
team (`vault-composio-key`); its `vault.edit` ("Edit") is the key alone in an empty password field that says the Composio apps must be
connected again (`vault-composio-edit`). After Save or Remove on any vault page the fields keep their text until the page closes
(R-VAULT-01). A conversation's card that failed with `key_refused` opens that form
(`card-key-refused-repair`; `composioKeyRefused` makes the mock answer `connectors.catalog` with `auth`). A key saved or
removed there makes Connect apps read its connections and catalog again (`keyReplaced`, unit tests only).

```powershell
npm run look -- vault-composio-key vault-composio-edit card-key-refused-repair plugins-store-key --theme both --width 1120,720,1920x1080
```
The fixture has four representative built-ins from the repository catalog. The
configured Store scenes add 360 synthetic entries with multiple category
memberships and a duplicate. Broad-group chips and local search operate on the
complete index, while connected context and 18-card result pages bound the DOM.
The shared driver's measure field records real click/input-to-next-painted-frame
durations with a 250ms budget and a 50ms maximum long task. Search reaches app 360
and opens its detail without rendering the entire catalog.
Use `LOOK_TRACE=1` with the shared look command to retain per-interaction Chrome
traces, including budget failures. These measurements concern this offline browser fixture;
they do not establish live provider or native timing. Unit tests cover source
failures, local search/count, category isolation and late replies after reset.
Core tests cover cursor paging, concurrent cache reads, one-hour expiry, atomic
failure fallback, key invalidation, repeated cursors and the 3,000-entry cap.

The last command in the broader list above is the apps set (`scenes/apps.mjs`). Each scene enters
through Settings > Connections; `apps-count` compares the tab's
number, the rows and the roster, `apps-unreadable` checks that an unreadable
inventory shows no count, and `connectors-only` (scene `connected-apps-only`, whose fixture
gives the members skills) requires no skills section, import button, skill row, plugin set or word of skills (connections.test.ts pins that the dialog never reads a member's skills; the open member panel behind it may).
The dialog has no skills section, so the scenes `connected-apps-skills`, `skill-private-detail` and the `skills-*` import, grant, source and plugin scenes do not exist;
the member panel's skills are covered by `details-skills` and the members map.

All switches in Connections are binary. The app switch reflects
only its enabled flag; turning it off or on preserves every tool exclusion. A
loaded app dialog exposes two permission rows, Write and Read, each with its own
enabled/total count and switch, above the folded per-tool list. A kind switch is
on only when every tool in that kind is on; a partly enabled kind is off. Pressing
off enables the whole kind; pressing on disables the whole kind. An empty kind
is off and disabled. Managed apps send one connectors.set_tools disabled_tools
update, retaining exclusions in the other kind and unlisted tools. Custom servers
send one integrations.set_tools_enabled call. Neither kind switch enables the app.
The optional expanded list still has per-tool switches.

The selected acceptance matrix for these permission and sign-in changes is:

```powershell
npm run look -- connections-app-switch connector-many-tools connector-account-tools --theme both --width 1120,720,1920x1080
```

`connections-binary` rejects any mixed/middle state in the connection list or its
dialogs and runs throughout all three journeys. Its regression test rejects a mixed
switch. `app-switch-all` checks disable/enable without changing the 18 excluded
GitHub tools. `connector-folded` exercises bulk Write/Read updates for 46 tools,
checks independent states/counts and keeps the individual list folded. The managed
`connector-tools` journey switches both kinds off/on, validates disabled_tools-only
RPCs and then expands the individual list. Its sign-in failure step checks the
dedicated toolkit-not-allowed words. All scenes retain the shared real entry and
synthetic IPC boundary.

Also run `home` (the global sidebar on the wide
and compact layouts) and the `plugins-*` scenes above for regressions.

Inspect every contact sheet and detail/store/key/menu full-size image, especially
720px scrolling, ellipsized descriptions and overflow confirmation. Browser scenes
exercise the real entry and IPC doubles. Vitest covers asynchronous connection,
catalog races/local filters, key privacy and managed tool decisions. Core tests cover
default-on new tools, persisted service switches, provider failures and the shared
API/CLI MCP definitions for Raphael and members without a restart.

## Gotchas

The core verifies TLS against the operating system's certificate store (R-NET-TLS-01, `__main__.trust_the_system_certificates`,
truststore). On a PC whose security software inspects HTTPS (Kaspersky Endpoint Security re-signs every site with
`Kaspersky Endpoint Security Personal Certification Authority`), certifi's own bundle refused every connection to Composio
and the models while the browser opened them: `plugins.keyUnreachable` ("Could not reach Composio. Try again later.") with a key that works elsewhere. To tell it
apart on such a PC, the issuer PowerShell reads for `backend.composio.dev` is the security software's, not `Google Trust Services`.

Composio opens the login in the core and polls there; no frontend OAuth URL or token
is stored. A chat's connector card (see [Conversation](conversation.md)) signs in through these same
`connectors.google.connect` and `connectors.connect` methods, so their lock and value-free failures apply. connectors.changed maps to ConnectionsChanged. Status reads here use
refresh:false to avoid account refresh/notification loops. tools reads can notify;
the controller keeps the in-flight tool state when reloading the list. A whole
service switch preserves individual exclusions via connectors.set_tools.enabled.
Before requesting a Composio login link, connect temporarily patches the session's
toolkit allowlist to include the requested slug, preserving existing tools and
restrictions. Success publishes the connected configuration through the usual patch
path. Refusal, timeout, browser errors and cancellation restore the prior toolkit
configuration. Temporary patches do not refresh MCP or change search/execute flags.
HTTP 400 with the exact provider error slug/code ToolRouterV2_ToolkitNotAllowed maps
to toolkit_not_allowed and dedicated localized copy; provider messages never reach
the UI. The fake transport rejects links until the toolkit is allowed and tests
successful ordering and rollback, including actual task cancellation.
Google consent scopes and existing execution gates still apply independently.

Fixture server notes supplies custom edit/test flows. All credentials, tools and
catalog entries in browser evidence are synthetic. Browser network is blocked outside
the owned Vite origin. These scenes cannot prove OAuth, OS credential persistence,
remote logo hosting, provider schemas, account expiry/revocation or actual tools.

The count is the core's, never the page's: `integrations.inventory` returns it with each
app's state, `connections()` carries the same states, and a change of either notifies
`integrations.changed` (a failure that appears or recovers, a connection added or
removed, a switch). A tool switched off or an app disconnected leaves the offered tools of both
brains at once and the gate refuses it too, also after `perm.always` ("Always allow") was chosen (the
narrow rule `tool:<key>` never revives it; the rule itself stays listed in Settings).
The account is shown by status only (`conn.accountN`, `conn.googleAccount`, `conn.signedIn`: "Account N", "Your Google account", "Signed in") because the core
keeps no name or address for one. A skill's trigger is its description plus its switch;
deleting it, or turning it off, removes it from the prompt and from `skill_read`.
The prompt lists each enabled skill by its name and its description with `when_to_use` (at most
`SKILL_ENTRY_CHARS`, 1,536) within 1% of the model's context window; past it every name stays and the
least-used skills lose their descriptions first, counting slash calls and `skill_read` reads from the
turns' tool events. Every API and CLI brain receives that roster and uses Raphael's skill_read.
disable-model-invocation hides an owner-only skill from the model and its skill tools. With
user-invocable set to false the owner sees no slash entry and typing its name leaves the message intact.
On an owner slash call, the skill document substitutes the supplied words for $ARGUMENTS (R-TOOL-16; `core/tests/agent/test_roster_skills.py`, `core/tests/agent/test_skill_context.py`).
A skill loaded in a turn (`skill_read`, or a slash call recorded as a `skill_read` tool event of the turn) is shown
with its current text at that turn in later turns' context; once the turn is folded or out of the context, the
latest load of each skill comes back after the summary (5,000 tokens each, 25,000 in all, most recent first),
including after CLI compaction. A task's checkpoint does the same for the rounds it summarizes (R-SKILL-39; `core/tests/agent/test_skill_context.py`,
`core/tests/worker/test_context.py`).
`members.skills.read` is in the shell's method allowlist (`commands.rs`), covered by its
unit test and compiled only in CI. Fixture connections and skills are synthetic; the
IPC double computes the inventory from them as the core does, so a scene cannot prove
that the core's real states (a provider's account status, a failing server) map the same way.

A chat's secret card (see [Conversation](conversation.md)) fills a secret a connection already declares: it writes the same
vault slot `integrations.add` and `integrations.update` do (`<server>:header:<name>` or `<server>:env:<name>`), never any
other name, so Composio's project key, Google's client and the model keys are out of its reach.

## Native acceptance

Run the full look matrix, judge with external ChatGPT/Codex reference images and
verify --live in the authorized environment.
Use an isolated data directory and a scoped Composio test key. Save/reopen, search
and change categories, Add through browser sign-in, cancel/deny/expire and retry,
disable a tool/service, verify the next API and CLI turns for Raphael and a member,
and disconnect/revoke. Confirm new tools default on, exclusions survive restart,
remote logos load under native CSP, and logs contain no key/token/payload.

For private Google use an owner-provided Desktop client: configure through the
existing core RPC, sign in, exercise partial consent and refresh, and verify Gmail
and Calendar tool switches and revocation. From a chat, ask for a nonce mail, connect from its Gmail card,
cancel once, finish once and reconnect once; only that task resumes and reads the mail. Test a custom local MCP server with
add/test/edit/paste/discover, a harmless call and removal; stop only that test server.

Count the connected apps by hand against Settings: connect one, let a sign-in expire, add
the same service twice and uninstall one, and watch the number follow each time; ask a CLI
and an API brain how many apps are connected. Switch a tool off, start a new turn and a
running one, and confirm neither brain offers or runs it; do the same after uninstalling,
once with `perm.always` chosen earlier. Edit a skill in the member's own panel (not here), ask for what its
description names and see it used; delete it and see that it is not.

## UI audit regression coverage

The custom MCP form is the server's name (with its icon beside it when editing), the transport in the shared dropdown
(`data-k="conn-type"`: `mcp.commandTab` "Run a command" or `mcp.urlTab` "Connect to a URL"), then the command and arguments or the address, and the environment or
header lines; it has no result size field, and a save keeps the size the server has. HTTP journeys choose the `http`
menu item. Custom server deletion asks to delete; managed connector disconnection asks to disconnect. Security and
secret-storage notices remain.

## A custom server's icon

Each custom server can have an icon of its own, so several servers are told apart. In `mcp.edit` ("Edit server") the icon beside the
name opens a menu: `mcp.iconUpload` ("Upload an image") (a PNG, JPEG, WebP or GIF up to 10 MB, framed in the same dialog as a face and sent as
the framed square by `integrations.set_icon`, R-UI-191), `mcp.iconAsk` ("Ask Raphael")
(goes to Raphael's conversation with `mcp.iconRequest` ("Change the icon of <name>"); Raphael finds the brand's logo or makes one and sets it
with its own tool) and `mcp.iconReset` ("Use the default") (shown only when an icon is set). The icon shows wherever the server shows: the list, its
page, the form, the member's tool list and the @ menu. Check by hand: give two servers different icons, restart the
app and see both; ask Raphael to change one; restore the default on the other.

R-CONNECT-12 to R-CONNECT-17 hold it. The server in `integrations.set_icon`'s answer and the `toolsets.list` and
`integrations.inventory` listings carry `icon_image` as an image data URL when one is set; `members.tool_choices`
gives it as `icon_image` and `logo`. In a private conversation `find_tools` offers the T1 `connection_set_icon`
action for a file in the member's work folder, a file of the conversation, or a clear. An edit keeps the icon and,
when the request leaves it out, the saved result size limit.

```powershell
npm run look -- connections-edit connections-icon-menu connections-command connections-url --theme both --width 1120,720,1920x1080
```

## Right click on a connection (R-UI-44)

A custom server's ⋯ sits in the header of its dialog; a right click anywhere on the header opens that menu at the pointer (`mcp.test`, `mcp.edit`, `mcp.delete`: "Test", "Edit server", "Delete"), the
one the ⋯ opens. A subscription account's card in Settings › `providers.title` has no ⋯: its one action is the unplugged plug, which asks in the red dialog before it
disconnects, and Settings has no right click. See [Members](members.md) for the rule and its table.

```powershell
npm run look -- context-menu-connection settings-cli-no-right-click --theme both --width 1120,720,1920x1080
```

## Dialog feedback and unobstructed actions

A failed sign-in or re-link started in an app dialog uses the Store's same localized
loginFailure copy in a note with role=alert after the account rows. It does not
raise a toast. Retry, close and success clear the error; a pending failure from a
closed or replaced dialog is discarded. Other connections-owned feedback raised
while an app or project-key dialog is open stays inside that dialog:
re-login success, tool/app operation errors,
custom server test/refresh and device/browser/cancellation errors. Successful removal closes its dialog
before showing the usual list-level toast.

The selected regression matrix for this change is:

~~~powershell
npm run look -- connector-account-tools connector-many-tools connections-app-switch plugins-detail plugins-store plugins-store-category plugins-store-key connector-uninstalled --theme both --width 1120,720,1920x1080
~~~

connector-account-tools checks the refusal inline with no refusal toast, then
connections-dialog-actions calls elementFromPoint at EVERY footer button centre
and requires the button or its child. It checks both the folded and expanded tool
states. connector-many-tools runs the same footer check. Happy-dom
tests cover refusal/denial/timeout/network copy, retry/success/close, stale replies
after reopening and the footer check's covered-button failure.

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.

## Settings alignment of Connections

Connections uses the shared 640px settings-pane measure, including its header
actions, toolbar and list/store grids. Search ends at the same content edge;
capability lists outside Settings retain their own reading cap.

## Connected-app inventory count

Settings retains the connected-app inventory count; the sidebar has no app entry or count. `apps-count` and `apps-unreadable` check the installed tab against the shared inventory.
## Search-first catalog and chat discovery

Built-in and managed apps share the vocabulary in connectors/finder-data.json:
name, slug, descriptions and aliases. Connected apps lead, then available popular
apps. Nine broad group chips replace provider category dropdowns by explicit owner
exception to R-UI-20. Result pages contain 18 cards and retain the shared R-UI-45
card measures. Search is debounced and indexed; no filtered catalog fetch occurs.

```powershell
npm run look -- plugins-store plugins-store-category plugins-store-search plugins-store-all plugins-store-empty plugins-store-motion connector-slack connector-slack-authorizing --theme both --width 1120,720,1920x1080,1180x780
npm run look -- connector-reconnected --theme both --width 1120,720,1920x1080
```

`find_app` reads the same public vocabulary and reports id/name/provider/connected;
`connect_app` validates any returned id, creates the existing T0 private chat card
and resumes once only after its tools become available. Catalog display names and
providers survive restart. Unknown ids fail closed. Non-Google cards never use
private Google authorization. Rooms and nested exchanges cannot open these cards.
Resumed turns carry the persisted catalog names separately from app ids, so an
unknown app keeps its display name without losing existing Google brand marks.

From a normal owner shell, build the isolated debug app, then run
`npm run native -- store-finder catalog-connect`. Set RAPHAEL_NATIVE_APP to a
non-Gmail catalog slug with managed sign-in (default slack, verified by the owner). Both explicitly
allow only Composio network and read only its existing Credential Manager key;
credentials/configuration writes remain inside the run. Catalog-connect scripts
only the fake provider's tool choice, then drives production tools, gates, stores
and sign-in for Raphael and a member. It stops before consent, cancelling only
its first pending login to exercise the second speaker. This proves the core/UI
path, not a live model's choice of tools. Store-finder records catalog size,
paint time, DOM nodes and long tasks; >250 ms paint or >50 ms long tasks fails.
Sandbox credential failures are blocked, not performance or authorization PASS.

Settings headers, toolbars and content share one `.set-content` reading measure,
including the Add button and the store's full-width search. Group chips stay on
one horizontally scrollable row with no visible scrollbar. The shared content-width look guard checks
these edges; profile, appearance and the custom MCP form represent ordinary rows,
choice grids and flex/scrolling forms affected by this setting-wide constraint.
Native screenshots wait for finite entrance animations, independently of measured
click-to-paint. `plugins-store-motion` leaves motion enabled and requires all rows
to reach full opacity with only the normal section gap before capture.
Catalog logos persist with conversation cards (migration 43) and resumed turns,
and store/card marks use the same renderer and HTTPS Composio allowlist. Slack's
public catalog SVG has an exact offline snapshot declared in fixture.json, so
pending and authorizing scenes exercise the real image element without network.

## Accepted store and connector judge findings

The store's search, tabs and single-row group chips stay above a separate results
scrollport. `plugins-store-all` scrolls to pagination both before and after a page
change and checks every toolbar control by bounds and hit testing; only results
may scroll. The results fill the allocated flex space with layout and size
containment, so their intrinsic height does not expand the fixed toolbar shell.
Search, empty results and the optional key setup retain that layout.

The custom MCP form is a page of the dialog: the way back and its name in the bar, the fields scrolling, and a foot bar with the trust notice as a quiet note left of the actions.
Fields have bottom padding and scroll padding so revealing the final field leaves
it and the environment variables fully above the footer. The fields and the foot share their right edge; the rendered checks require it,
without horizontal overflow.

A pending chat connection card shows its app name and Connect action without a
helper line (R-UI-02). Reconnect errors, authorization status and tool counts remain
essential states. Authorizing copy has no literal ellipsis, uses the available text
width and stays fully visible before Cancel. The turn remains paused while the
card owns cancellation; composer Stop, sidebar selection and details-panel placement
are not affected.

```powershell
npm run look -- plugins-store plugins-store-all plugins-store-category plugins-store-search plugins-store-empty plugins-store-key connections-command connections-url connections-test connector-slack connector-slack-authorizing chat-connect-gmail connector-authorizing connector-reconnected --theme both --width 1120,720,1920x1080,1180x780
```

## Store counts and single-row categories

The Store tab counts apps the owner can add under the current search/category,
excluding already connected entries. The pager uses that same filtered snapshot
and total. Popular apps lead that available list and share its 18-card pages;
they are not a separate uncounted block outside pagination. Connected apps
remain a separate context section. The regression test in connections.test.ts
walks every page, checking identical tab/pager totals, page sizes and exactly-once
coverage of all addable apps, including popular apps.

All ten category chips occupy one horizontal row at 720, 1120 and 1920x1080.
The row scrolls without a visible scrollbar. Repainting results preserves its
horizontal offset and the selected chip's keyboard focus. The category journey
tabs through every chip, selects Other with Enter, checks it remains fully visible
and focused, then returns to Productivity. Rendered checks reject wrapped chips,
visible scrollbars and differing Store/pager totals. Toolbar hit tests cover the
search and fully visible chips while results scroll independently.

The mouse wheel scrolls the chip row sideways and hands the page back at either
end. An arrow button and a fade stand only at an end with more chips behind it
(`chip-scroll.ts`, shared by any `[data-chip-row]`). The ten chips fit the sheet
from 1120 px up, so `plugins-store-wheel` measures it at 720 px, where they overflow. It turns
a real wheel over the chips, checks the left arrow can be pressed and the page
did not scroll, then presses it and checks the row is back at its start with
only the right arrow.

```powershell
npm run look -- plugins-store plugins-store-all plugins-store-category plugins-store-search plugins-store-empty plugins-store-key plugins-store-motion --theme both --width 1120,720,1920x1080
```

Fixture/browser results do not establish native,
live-provider or design-judge acceptance.


## Store merge geometry

Search, tabs, category chips and results share the settings content measure at
720, 1120 and 1920x1080. Store grids use two tracks when the pane is wider than
the 384px short-card cap, and one below it; cards fill their allocated tracks
without leaving the former narrow-window gap. The shared content-width check
compares the result edge and each card with its actual grid track.

The category row uses the conversation scrollport's linear-gradient mask treatment
at its right edge, with 24px end padding so keyboard scrolling fully reveals the
last chip. The existing category journey retains focus and offset after redraw;
its rendered check also requires the fade and safe end padding. Settings headers
keep their narrow-window clearance from Close through the set-content wrapper.

The merge retains chief-role trigger migration 41, adds catalog name/provider in
42 and catalog logo in 43. Migration tests preserve existing Google cards, catalog
metadata and the chief guard. Self-diagnosis and cancelled-turn guards also apply
to dynamic catalog cards; resumed names come from persisted connected cards.


Opening a loaded Store still refreshes its catalog. An identical catalog and category
reply retains the current rendered rows instead of forcing a second settings layout;
changed metadata or categories still redraw. The controller regression in
`app/src/main/connections.test.ts` covers both outcomes, while the existing measured
Store scenes enforce the unchanged 250ms paint and 50ms long-task budgets.

## Acceptance fixes

Connect apps categories uses the existing single scrolling row of broad group
buttons, with no provider dropdown journey. The scene focuses every
chip with Tab, checks that each full chip is visible and hit-testable, selects the
last group with Enter, then clicks Productivity and checks filtered rows. Selection
also reveals a chip when pointer activation did not first focus it.

Switching Installed/Store preserves the Connections shell and uses shared swapHTML
inside it, avoiding full Settings reconstruction and synchronous scroll restoration.
A unit regression checks both directions without host redraw. Existing 250ms paint
and 50ms long-task budgets remain enforced; use LOOK_TRACE=1 for CPU/layout evidence.
The acceptance matrix includes plugins-store, plugins-store-category,
plugins-store-search, plugins-store-all, plugins-store-empty, plugins-store-motion,
connect-apps-categories and neighbouring connections, connections-empty,
plugins-installed, plugins-detail, plugins-store-key and plugins-connecting.
Run both themes at 1120,720,1920x1080. Fixture timing does not prove native/provider
timing.

Focus-in on the Settings Connections pane reveals the entire category button
before selection, reserving the existing right fade padding. The focus helper is
shared with selected-category repaint, and a unit regression checks both scroll
directions without changing the selected group or redrawing Settings.

## Store long-task diagnostics

Tab switching also retains the original toolbar, tab buttons and search input.
Only the result body is replaced, so a clicked tab keeps native focus without a
second focus call forcing synchronous layout. The existing controller regression
checks both directions without a full redraw, and checks node identity, selected
state and no focus restoration when entering Store.
The six Store scenes retain the 250ms paint and 50ms long-task gates.

The shared look runner records navigation-to-capture long tasks for measured scenes,
including startup and neighbouring actions, without removing any task from the
existing interaction interval. Failed interaction assertions retain their metrics.
Use LOOK_PROFILE=1 for full-scene CDP samples and LOOK_TRACE=1 for measured timeline
events. Compare both with ordinary unprofiled repeats; diagnostic overhead is not
production timing. Historical failures without samples cannot be assigned a cause
solely from a later passing run. See app/scripts/look/README.md for clock mapping.

## Store click-to-paint work

The default first-screen snapshot is prepared as the catalog loads, keyed by the
catalog identities, configuration and locale; non-default filters use fresh data.
Opening Store preserves the toolbar and immediately builds twelve app names and
working actions, with stable tracks for the remaining page. After paint, two rows
per task receive their summaries, Add icons and asynchronously decoded marks, followed by
offscreen rows. Existing name/action nodes remain intact. The cached-catalog refresh
also starts after paint. A generation, host visibility and body attachment guard
prevent late writes after redraw, filter changes, tab changes or reset. Selecting
the current category on its first page retains the existing rows.

The controller tests cover staged completion, stable nodes, unchanged category
selection and cancellation on switching/reset. The existing plugins-store-rows
check also verifies that names, summaries and actions fit within each row.
Store scenes wait for pending details after the unchanged measured opening step;
the observer interval and 250ms/50ms gates are not changed. Use the same six Store
scenes in both themes at 1120,720,1920x1080 for five consecutive ordinary passes.
LOOK_CPU_SLOWDOWN labels additional CDP stress evidence separately from ordinary
machine timing; see the shared look README. Neither kind proves native/provider
timing, or the cause of a historical failure without its CPU samples.


## Composio request compatibility

The v3.1 session PATCH accepts the session configuration, without
expected_config_version. Keep the local session lock and fail closed on provider
conflicts. HTTP 400/422 is invalid_request with plain owner copy, never unknown or
a transient server retry. Session creation, enabled toolkit update and link creation
must succeed before authorizing is accepted as a real pending provider link.

```powershell
npm run look -- connector-invalid-request connector-slack connector-slack-authorizing connector-authorizing plugins-store --theme both --width 1120,720,1920x1080
npm run native -- catalog-connect
```

Run catalog-connect with RAPHAEL_NATIVE_APP=slack and gmail separately. It uses the
fake brain with the real core, policy, cards, Composio and Settings join flow, for
Raphael and a new member. It stops before consent and never reads account data.
The browser's provider page still needs separate visual inspection; pending alone
is not proof of an external page. No CLI brain or OpenRouter is used.

## Apps that ask for the owner's own key or developer app

No app in the store may be impossible to add. Measured on the real catalog (1,714 toolkits): about 9% have a
shared sign-in; 1,407 take only an API key or token, 88 are OAuth-only without Composio's shared login (X/Twitter
among them) and need a developer app of the owner's own. Nothing in the store is a dead end.

- Core: `connectors/toolkits.py` reads each toolkit's `auth_config_details` into one plan (`sign_in`, `key` or
  `own_app`; the fields, the guide, the service's page, the redirect address) and the catalog list carries `needs`
  (no `can_connect`). `connectors.toolkit {toolkit}` returns the plan, never a value. `connectors.connect
  {toolkit, fields?}` creates the toolkit's auth config at Composio (`POST /auth_configs`, `use_custom_auth`), then for
  a key creates the account at once (`POST /connected_accounts`, `state.val`), and for a developer app opens the
  normal browser sign-in with the auth config in the session (`auth_configs`). Missing or wrong fields are
  `needs_key`, `needs_own_app`, `key_rejected`; a Composio key that is missing or refused is `missing_key`. Giving the app
  back deletes the account and the auth config and starts the session again (a session update only adds auth configs).
- Window: `connection-setup.ts` is the one form (the chat card's `card.enterKey` / `card.setupApp`: "Enter key" / "Set up app"): masked
  fields for what the service asks, the catalog's guide link when it has one, the redirect address with a copy button
  for a developer app, and one line that Composio keeps it. It writes no steps of its own: the chat card's `setup.where` ("Where to get it")
  adds only the steps its member passed to `connect_app` as `guide` (1 to 8 lines, with an https source seen in the
  conversation, else `source_not_seen` / `bad_guide`), stored on the card (`connect_cards.guide`, `data-guide` on the
  slot), with a link named by the source's host (R-CONNECT-CHAT-05). With neither, the card has no `setup.where`. A row of the
  store says nothing of what the app asks for, and no `conn.join` is disabled for want of anything: for a key or a developer
  app, `conn.join` hands over to the conversation.
- Chat (R-CONNECT-CHAT-01): `connect-app:<slug>` tells Raphael to call `connect_app` and explain the returned setup
  guide in the owner's language. When Composio needs a key, `request_secret` with `connection: "composio"` opens a
  secure card in the conversation. Saving uses the same connector vault as Settings and resumes setup for the app.
  If the key is already saved, no card opens. For app-specific credentials, `find_app` and the app card carry `needs`.
- Evidence: `core/tests/test_connector_setup.py`, `core/tests/test_toolkits.py`, `app/src/main/connection-setup.test.ts`;
  real request shapes were proved against Composio with a made-up key on `0codekit` (account ACTIVE, the session read
  back with its `auth_configs`, eight tools, then account and auth config deleted) and the own-app auth config shape
  with made-up values on `twitter` (created, deleted). Composio does not test a key against the service when it is
  stored, so a wrong key shows only when a tool runs.

```powershell
npm run look -- plugins-store-needs plugins-store-needs-page plugins-setup-key plugins-setup-own-app connector-key connector-app connector-key-form connector-key-sent connector-key-rejected connector-failed-continued --theme both --width 1120,720,1920x1080
```

`plugins-store-needs` requires that no row says what it asks and that no `conn.join` is disabled; the `setup-*` checks require masked
fields, the catalog's guide link and no made-up steps, the redirect address for a developer app, a key that is in no page text and no call
but the one that adds the app, and an emptied masked field after a refusal; `card-*` checks require the same for the chat.

An app on the owner's own server (n8n) is set up in the conversation (setup happens in the chat
unless it ends at a sign-in or a key). Its card (`needs: "own_server"`) says `store.needsOwnServer` and carries the fields
the core declared: the address plain, the token masked, one `card.keySave` ("Save securely"), no modal and no catalog guide (only
steps its member confirmed, as on any card). Both values leave
in the card's one `integrations.card_connect` call and in no page text.

```powershell
npm run look -- connector-server connector-server-sent --theme both --width 1120,720,1920x1080
```

## A card says why it did not connect, and the owner's own Google (R-CONNECT-01 to 03)

Connecting Composio and the owner's own Google authorization. Two behaviours, one machine (`connectors/cards.py`):

- A failed connection card is always a named cause (`CAUSES`: busy, vault, browser, network, no_answer, service_down, rate_limit,
  refused, invalid_request, not_found, bad_response, address, not_allowed, key_refused, needs_*, client_rejected, denied, timeout,
  state, scope, signin_failed, signin_expired, no_refresh, api_disabled, mcp_unavailable, interrupted, unknown). The view carries
  `error` (the cause), `retry`, `fix` (`settings` or `form`) and `detail` (the service's short words for `refused`, the technical
  reason for `unknown`). The member gets `cause <name>: ...` as the failure's reason. The attempt with no cause is `busy`:
  `connectors.connect` answers `busy` before it sends anything while another sign-in or `connectors.*` work holds its lock.
- The owner's own Google is the app `google` (`apps.OWN_GOOGLE`): `connect_app google`, or `conn.join` on `plugins.privateGoogle` ("Google (private)") in the store,
  which hands it to Raphael with `store.googleSetUp` ("Help me connect my own Google account") and the intent `connect-app:google`. Its card (`needs: "own_google"`) walks five steps (open), gives
  the scopes and the return address as text to copy, asks for the Client ID (plain) and the Client secret (masked) and signs in with
  one `card.googleConnect` ("Connect Google"). The two values leave in `integrations.card_connect` and reach the vault through `connectors.google.configure`.
  With a Client ID kept the card has no fields: one button signs in. Connected, it says the account (Gmail's profile) and the tool count.
- A card of an older core (no `retry`, `fix`, `detail`) keeps the actions it had.

```powershell
npm run look -- connector-cause-busy connector-cause-refused connector-cause-unknown connector-google-steps connector-google-filled connector-google-authorizing connector-google-connected connector-google-kept connector-google-rejected store-google store-google-in-chat --theme both --width 1120,720,1920x1080
npm run look -- connector-invalid-request connector-failed-continued connector-server connector-key-form plugins-store --theme both --width 1120,720,1920x1080
```

`connector-cause-*` require the cause's own sentence (never `card.error`, "Could not connect"), one `card.retry` ("Try again") only where it can help, the × to put the card away,
no technical reason on the card's face and, for `unknown`, the reason folded under `card.details` ("Details"). `connector-google-*` require five open
steps, the two texts to copy, a plain Client ID and a masked Client secret, one primary `card.googleConnect`, a secret that is in no page text
and in no call but the card's own, the sign-in waiting with only `conn.cancel`, and the account on the connected card. What only a real Google
client proves: that Google accepts a Desktop client with no registered return address, the real consent screens (including the
unverified-app warning), the 7-day expiry of a project left in Testing, and that `access_type=offline` returns a refresh token.

## Executable look matrix

```powershell
npm run look -- conversation-chief-up conversation-chief-bottom conversation-member-up conversation-member-bottom conversation-room-up conversation-room-bottom reply-split-bubbles overlay-learned-pill stable-connections-switch stable-dictionary-controls stable-settings-controls --theme both --width 1120,720,1920x1080
```

The stable-connections-switch scene also opens Notion tool permissions and clicks
both read/write group switches in both directions, retaining the control and
layout above it within one pixel.

## Connections from a conversation

The shared private/room MCP proposal card edits the name, command or URL, arguments and secret names. Secret values use SecretCards and the vault. Test initializes and discovers tools while disabled, groups read/write tools, then enables the tested revision and continues the original request. Stdio uses the existing local-command decisions. Edits invalidate discovery; cancellation settles secret cards too. Saving public fields has the shared stable-click check and the card has no inner scroll panel or JSON editor.

The proposal keeps the connector-card mark, metadata and button styles. Its public URL/command form uses shared field controls and the shared card width (at most 560 px) so local-command choices fit; it reflows within the same conversation column. Secret entry remains the original narrower SecretCard.

connections_list/manage_connection share Settings' existing backend services. API, CLI tools/list and running background offers refresh at the next model step; execution still checks the current grant. Managed tool slugs remain subject to the existing envelope and draft-only policy.

Selected matrix (both themes, 1120,720,1920x1080): mcp-proposal-edit, mcp-proposal-tested, mcp-proposal-enabled, mcp-proposal-stdio, mcp-proposal-cancelled, mcp-proposal-room, mcp-proposal-secret. Representative existing consumers: connector-slack, chat-secret-masked, local-command-consent.

```powershell
npm run look -- mcp-proposal-edit mcp-proposal-tested mcp-proposal-enabled mcp-proposal-stdio mcp-proposal-cancelled mcp-proposal-room mcp-proposal-secret connector-slack chat-secret-masked local-command-consent --theme both --width 1120,720,1920x1080
```

Offline contracts: core/tests/integrations/test_chat_connections.py, core/tests/agent/test_connection_management.py, core/tests/background/test_connection_offers.py, core/tests/test_connect_cards.py, core/tests/test_secret_cards.py, core/tests/brain/test_db.py, app/src/main/mcp-proposal.test.ts. Native provider/OAuth/stdio processes, Rust, live and judge remain separately authorized checks.


## Named connected accounts

R-COLLEAGUE-04: Connections > an app shows each public account label; Account label edits that exact account. Add another account reuses existing sign-in and asks for a label afterward. A returned email is the default; provider refresh retains owner labels by account ID. Members and connections_list receive public labels and the shared instruction to ask which account unless specified.

```powershell
npm run look -- account-labels account-label-edit --theme both --width 1120,720,1920x1080
```

Core fakes prove persistence and projection. IPC fixtures never prove OAuth or provider metadata. Custom MCP services without multiple managed account identities retain their service identity.

## Primary management intent regression

Connection management is offered only to the current primary in an interactive
owner private chat. Connect, enable/disable and turn on/off requests select the
connection area, alongside disconnect/reconnect and explicit connection/MCP terms.
Since the fixed tool list (owner-management.md) every request keeps
management out of the list: find_tools returns it and use_tool calls it, and the
words above only rank what find_tools returns. The default primary snapshot lists 39. Discovery never widens nonprimary or worker
access, and execution rechecks the live primary and exact-action owner approval.
Disconnect asks even under bypass. Local reconnect still requires proposal testing
and the existing local-command consent before launching a server; ask mode also
shows the ordinary management confirmation.

Core-only regression evidence: core/tests/members/test_management.py (intent,
primary transfer, default count, discovery and server-side rejection),
core/tests/integrations/test_chat_connections.py (offer changes, stale aliases,
secret/test/enable ordering and local reconnect), and
core/tests/evaluate/test_guardian.py (scenario intent reaches the shared snapshot,
recorded creates without side effects and approval pause/resume). No UI changes;
look, judge, native providers and live models are outside this offline repair.

## One button per row, one way back, one mark, a search that finds the name (R-UI-154, R-UI-155, R-APPS-SEARCH-01, R-APPS-MARK-01)

A row of Connect Apps is one button with `conn.connect`, the plain word `conn.tab.installed` or its switch on its fill, whose round corners the list never cuts; the connected
list has the shared back button at the left of its bar and its title in the middle; a search orders apps by how well their names answer it; the @ menu draws the logo the list draws.
A publisher is never a name in that order: every managed app has Composio as its publisher, so a search for 「composio」 ranked two
thousand apps level with one another; it counts only with the ids and other names that hold the query (`storeNameRank`). A search
that Composio's name starts with (three letters or more) puts Composio itself first (`composioRowHTML`): the plain word `cards.templateSaved` ("Saved") when its key is
there, `plugins.configure` ("Add Composio key") when not, and its row opens the key's dialog either way.

```powershell
npm run look -- connect-apps-connect-hover connect-apps-back-title connect-apps-back-title-press connect-apps-row-hover connect-apps-connected-hover connect-apps-connected-rows --theme both --width 1120,720,1920x1080
```

The Telegram, Slack and Discord receivers acknowledge messages after switchboard admission. Paired Slack DMs retain their history boundary across restarts. For an older pairing without a saved boundary, Slack looks for the bot’s last retained reply. With no such reply, collection starts at the first launch after upgrade. Discord resumes its gateway session or catches up paired DMs on Identify. Each adapter retries only the rate-limited piece of an outgoing text. Offline coverage lives in `core/tests/messaging/test_telegram.py` and `test_work_channels.py`.
