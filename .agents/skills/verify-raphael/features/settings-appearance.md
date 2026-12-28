# Settings and appearance

R-PASSWORD-01. While a password is saving, check that the eye button is disabled and skipped by Tab. After a failed save the same button can show and hide the draft.

R-SERVICE-KEY-01. Replace a service key and delay the save. Cancel is disabled until the write returns. A refusal retains the replacement.

R-UI-61. Open and refresh the time zone menu twice in one hour. Check the automatic offset against the detected zone, then check a daylight transition at the next hour.

R-INPUT-METHOD-01. Select backwards in a replacement field and model search. Refresh and extend with Shift and an arrow. The active end stays the same.

R-CHOOSER-01. Compare twelve and thirteen models and one, two and three makers. Search and refresh. A query never adds a maker control. A selected maker remains clearable.

R-VAULT-07. Delay and fail Save, Delete, preview and Import in `vault-edit-values` and `vault-import-preview`. Check every unavailable control, retained selection and returned keyboard focus.

R-VAULT-07. Fail the first `vault-list` read. Check the notice and Retry without a processing card. Retry and check that the notice clears.

R-UI-175. Open a spoken language variant menu and focus an unchecked choice. Refresh Settings, select it, then reopen. Check both levels, ticks, focus and summary.

R-CHOOSER-01. Refresh the catalogue with the sort menu open, then the maker menu. Select the focused choice and check the chip, matching results and returned focus.

R-FIELD-ERROR-01. Refuse both a new and an edited safety rule. Correct one and check that only its alert and red edge disappear. Repeat with a refused messaging token.

## Keeping a place in the model chooser (R-CHOOSER-01)

Open a model choice. Activate a source, model or star with Space or Enter and check that the same control retains focus. Press a star with the pointer: it keeps its hover and does not flash, also once the favorites are saved. Search a catalog with thirteen models and narrow it to one maker. When the catalog shrinks to twelve or fewer, an active query or maker keeps the same field and selection above the scrolling list. Clear both filters and the toolbar goes away. A list of thirteen keeps it. In Speech to text, focus Cancel during a download. Only that row changes as progress arrives, even when the short window scrolls the whole pane.

## Search and text composition (R-INPUT-METHOD-01)

On General, filter the language and time zone lists, select part of the query, then refresh Settings.
The selection stays put. Repeat on a focused result lower in the list. Choosing the checked result
returns focus to its opener. On Dictation, press a spoken language and change its written form
near the bottom of the list. The list stays still on the press and after saving.

Compose a query with a Chinese or Japanese input method in Models, Add provider, Connect apps,
Team skills access, the guide, the sidebar, the command palette, the emoji and member pickers
and the member store. Compose a member or room name too. Enter accepts the text once,
without choosing a result or saving the name. Escape cancels composition inside the field.
Change the language of the guide during composition. The tool search waits and retains its selection.

## Keyboard focus in dialogs (R-DIALOG-01)

In `vault-entry-page`, Tab from Save reaches Back and Shift+Tab returns to Save.
Delete is between Back and the first field. In `settings-keys-dialog` and `dictation-keys-dialog`,
the loop goes from Save to the first pencil and back. On both service pages under Tools and on
an app page under Connect Apps, the dialog takes its name from the visible heading.
Check a modal with all actions disabled and a tour step with the target outside the Tab order.
Neither should send Tab to the page behind it.

## Per-member computer choice

