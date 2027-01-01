# Agent and external-input security boundaries

This map covers the offline core security review in `u-sec2`. It adds no UI,
navigation, RPC, credential store or parallel execution engine. See the handoff
report `.fold/report.md` for red/green evidence, exclusions and owner decisions.

## Contracts and regression checks

| Boundary | Behavior | Existing verification entry |
| --- | --- | --- |
| Telegram, Slack and Discord (R-AG-14, R-BATCH-04, A-12) | At most 64 pending switchboard tasks; overflow is dropped. Recheck the current allowlist after waiting for a chat, after attachment download/transcription and before sending the answer. Revocation prevents queued work and delivery of an in-flight answer; it does not undo an already dispatched model/tool call. | `core/tests/messaging/test_switchboard.py`: revoked-chat, attachment-revocation and incoming-flood tests; `core/tests/messaging/` |
| Webhooks and tunnel probes (R-RT-03, A-05/12) | At most 64 admitted clients; excess clients receive 503. Recheck the vault secret after reading the body. Probe HMACs bind a separate purpose and single-use nonce and cannot authenticate a normal delivery. Deliveries have a persistent 24-hour replay cache, capped at 16,384 hashed keys / 3 MiB. Duplicate deliveries receive 409; capacity, corruption or persistence failure receives 503. Existing exact-body HMAC and Sentry/PagerDuty Bearer recipes remain supported. | `core/tests/members/test_webhooks.py`: rotated-secret, excess-client, external-probe-replay, recipe delivery-ID, headerless replay, restart and capacity tests |
| Signed delivery timestamps (R-RT-03, A-12) | Optional `X-Raphael-Timestamp` contains Unix seconds and is signed as `HMAC-SHA256(secret, b"raphael-webhook-delivery\x00" + timestamp + b"\x00" + body)`. Reject timestamps outside +/- 5 minutes. Adding an unsigned timestamp to a captured legacy body signature is refused. Native provider signatures stay at the trusted recipe forwarder; relayed `Sentry-Hook-Timestamp` / `X-PagerDuty-Timestamp` require its Bearer authority and the same age window. Do not infer delivery age from an event's occurrence time. | `core/tests/members/test_webhooks.py`: signed timestamp window, forwarder timestamp and captured-signature timestamp tests |
| Store catalogue freshness (R-STORE-02, A-12) | Store import needs a signed index revalidated within seven days, before and after package download. Persist the verification time; online 304 revalidation renews it, loading a disk cache does not. Older or legacy caches still support browsing/preview, but adding asks the owner to connect to confirm the template has not been revoked. Local file imports are not affected. | `core/tests/members/test_member_catalog.py`: seven-day boundary, restart/legacy cache, 304 renewal and post-download age tests, all with a fake clock |
| Managed MCP HTTP (R-MCP-CHAT-02, A-05/12) | Stop reading after 2,000,000 wire or decoded bytes; gzip inflation has a bounded output allocation. Advertise gzip only; accept identity/gzip and refuse unsupported or malformed encodings. Close an oversized stream before its remaining tail is read. Custom MCP's SDK transport is not affected. | `core/tests/test_connectors.py`: oversized-response, gzip-inflation and bounded plain/compressed-result tests |
| Google OAuth callback (A-05/12) | Wrong host/state or malformed unauthenticated callbacks do not consume the owner's login. Claim the single-use callback only after validating method/path/host/state; a later valid callback can complete. | `core/tests/test_connectors.py::test_google_callback_without_authority_cannot_consume_the_login`; in-memory streams and a fake server, no socket |
| Exact owner approval (R-AG-MGMT-01, R-AG-MGMT-02, R-AG-MGMT-03, A-03, A-04, A-12) | Keep current-primary private-interactive authorization and exact-action single-use approval, including firm destructive management under bypass. No new authority is granted by this change. | `core/tests/agent/test_gate.py`; `core/tests/members/test_management.py`; `core/tests/architecture/` |

