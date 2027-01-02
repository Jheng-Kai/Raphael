# Speaker capability parity

R-AG-PARITY-01..03 cover the shared tool/capability contract, private long-work lane,
Raphael owner instructions, draft preference and movable coordination. Models,
permission cards, approvals and the ownership of Raphael's shortcut stay unchanged.

## Speaker prompts (R-TOOL-19)

The answer, worker and CLI prompts share the language, identity boundaries, reply formats and safety principles.
A tool carries its own operating instructions. The approval gate, permission cards and classified outcomes enforce
the action boundaries. The persona tests measure all four default prompts and compare their words with the offered
tool catalogs. The management discovery test measures the full default API and CLI requests, including their tools.

## Names of places (R-AG-PLACE-01)

The capability statement says where the owner talks: one conversation with each speaker, its side chats and group
rooms. In a room ask a member to create another member, and in its own conversation ask how to do the same. It names
its own conversation by its name in the sidebar and never sends the owner to a private chat.

## Prompt snapshots (R-TOOL-21)

`core/tests/fixtures/prompt-snapshots/` keeps the text Raphael sends to models as checked files, each rendered
through the production path with a fixed member, question, date, language and data folder, and no network:

- `owner-turn-api-raphael.prompt`, `owner-turn-api-member.prompt`: the system and user messages of an owner turn on
  an API model, captured from the model request.
- `tools-api-member.json`: the tools an API member is offered on that turn, with their descriptions.
- `task-api-raphael.prompt`, `task-api-member.prompt`: the messages of a background task on an API model.
- `owner-turn-<brain>-member.prompt` for Claude Code, Codex, Antigravity, Cursor and GitHub Copilot, and
  `owner-turn-claude-code-raphael.prompt`: the instructions and the first message each CLI brain is started with.
- `loop-notes.prompt`: the notes the loop adds (repeated and failing calls, refusals, cut-off and looping replies,
  the failure ledger, the computer check, wrap-up, screenshots, progress reminders, resume and CLI recovery).

Machine paths become `<data>` and the per-process owner code `<owner-code>`; the files keep LF line endings on every
system. `core/tests/test_prompt_snapshots.py` fails with a diff when the rendered text differs and names the
command that writes them again: from `core/`, `uv run python tests/prompt_snapshots.py`. Not covered: background
tasks on a CLI brain, the routing, summary, greeting and reaction prompts, Cursor's and Copilot's project section,
and provider-specific changes made after the request is built. Wording chosen by the operating system is not
present in these surfaces today; a surface that gains it renders its own system's words.

## Offline evidence

- core/tests/agent/test_speaker_parity.py builds all three speaker offers with either
  primary and compares complete definitions and the one shared capability statement.
- core/tests/members/test_capability_parity.py captures actual API and CLI turns after
  moving the primary, including identity 0 without a role.
- core/tests/background/test_private_self_lane.py captures actual API/CLI worker offers
  and exercises named-conversation self-work, selected brain, idempotency and cancellation.
- core/tests/members/test_service.py checks persisted draft preference and real primary role.
- app/src/main/member-details.test.ts checks the same switch calls for Raphael and members.

Run touched tests while iterating. At handoff run the whole core suite once after
.fold/wait-heavy.ps1, then npm.cmd run verify once after another waiter.

## Deferred UI acceptance

Selected scenes: speaker-draft-chief, speaker-draft-member, speaker-draft-profile. Both themes; widths
1120,720,1920x1080. Compare Raphael and member details draft switches at the same
theme/width, and the member profile Soul draft switch: shared words, tg component,
state and row styling. speaker-draft-chief and speaker-draft-member open settings and toggle the real switch off. The settings row is new; browser geometry, keyboard focus,
contact sheets and full-size images have not been inspected in this unit.
The deferred command is:

```powershell
npm run look -- speaker-draft-chief speaker-draft-member speaker-draft-profile --theme both --width 1120,720,1920x1080
```

The brief explicitly forbids look and native. Judge requires those same selected
look artifacts and authorized network, so it is SKIP here. Real provider/CLI behavior,
video generation, native persistence, audio and OS hotkeys remain unverified.


## Grouped details preference

The draft preference is now inside the shared grouped resource card. The same
speaker-draft-chief/member/profile scenes remain; the first two additionally assert
that the switch shares the Memory/Skills/Commands/Voice list. See the
[Settings by purpose](settings-appearance.md#settings-by-purpose) matrix.