The owner chooses this computer or the virtual machine in the Computer settings tab for any member, including Raphael.
See [Member computer](member-computer.md#assigning-a-computer-to-a-member) for the local and SSH choices and their Look scenes.


## Interface locale coverage

The language data exposes native and English names for fifteen LTR interface locales: zh-TW, en, ja,
zh-CN, ko, es, fr, de, pt-BR, it, ru, vi, th, id and tr. The original three catalogs retain their source
copy. New catalogs require every source key and the same formatted fields. Korean, Simplified Chinese
and Thai use script-specific installed font fallbacks. Traditional and Simplified Chinese draw their characters in the
system's own Chinese face where it is installed (`Han TC` and `Han SC` in `i18n/fonts.css`), its Medium for weights up to 500
and its Semibold from 600, in the text and the monospace stacks alike. Localized date and number labels use Intl.
Fixed core health, error, receipt, permission, messaging, event and store copy and native notices cover
the same locales. Unknown locales use English. Authored member speech uses an explicit preference or the language of the latest message when available.
Otherwise it uses the named interface locale (R-LANG-01 and R-LANG-02).

Use the existing appearance and appearance-menu scenes with --locale ko, th and de for representative
script/long-label checks at both themes and 1120,720,1920x1080. The visual/native locale lists must match
the app's exposed LOCALES. The native locale sweep covers all fifteen choices; a fixture run alone
does not prove native settings persistence, recording, paste or provider behavior.

The overlay locale scenes check installed script fonts, visible subtitles and a two-line limit.
Korean uses a 52-character page budget so a long notice does not accumulate three Hangul lines.

```powershell
npm run look -- overlay-locale-ko overlay-locale-th overlay-locale-de --theme both --width 1120,720,1920x1080
```

## Memory has no tab, and About's controls are icons

Settings has flat tabs: `settings.paneGeneral`, `providers.title`, `models.usage`, `settings.paneTools`, `settings.paneSkills`, `settings.paneDictation`, `settings.paneSafety` and `common.about` (General, Models, Usage, Tools, Team skills, Dictation & shortcuts, Safety and About). No memory is shown anywhere
(R-MEM-10, see [Members](members.md#no-memory-on-screen)), so there is no memory tab, no memory list and no
memory loading, and an old link or saved pane named `memory` opens `settings.paneGeneral`. There is no import from other assistants
either; the memory lives in Raphael's data folder, and
moving to another PC means keeping that folder. `settings.paneGeneral` keeps `settings.ownerSection` ("About you"), `skin.title` ("Appearance"), `agent.title` ("Raphael") and the start-up section, with no memory. `common.about`'s Help is
an outward-arrow icon and the license a chevron; the OpenRouter key's Change control is a pencil, as is each shortcut's in the `keys.editTitle` ("Edit shortcuts") dialog ([Dictation](dictation.md)). This
supersedes the notes below that place memory and its import in General.

```powershell
npm run look -- profile about settings-owner dictation models --theme both --width 1120,720,1920x1080
```

`settings-owner` refuses memory in `settings.paneGeneral` and a Memory tab.
The core registers no owner memory-import RPC or management boundary row.
MemoryFile.apply and the four memory document/summary RPCs remain intact. Verify with
core/tests/memory, the members management suites and architecture/test_boundaries.py.

## The eight tabs (R-UI-115)

Settings has eight flat tabs: `settings.paneGeneral`, `providers.title`, `models.usage` (R-USE-01, see [Usage](usage.md)), `settings.paneTools`, `settings.paneSkills`, `settings.paneDictation`, `settings.paneSafety` and `common.about` (General, Models, Usage, Tools, Team skills, Dictation & shortcuts, Safety and About).
Up and Down move focus through the list in that order. There are no
group names, no search box and no line under a tab's name. Each tab is its name, then sections: a small name
over one rounded card (`--panel`) with shared row hairlines, the name left and the control right.
`settings.paneGeneral` holds, in order: `settings.ownerSection` (the owner's picture, name and about me), `skin.title` (theme and language), `agent.title` (the
routines' time zone) and the start-up section (the guide). The interface language and the time zone open one searchable list: the
search line, then a row each with its name, its English name or zone at the right and a check before the chosen one. Telegram, Slack and Discord are no section here: each member's panel
sets them up in its conversation. Older links land on `settings.paneGeneral`: `appearance` scrolls to its section, and
`messaging` and `memory` open `settings.paneGeneral` as it is. `nav.apps` ("Connect apps") stays a dialog of its own from the sidebar (R-UI-111).
This supersedes the About-you grouping and the search notes below.

### Settings cards and Tools provider pages

Tools opens with the Settings header and one Services section. The section uses the same heading and
rounded card as General and Models. Check the five provider rows. On first use in any mode (R-SVC-OFFERS-01),
check that the permission card names Kiwi.com for flights or trivago for hotels and explains the transmitted search fields.
Choose Always, repeat from another member, then revoke the service in standing permissions and check it asks again.
Store pages use ordinary web reading. There is no catalog switch, disclosure or standing grant.
The provider rows have the capability name and the current service or model
on the left, and the switch and the chevron button on the right. While the service is unknown, the
second line describes the capability. A row at rest has the card's fill, and keyboard focus uses the
shared control ring. The chevron or the row opens the capability, and the switch operates independently.
`tools` checks the header, card, aligned rows and neutral state at rest. After hovering a middle row,
it checks the shared `::after` fill reaches both edges. A capability's page header has the back button,
its name with no icon before it and the switch, in the page's bar. Every capability puts its providers under
the Installed heading in one card, with a mark, name and muted status, then the selected check
and chevron. Each provider is a keyboard-focusable button and the capability switch stays in the
header. `tools-speech-providers` and `onboarding-abilities-choice` verify the shared card and alignment.
See [Speech output](conversation.md#speech-output) for provider setup.

R-UI-187 also covers the Models provider and subscription lists and the Team skills package and skill
lists. The `models` and `skill-library-row-lit` scenes check those lists. The provider directory and
model catalog keep their dialog layouts. Add provider opens with the search and grouped cards, and a
role-specific explanation when opened for a restricted role. A search with no matches says so (R-UI-188).
Menus for models, languages, voices and skill access keep
their picker rows.
Safety's vault entries are rows of one card, each with its kind's icon on a tile and a chevron, under a
section label and the filter tabs. The safety rules table aligns actions,
verdicts and right-aligned controls in three columns. The `vault-list` and `safety-rules-icons` scenes
cover those layouts.
About puts the version, Help and license on one rounded card, a hairline between rows.
Only the Help and license icon buttons have a hover fill.
The vault shares its selection rows with group dialogs for import previews.
The first-run ability overview retains its connection rows.

## Team skills (R-SKILL-17)

The Team skills tab lists Plugins first and Skills second, with no heading or card for an empty section. Importing a plugin or several skills puts the package in Plugins. A skill imported by its own link or folder stays in Skills, including after refresh and when reopening a library with an old plugin flag (R-SKILL-44). All rows have the same height, with a description or without one, with a name and at most one ellipsized description line. A plugin's row opens its page through the name, its count with a trailing chevron or the empty space. The lit row fills its card (R-UI-157). The Team skills list has the shared Settings title. A page's bar (`pageBar`, R-UI-182) holds the way back at its left, on the centre line of the dialog's close (R-UI-179), and shows the name only once the head has scrolled away; the head under it has the skills' tile, the plugin name (the only main heading of the page), one quiet line and, at the right, the update state and the red trash; the trash is named `skillLib.removePlugin` ("Remove plugin"), or `skillLib.removeSkill` for a skill alone, and asks in the red dialog (`skill-library-page-remove`). The line under the name of a package gives only its source and version. On both plugin and standalone skill pages the update state stands in the head just before the trash (R-SKILL-42), and a long title wraps before it. An updatable package shows a green check and `skillLib.latest` ("Latest") when the opening check found nothing newer, otherwise the small `skillLib.update` ("Update") text button. A package that cannot update shows neither. Who may use a package and its switch are set on its row in the list only; no page repeats them, and a plugin's skill is switched on its plugin's page, not its own. The description stands in plain words, indented like an app's, over the skill list. Skill rows reuse the list component and have equal heights with one ellipsized description line. A skill's overflow precedes its switch and opens its full description in Details. Right-clicking the skill row opens the same menu (R-UI-44), which also offers `skillLib.remove` ("Delete") for that skill alone (asked in place); an import that left skills out says which and who holds each name. The shared back button, Escape or Mouse Back restore the scroll and row focus. The full description is available on the plugin page and from Details in the overflow. The page starts with `skillLib.plugins` ("Plugins") and then `skillLib.skills` ("Skills"), and `skillLib.import` ("Import") is a small button at the right of the first section's heading, ending where the rows' controls end (R-SKILL-26): it opens the standard dialog in three states with no footer (R-SKILL-26, R-SKILL-28, R-SKILL-38): a dashed drop zone with ONE button `skillLib.choose` ("Choose files") and one line `skillLib.addressHint` ("Or paste a web address") under it (one system panel: on a Mac a file or a folder, on Windows a file, where a chosen SKILL.md stands for its folder, R-SKILL-37; Esc and the × close it while it is idle); the import under way, a progress bar and the step (`skillLib.stepFetch`, `skillLib.stepRead` as "Reading skill 3 / 7", `skillLib.stepInstall`) under a title that names the source, with `common.cancel` as the only way out; and, when what was given is no skill, one sentence that says what it is with `skillLib.another` ("Choose another") and `skillLib.askRaphael` ("Ask Raphael"). No hint about formats anywhere, no chips, no permanent link to Raphael. Who may use a package is the vault's choice (`vault.everyone` ("Everyone") or the characters ticked). Its menu stays short however many characters there are: `vault.everyone` at the top, a search once there are more than six characters, at most six rows in view with the rest scrolling inside the list, and `skillLib.accessClear` ("Remove everyone") at the foot (everyone's access, never a character: `skill-library-access` with 3 characters, `skill-library-access-many` with 25, `skill-library-access-search` and `skill-library-access-clear`). Each row leads with who it names, a character's 20 px face from the roster and, for `vault.everyone`, the team's own picture (its first four faces in one square, Raphael first, as the sidebar draws the team); a ticked row's check stands at its right edge, never at the left (R-UI-174, `skill-library-access`). A character's skills page shows the packages given to it read-only under `skillLib.fromLibrary` ("From Team skills"), with an `skillLib.openLibrary` ("Open Team skills") button to this tab. The core is `skills.library.*` (R-SKILL-15, R-SKILL-16); the shell lets those five methods through `core_call` (`skills.library.convert` asks how a conversion stands).


Every page of the tab (the list, a package's page, a plugin's skill and a skill alone) keeps its bar, with the way back and the title, and the dialog's close at the top while it scrolls (R-UI-182); `skill-library`, `skill-library-open`, `skill-library-skill-page` and `skill-library-doc-alone` lengthen a short page for the test and press the close at the bottom.

While a refresh is pending only its `skillLib.update` button shows it, disabled with the small spinner; the package's other controls wait, and no words say it is updating, on the page or in the list. The owner can return to the list, use other packages or update several at once (R-SKILL-41). The skill-library-refresh scene holds the update RPC open. R-PERF-23 and R-PERF-24 use a synthetic 60-member, 58-skill roster and a blocked file writer to check the core's metadata cache and unrelated RPC latency.
```powershell
npm run look -- skill-library skill-library-row-lit skill-library-open skill-library-refresh skill-library-skill-page skill-library-back nav-side-plugin skill-library-access skill-library-access-many skill-library-access-search skill-library-access-clear skill-library-doc-alone skill-library-page-remove skill-library-import skill-library-import-link skill-library-import-over skill-library-import-chosen skill-library-imported skill-library-import-failed skill-library-notskill skill-library-notskill-file skill-library-notskill-another skill-library-handoff skill-library-handoff-file skill-library-handoff-repo skill-library-handoff-back skill-library-fetching skill-library-importing skill-library-importing-install skill-library-import-cancelled skill-library-failed-needs-files skill-library-needs-files-alone skill-library-failed-git-sign-in skill-library-failed-git-host-key skill-library-failed-git-network skill-library-failed-git-missing skill-library-empty skill-library-plugin-imported skill-library-skipped skill-library-failed-clash-single skill-library-failed-clash-package skill-library-failed-size skill-library-failed-repo skill-library-failed-network skill-library-failed-document skill-library-rename member-skills-library --theme both --width 1120,720,1920x1080
```

The importer (R-SKILL-26, R-SKILL-28, R-SKILL-33, R-SKILL-35, R-SKILL-37, R-SKILL-38). `skill-library` and `skill-library-empty` are the page with Import on its first heading's row. IDLE: `skill-library-import` is the dialog with its dashed zone, its one button `skillLib.choose` and its line `skillLib.addressHint` (nothing at the foot); `skill-library-import-link` has an address typed and the round arrow button inside the field at its end ready (muted while the line is empty); `skill-library-import-over` holds a file dragged over the zone, which is lit; `skill-library-import-chosen` is what `skillLib.choose` gives on a Windows PC (the SKILL.md of a folder `pstack`): the dialog says `skillLib.importingTitle` ("Importing pstack") (on a Mac the same button opens NSOpenPanel, which the look cannot show). WORKING: `skill-library-fetching` holds the import of a Git address open at its first step (the title names the repository, `skillLib.stepFetch`), `skill-library-importing` is at `skillLib.stepRead` ("Reading skill 3 / 7") with the bar at 47 % and presses Esc (nothing happens, there is no ×), `skill-library-importing-install` is at `skillLib.stepInstall`, where `common.cancel` waits, and `skill-library-import-cancelled` presses `common.cancel`: the core is asked to stop the import by its id and the dialog is idle again with the address kept and nothing said. NOT A SKILL: `skill-library-notskill` types a web page address and `skill-library-notskill-file` drops a PDF; the dialog says what it is (a web page, a document) with `skillLib.another` and `skillLib.askRaphael`, and nothing has gone to Raphael; `skill-library-notskill-another` presses `skillLib.another` (the importer again). Only `skillLib.askRaphael` hands it over: `skill-library-handoff` (a web page), `skill-library-handoff-file` (a PDF) and `skill-library-handoff-repo` (an SSH address of a repository of other material) each close the dialog and Settings and open Raphael's own conversation with the typed words already there (the address as words, the file as the message's own chip, the repository by where it was put) and Raphael's first answer: what it found in one short message and its choices as a question card, asked once. `skill-library-handoff-back` goes back to Team skills afterwards: no dialog, no draft, no error, no package. `skill-library-failed-needs-files` pastes a skill that names `actions/how.md` (the text alone cannot bring it): the dialog says so, asks for the folder and offers `skillLib.alone` ("Import the text only"); `skill-library-needs-files-alone` presses it and the text imports as it is. `skill-library-failed-git-*` are the four things a Git address can fail with, each said with the one thing that helps: no key or permission, an unknown host key (run ssh once), an unreachable host (the company VPN) and git missing. Path forms are covered in `core/tests/members/test_skill_local_paths.py`, Git addresses, archives and the hand-off in `core/tests/members/test_skill_git.py` and `test_skill_intake.py`, skills of any structure (the owner's Lazy Mode: an `actions/` folder beside the document, at the plugin or repository root, linked or only named in words; from a folder, ZIP, tar.gz, GitHub repository, folder and SKILL.md link, Git address, chosen SKILL.md and pasted text) in `test_skill_structures.py`, the steps and the cancel in `test_skill_import_progress.py`, Raphael's steps in `core/tests/test_chat_setup_share.py`; the real model path (Raphael really writing the skill), a real company GitLab over SSH, the macOS panel and the owner's own Lazy Mode are not run offline and are reported as unverified.

Importing (R-SKILL-20 to R-SKILL-25). `skill-library-empty` is the library with nothing in it: the importer first and one quiet line. `skill-library-plugin-imported` imports a GitHub link whose four skills share the word `pdf`/`docx`: one plugin that opens on its page at once, for nobody until chosen. `skill-library-skipped` lists the skills an import left out because their names are taken, with who holds each name. The `skill-library-failed-*` scenes each fail an import in its own words, the importer staying open: a clash of one skill (the package that holds it), a clash of a package (the package that holds it and the one that brings the other), a size over the guard (the file and the limit), a repository that is not there, a GitHub that cannot be reached and a document with no description (its file and line). `skill-library-rename` is a pack skill's page with its title as a field and its pencil beside the trash and switch. The mapped sources and what each does are in `core/tests/members/test_skill_github.py`, `test_skill_references.py`, `test_skill_plugin_sources.py`, `test_skill_groups.py`, `test_skill_rename.py` and `test_skill_import_limits.py`; a source added to the importer adds its case there.

```powershell
npm run look -- profile appearance dictation tools safety models about settings-owner appearance-menu work-messaging-setup --theme both --width 1120,720,1920x1080
```

`settings-shell` checks the pane order and refuses group names, the search and a line under a tab's name on every settings scene, and that the close stays at the dialog's top right while the page scrolls (R-UI-179, R-UI-182).

The dialog's one form: 904 x 704 px (less in a small window) with 20 px corners, the list of pages 217 px wide behind a hairline, and one close, `.modal > .modal-x`, that belongs to the dialog and never to a page (R-UI-179). A page starts with its name at 22 px; once that has scrolled away `.modal-bar` comes in, a 52 px bar with the name in the middle (`scroll-marks.ts` sets `data-scrolled` on `.modal`). A page reached from another has `pageBar` instead: the way back, the name, the page's actions. A section's name starts where its card's words start (`--card-pad`, R-UI-172). `settings-shell`, `settings-alignment` and `content-width` measure them.

## Signed updates

Time zone keeps its owner row. Under it General has the next-message switch and the
`settings.memoryBackground` ("Review memory in the background") switch (`memory_background`, R-MEM-17), whose help says the work runs on each
member's own model. Updates show in the sidebar only; About shows the version and no update control.
The sidebar's release row stays hidden during background checks and downloads. When a release can be installed, it centres
the download icon and `update.restart`. Pressing shows the same icon and `update.updating` in a disabled pill.
Both states use Raphael's blue for the outline and icon, and the normal text colour for the words.
Waiting and error rows have the ordinary border. The row is one 30 px line of 13 px words on a hairline (half a pixel on a
dense screen); a longer line ends in …, and an error, in the quieter text colour, gives its full text in the tooltip.
About lists no release notes. A download keeps going while bytes arrive and fails after 60 s with none (`download_while_moving`).
Waiting for members keeps the cancel control in place.
Screen readers also hear the version. The collapsed sidebar shows the blue download icon alone.
A newer database starts the update by itself on its startup screen (R-START-08).

```powershell
npm run look -- sidebar-update settings-owner about --theme both --width 1120,720,1920x1080
```

Raphael downloads its updates with no setting. A minute after it starts and every five minutes after that the shell checks
https://github.com/Jheng-Kai/Raphael/releases/latest/download/latest.json and downloads a newer signed version; the sidebar then shows
Restart to update, and only that press installs it, as soon as every member is idle, opening again. A scheduled check never installs;
the startup screen's update for newer data is the one that needs no press (R-START-08). A desktop app gets no push from the release feed, so the five-minute check is how a release reaches it.
About names the version once, at its top, with no update section, switch or releases-page action.
The release-assets test rejects the former owner in updater configurations and publication.
Release verification also covers both owner updater keys, neither key and either key alone.
With both keys the Windows builder signs the installer and the Apple silicon builder verifies the signed .app.tar.gz
archive and the version inside the app. Publication assembles their windows-x86_64 and darwin-aarch64 entries
in one latest.json. Otherwise one warning accompanies
the verified installer, notices, BUILD-INFO and checksums, with no .sig or feed. The disabled
mode uses a small config override and records its reason in BUILD-INFO. Publication reads the
checked version job output in both modes. Signed mode refuses missing or malformed signatures
and a mismatched trusted-comment version. These offline contracts do not prove a CI build or
GitHub publication. Without a compiled public key the native check returns before contacting the feed, and only the
newer-data startup screen offers the releases page.
An update fetches only the pieces of the app's files that this copy lacks and swaps the changed files with no installer window
(R-APP-UPDATE-02, `update_files.rs`; the release side is `scripts/make-update-pack.mjs`); the whole installer stays the way
whenever that cannot be done, and the first version that knows this still arrives by the whole installer. The offline tests cover the pieces, the swap, its undoing and the fallback;
`verify-windows-install.ps1` makes the pack from the installed app and checks that uninstalling removes files an update added.
A real swap with a restart on Windows and on a Mac is a native check.
Checks go on even when a download is ready; a newer signed download replaces it only after it passes verification.
A check or press with a ready download looks for a newer version first and uses the ready download if checking or
downloading fails. The selected download is verified again before installation. Active or waiting members defer
the installation until idle, keeping the selected download; the sidebar row's cancel keeps the current version
until the next check. An unknown roster defers installation. A core that refused a newer database
starts no members, so that startup screen installs at once, with a hopping slime and one line, and reports
a current version, an unavailable updater or a failed check in one line with one action. On a Mac the updater replaces the app bundle and
the shell requests a restart. The signed artifact must include the manifest's version. One startup receipt
reports the installed version when the main page is visible; hidden startup retains the receipt.

Selected look for the updater: sidebar-update, start-newer-data, about, profile, chat, attachment-limits and
attachment-too-large; zh-TW, both themes, 1120,720,1920x1080.
Judge must use this same run and external references. Fake fixtures do not prove real
GitHub releases, native asset ranges, upgrade restart or one-shot persistence.

Targeted checks: updates, attachment-stream, settings-view, agent-attach,
chat-composer, attachment-media, architecture and catalog Vitest; memory service
and attachment upload/readers pytest; release-asset tests with a temporary generated key.
Offline Rust: cargo fmt --all -- --check; cargo test --offline --locked;
cargo clippy --offline --locked --all-targets -- -D warnings; vendored listener unchanged.
Use the official updater 2.14.1 recorded in Cargo.lock; populate the private Cargo cache
from an authorized fetch before running offline. The fake-feed test covers a valid artifact,
tampered bytes, an empty signature, an inflated version with an old signature and an older
release. The ready-download tests cover replacement after verification, same-version checks,
fallback when verification or the feed fails, and the selected download during waiting and
installation. These tests generate temporary signing keys and never execute an installer. MSVC embeds
the shared common-controls v6 manifest in both the app and library unit-test executables.
No private key belongs in source.

## Settings merge consumers

General keeps the owner profile in About you. Tools and Safety retain their shared scope; legacy agent
links resolve to Tools.
Computer search opens that member's panel. The virtual machine dropdown, in the member's settings, opens
the SSH editor, with host checks and copyable repair commands.

```powershell
npm run look -- desktop-host-local desktop-host-error settings-owner --theme both --width 1120,720,1920x1080
```

## Project folder management

The composer owns the remembered folders and the member's selection. With remembered projects in the fixture,
`project-folders-settings` checks that General contains no folder section, add action, removal action or help sentence.
See [Daily work](daily-work.md#native-project-folder-choice) for picker and removal checks.

```powershell
npm run look -- project-folders-settings --theme both --width 1120,720,1920x1080
```

The owner's avatar is part of the account/profile section.
Use the existing presets or file picker and drag/zoom crop dialog. A bounded 192px
WebP is stored in the existing owner_photo setting. Sidebar account footer and all
owner messages share the same face and owner_name, with a person-icon fallback.
The footer opens account settings; connected apps live only in Connections.


Models in use includes one Quick questions row directly below Raphael's answer.
The model uses the shared dropdown (the maker's mark and the model's name) and chooser, with the shortcut's
purpose, the provider and the price on the left, or above the dropdown at narrow widths. An empty quick model displays and inherits the answer
model. Quick effort is chosen inside the chooser, in the same effort row as the answer
model's (never a separate control beside the dropdown); a newly chosen
model starts at low, and under `chooser.same` ("Same as answer") the row is the answer model's. The core
still saves the quick model and its effort apart (`quick_model`, `quick_effort`).
API effort metadata and CLI effort mappings follow their existing catalogs. Every effort
list displays none, minimal, low, medium, high, xhigh, max, followed by unknown efforts
in their catalog order; chosen and default efforts keep their existing meaning.
Cleanup does not consume a chosen effort: its chooser has no effort row or footer effort,
and saves the bare model reference without ?effort=. The core's catalog policy decides it.

```powershell
npm run look -- quick-model-menu quick-effort-menu quick-model-selection --theme both --width 1120,720,1920x1080
```

## Sub-features

Owner profile/preferences, themes, models/providers, dictation, assistant,
messaging, data management and About. Usage and MCP have separate maps.
A connected subscription account's card has one action, the unplugged plug (no ⋯, never a trash): it asks in the quiet
dialog (`confirm.disconnectTitle` ("Disconnect Codex?"), that signing in again is needed, `common.cancel` and a red primary `brains.disconnect` ("Disconnect")), and confirmation disconnects a CLI only
inside Raphael, removes its models, and leaves a framed Connect action. Reconnect reuses
an existing CLI login. Caption controls fill their cells with the ordinary hover and pressed colours (R-UI-16). Look checks glyph contrast and keyboard focus.

Cleanup and answer JSON calls accept models with reasoning off, no reasoning setting or
mandatory reasoning. Calls read the cached catalog: off, omitted or minimal/low/first listed
effort respectively (low if unlisted). Explicit answer efforts stay. The picker uses core
role usability; structured output and max_tokens remain required.

Model choosers for answers, cleanup, speech and vision share one list of rows with no
borders, 1 px apart; a check at the right end alone says which row and which source is chosen (the source being
read keeps the list's fill, and the row for the answering model is a row like the sources). The source's name and
line head the models. Local speech models show languages, size,
notes and download state; choosing a row only previews it until the fixed footer's action
is used. Keyboard focus is visible, and metadata wraps inside narrow panes.

`providers.add` ("Add a provider") is a directory: its rows have no card and no outline, a soft fill only under the pointer,
and a connected one says so with a quiet grey word.

## How to get to it (user POV)

Open the sidebar account footer, then a settings pane. `settings.paneGeneral` has the owner's name and about me with the
shared avatar picker, and under `skin.title` one theme dropdown and the interface language. Use presets or
upload and crop an image; the resulting face appears on the footer and outgoing messages.

## Driving it with look

```powershell
npm run look -- profile appearance appearance-menu appearance-keyboard models dictation tools safety about theme-clarity --theme both --width 1120,720
npm run look -- sidebar sidebar-search sidebar-group-avatar-pair sidebar-group-avatar-four chat appearance appearance-menu appearance-keyboard desktop-takeover-owner dictation-dictionary theme-clarity --theme both --width 1120,720,1920x1080
npm run look -- appearance --theme both --width 1120,720,1920x1080 --locale ja
npm run look -- chatgpt-signed-out chatgpt-signed-in chooser-chatgpt-signed-out chooser-chatgpt-signed-in chooser-claude-models chooser-claude-older cli-account-disconnect-ask settings-cli-no-right-click cli-account-disconnected cli-account-reconnected window-hover-minimize window-hover-maximize window-hover-restore window-hover-close window-hover-modal --theme both --width 1120,720,1920x1080
npm run look -- model-choices-answer model-choices-cleanup model-choices-stt model-choices-local model-choices-local-selected settings-local-stt --theme both --width 1120,720,1920x1080
```

Speech to text on this PC (`settings-local-stt`, the fixture flag `localSpeech`, R-MODEL-07) reads the local model's name in its dropdown with no mark, and `picker.tabLocal` ("Local") under the row's name: the
cloud model kept for later lends it neither its name nor its maker's mark, and the name lines up with the other unmarked choices.

Claude Code's tab of the chooser (`chooser-claude-models`, R-MODEL-04) lists what Claude Code
says and knows: its own four first, in its order, then the older models its program still runs,
each name with its version and each row the exact model id (`cli:claude:claude-opus-5-5`), made
and sized as a Codex row (`chooser-claude-style`); `chooser-claude-older` scrolls to the oldest. Inspect that every name is whole at 720 wide.
The fixture is the shape of the core's answer, with aliases on the four current rows.
`model-choices-answer`, `model-choices-cleanup`, `model-choices-stt` and `quick-model-menu` also run `price-parts` (R-MODEL-06): a price never breaks inside one of its parts.

Keep pane/theme PNGs; inspect wrapping, focus, scroll access, active selections and
dropdown/popover contrast. Use `--locale en` and `--locale ja` for translation work;
raw-key checks do not prove translation quality. Extend scenes through change/reopen
for persistence. Native provider/model, messaging, import/export, autostart and data
deletion need isolated real journeys and observable side effects.
R-CLI-SIGNIN-11/12/13. Verify an inherited key leaves a subscription selected. With only an API key,
the Claude and Codex rows disclose metered billing before Connect. The model appears only after Connect.
Replace the key or disconnect and check that Connect is required again. An unknown status has its own wording.
On Mac, Connect or an explicit retry reads the login shell again for missing CLI variables. No token appears
in diagnostics, member commands or the window. Offline coverage is in `cli-brains.test.ts`,
`test_cli_sources.py` and `macos/shell_path.rs`. Real profile and account checks are separate.
CLI credential cleanup and persisted disconnection are covered by temporary-home core
tests; look drives the real account menu through the existing IPC boundary. Check all
caption hover images at full size and keep the driver's centering, margins, transparent pressed,
tooltip, focus and close-contrast assertions. Native OS minimize/maximize/close and a real
CLI login remain separate checks; never log out the user's shared CLI account.

The model-choice scenes open Models, then its answer, cleanup or speech
picker. Speech's local source uses the shared synthetic catalogue, including models
that are not downloaded. Rendered checks reject native outset borders, touching rows,
clipped metadata and overlapping footer actions, reach the last model by scrolling,
and ensure selecting a local model neither downloads it nor saves settings.

Safety-rule editing/deletion and always-allowed app removal use each row's overflow
menu (R-UI-11).

## Gotchas

The theme resolves system/light/dark. There are no skins; a saved skin value from an older build is ignored. Contrast
tests cannot prove every rendered combination. Native settings/provider responses
are fixtures. Profile is reached through Settings, not through a separate owner menu. Keep
destructive native steps within task authorization and disposable test data.

## UI audit regression coverage

Settings headings omit repeated purpose subtitles (R-UI-02). Model chooser source
actions retain an 8px gap below the list, including a scrolled full list. The selected
source scrolls fully into view when opening or switching sources (R-UI-01).

## Switching the whole window language (R-UI-14)

Dictionary translates its current template, which has no subtitle.
Locale listeners are isolated so a broken surface cannot reject the device setting
or stop settings navigation, sidebar/drawer, pages or notices from refreshing. Failures
are diagnostic warnings, never owner error toasts. Transient menus and closable shared
dialogs dismiss on a locale change; reopening builds their current-language snapshot.
Persistent surfaces use their existing locale listener or redraw on entry.
The avatar crop dialog translates in place and keeps its current crop; an image
lightbox closes so its translated actions are rebuilt on reopening.

```powershell
npm run look -- settings-language-en settings-language-ja settings-language-zh-TW --theme both --width 1120,720,1920x1080
```

Each journey selects the language through Settings, walks every settings pane, main
page and dictation subtab, then inspects visible UI strings against all
three catalogues. Authored names/documents/backend prose stay in their original language.
A locale-listener warning, console error, error toast or stale interface label fails.
Regression coverage: `i18n/i18n.test.ts` and `pages/locale-switch.test.ts`.

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.

## Pane alignment

Every settings pane fills the dialog up to its body margin (R-UI-45): its header, toolbar,
lists and grids share one left and one right edge. Settings list padding is removed at the
pane boundary, so each pane retains aligned controls. The rendered alignment
check also covers connected-app headers, search tools and rows.

Header actions themselves share that right edge, with no 32px inset.
Compact panes with header actions reserve vertical clearance below the corner
Close button. settings-alignment compares control bounds as well as containers
and rejects overlap with Close.

## Concise settings copy

Profile, dictation, appearance, models, data and messaging use settings-concise to reject helper paragraphs. Model row labels and prices remain, while narrow rows stack their picker below the label/price. Telegram retains BotFather and the token field. Appearance/skin have no subtitles.

## Models without a price note

Models omits the reference-price helper paragraph while retaining price/subscription information on each purpose row. Catalog failure remains an essential error. settings-concise rejects the redundant price note in the normal Models fixture; models-responsive retains the stacked narrow-row contract.

## Acceptance fixes

The quick-model-row check follows rounds 6/7 and R-UI-02: its localized row label
says Quick questions, its shared picker shows model/source, and its price remains
visible. No helper paragraph is required or permitted. The affected matrix is
models, quick-model-menu, quick-effort-menu and quick-model-selection, both themes
at 1120,720,1920x1080. The audit regression rejects a generic Model label.

## OpenRouter selection identity

The shared chooser can save an answer/member API reference with `?effort=`;
quick questions retain a bare model plus separate `quick_effort`. Core validation,
catalog refresh, capability/context lookups and prices use the catalog model identity.
The provider router sends that bare model and maps a selected effort to OpenRouter's
`reasoning.effort`. An explicit `@openrouter:` alias is canonicalized at settings save.
Only reasoning models with supported metadata offer effort; non-reasoning choices
have no effort controls. Cleanup keeps its existing bare-reference contract.

Affected look scope: models, model-choices-answer, quick-model-menu,
quick-effort-menu, quick-model-selection and member-brain-saved, both themes at
1120,720,1920x1080. Native `model-picker` uses an isolated SQLite cache seeded from
a real public catalog response (`RAPHAEL_NATIVE_MODEL_CATALOG`) and exercises
save/reopen/next-turn routing for answer, quick questions and a member. Its provider
is fake; HTTP-body tests separately assert the exact model/reasoning payload.
Neither check is paid OpenRouter acceptance. See the shared look README for launch.

## Hairlines on what stands apart (R-UI-162)

What stands on the page by itself is one step lighter than the page, in both themes, and wears a hairline a shade off its fill: `--rise`
(white in the light, `#1f1f1f` in the dark) with `inset 0 0 0 1px var(--edge-rim)` (`#ebebeb`, `#2b2b2b`). That is the header's name
pill, the round header buttons, the sidebar's search and plus, the page, peer and task pills, the Connections pill in the list (bare on the
rail), the cards of the right panel and of Raphael's ideas and tasks, and the composer (`--composer-edge`). The pills over a conversation
have the composer's soft shadow. The right panel stands on the conversation's own colour. A fill inside another surface wears none, but for
the composer's rounds (`--float-ctl` with `--key-edge`), and a member's reply keeps the faintest hairline (`--wash-soft`). Menus, dialogs,
cards and buttons have their own edges (R-FLOAT-01, `--edge`, `--btn-edge`); rows, tabs, chips and status pills have none, and of a plain
row of tabs only the chosen one has a fill (R-UI-202).
`edges.test.ts` holds the tokens and the rules; `chat`, `conversation-share`, `details`, `sidebar`, `sidebar-rail` and `composer` show them.
The research behind the values is local (the owner's references), never in the repository.

## Theme and clarity

The theme dropdown in `settings.paneGeneral` uses the shared sel/openMenu component, with
system/light/dark; the interface language is the row under it in the same card. There is no
preview gallery or skin grid.
Black uses neutral near-black surfaces, white accent/primary controls, neutral selection,
focus and chart tokens; only semantic status and external service art retain colour.
Default keeps its blue surfaces/accent, with neutral readable secondary text. The actual
conversation has no radial gradient. theme-clarity records computed root/conversation
opacity, filter, backdrop and background; appearance-settings checks the shared row card.
check-palette covers default/light, default/dark and black/dark, including chart marks.

Run the full two-theme, three-size look matrix once, plus the black
representatives above.

Native `appearance` drives all three theme choices at 1120,720,1920x1080, checks the real shared dropdown and confirms black in the production settings store.


## Settings by purpose

This owner decision supersedes the former Settings > Raphael pane and its earlier
scene names. General owns the owner profile and weather city.
Dictation & shortcuts groups dictation, paste, cancel and Ask Raphael shortcuts.
Tools owns shared search, page reading, images, PDFs and their keys (no voice service);
Safety owns shared safety rules, local command policy and always-allowed apps. Each rule's row has a pencil that edits it
and a trash that asks in the red dialog (`confirm.deleteTitle`, "Delete <rule>?") and deletes it at once, with no `ui.001` ("Undo") toast; no ⋯.

```powershell
npm run look -- safety-rules-icons safety-rule-delete-dialog --theme both --width 1120,720,1920x1080
```

Navigation groups are Basics, Team, Integrations and Account. Every pane retains
its localized purpose as explicitly requested by this brief (a scoped R-UI-02
exception); Tools and Safety explicitly apply to every member.
Legacy pane `agent` resolves to `tools`; setting keys, RPCs and stored values stay
unchanged. Every member's draft
preference switch is the first row inside the same grouped resource card as
Skills and Commands.

The member's Computer settings have one dropdown that includes Local and the saved SSH alias for
Docker. The SSH editor saves `computer_ssh_alias` and rejects invalid aliases
before storage. It shows remote connection errors contextually and checks the host
on an explicit press. When a local Docker installation is missing, the Docker
choice offers the existing ask-Raphael action. Settings searches for computer
location or remote close Settings and open the computer panel.

Selected scenes (synthetic zh-TW, both themes, 1120,720,1920x1080):
profile, settings-owner, appearance, dictation, tools, safety,
models, connections, about,
local-command-settings-gone,
menu-settings-redraw, missing-vision, missing-search, missing-search-repair,
speaker-draft-chief, speaker-draft-member, speaker-draft-profile,
desktop-host-local,
desktop-host-remote, desktop-host-invalid, desktop-host-error, desktop-install,
desktop-panel, desktop-viewer, desktop-absent, panel-no-computer.
The Tools speech provider chooser and OpenAI page are mapped under [Speech output](conversation.md#speech-output).

Compare General/Tools/Safety rows with Appearance, the SSH input with General's
city and the computer dropdown with Appearance's select, the grouped draft row across both members,
and the state row below the computer preview. Inspect all
contact sheets and relevant full-size panes/popovers at matching sizes/themes.
Focused tests: settings-view.test.ts, settings-providers.test.ts,
agent-settings.test.ts, agent-members.test.ts, member-details.test.ts, services.test.ts,
computer-location.test.ts, desktop-viewer.test.ts,
missing.test.ts, missing-consumers.test.ts, timeline.test.ts, group-chats.test.ts,
mcp-proposal.test.ts, nav-history.test.ts and the shared look audit test. tsc and these targeted tests run without the waiter. The selected look matrix
calls the waiter once and proceeds on clear or timeout. The final frontend verify
is deferred to the integrator at merge. Native Docker, SSH, audio and persistence
remain separate acceptance. The unit forbids network
and paid APIs, so subscription/API judge is SKIP; local visual review still applies.

Completed work detail also preserves the existing missing-service notice and repair
button from persisted steps, including turns with action events. The missing-search
and missing-search-repair scenes cover the real work section and shared Tools form.
The language audit treats typed synthetic values as owner data while continuing to
reject untranslated control labels. The missing Docker scene verifies that the
setup action stays plain text under the pointer.

The SSH editor uses one shared inset and a full-width field. Its scope is stated
once. The desktop-host-remote, desktop-host-invalid and desktop-host-error scenes
run host-settings-layout, checking that the visible text and the field share a
left edge within 1px. The desktop-host-local scene checks the current entry in
the computer dropdown. Run the four host scenes plus desktop-panel in both themes
at 1120,720,1920x1080.


## Shared owner vault

R-VAULT-01..05: Settings > Safety contains Vault. Entries have login, contact or
card kinds, counted list filters, a label and a one-line owner hint. The vault is the whole
team's (R-VAULT-08): every entry, program key and the Composio key reaches every member, with
no member choice and no switch, on a new entry's page, an entry's page, an import or a row.
The counted filters browse records; they are not setting-value controls.
Use the shared fieldHTML and openMenu. A field with its label above it
has no placeholder; the label names it. Nothing in Safety is a box to tick (R-UI-174): the
rows of an imported file's preview are the group dialog's kind (`.room-row`, one button with
`aria-pressed`), an entry's label over its site and the round check at the right edge, all
chosen at first; the check alone says a row is chosen, no row is filled at rest and the pointer's wash is the
only ground, and the two lines are a list's (20 and 18 px). `vault-import-preview`
leaves one entry out with the pointer moved away, so the picture shows both states as they stay.
Each entry is a row of Team skills' kind: its name over its site and hint, with nothing at its
right, so the words run up to the chevron before they are cut. No row has a ⋯, and Settings has no right
click (`settings-no-right-click`). Pressing the row opens the entry's own page in Safety's place
(`vault-entry-page`): the way back and its title, its trash and the dialog's close on one row; every value as saved,
masked, with an eye that shows it and hides it again (`vault-edit-values`); the owner deletes a value, types the new
one and saves, and the whole set is sent exactly. The trash asks in the red confirmation dialog of a member's deletion
(`vault.removeTitle`, "Remove <name>?", `common.cancel` and a red Remove button) and only its red button removes (`vault-entry-remove-dialog`). `vault.save` ("Save") stands at the bottom right of the page's fields (R-UI-198), and the header with its way
back, trash and close stays at the top as a long page scrolls (`vault-save-in-sight`); leaving the page with a change not saved, by its way back, a step back,
Escape, the close or another pane, asks `vault.unsavedTitle` ("Save your changes?") with `vault.discard` ("Don't save") and `vault.save` (`vault-unsaved-dialog`).

Every entry's private values can be changed on its page (R-VAULT-07). A saved Composio key is the vault's first key,
the whole team's, and its page is the key alone, as saved and masked (`vault-composio-key`, `vault-composio-edit`,
R-CONNECT-05).

```powershell
npm run look -- vault-list vault-filter vault-entry-page vault-entry-remove-dialog vault-save-in-sight vault-unsaved-dialog settings-no-right-click vault-new-login vault-new-contact vault-new-card vault-import-preview vault-card-permission vault-edit-values vault-composio-key vault-composio-edit calm-thread --theme both --width 1120,720,1920x1080
```

Selected scenes: vault-list, vault-filter, vault-entry-page, vault-entry-remove-dialog, vault-save-in-sight, vault-unsaved-dialog, settings-no-right-click, vault-new-login, vault-new-contact,
vault-new-card, vault-import-preview, vault-card-permission,
calm-thread on the merged thread layout. Run both themes at
1120,720,1920x1080. Inspect all contact sheets and each new scene at light 720
and dark 1120. Compare fields, dropdowns, list filters, row menus and permission
cards with existing consumers at the same dimensions.

VaultEntries keeps only metadata in SQLite. Values stay in Windows Credential
Manager. Migration 63 preserves every legacy computer_logins reference and its
member grant without reading or rewriting a credential. CSV file input sends
selected owner file bytes to an in-memory, ten-minute preview; previews return
labels/origins only. Confirmation imports only checked entries, once; cancellation
discards the preview. Chrome and 1Password login column variants are supported;
non-HTTPS, malformed or non-login records are counted as skipped. The source is
never copied. Partial credential-store failures report counts and require a fresh
preview; inspect the list before retrying.

The curated computer catalog adds vault_entries, fill_contact and fill_card.
Members see opaque IDs, kinds, labels and hints, choose by hint and ask the owner
if two fit. Value reads recheck member access and HTTPS origin before each input;
driver echoes, exception details and screenshots stay private. Card use is firm
T3 in every mode with no Always option, names merchant/amount/label, and persists
a computer action hold before the first field. Only explicit owner completion of
a payment takeover clears it; navigation, scripts, batched actions and restart
do not. An interrupted payment may therefore require a fresh private payment
takeover, even after restarting the core.

Offline checks: tests/computer/test_vault_entries.py, test_login_vault.py,
test_login_visibility.py, tests/agent/test_private_login.py, background question
and snapshot consumers, frontend vault.test.ts and settings-view.test.ts. Tests
use only fake keyrings and browsers. Real OS persistence, native file selection,
real merchant pages, subscription judgment and live model choice remain separate
acceptance. This unit explicitly skips full verify/core suites and forbids network.

Payment permission cards deliberately show their merchant, amount and label in the
shared card body without disclosure, and omit Always. Other permission cards keep
their existing disclosure and policy. Vault kind filters use the same segmented buttons as History and Dictionary.
Tab reaches each counted button. Space or Enter presses it and leaves focus there (`vault-filter`).
In `vault-import-preview`, refresh Settings after excluding an entry. Its check stays off and it is
absent from the confirmed import. In `vault-edit-values`, delay Save and then fail it. Fields and
Save are disabled until the error appears, when the same values are editable again.
Check that a selection in the field returns unless the owner moved focus during the save.


## The Keychain is asked once, and a Deny stands

R-PRIV-KEYCHAIN-01. Every secret (the model keys, the service keys, the plugins' and apps' secrets, the
vault, the members' sign-ins) goes through `core/src/raphael_core/keychain.py`; `CredentialKeyStore`,
`CredentialVault` and `ProviderCredentialStore` are its stores. With the macOS Keychain a "has key" (Settings,
the model lists, Connect Apps, the services, the self check) reads the item's attributes only and asks nothing;
a secret is read when it is used, once in a run; a Deny stands until `keychain.askAgain` ("Ask again") or a new start. The core sends
`keychain.refused`; the shell passes `MainEvent::KeychainRefused` and lets the window call
`keychain.ask_again`; Settings › Models shows one line at its top with `keychain.askAgain` (`keychainNote`), never a toast. On Windows every
call goes straight to Credential Manager, which never asks.
On macOS the secrets live in `secrets.bin`, sealed with one master key item, and old items move on first use (R-PRIV-KEYCHAIN-02).

```powershell
npm run look -- keychain-refused keychain-asked --theme both --width 1120,720,1920x1080
```

`keychain-refused` opens Settings › Models, replays the shell's event twice and checks one line with the exact words,
its status role, its place above the models, its one button beside or under the words, no toast, and that
nothing is asked again before the press. `keychain-asked` presses it: the core is asked once, the line goes and nothing more is said (R-TOAST-01).
It says no word after it. The core's door has pytest (`core/tests/test_keychain.py`), the toast vitest
(`settings-providers.test.ts`), the shell's pass-through cargo (`commands.rs`). The real Keychain's attribute
read is not reached by any test: it was checked by hand on a Mac with the Keychain's user interaction turned off,
so no question could be shown.

## Attachment root and Office expansion security

R-SEC-FILES-01/03: core/tests/services/test_reader_security.py verifies attachment read,
save and chunk-upload admission against a redirected storage root and limits repeated
XLSX shared-string output before allocation/join. Keep the existing upload, text/Office,
PDF/media, vault and memory suites in the affected core scope. Existing size limits,
opaque IDs, owner CSV preview and private-fill consent semantics are retained. No UI
change means no local look/judge run; OS vault and native file opening are unverified.

## Owner-only persistence and bounded native logs

R-SEC-DATA-01 and R-SEC-LOG-02: tests/test_storage_security.py uses temporary folders
for owner-only DACL verification, fail-closed ACL errors and five-version migration
backup retention. Include tests/test_paths.py, memory/test_files.py and app startup
consumers. Never infer a real owner data migration from these isolated tests.
Rust core_stderr tests cover credential forms, overlong lines, UTF-8/EOF and benign
diagnostics; run cargo test --locked offline with a worktree-local target directory.
This changes no Settings markup or navigation and adds no look scope.

## Settings and Connect Apps, small fixes (R-UI-150 to R-UI-153)

`owner.about` ("About me") has no drag handle, is four lines at rest with the rest folded, and grows while written; the about tab's mark and name select nothing;
Safety has no computer-operation section; a connected app's check mark with `conn.tab.installed` ("Connected") is inside the row's one button in Connect Apps.

```powershell
npm run look -- settings-owner settings-owner-about-typing settings-owner-about-rest settings-about-brand local-command-settings-gone connect-apps connect-apps-connected-hover connect-apps-row-hover connect-apps-connected-rows --theme both --width 1120,720,1920x1080
```

What a plugin or a skill is made of and where it lives (R-SKILL-29 to R-SKILL-31). A plugin of any maker (Claude Code, Codex, Cursor, a marketplace, a bare layout of commands and agents) is kept whole from a folder, ZIP, tar.gz, dropped files or a GitHub link: `core/tests/members/test_skill_layouts.py` has a fixture for each layout and each source, with a binary and a three-megabyte asset byte for byte; a source added to the importer adds its case there. The library is one folder, and the Docker computer binds it read-only at `/home/cua/skills` (`core/tests/members/test_skill_one_folder.py`, `core/tests/computer/test_skill_library_mount.py`: the container's mounts hold the library's own folder and no file is copied in). What a model is told of a skill's files, in the computer it works in, is in `core/tests/members/test_skill_disclosure.py`; the lean conversion of files and text (one model call, no tools) is in `core/tests/members/test_skill_convert.py`. Not run offline and reported as unverified: a script of a skill run by its guest path in a real Docker computer, and a real model writing a package.