Outside content, then an outward call (R-AG-36). Outside the `chat.modeBypass` mode ("Allow all"), a turn or task that has read outside content (a web page
or search, what a connection's read-only tool returned, an attachment, the computer, a colleague's answer, a request another
member handed over, the event that started a routine) asks before its next call of a connection's tool that its server does
not mark read-only, whatever the tool's tier. What was read is told from the turn's or task's steps (`ToolGate.read_outside`,
the persisted-turn detection of `tainted_turn` less the calls that change something), so writes in a row ask nothing new. The
gate marks the screening of that call (`ToolGate.screen_action`) in the conversation (`AgentService._screen_call`, which a
CLI brain's Raphael tools also go through) and in a background task (`TaskRun._screen`); the existing card or question
carries the reason line `outside_read` in the interface language, and the yes is bound to the call's digest as every card's
is. No model and no rule takes part, so it holds with screening off. A task that cannot wait (a room's) refuses the call. Every
member's session is taken to hold private data, so outside content alone sets the condition. Raphael's own servers (local
commands, which already ask after outside content, the owner's files, the member's computer, media) are not counted as
outward, and a CLI's own native actions keep their own card, which already asks in every mode but `chat.modeBypass`. Core only:
`core/tests/agent/test_outward_after_untrusted.py`; the `chat.bypassConfirm*` dialog's words in every language:
`app/src/main/i18n/i18n.test.ts`.

Who decides whether a call asks first (R-AG-SAFETY-01, R-AG-SAFETY-02). Code decides what the call shows, in one place
(`ToolGate.screen_action`, then `ToolGate.permission`): the tool's tier, its paths, what its command does
(`computer/shell_writes.py` `action_facts`), the tag a connection gives the tool, an exact known mail or message action
(`drafts.CONNECTED_SENDERS`) and whether outside content was read. No name is compared with a list of words. The three
first-run rules have a fixed kind while they keep the app's own words (`Rule.kind`), so code applies them to those facts in
every mode. The member's own model decides the rest: in Auto, or while the owner has a rule not limited to a tool, the
first-run ones included, `ToolGate.instructions` adds the rules and the `ask_first` field
(`Snapshot.prepare`, `Planner`), and `take_question` / `questions_in` take the reason off the call before it is
checked, approved, run, stored or sent back. No separate model request is made for a call. In the member's own computer a T0
command counts only mail and uploads. What a
button or a link does is the member's to judge. An app's own page calls its tools with no member in between, so
`AgentService._screen_call` asks before one that changes something while an ask or never rule stands. A task that cannot wait refuses the call, goes on and says so in its report
(`routine_report.py`, in a room `skipped_actions`); a call no yes could open is told to the member alone and adds no line there.

A message that needs a yes is asked by its draft (R-AG-DRAFT-01). `drafts.sends_message` names the kind of a call a draft
card can send ("email" or "slack"; none for one that carries a file). In a turn `AgentService._draft_asks` looks at the
verdict after the screening, so a never rule refuses first; the send is not made and the member gets `draft_required` with
`DRAFT_FIRST_NOTE`. `AgentService._shows_drafts` is the one test of where a draft card can stand, for the draft tools and for
this; elsewhere the permission card stays. In handed-over work `TaskRun._plugin` answers the same way in place of a
`Waiting`, when the snapshot's member drafts first (`Snapshot.draft_first`; off for a colleague's share of a job, which has no
draft tool). `EmailDrafts.choose_sender` refuses a draft when the sending app has several accounts and `via` names none of
them, as the direct send does (`ConnectorsService.account_refusal`); the refusal lists their names. In Allow all a message nothing asks about goes out; a small model may still write its draft first.
Core only: `core/tests/agent/test_draft_tool.py`, `core/tests/agent/test_drafts.py`, `core/tests/background/test_full_permission.py`.

Core only: `core/tests/agent/test_safety.py`, `core/tests/agent/test_action_mode.py`, `core/tests/agent/test_permission_cards.py`,
`core/tests/agent/test_outward_after_untrusted.py`, `core/tests/background/test_unattended_matrix.py`,
`core/tests/computer/test_shell_writes.py`, `core/tests/computer/test_control_rules.py`. Not
covered offline: how often a live model sets `ask_first`, and a real site's buttons.

A second look before a step is handed over by its words (R-COMP-HANDOFF-02). On Raphael Chrome (`host_page`), a step whose only reason to be the owner's is a sign-in, code or payment word in a name
(`computer.safety.settle`: `judge` with and without the words) goes to `SafetyJudge.owner_step`, which asks
Raphael's own brain and is paid from, and capped by, the ledger of the turn or task it serves. The turn and the background task hand it in through `vm_scope(look=)`;
On a page, a key that sends a form is looked
at once with its button, a select is shown as a select, every ref step is checked for a card, code or password field
(`FIELD_REASON`) whatever its name, and a cleared ref again just before it acts; a cleared step is refused with
`browser_page_changed` when the document or the address changed by the last check before it acts, or, for a point, the element
under it (its name, link and document, `INPUT_TARGET`) or a private form changed. A drag is not looked at. A password field, a one-time-code, CAPTCHA
or card field and anything but a plain false keep the hand-over; a CAPTCHA that asks nothing or has its answer is none (R-COMP-HOST-14, `captcha-step.test.ts`). Core only:
`core/tests/computer/test_safety.py`, `core/tests/computer/test_host_computer.py`,
`core/tests/agent/test_safety.py`, `core/tests/agent/test_safety_turns.py`, `core/tests/background/test_long_work.py`.

## Verification scope and limits

Run the affected core modules and architecture contracts through the existing
pytest workflow. The strict offline run excludes existing tests named
`real_loopback`, `loopback_state`, `cli`, `codex` or `claude`, because those may
open local listeners or start CLI boundaries. See the report for the exact
commands and separate baseline failures in the extended member/catalogue scope.

No visual scene is affected: look and judge are not applicable. Native gateways,
real OAuth, tunnel delivery, custom MCP servers, live models and provider actions
remain unverified. Do not equate wrapper tests with proof against model prompt
injection. Delivery replay and catalogue freshness are covered by the Webhooks and Store catalogue rows. The owner
keeps broad bypass grants with the existing firm floor; malicious-source influence
within those grants remains an accepted risk, described plainly in the report.

The data floor never lets a command or file tool change Raphael's own files, and lets members read them (R-FLOOR-03). A
member's command or file tool reads the data folders, the core and the files the owner attached in any conversation (the app's
`attachments` folder, by their opaque ids) with no refusal, an `if (Test-Path ...) { Get-Content ... }` command included, and
`glob` and `grep` search there; only the database, a vault, `.env`, credentials and a browser's saved sign-ins ask the owner
for each read and are passed over by a walk. A program given an attachment goes through the usual command approval; writing
any of these files with the shell itself or a file tool is refused. The skill library (`shared/skills`, `members/<id>/skills`) is the members' own material: its scripts run,
and it is read and searched, under the usual approval, while `.raphael-*` folders in it stay guarded (R-FLOOR-06). The roots are resolved once per access check, and each candidate path is
resolved fresh. The next check picks up any changes to junctions or links (R-PERF-30).
Core only: `core/tests/agent/test_data_floor.py`.

