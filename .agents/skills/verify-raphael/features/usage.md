# Usage

## Sub-features

For direct Anthropic requests (R-CACHE-03), the system tail and the last stable
history block carry the prompt cache's lifetimes. Marked tools share the four-marker limit.
One-shot requests carry no markers. The meter keeps reads, five-minute writes
and one-hour writes in distinct token counts. `test_prompt_cache.py` captures the
native Messages request and checks the reported usage without a live model call.

`models.usage` ("Usage") is a Settings tab of its own, right after `providers.title` ("Models") (R-USE-01). It has two small tabs (ui.ts `tabs()`): `usage.overview` ("Overview")
and `usage.analysis` ("Analysis") (R-USE-04).
`providers.title` shows the models in use, the subscription accounts and the providers directly, with no tabs inside.

**`usage.overview`** (R-UI-109) is plain. It leads with a card and nothing above it: `usage.spent` ("Spent this month") with `usage.spentAside` ("Excludes subscriptions") in small type beside it
(`usage.spentAside`), the amount, one quiet line with where the month ends
at this pace and the limit (`usage.noLimit` ("No limit"), or `usage.limitUsed` ("Limit US$ X, N% used") with a bar in Raphael's blue), and a gear (`common.monthlyLimit`, "Monthly limit") at its top
right. The gear opens the monthly limit (R-USE-02, `usage-cap.ts`): a small popover of the app's own, `usage.noCap` or `usage.setCap` ("No limit" or "Set a limit") as
a dropdown and, when set, a US$ field; a change is stored at once (`usage.noCap` stores null; an amount when it is typed, with
Enter, leaving the field or closing the popover; what is not a number is said under the field). `monthly_limit_usd` is
null by default (no hidden cap for a new install), and null never stops anything.

`runs.allowance` ("Plan usage") follows (`usage-analytics.ts`): each signed-in subscription brain (Claude, Codex, Antigravity) has one card, its
name with the maker's mark and, at its right, `brains.subscription` ("Subscription"); every window it reports (`usage.fiveHour`, `usage.weekly`: "5-hour limit", "Weekly limit") has its name, how long until
it resets and what is left on one line, and a bar of what is left; a number from the last run says when it was updated, and
an honest line says when the percentage is unknown or the allowance ran out. A window whose reported reset has passed says
`account.reset` ("Reset"), with no number or bar. ChatGPT has its card, named by its account, with `brains.manageUsage` ("Manage usage"), which opens its own usage page, and
OpenRouter has its card with its key's limit as OpenRouter itself reports it (this month's use, the limit, what is left and
its bar). With nothing signed in or keyed the cards stand aside. The account menu's `models.usage` submenu lists the same providers,
one block each (its tightest window and its number, with no reset time; `account.reset`; OpenRouter's spend; or `account.unreadable` ("Can't be read") for one that
cannot be read), from the same readings, decided once in `usage-blocks.ts`.

**`usage.analysis`** (R-USE-03, `usage-analysis.ts`) reads the core's `usage.analytics` (read-only; the shell allows it, and the
`usage.context` and `usage.by_tool` reads of R-SPEND-06, and still refuses `usage.runs`, `usage.export` and `usage.clear`:
commands.rs `usage_is_a_named_read_of_the_main_window_only`) for 7 or 30
days, and `usage.by_tool` for the same period. Five sections: `usage.costTitle` ("Spending") (the period's total, a stacked bar a day with its scale and two lines, the dates of a few days,
and a legend with each line's share; by purpose, model or provider in a dropdown;
a subscription program's use stands under the program's own name among the providers, never under OpenRouter (R-SPEND-08);
no by-member grouping, since no member is kept a day; under the total a quiet line `data-ua-split` with `usage.splitNote` ("API paid …, subscription equivalent …") when a
subscription used any, and one `data-ua-unpriced` counting the requests whose model has no price, R-SPEND-07),
`usage.whoTitle` ("Who spent most") (each one's face, API, `usage.colPlan` ("Subscription") and most used model, the widest column, ordered by the two together, five rows then `usage.more` ("Show more"), one button that then says `usage.less` ("Show less") and
folds the table back to five, the focus staying on it, `aria-expanded` true or false), `usage.toolsTitle` ("Tool use") (a line a day per kind of tool,
with counts), `usage.messagesTitle` ("Messages") (a line a day per model or source, a segmented choice) and `analysis.partsTitle` ("Where the spend went") (`usage.by_tool`, a ring: each part of
the prompts in words (`analysis.system` "System prompt", `analysis.toolsBuiltin` "Built-in tool definitions", `analysis.toolsConnected` "Connected tool definitions", `analysis.skills` "Skills", `usage.memory` "Memory", `analysis.messages` "Conversation", `analysis.toolResult` "Tool result: <tool>", `analysis.harness` "Sent by the CLI itself"), then `analysis.output` ("Output") and
`analysis.unknown` ("Not broken down"), a slice each by its tokens, the largest first from the top clockwise, seven slices in `--chart-1` to `--chart-7`
and then `usage.other` ("Other") in `--text-3`, the period's tokens in the middle and the names alone beside it; the tokens, cost and share
are in the tip). `analysis.partsTitle` counts only from the first request recorded part by part (`since_ms`; older rows are whole
turns with no make-up and would only fill `analysis.unknown`), and a period that began earlier says from when in one quiet line over
the ring. A section with nothing in the period says so in
one line; `__other__` reads `usage.other`, a model as the app names models (model-picker.ts `modelDisplayName`: a subscription
program's own list first, so `cli:claude:claude-opus-5-5` and its alias `cli:claude:opus` read Claude Opus 5.5, then the
catalogue; an id with no name keeps its version's dot, and a dashed name such as ChatGPT's GPT-6-Luna reads GPT-6 Luna as
OpenRouter's does), purposes, tools and sources in words.

Each section's name stands on its card's left edge, as every Settings section's does (styles.css `.modal-body .sgroup >
h2`, no inset), and its controls (`usage.days7` / `usage.days30` ("7 days" / "30 days"), `usage.groupBy` ("Group by"), `usage.byModel` / `usage.bySource` ("By model" / "By source")) start on that edge 8 px under the name. Every chart
answers the pointer (`bindUsageReadings`): over `usage.costTitle` the day's column lights (the other bars step back to 40%) and a tip of
the app's own (`.message-tooltip.ua-tip`) beside the bar says the date, the day's total and each colour's cost that day in
the legend's order; over `usage.toolsTitle` or `usage.messagesTitle` a guide and a dot on each line mark the nearest day and the tip says each line's count;
over `analysis.partsTitle` the slice under the pointer (found by its angle from the ring's centre, `sliceAt`, so the gaps between slices
count too) or under its name grows and lights, the others step back to 35%, and the tip beside it says the name and
share, then its tokens and cost; the hole in the middle says nothing. A chart reached with Tab reads its last day (the
ring its largest slice) and the arrows, Home and End move it (the tip is said aloud then); leaving the chart, a scroll or a
redraw puts the tip away. Nothing animates but the marks' opacity and the slice's width (0.16 s). Each bound root has its
own tip (`ua-reading-<n>`), so Settings and the member panel never share one id.

**`analysis.detailed`** ("Detailed analysis", R-USE-04). `usage.analysis` is in every build and starts with the `analysis.detailed` switch, the device setting `detailed_analysis`
(off by default; `device_settings.rs`). Turned on, the member panel adds `analysis.tab` ("Analysis") at once (`main.ts` sends `raphael:device` on
every device change and `member-details.ts` redraws), and a panel open on `analysis.tab` goes back to the Details tab when it is turned off. Nothing
is drawn above the composer: the agent page only reads the open conversation's context (`context-reading.ts`, from
`usage.context`), again when the conversation or its turns change, and hands it to the member panel
(`ContextReading.current()`; `changed` redraws the panel), whose fourth tab, `analysis.tab` (`context-analysis.ts`, wired in
`member-details.ts`), draws it. Every share is of the app's own limit, not the model's window, so the owner sees where
the harness folds: `limit` is `threshold_tokens(window)` (worker/context.py: the window times 0.75,
or 0.5 from a 512K window, no reserve taken off) for every brain, a CLI that summarizes its own conversation included (R-CONTEXT-08), the
window being the one the request recorded, else `known_window` (a CLI brain that reports no window, such as Gemini's, reads its model's window in
the live catalog, 1M for Gemini 4 Neon and a limit of about 520K, then its model family's window), else `DEFAULT_WINDOW`
(256K, said so as `window_default`). `analysis.contextTitle` ("Context") has the share in large
type (past 100% when a request went over, as a CLI turn can, since `should_compact` runs only at a turn's start) and the `analysis.usedOfLimit` line
("{p0} used of the {p1}-token limit"), the model and the time, one bar on the limit coloured part by part (`--chart-1` to `--chart-8`,
`analysis.unknown` in `--text-3`, the free space the track) with a dark mark at the limit when over, then a row per part with its
tokens and share of the limit, `analysis.toolResults` ("Tool results") as one part, `analysis.free` ("Free space") last while under. `analysis.messages` includes the last reply, so the
parts add up to used. Under them, where the limit comes from: the window (or the default, said so) and the
share, what happens at the limit for the app's own loop (`ContextKeeper.fit` folds the turn's earlier steps and
shortens old tool results) or a CLI brain (`analysis.limitCli`: at the next turn a CLI that can summarizes itself and keeps its session, any other
starts a new one), and for the app's own loop where the
conversation is summarized (`conversation_limit`, under `memory_threshold_tokens_cap`). `analysis.trendTitle` ("Context over time") follows (`history`,
the last 200 requests): each request's context in `--chart-1`, its cache read in `--chart-3` and the limit dashed, read
with the same tip as Settings' charts (the context with its share of the limit, the cache read with its share of that
request). A fold shows as a drop in the context line; a first request after a change of model or effort shows as a
cache read at 0. Each summary a CLI made itself (`compactions`: the times of this conversation's `context_compacted`
events since its oldest request in `history`) is a dotted line halfway between the requests around it
(`.cx-compacted`), counted in one quiet line under the legend (`analysis.compacted`, "Summaries: N"), never a legend
item, so the tip has no row for it. `analysis.requestTitle` ("This request") follows: the cache hit, to a tenth like each row's share, a bar of the prompt by
cache (read, write, one-hour write, uncached input) and each count, all as recorded from the provider's usage. A Claude
Code message is heard several times (its start, its deltas, the assistant message); a delta reports the cache write
without the five-minute and one-hour split, so the readings merge to the largest write, with the one-hour part the split
reported and only the rest as the five-minute write, never the same write in both rows.
The reading counts a routine's and other background work's requests in the conversation too (`job` of the member's own
loop: `chat`, `task`, `work`, `consult`, `room`), so a member that only runs routines still has a context. After a
summary newer than the last request (a /compact, R-SLASH-APP-02, or a CLI's own), `after` holds its time and no size:
`analysis.contextTitle` draws the model, `analysis.compactedAt` ("After the summary"), that time, `analysis.afterNote` and where the limit comes from, with no share, bar or
rows, until the next request; `analysis.trendTitle` and `analysis.requestTitle` still read the last request. The uncached input is the prompt
less the cache read and writes of the same row: Anthropic's `input_tokens` counts only what follows the last cache
breakpoint, so a CLI that caches up to the end shows a few tokens there and the new content as cache write.

A window with 10% or less left is said once (R-QUOTA-01).
Whoever reads it (a CLI turn, a background task or this page), the core tells each provider,
window and reset time once, `quota.warning` → `MainEvent::QuotaWarning`, and keeps what it told
in the `quota_warned` setting: a restart says nothing again, the next window after a reset is
told again. The open conversation says it in its composer's top row, where a spent window shows
(`quota-chips`, words from `quota-warning.ts`, a × at the right closes it), with no toast: the subscription, the window,
what is left and when it resets, as a time within a day and with its date beyond. It is said once
and goes after a notice's reading time (`infoMs` in `ui.ts`, at most 8 s), counted from the first
moment the conversation is in front and the window has focus (a word that came while the owner was
away waits for them); a reset or a spent window of the same subscription ends it sooner, and a newer
word for the same window replaces it and starts its time again.
A spent window keeps its own line until it resets, a subscription blocked by another window says nothing more,
and no model, member or setting moves.

## How to get to it (user POV)

Open Settings > `models.usage` (or the account menu's `models.usage` › `brains.manageUsage`); it opens at `usage.overview`. The page has no refresh button: each
opening of Settings, on whatever tab, reads `providers.title` and `models.usage` again at once and unseen
(`refreshInBackground` in settings.ts: the catalogue, the speech models, `usage.allowances` and
`chatgpt.status`), so the numbers are current by the time the tab is reached. The page shows what it last
knew immediately; a new value replaces the old in place, a reading that finds the same numbers
touches nothing, one that fails leaves what is shown, an opening while a reading is under way
joins it. Every opening asks again, however soon after the last; only the catalogue and the speech models are reused for 30 seconds. `usage.analysis` reads its period each time it is opened or the period changes, showing what it last read for that period until the answer comes. In the core, readings that overlap (Settings opened twice, Settings and another reader) share one read and one `codex app-server`; a live reading replaces the stored windows, drops a window the provider no longer reports, and tells the other readers (`quota.changed`) only when something really changed; a reading that fails or finds no window keeps the last known numbers and says nothing. A told warning is told again when its window is later read with 20% or more left and falls to the last tenth again. Activity while the page is open
(a turn, a provider change) refreshes the allowances quietly.

What a reading really asks for, per subscription (no model turn is ever spent):

| Source | What `usage.allowances` does |
| --- | --- |
| Codex | Starts `codex app-server` and asks `account/rateLimits/read` (8 s limit): the live 5-hour and weekly windows and credits. |
| Claude | Nothing live (no CLI command or file gives its windows without a model turn; `claude auth status` only says whether it is signed in). Its card can therefore keep an old `runs.allowanceWarning` ("Approaching limit") until a Claude turn names that window again. The windows are what earlier turns reported in their `rate_limit_event` packets, each naming one window (`rateLimitType`), with the time it was updated. A window that no recent event named keeps its last row for good (the table is keyed by subscription and window) and shows `runs.allowanceUpdated` ("Updated …"), then `runs.allowanceExpired` ("Reported reset has passed; awaiting the next run") once its reset time has passed. Which window the CLI names is the CLI's choice; Raphael cannot ask for one, so a 5-hour row can stay eleven days old while the weekly row is current. |
| Antigravity (Gemini) | Nothing live; only what its turns reported. |
| Cursor | Nothing: its CLI reports no allowance window, so it has no card here and no quota warning. |
| GitHub Copilot | Nothing: its ACP stream reports no allowance window, so it has no card here and no quota warning. |
| ChatGPT sign-in | No windows are recorded; the card has `brains.manageUsage` for ChatGPT's own page. |
| OpenRouter | Not part of this reading: its card and the menu's block read `status.get` (`openrouter.usage`, the key's own monthly use and remaining limit); the spend row is the app's ledger. No key, or the key not yet asked: no card. A key OpenRouter refuses, or with no usage: `account.unreadable` ("Can't be read"). |

The quota warning has no page of its own: it comes over whatever the window shows when a
subscription's window reaches nine-tenths used.

## Driving it with look

A spent window with credits to draw (R-QUOTA-02): `usage-credits` is Codex's card with its five-hour window at 0% saying `usage.onCredits` ("Using credits") and `usage.creditsLeft` ("20,636 credits left") under its windows, never `runs.exhausted` ("Allowance exhausted"); `foot-usage-credits` is the account menu's block for it, the window with `usage.onCredits` and the balance under it. The core keeps the credits in every reading (`test_quota.py`) and records no exhaustion, so Codex runs on them.

```powershell
npm run look -- settings-usage-overview settings-usage-cap settings-usage-analytics settings-usage-analytics-top settings-usage-bar-hover settings-usage-line-hover settings-usage-people-less settings-usage-analytics-empty usage usage-owner usage-credits usage-allowances-chatgpt usage-empty usage-opens-quietly --theme both --width 1120,720,1920x1080
```

`settings-usage-overview` checks `usage-overview`: nothing stands above the card and `usage.spent` has its small `usage.spentAside`, the gear stands at the card's top right with
no words under it, every window has its name over when it resets (left) and what is left (right), and no card is wider than
the tab. `settings-usage-cap` opens the gear (`usage-cap-open`: the fixture's limit of US$20 opens as `usage.setCap` with 20),
chooses `usage.noCap` (`usage-cap-none`: `settings.set` with null, the card says `usage.noLimit` with no bar) and then `usage.setCap` with 30 and
Enter (`usage-cap-set`: stored at once, the card's line and bar follow, the popover stays open). `settings-usage-analytics`
checks the week (`usage-analytics`: `usage.analytics` asked for 7d, seven bars and three dates, the purposes in words with
`usage.other`, five people then `usage.more`, six lines) and, after `usage.more`, `usage.bySource` and `usage.days30`, the month (`usage-analytics-month`: thirty
bars and five dates, six people, the sources in words). `settings-usage-analytics-empty` is a period with nothing in it:
one line a section and no chart frame. The mock's `usage.analytics` (mock-ipc.js) makes its numbers from fixed waves;
its `usage.by_tool` gives eleven fixed parts and its `usage.context` one request at 31% of a 200K window with a 90% cache
hit and an estimated makeup that adds up to the prompt (none of either with `usageEmpty`).
`settings-usage-bar-hover` points at the middle of the bars (`usage-reading-bar`: one bar lit, the others under 0.6, the tip
names that day and its total, each legend line in its own colour with a number, beside the bar and inside the window);
`settings-usage-line-hover` points at `usage.toolsTitle` (`usage-reading-line`: the guide, a dot per line, the tip names the day under
the guide); `settings-usage-people-less` presses `usage.more` (`usage-people-all`: six rows, `usage.less`, `aria-expanded` true, the
focus on it) and again (`usage-people-less`: five rows, `usage.more`). The standing `content-width` check of every Settings scene
also requires each section's title on its card's left edge and a section's controls on that edge with 6 to 16 px of air.

`usage-owner` is the owner's own mix (Codex live, Claude whose window has reset, the ChatGPT sign-in, OpenRouter) and checks `usage-owner-cards`: four cards in that order, Claude with no number or bar.
`usage-plain` asserts this month's card leads `usage.overview` and the allowance cards follow it, the bars keep their height, no chart
of `usage.analysis` is on `usage.overview` and no refresh button or icon stands beside the tab's name or anywhere on it. `usage-empty` has no
subscription and no spend.

`usage-opens-quietly` first asserts the app read `usage.allowances` once after it started, before
Settings was ever opened (`usage-open-launch`); it then opens Settings on `settings.paneGeneral` ("General") and
asserts the mock IPC saw exactly one more at the opening; on the usage tab the cards are already there and nothing more
was asked. It closes Settings, moves the fixture clock 31 s and reopens (`usage-open-same`: one more
reading, and a MutationObserver on the allowances saw no change at all because the numbers were equal),
then lowers a fixture number and reopens again (`usage-open-changed`: the same card now shows the new
number, the observer saw it replaced in place, `aria-busy` was never true and no toast appeared).

```powershell
npm run look -- quota-warning --theme both --width 1120,720,1920x1080
```

It replays the shell's `QuotaWarning` at the fixture clock (10:00): a Codex 5-hour window in a
conversation. It checks the exact words, the status role, the line above the composer, that no
toast shows and that no model, member or setting call follows the event.

## Gotchas

R-SPEND-01 covers paid model requests in member turns, tasks, computer runs and their checkpoints.
The core stores the request identity before sending, marks it sent just before the provider is asked, and saves usage
before posting the spend row. A request refused or never sent leaves no charge; one sent and cut is one marked estimate,
at once while the process lives and at the next start otherwise. Startup (`connect(reconcile_spend=True)` in `App`) posts
each pending sent request once, with a marked estimate when the provider usage was lost, and drops the unsent ones.
The subprocess crash and database write failure cases are in core/tests/agent/test_ledger.py; the paths of the task, the
computer run and the checkpoint are in core/tests/background/test_run_spend.py and core/tests/computer/test_run_spend.py.
Calls not under this rule yet are listed in the rule: the safety check, the tool picker, plugin tool planning, the web
search, the memory fold and reflection, image reading, skill review, computer teaching, dictation cleanup, cloud
speech-to-text and the learning review. Their rows are written after the call and are not reconciled after a stop.
On a subscription CLI such a call runs through `subscription_json` (memory/brain.py), whose `CliLoop` counts into a
`Ledger(store=False)`: the CLI's requests come back summed in the `Completion` (its `usage`, tokens and time) and the
caller's own row is the only one, under its job (R-SPEND-03); `MemoryBrain` writes that row itself only when it was given
a ledger (the member template author).

R-SPEND-02: each spend row of a member turn says why its attempt ended (`stop_reason`) and how long it ran from the
sent mark (`duration_ms`), and a request made again after a cut attempt names that attempt (`retry_of`).
`ledger.Request` measures the time; `agent/narration.py` passes the reason and the link. Schema 114 adds the three
columns and pads each request left pending by the previous schema with three empty fields: a pending row keeps its
charge as a JSON list in column order, so without the padding it would no longer post at the next start. The usage
page reads none of the three. Task, computer-run and checkpoint rows get the time and `cut`, but no reason for an
answer and no link, since their callers do not pass them yet. Partial usage before a cut and the time to the first
token are not stored: an OpenAI-protocol stream reports usage only with its end, and no adapter hands the first
token's time to its caller. The tests are in core/tests/agent/test_ledger.py and core/tests/brain/test_db.py.

R-SPEND-03 to R-SPEND-06 make every row say what it was for and what it carried. Schema 115 adds `conversation_id`,
`turn_id`, `task_id`, `context_window`, `makeup` and `grain` to `spend` (index `spend_conversation`) and pads each
request left pending by schema 114 with five empty fields and `request`. The `Ledger` carries the work ids
(`agent/service.py` sets the conversation and turn in `_record`, before the turn's first request; `background/service.py`
`task_ledger` sets the task and the origin conversation) and a `window_of` for the window of a model (`brain/windows.py`
`known_window`, R-CONTEXT-07). The make-up is
`worker/makeup.py`: `prompt_parts` counts a request as sent (system, tools split built-in or connected by name, skills and
memory found by their text in the prompt, messages, tool results by name with `use_tool` unwrapped), `text_parts` does the
same for a system and user pair, and `scaled` fits the parts to the reported prompt by largest remainder. It is an
estimate by characters, never a tokenizer, except for the last request of a Claude Code turn with tools that is not `/compact`: the driver
asks Claude Code `get_context_usage` when the stream's `message_delta` says the main answer ended (`end_turn`), or at
the result if it did not ask yet (`drivers.py` `_ask_context`, `_claude_context`: stdin left open until the answer,
at most `CONTEXT_WAIT_S` after the result, a prompt suggestion that comes first held for `_claude_suggestion`), and
`measured_parts` turns its categories into the same parts against the reported prompt, `scaled` keeping them and
saying they are not estimated. Grains: `request` for one request, `turn` for a whole run that reported
nothing finer (every Cursor or GitHub Copilot run, an Antigravity run whose steps carry no usage, a Codex run with no token update, an empty CLI fallback),
`reconcile` for Claude Code's difference to its result totals. Claude Code's reported API-equivalent cost per model is
spread over that model's message rows by `price_weight` (`brain/meter.py` `PRICE_WEIGHTS`, the same weights
`usage.by_tool` uses), the rest on its `reconcile` row (`spread`). The Claude driver hands over one `request` event per stream message (`message_start`, `message_delta`,
`assistant`, keyed by message id, `sidechain` when it carries `parent_tool_use_id`); `cli/loop.py` keeps the largest
reading of each id and writes it once. The Codex driver adds each update's `last` usage (that one request) to the usage
event (`request`), and the meter still reads the turn from the running total; the loop writes one row per request and no
turn row. An update before `turn/started` is the one Codex repeats on `thread/resume` (the last request of an earlier
turn): the driver hands over only its context and window (`_turn_live`). The Antigravity driver does the same with
the `usage` of each finished `agent_response` step (`input_tokens` is new input only, `cache_read_tokens` the cached part,
`output_tokens` includes `thinking_tokens`; `meter.antigravity`); its final result is the sum of the steps. The Cursor
driver hands over the `usage` of its result alone (`inputTokens` new input, `cacheReadTokens`, `cacheWriteTokens`,
`outputTokens`, `reasoningTokens`; `meter.cursor`), one `turn` row with no context window. The ACP driver (GitHub
Copilot) hands over the `usage` of its prompt's answer (`inputTokens` new input, `cachedReadTokens`, `cachedWriteTokens`,
`outputTokens`, `thoughtTokens`; `meter.acp`) with the context `usage_update` last reported, one `turn` row with that
window. Nothing on screen reads the new fields yet:
`usage.context` and `usage.by_tool` (`brain/usage.py`) are allowed by the shell (commands.rs
`usage_is_a_named_read_of_the_main_window_only`) and counted read-only by management, for the screens that will show them.
A request is recorded under the conversation and turn of the member whose loop made it: an exchange between members
(`agent/service.py` `answer_for`) records the colleague's requests on a ledger of its own (`Ledger.filed_apart`), so the
asker's requests after it stay in the asker's conversation (`members/test_answering.py`).
Paid and used are kept apart when read (R-SPEND-07, `brain/usage.py`): a row's `billing` (or, for an older row with none,
`billing_of(model)`: `cli:`, `@chatgpt:` and `@codex:` are subscriptions) decides it. An API row adds its cost to
`spend.api_usd`; a subscription row adds `plan_equivalent` to `spend.plan_usd`: the `reported_cost_usd` its CLI gave when
above 0 (Claude Code's), else its tokens at `windows.price_of(model)`, the current catalog price of the same model found
by id or by its own name (`catalog.named_entry`), weighted as `PRICE_WEIGHTS` (cache reads 0.1, writes 1.25, one-hour writes
2, output at the output price); a subscription row with tokens and no price counts in `spend.unpriced`. Nothing is
written back, so a price change moves the equivalent of past rows too. `cost_by` groups by `billing` as well, each member
carries `plan_usd` beside `cost_usd` (its share and order use both), and `usage.by_tool` adds the equivalent to a
subscription row's part.
Not covered: a helper call (safety check, tool picker, tool planning, web search, fold, reflection, image reading, skill
review, teaching) cut before its answer still leaves no row, as R-SPEND-01 says; the Claude make-up of a turn's earlier requests is
estimated from what Raphael sent and the session's earlier size, with the CLI's own system prompt and tools in `harness`;
only the last one is Claude Code's own, and its tool results are each tool's share of the messages Claude Code counted. The
other CLIs keep the estimate with `harness` on every request: Codex's app server and Cursor's stream report totals only,
Antigravity refuses `/context` in print mode, and GitHub Copilot's ACP server documents no format for its `/context`
output. The tests are the
`test_accounting_*` files in core/tests/brain, core/tests/worker, core/tests/agent and core/tests/background.

CLI allowances, spend rows and the analytics are synthetic. A real `usage.analytics` reading is core/tests/brain/test_usage.py;
the monthly limit's null in the core (settings, `SpendTracker.is_over`, every caller) is pytest (R-USE-02). Look cannot prove provider billing or quota
refresh; a real subscription reading is native acceptance if that path changes. The reading at
each opening is unit-proved with a fake core (settings-providers.test.ts) and in look with the
mock IPC; whether Codex's app-server answers in time (8 s) on a real machine is not.

Look replays the shell event only. Telling a window once, across restarts and resets, is
core/tests/agent/test_quota.py; passing only known identifiers is commands.rs
`a_quota_warning_carries_only_its_window_and_numbers`. A real subscription crossing 90% is
native acceptance. The own-harness ChatGPT sign-in records no windows, so it has no warning.

## Shared content measures

Follow the [content-width contract](README.md#content-width), including its token derivation, per-scene browser check and representative main-page matrix. Short items retain their cap when the page has spare width; reading columns and spatial workspaces use their documented measures.