## Offline root and dispatch security

R-SEC-FILES-01/02: core/tests/computer/test_security_boundaries.py uses real temporary
Windows junctions (symlinks on other systems) and a fake Docker runner. It verifies
workspace/shared/parent redirection, both team-file handle forms, library root rejection,
and grant revocation, target change or owner hold during preparation/checkpointing.
The same checks apply to cached starts. Existing test_vm.py/test_takeover.py assertions
include vault_entries/fill_contact and the firm T3 fill_card exception, without weakening
owner-hold or single-use approval tests. No UI markup, scene or navigation changes.
The Docker forwarding and screenshot-lifetime decisions are settled in the private SSH
entry below. Do not call offline fake tests authorized SSH or native acceptance.

R-SEC-FILES-04 additionally checks artifact receipt roots and bounds bytes before
hashing. Include background/test_tasks.py, test_handoff.py and test_team_flow.py
alongside the security regressions and architecture suite for that consumer boundary.

## Private SSH and filled-page lifetime

R-SEC-SSH-01 and R-SEC-PRIVATE-01 settle the Docker forwarding and screenshot-lifetime decisions left open above.
Run tests/computer/test_followup_security.py, test_smooth_computer.py,
test_login_visibility.py and test_vault_entries.py with tests/computer,
tests/services and tests/architecture. Fake SSH covers socket success, unsupported
transport fallback, directory protection/cleanup and absence of TCP/SOCKS forwarding.
Fake browser states cover time, same-origin URL changes, other tabs, filled refs,
complete cross-origin clearance and incomplete/unknown/error observations. Only a
complete safe observation restores screenshots; payment holds remain independent.
No UI markup/navigation changes; real Windows OpenSSH/Docker AF_UNIX compatibility
and live browser behavior require separate native acceptance.

The private-picture capture race also requires test_navigation_after_capture_cannot_release_the_captured_private_picture:
a safe observation authorizes the next read, never earlier captured pixels. Recheck
grant/target before and after the final observation; revoked reads return no tree.
