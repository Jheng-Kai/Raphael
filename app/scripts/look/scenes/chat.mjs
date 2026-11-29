import { scene, click, hover, type, wait, waitGone, member, room, search, check, key, scroll, paste, dropFile, sideButton } from "./steps.mjs";

const LONG_LINK = "https://x.com/someone/status/2000000000000000001?ref_src=twsrc%5Etfw%7Ctwcamp%5Etweetembed%7Ctwterm%5E2000000000000000001&ref_url=https%3A%2F%2Fexample.com%2Fsample-project-status-notes";
const linked = selector => paste(selector, { text: `${LONG_LINK}\n這是用來測試的範例` });
const twoPictures = [room(1), paste("#room-message", { image: "clipboard.png" }), wait(".au-room-pane .composer .cmp-chip img.cmp-thumb"), dropFile(".au-room-pane .ra-stage", "dropped.png"), wait('.au-room-pane .composer .cmp-chip + .cmp-chip')];
// 新增角色, opened from the sidebar's + menu; 小綠 lives in the 角色 tab, the colours' tab being where a new dialog opens.
const makerOpen = [{ action: "member-column", collapsed: false }, click('[data-col="add"]'), click('#app-popover [data-pick="member"]'), wait(".cr-dialog")];
const makerGoggles = [click('.cr-dialog [data-slime-tab="green"]'), click('.cr-dialog [data-slime-character="goggles-green"]'), type("#mb-new-name", "小綠")];

export const learnedSkill = member_id => ({ id: 31, member_id, name: "research-summary", description: "整理研究摘要並核對來源", enabled: true, source: "learned", provenance: "learned", learned_at: "2026-10-29T10:00:00", updated_at: "2026-10-29T10:00:00", text: "---\nname: research-summary\ndescription: 整理研究摘要並核對來源\n---\n## When to use\nUse for a research summary.\n## Procedure\nCheck and compare sources.\n## Pitfalls\nCheck publication dates.\n## Verification\nReopen each cited source." });
export const sharedSourceSkill = { id: 32, member_id: -1, name: "來源核對", description: "核對引用資料與發布日期", enabled: true, source: "local:C:/Synthetic/.codex/skills/source-check" };
const details = [member(1), { action: "open-details" }, check("member-details")];
// The gear of the panel opens the member settings page where the conversation is; its arrow goes back.
const gear = [click('.mb-det [data-det="gear"]'), wait('.ms-pane:not([hidden]) .ms-name')];
// The member settings page shows one kind at a time, chosen in its left column.
const msKind = id => [click(`.ms-pane .ms-nav [data-cat="${id}"]`), wait(`.ms-pane .ms-nav [data-cat="${id}"][aria-current="page"]`)];
const closeSettings = [click('.ms-pane [data-ms="back"]'), wait('.page-agent:not([hidden]) .mb-chat .composer')];
const msFolders = [member(1), { action: "open-details" }, click('.mb-det [data-det="gear"]'), wait('.ms-pane:not([hidden]) .ms-name'), click('.ms-pane .ms-nav [data-cat="tools"]'), wait('.ms-pane [data-k="ms-draft"]')];
const composer = [click(".cmp-mode"), wait("#app-popover")];
const workFolder = '.page-agent .composer .cmp-folder:not([hidden])';
const folderMenu = '#app-popover.composer-folder-menu';
const recentChoice = `${folderMenu} .menu-choice-row:first-child .menu-choice`;
const recentRemove = `${folderMenu} .menu-choice-row:first-child .menu-secondary`;
const noFolder = `${folderMenu} > .menu-choice`;
const openFolder = [member(1), wait(workFolder), click(workFolder), wait(folderMenu)];
const newFolder = `${folderMenu} [data-action="0"]`;
const branchRow = `${folderMenu} [aria-haspopup="menu"]`;
const branchDetail = `${branchRow} .menu-action-detail`;
const branchList = '#app-submenu.composer-branch-menu';
const branchDraft = `${branchList} [data-value="draft"]`;
// The + menu of the member's conversation: the member's folder, apps with their marks and skills are all there to be listed.
const plusOpen = [member(1), wait('.page-agent .composer .cmp-folder:not([hidden])'), click('.page-agent .composer .cmp-attach'), wait('#app-popover.composer-plus')];
// Two skills of the member's own, and one the team library gives it, which the + menu leaves to the library (R-SKILL-17).
const ownSkill = { ...learnedSkill(1), id: 33, name: "meeting-notes", description: "把會議逐字稿整理成決議與待辦" };
const plusFixture = { projectFolders: true, projectSelected: true, appMarks: true, memberSettings: true, skills: [learnedSkill(1), ownSkill, sharedSourceSkill] };
// What the / menu lists after the words: one command and one skill, grouped as at the start.
const slashAfterWords = { commands: [{ id: 1, member_id: 0, name: "review", description: "整理研究重點", template: "整理研究重點" }],
  skills: [{ id: 71, member_id: 0, name: "outline", slash_name: "outline", description: "整理文章架構", enabled: true, source: "https://github.com/example/notes/blob/main/SKILL.md" }] };
const dictationText = { before: "Please use Sample Too", after: "Please use SampleToolX" };
// A key made up for the scenes: it is typed into a secret card and must reach nothing but `integrations.card_save`.
const lookKey = "sk-look-4c9f2b7e81d3";
// And one for the forms that add an app with its own key: it must reach nothing but the one call that adds the app.
const setupKey = "zk-look-0123456789";
const secretField = '[data-secret-card="card-notion"] input[type="password"]';
const pcCard = '[data-computer-card="card-pc"]';
// The permission card of a step that needs the owner's yes, and the email card a member wrote for them (小晴's draft).
const permCard = id => `[data-permission-card="${id}"]`;
const mailCard = '[data-mail-card="mail-1"]';
const mailField = field => `${mailCard} [data-mail-field="${field}"]`;
// The owner's chief of staff: the chief's own menu (the first slime's until another is chosen), 換成其他角色, and 選擇主要聯絡對象.
const primaryMenu = (id = 1) => [{ action: "member-column", collapsed: false }, click(`.mb-col [data-member-more="${id}"]`), click('#app-popover [data-pick="primary"]'), wait(".mb-dialog.mb-primary-picker")];
const adminDraftEdits = [wait('.draft-panel:not([hidden])'), type('[data-draft-group="group-1"]', "工作室"), click('[data-draft-id="draft-1"] [data-draft-act="more"]'), type('[data-draft-id="draft-1"] [data-draft-field="role"]', "首席營運長"), click('[data-draft-id="draft-3"] [data-draft-act="remove"]'), check("member-draft-edit")];
// Raphael's one conversation holds the Alt+Space question too: it is already the open one.
const quickOpen = [wait('.tn[data-id="90"]')];
// An Alt+Space answer as the core writes it: its public step, then the answer as the turn's text.
const quickAnswer = { id: 91, session_id: "look-quick-umbrella", member_id: 0, conversation_id: 1, created_at_ms: 1792807188000,
  question: "明天早上要帶傘嗎？", route: "answer", source: "voice", prefix: "答", text: "明天早上降雨機率七成，出門記得帶傘。",
  detail: null, status: "done", cost_usd: 0.0008, model: "openai/gpt-6-luna", steps: [], attachments: [],
  messages: [{ seq: 1, kind: "progress", text: "《告。正在查看明天早上的天氣。》", at_ms: 1792807189000 }] };
// A member's turn as the core keeps it: the member's own built-in tools (server "Raphael" for all of them), a connected
// service and a step that is no step to the reader. Nothing in its steps may read as Raphael's doing.
const memberWork = { id: 502, session_id: "look-member-work", member_id: 1, conversation_id: 11, created_at_ms: 1792807154000,
  question: "把每週報告改到星期五，再看一下筆記。", route: "answer", source: "app", prefix: "", text: "已改到星期五早上九點。",
  detail: null, status: "done", cost_usd: 0, model: "openai/gpt-6-luna", attachments: [],
  messages: [{ seq: 1, kind: "reply", text: "已改到星期五早上九點。", at_ms: 1792807160000 }],
  steps: [["session_search", "Raphael"], ["find_tools", "Raphael"], ["search", "Notion"], ["routine_update", "Raphael"], ["self_check", "Raphael"], ["ask_member", "Raphael"],
    ["fetch", "Notion"]].map(([tool, server], index) => ({ kind: "tool", tool, server, outcome: "ok", at_ms: 1792807155000 + index * 800, ms: 300 + index * 120, reason: null })) };
const rosterRefresh = { action: "main-event", event: { type: "MembersChanged" } };
const endingTurn = { ...memberWork, id: 503, status: "cancelled", question: "核對這份合成測試報告。",
  text: "已核對兩個項目。\n\n工作已中止，已執行 7 次工具呼叫。",
  messages: [{ seq: 1, kind: "reply", text: "已核對兩個項目。", at_ms: 1792807160000 },
    { seq: 2, kind: "reply", text: "工作已中止，已執行 7 次工具呼叫。", at_ms: 1792807161000 }],
  steps: ["approval_required", "memory_refused", "secret_store", "url_not_seen"].map((reason, index) => ({
    kind: "tool", tool: ["local_exec", "memory_update", "local_exec", "show"][index], server: "Raphael",
    outcome: "blocked", reason, ms: 20, at_ms: 1792807155000 + index * 800 })) };
const stopSlot = [wait('.composer[data-task-state]:not([data-task-state="idle"]) .cmp-voice svg'), check("composer-stop-slot")];
const pendingReply = [type('.cmp-input', "請整理這週的研究重點。"), key("Enter"), rosterRefresh, ...stopSlot, check("pending-work")];
// The key says what it records into Raphael's one conversation, where the processing placeholder stands.
const voiceReply = [{ action: "main-event", event: { type: "Dictation", phase: "listening", agent: true, member_id: 0 } },
  { action: "main-event", event: { type: "Dictation", phase: "processing", agent: true, member_id: 0 } }, ...quickOpen, rosterRefresh, ...stopSlot, check("pending-work")];
export default [
  scene("composer-typing-performance", "Typing and keyboard completion stay responsive with a full skill library and long history", [
    wait('.page-agent:not([hidden]) .thread [data-id="10399"]'),
    { action: "typing-probe", measure: { name: "typing" } },
  ], { typingPerformance: "Analyst" }),

  scene("composer-stop-roster", "Roster refresh cannot repaint a restored running reply's Stop as an emblem", [rosterRefresh, ...stopSlot], { running: true }),
  { ...scene("composer-stop-pending", "A typed CLI request shares the running work line before its first turn", [...pendingReply, { action: "freeze-motion", at: 600 }, check("work-dots")], { stopPending: true }), motion: true },
  scene("composer-stop-pending-result", "Stop cancels the pending request once without starting voice", [...pendingReply, click('.cmp-voice'), wait('.composer[data-task-state="idle"] .av'), check("composer-stop-pending-result")], { stopPending: true }),
  scene("composer-stop-voice", "Alt+Space processing remains stoppable as its transcript replaces recognition",
    [...voiceReply, { action: "main-event", event: { type: "AgentTurn", turn_id: 91, member_id: 0 } },
      wait('.tn[data-id="91"] .live-presence'), check("quick-question-transcript")],
    { stopVoice: true, arrivals: [{ ...quickAnswer, created_at_ms: null, status: "running", prefix: "", text: "", model: null, messages: [] }] }),
  scene("composer-stop-voice-result", "Stop ends native voice processing before a turn exists", [...voiceReply, key("Escape"), check("cancel-recording-result"), wait('.composer[data-task-state="idle"] .av'), check("composer-stop-voice-result")], { stopVoice: true }),
  scene("composer-stop-member", "A member voice reply shows Stop before the turn announcement", [member(1),
    { action: "main-event", event: { type: "Dictation", phase: "processing", agent: true, member_id: 1 } }, rosterRefresh, ...stopSlot, check("pending-work")], { stopVoice: true, stopVoiceMember: 1 }),
  scene("composer-stop-navigation", "A running member reply keeps Stop after visiting another thread", [member(1), member(0), member(1), rosterRefresh, ...stopSlot], { running: true, runningMember: 1 }),
  scene("conversation-midnight", "An unchanged thread updates its day heading after midnight", [wait('.mb-chat .day'), check("conversation-day-today"),
    { action: "advance-time", ms: 86400000 }, { action: "main-event", event: { type: "WorkerChanged", task_id: 999999, state: "running", running: true } },
    { action: "wait-text", selector: ".mb-chat .day", text: "昨天" }, check("conversation-day-yesterday")]),
  ...[
    ["thread", { compareQuiet: true }],
    ["up", { position: "bottom", wheelBy: -720, limits: { scrollWrites: 0 } }],
    ["steps", { progress: true, wheelBy: 0, limits: { replacedLines: 3, replacedCards: 3, replacedFaces: 9, cachedMisses: 0 } }],
    ["typing", { type: ".mb-chat:not([hidden]) .cmp-input", limits: { keyP90Ms: 100, longTaskMs: 50 } }],
    ["follow", { arrival: true, position: "bottom", wheelBy: 0 }],
    ["anchor", { arrival: true, position: "middle", wheelBy: 0, limits: { anchorMovement: 0, scrollWrites: 0 } }],
    ["hover", { hover: true, wheelBy: 0 }],
  ].map(([name, options]) => scene(`busy-team-${name}`, "Team events preserve the reader's nodes, scroll and input", [wait('.thread a.link-chip[data-link-state]'),
    { action: "event-storm", selector: ".mb-chat:not([hidden]) .ra-scroll", seconds: 4, measure: { name: "team-storm", enforce: false }, ...options,
      limits: { replacedLines: 0, replacedCards: 0, replacedFaces: 0, ...(!options.arrival ? { allReads: 18 } : {}), memberReads: 6, longTaskMs: 600,
        ...(["thread", "typing", "follow"].includes(name) ? { fromBottom: 80 } : {}), ...options.limits }, ...(name === "typing" ? {liveText:true} : {}) }],
    { running: true, stopBackground: true, linkedThread: 24, linkedThreadURL: "https://x.com/someone/status/2115841281049940460" })),
  ...[["send-prompt",1,{ enterMs: 120, longestTaskMs: 120, mainThreadPct: 12, allReads: 34 }],["send-prompt-slow",4,{ enterMs: 900, mainThreadPct: 55, allReads: 34 }]].map(([name,throttle,limits]) => scene(name, "Pressing Enter answers at once and the page stays free while the turn runs", [wait(".mb-chat:not([hidden]) .cmp-input"),
    { action: "send-probe", throttle, measure: { name, enforce: false }, limits }], { askUntilAnswered: true, linkedThread: 60, linkedThreadURL: "https://x.com/someone/status/2115841281049940460" })),  scene("busy-team-room", "A room stays still while other members work", [room(1), wait('.au-room-thread .tn'),
    { action: "event-storm", selector: ".au-room-pane .ra-scroll", compareQuiet: true, limits: { replacedLines: 0, replacedCards: 0, replacedFaces: 0, fromBottom: 80, allReads: 6, memberReads: 6, longTaskMs: 600 } }], { linkedRoom: 24, linkedRoomText: "Sample reference", linkedRoomURL: "https://x.com/someone/status/2115841281049940460" }),
  scene("composer-stop-background", "A completed turn's live background task keeps Stop after roster refresh", [rosterRefresh, ...stopSlot], { running: true, stopBackground: true }),
  scene("composer-stop-background-result", "The slot cancels its background worker and returns to voice", [rosterRefresh, ...stopSlot, key("Escape"), check("cancel-armed"), key("Escape"), wait('.composer[data-task-state="idle"] .av'), check("composer-stop-background-result")], { running: true, stopBackground: true }),
  scene("admin-cli-draft-edit", "The common draft edits and removes sequential CLI proposals", adminDraftEdits, { adminApproval: "draft" }),
  scene("admin-draft-cancel", "Cancel discards every proposal without changing the roster", [wait('.draft-panel:not([hidden])'), click('[data-draft-act="cancel"]'), wait('.composer:not([hidden])'), check("admin-draft-cancel")], { adminApproval: "draft" }),
  scene("admin-draft-apply-result", "Apply settles once and updates the member column", [...adminDraftEdits, click('[data-draft-act="confirm"]'), wait('.draft-done'), click('[data-act="draft-done"]'), check("admin-edited-result")], { adminApproval: "draft" }),
  scene("live-scenario-owner-view", "Guardian S17 owner-visible failure and separate public work", [check("conversation-design"), check("live-scenario-owner-view")], { liveScenarioOwnerView: true }),
  scene("raphael-one-conversation", "Raphael's one conversation holds what was typed to it and what was said at the key together; its panel lists no conversation", [{ action: "open-details" }, wait('.mb-det:not([hidden]) .mb-panel-routines'), wait('.tn[data-id="90"]'), check("raphael-one-conversation")]),
  scene("quick-question-result", "An Alt+Space answer arrives in Raphael's one conversation, answered by the quick model",
    [...quickOpen, { action: "main-event", event: { type: "AgentTurn", turn_id: 91, member_id: 0 } }, wait('.tn[data-id="91"] .ra .chat-message[data-reply]'), check("quick-question-result")],
    { arrivals: [quickAnswer] }),
  scene("raphael-typed-asks", "Typed questions name Raphael's one conversation and no quick destination, and the thread holds them with the Alt+Space question",
    [type(".composer .cmp-input", "整理這週的研究重點"), click(".cmp-send"),
      ...quickOpen, type(".composer .cmp-input", "那明天呢？"), click(".cmp-send"), check("raphael-typed-asks")]),
  scene("quick-stop", "Stop in the gold slot ends a running quick question and leaves what was typed before it alone",
    [...quickOpen, wait('.composer[data-task-state="running"] .cmp-voice'), click('.composer[data-task-state="running"] .cmp-voice'),
      wait('.tn[data-id="90"][data-status="denied"]'), check("quick-stop")], { quickRunning: true }),
  scene("chat-connect-gmail", "A task in Raphael's chat that needs Gmail shows Gmail's connector card below its reply",
    [wait('[data-connector="card-gmail"]'), check("connector-card")], { connectorCard: "gmail" }),
  scene("chat-connect-calendar", "A task in a member's chat that needs Google Calendar shows its connector card there",
    [member(1), wait('[data-connector="card-calendar"]'), check("connector-card")], { connectorCard: "calendar" }),
  scene("connector-slack", "A catalog app's pending card uses the same public logo as its store entry",
    [wait('[data-connector="card-slack"]'), check("connector-slack")], { connectorCard: "slack" }),
  scene("connector-slack-authorizing", "Slack keeps its catalog logo while the sign-in waits in the browser",
    [wait('[data-connector="card-slack"]'), click('[data-connector="card-slack"] [data-act="card-connect"]'),
      wait('[data-connector="card-slack"][data-card-state="authorizing"]'), check("connector-slack-authorizing")], { connectorCard: "slack" }),
  scene("connector-authorizing", "Connect on the card starts the browser sign-in; the card waits for it with Cancel",
    [wait('[data-connector="card-gmail"]'), click('[data-connector="card-gmail"] [data-act="card-connect"]'),
      wait('[data-connector="card-gmail"][data-card-state="authorizing"]'), check("connector-authorizing")], { connectorCard: "gmail" }),
  scene("connector-expired", "An app whose sign-in expired shows a card that reconnects it",
    [wait('[data-connector="card-gmail"]'), check("connector-expired")], { connectorCard: "expired" }),
  scene("connector-invalid-request", "An incompatible connection request has plain owner copy and a retry",
    [member(1), wait('[data-connector="card-gmail"]'), click('[data-connector="card-gmail"] [data-act="card-connect"]'),
      wait('[data-connector="card-gmail"][data-card-state="failed"]')],
    { connectorCard: "gmail", connectorMember: 1, cardSignIn: "fail", cardFailureKind: "invalid_request",
      cardFailureText: "Gmail 無法接受連線請求的格式，需要更新連線功能。" }),
  // R-CONNECT-01: a card that did not connect says why in its own sentence, with a retry only where
  // pressing again can help. The first is the cause that used to show only 「沒有連上」: nothing had been sent.
  scene("connector-cause-busy", "A sign-in that never left the PC says so, and offers 再試一次",
    [member(1), wait('[data-connector="card-gmail"][data-card-state="failed"]'), check("connector-cause-busy")],
    { connectorCard: "gmail", connectorMember: 1, connectorFailure: { error: "busy", retry: true, fix: null } }),
  scene("connector-cause-refused", "A service that refused says so in its own short words and offers no retry that cannot help",
    [wait('[data-connector="card-gmail"][data-card-state="failed"]'), check("connector-cause-refused")],
    { connectorCard: "gmail", connectorFailure: { error: "refused", retry: false, detail: "This project may not add Gmail" } }),
  scene("connector-cause-unknown", "A failure that could not be named says so honestly and folds the short reason under the details",
    [wait('[data-connector="card-gmail"][data-card-state="failed"]'), check("connector-cause-unknown"), click('[data-connector="card-gmail"] [data-card-disclosure]'),
      scroll('[data-connector="card-gmail"]'), check("connector-cause-unknown-open")],
    { connectorCard: "gmail", connectorFailure: { error: "unknown", retry: true, detail: "protocol · HTTP 502" } }),
  // R-CONNECT-02: the owner's own Google in the conversation, at each step.
  scene("connector-google-steps", "The owner's own Google: the card walks the Google Cloud steps and asks for the Client ID and Client secret",
    [wait('[data-connector="card-google"]'), wait('[data-connector="card-google"] [data-setup-field]'), scroll('[data-connector="card-google"]'), check("connector-google-steps")], { connectorCard: "google" }),
  scene("connector-google-filled", "The Client ID is plain and the Client secret masked; nothing is sent before 連接 Google",
    [wait('[data-connector="card-google"] [data-setup-field]'), type('[data-connector="card-google"] [data-setup-field="client_id"]', "look-client-id.apps.googleusercontent.com"),
      type('[data-connector="card-google"] [data-setup-field="client_secret"]', setupKey), scroll('[data-connector="card-google"]'), check("connector-google-filled")], { connectorCard: "google" }),
  scene("connector-google-authorizing", "連接 Google sends both in the card's one call and waits for the sign-in in the browser",
    [wait('[data-connector="card-google"] [data-setup-field]'), type('[data-connector="card-google"] [data-setup-field="client_id"]', "look-client-id.apps.googleusercontent.com"),
      type('[data-connector="card-google"] [data-setup-field="client_secret"]', setupKey), click('[data-connector="card-google"] [data-inline-submit]'),
      wait('[data-connector="card-google"][data-card-state="authorizing"]'), scroll('[data-connector="card-google"]'), check("connector-google-authorizing")], { connectorCard: "google" }),
  scene("connector-google-connected", "Signed in: the card says which account is connected and how many tools it opens",
    [wait('[data-connector="card-google"] [data-setup-field]'), type('[data-connector="card-google"] [data-setup-field="client_id"]', "look-client-id.apps.googleusercontent.com"),
      type('[data-connector="card-google"] [data-setup-field="client_secret"]', setupKey), click('[data-connector="card-google"] [data-inline-submit]'),
      wait('[data-connector="card-google"][data-card-state="connected"]'), scroll('[data-connector="card-google"]'), check("connector-google-connected")], { connectorCard: "google", cardSignIn: "approve" }),
  scene("connector-google-kept", "With the Client ID kept, a declined sign-in names the cause and one button signs in again",
    [wait('[data-connector="card-google"][data-card-state="failed"]'), scroll('[data-connector="card-google"]'), check("connector-google-kept")],
    { connectorCard: "google", connectorFailure: { error: "denied", retry: true, google: { redirect: "http://127.0.0.1", scopes: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar.events"], configured: true } } }),
  scene("connector-google-rejected", "A client Google refused: the card says so and asks for both fields again",
    [wait('[data-connector="card-google"][data-card-state="failed"]'), wait('[data-connector="card-google"] [data-setup-field]'), scroll('[data-connector="card-google"]'), check("connector-google-rejected")],
    { connectorCard: "google", connectorFailure: { error: "client_rejected", retry: false, fix: "form" } }),
  scene("connector-key", "An app that needs the owner's own key says so on its card, with the button that opens the form",
    [wait('[data-connector="card-acme"]'), check("connector-key")], { connectorCard: "key" }),
  scene("connector-app", "An app that needs a developer app of the owner's own says so on its card",
    [wait('[data-connector="card-orbit"]'), wait('[data-inline-setup] .cn-fields'), click('[data-connector="card-orbit"] [data-card-disclosure]'), check("connector-app")], { connectorCard: "app" }),
  scene("connector-server", "An app on the owner's own server (n8n) asks for its address and token inside its card",
    [wait('[data-connector="card-n8n"]'), wait('[data-connector="card-n8n"] [data-inline-setup] [data-setup-field]'), check("connector-server")], { connectorCard: "server" }),
  scene("connector-server-sent", "The address and token go to the core in the card's one call and the card follows the core's states",
    [wait('[data-connector="card-n8n"] [data-inline-setup] [data-setup-field]'),
      type('[data-connector="card-n8n"] [data-setup-field="url"]', "https://flows.example.test/mcp-server/http"),
      type('[data-connector="card-n8n"] [data-setup-field="token"]', setupKey), click('[data-connector="card-n8n"] [data-inline-submit]'),
      wait('[data-connector="card-n8n"][data-card-state="connected"]'), check("connector-server-sent")], { connectorCard: "server", cardSignIn: "approve" }),
  scene("connector-key-form", "The card's button opens the same form as the store's; nothing is typed into the chat",
    [wait('[data-connector="card-acme"]'), wait('[data-inline-setup] [data-setup-field]'),
      type('[data-inline-setup] [data-setup-field]', setupKey), check("card-setup-form")], { connectorCard: "key" }),
  scene("connector-key-sent", "The key goes to the core in the card's one call and the card follows the core's states",
    [wait('[data-connector="card-acme"]'), wait('[data-inline-setup] [data-setup-field]'),
      type('[data-inline-setup] [data-setup-field]', setupKey), click('[data-inline-submit]'),
      wait('[data-connector="card-acme"][data-card-state="connected"]'), check("card-setup-sent")], { connectorCard: "key", cardSignIn: "approve" }),
  scene("connector-key-rejected", "A key that was not accepted: the card says so and offers the form again, and the member names what to do",
    [member(1), wait('[data-connector="card-acme"]'), wait('[data-inline-setup] [data-setup-field]'), type('[data-inline-setup] [data-setup-field]', setupKey), click('[data-inline-submit]'),
       wait('[data-connector="card-acme"][data-card-state="failed"]'), wait('.tn[data-id="121"] .ra .chat-message[data-reply]'),
      check("card-key-rejected")],
    { connectorCard: "key", connectorMember: 1, cardSignIn: "fail", cardFailureKind: "key_rejected",
      cardFailureText: "Acme Ledger 沒有接受這把金鑰。請在卡片上按「填入金鑰」再貼一次，或到側欄的「連結應用程式」的 Acme Ledger 重新加入。" }),
  scene("connector-reconnected", "Reconnect finishes the sign-in; the card counts the tools and the task resumes once below it",
    [wait('[data-connector="card-gmail"]'), click('[data-connector="card-gmail"] [data-act="card-connect"]'),
      wait('[data-connector="card-gmail"][data-card-state="connected"]'), wait('[data-resumed="121"]'), check("connector-reconnected")],
    { connectorCard: "expired", cardSignIn: "approve" }),
  scene("connector-failed-continued", "A failed connection returns its reason and a self-check continuation to the same conversation",
    [member(1), wait('[data-connector="card-gmail"]'), click('[data-connector="card-gmail"] [data-act="card-connect"]'),
      wait('[data-connector="card-gmail"][data-card-state="failed"]'), wait('.tn[data-id="121"] .ra .chat-message[data-reply]'),
      // The sidebar opens last: below 860px it is a drawer over the chat, and the card must be pressed before it covers it.
      { action: "member-column", collapsed: false },
      { action: "wait-text", selector: '.mb-col [data-member="1"] .mb-row-p', text: "要連上 Gmail" },
      check("failure-owner-copy"), check("card-composio-missing")],
    { connectorCard: "gmail", connectorMember: 1, cardSignIn: "fail", cardFailureKind: "needs_composio_key",
      cardFailureText: "要連上 Gmail，還需要 Composio 金鑰：請到側欄的「連結應用程式」貼上它。我已檢查設定，會在連線完成後繼續原本的工作。" }),
  scene("chat-secret-masked", "A task that needs a connection's key shows its secret card; the key typed into the masked field draws no characters",
    [wait('[data-secret-card="card-notion"]'), type(secretField, lookKey), check("secret-masked")], { secretCard: "notion" }),
  scene("chat-secret-saved-not-resumed", "The key is saved and its task did not continue: the card says both and offers Try again without asking for the key again",
    [wait('[data-secret-card="card-notion"]'), type(secretField, lookKey), click('[data-secret-card="card-notion"] [data-act="card-save"]'),
      wait('[data-secret-card="card-notion"][data-card-error="resume_failed"]'), check("secret-saved-not-resumed")], { secretCard: "notion", resumeFails: true }),
  scene("chat-computer-takeover", "A sign-in request opens the member side panel while chat keeps one centered event",
    [member(1), wait('[data-card-desktop-screen] iframe:not([hidden])'), check("computer-takeover")], { running:"fresh", runningMember:1, desktop:{state:"running",ready:true,control:"member",works:[{id:"private-computer-task",request_id:"private-takeover-request",turn_id:2,state:"waiting_control",tool:"get_desktop_state",reason:"sign_in"}] } }),
  scene("chat-human-control", "我完成了 pressed before the sign-in is done: the form is still there, so the computer stays the owner's and the card says so",
    [member(1), wait(pcCard), click(`${pcCard} [data-act="card-done"]`), wait(`${pcCard}[data-card-note="still"]`), check("pc-human-control")], { computerCard: "signin" }),
  scene("chat-handback", "我完成了 after the sign-in: the computer goes back, the card goes away and the member gives its reply",
    [member(1), wait(pcCard), click(`${pcCard} [data-act="card-done"]`), waitGone(pcCard), wait('.tn[data-id="141"] .message-text'), check("pc-handback")], { computerCard: "signin", signedIn: true }),
  scene("local-permission-card", "A step that needs the owner's yes shows a permission card in the chat: the exact action, 拒絕, 一律允許 and 允許一次, and the gold card stays away",
    [wait(permCard("perm-gmail")), check("local-permission-card")], { permissionCard: "tool" }),
  scene("permission-detail-label", "Permission detail labels keep one line beside a wrapping value", [wait(permCard("perm-gmail")), click(`${permCard("perm-gmail")} [data-card-disclosure]`), check("permission-detail-label")], { permissionCard: "tool" }),
  scene("composio-readable-result", "A Composio result names the action and useful fields without a raw object", [member(1), wait('.thread .chat-message'), check("composio-readable-result")], { composioResults: true }),
  scene("local-command-consent", "All-member consent names the member and keeps the exact command only in the shared card",
    [member(1), wait(permCard("perm-local")), check("local-command-card")], { localCommand: "first" }),
  scene("local-command-later", "Later command approval has Allow and Skip in the same card, with no way into a setting",
    [member(1), wait(permCard("perm-local")), check("local-command-card")], { localCommand: "later" }),
  scene("local-command-background", "Background local approval uses the same member card and a thirty-minute expiry",
    [member(1), wait(permCard("perm-local")), check("local-command-card")], { localCommand: "background" }),
  ...["once", "always", "never", "deny"].map(choice => scene(`local-command-${choice}`, `The real ${choice} button settles the local command card`,
    [member(1), wait(permCard("perm-local")), click(`${permCard("perm-local")} [data-act="perm-${choice}"]`), wait(`${permCard("perm-local")}:not([data-card-state="pending"])`), check("local-command-settled")], { localCommand: "first" })),
  scene("draft-preference-ask-first", "A member set to send mail itself still asks when the owner's rule says to ask first: the card names the rule and has no 一律允許",
    [member(1), { action: "open-details" }, ...gear, ...msKind('tools'), wait('.ms-pane [data-ms="draft"]'), check("member-draft-switch"),
      ...closeSettings, { action: "close-details-if-open" },
      wait(permCard("perm-rule")), check("draft-preference-ask-first")], { permissionCard: "ask-first", memberDraftFirst: false }),
  scene("email-draft-edit", "The owner edits the copy and the subject of a member's email draft: each edit is a new version, the card holds the newest digest and nothing is sent",
    [member(1), wait(mailCard), type(mailField("cc"), "boss@example.com"), wait(`${mailCard}[data-version="2"]`), type(mailField("subject"), "回覆：週四下午三點的會議（改期確認）"),
      wait(`${mailCard}[data-version="3"]`), check("email-draft-edit")], { mailDraft: "draft", mailCopy: "reviewer@example.com" }),
  scene("email-draft-discard", "捨棄 drops the draft: one quiet line, and nothing is saved or sent",
    [member(1), wait(mailCard), click(`${mailCard} [data-act="mail-discard"]`), wait(`${mailCard}[data-mail-state="discarded"]`), check("email-draft-discard")], { mailDraft: "draft" }),
  scene("email-draft-handed-off", "The owner lets 小森 send the reply: one centred line in 小晴's chat, and the same version editable in 小森's chat; nothing is sent",
    [member(1), wait('[data-mail-offer="mail-1"]'), click('[data-mail-offer="mail-1"] [data-act="mail-handover-yes"]'), wait('[data-mail-handed="mail-1"]'), check("mail-handed-first"),
      member(2), wait(mailCard), check("email-draft-handed-off")], { mailDraft: "draft", mailOffer: true, mailCopy: "reviewer@example.com" }),
  scene("composer-learn", "A corrected dictated name is learned on send with one notice", [
    { action: "dictation-paste", selector: ".cmp-input", text: dictationText.before },
    type(".cmp-input", dictationText.after), check("composer-pair"), click(".cmp-send"),
    check("composer-learn"), check("composer-pair"),
  ], { dictationText }),
  scene("members-expanded", "Original Raphael emblem and expanded member column", [{ action: "member-column", collapsed: false }, check("member-column")]),
  scene("primary-contact-column", "The chief takes the first conversation row, with the crown, and Raphael is not in the sidebar", [{ action: "member-column", collapsed: false }, check("member-column"), check("primary-column")], { primaryMember: 1 }),
  scene("primary-contact-menu", "The chief's own menu ends with 換成其他角色 after a hairline, without a star", [{ action: "member-column", collapsed: false }, click('.mb-col [data-member-more="1"]'), wait('#app-popover [data-pick="primary"]'), check("primary-menu")]),
  scene("member-row-menu", "A member's row menu is grouped: 釘選, 移到分組, 標為未讀 | 編輯 | 分享為範本 | 隱藏, 刪除 in red", [{ action: "member-column", collapsed: false }, click('.mb-col [data-member-more="2"]'), wait('#app-popover [data-pick="delete"]'), check("member-menu")]),
  scene("primary-contact-picker", "換成其他角色 in 小晴's menu opens 選擇主要聯絡對象: the other slimes as buttons (never Raphael), and choosing 小森 readies the primary action", [...primaryMenu(1), click('.mb-primary-picker [data-id="2"]'), check("primary-picker")], { primaryMember: 1 }),
  scene("primary-contact-picker-long", "With fifteen characters, more than the list shows at once, every row of 選擇主要聯絡對象 keeps its face, name and words whole and the list scrolls", [...primaryMenu(1), click('.mb-primary-picker [data-id="2"]'), check("primary-picker")], { primaryMember: 1, sidebarDrag: true }),
  scene("member-no-own-folder", "Member settings never show or open the member's own folder", [...msFolders, check("member-no-own-folder")], { projectFolders: true }),
  scene("composer-folder", "The work folder sits after the permission control", [member(1), wait(workFolder), check("composer-folder"), check("composer-row-fits")], { projectFolders: true, projectSelected: true }),
  scene("composer-folder-menu", "One shared menu has no folder, recent folders, the picker and the branch submenu", [...openFolder, wait(branchDetail),
    check("composer-folder-menu"), check("composer-folder-remove-hidden"), hover(recentChoice), check("composer-folder-remove-hover"),
    hover(noFolder), check("composer-folder-remove-hidden"), key("Home"), key("ArrowDown"), check("composer-folder-remove-focus"),
    key("ArrowDown"), check("composer-folder-remove-focused-icon")], { projectFolders: true, projectSelected: true }),
  scene("composer-folder-added", "The picker adds a folder and chooses it for the member", [...openFolder, check("composer-folder-none"),
    click(newFolder), waitGone(folderMenu), { action: "wait-text", selector: workFolder, text: "交付成果" }, check("composer-folder-added")], { projectFolders: true }),
  scene("project-folder-picker-cancel", "Cancelling the native picker leaves projects and the selection alone", [...openFolder,
    click(newFolder), waitGone(folderMenu), check("project-folder-picker-cancel")], { projectFolders: true, folderCancel: true }),
  scene("project-folder-remove", "The recent folder's icon asks in the red dialog before forgetting the folder", [...openFolder,
    hover(recentChoice), click(recentRemove), wait('.mb-delete'), check("project-folder-confirm"), click('.mb-delete [data-dlg="cancel"]'),
    waitGone('.mb-delete'), check("project-folder-remove-cancelled"), key("Enter"), wait(folderMenu), key("Home"), key("ArrowDown"), key("ArrowDown"),
    key("Enter"), wait('.mb-delete'), check("project-folder-confirm"), click('.mb-delete [data-dlg="delete"]'),
    { action: "wait-text", selector: workFolder, text: "選擇資料夾" }, check("project-folder-removed")], { projectFolders: true, projectSelected: true }),
  scene("composer-folder-many", "Recent folders scroll independently of the picker", [...openFolder, check("composer-folder-many")], { manyProjects: true }),
  scene("composer-branch", "The submenu checks the local branch and switches the project by keyboard", [...openFolder, wait(branchDetail),
    key("End"), key("ArrowRight"), wait(branchList), check("composer-branch"), key("ArrowLeft"), waitGone(branchList), check("composer-branch-back"),
    key("ArrowRight"), wait(branchList), key("ArrowUp"), key("Enter"), waitGone(folderMenu), click(workFolder),
    { action: "wait-text", selector: branchDetail, text: "draft" }, hover(branchRow), wait(`${branchDraft}[aria-checked="true"]`),
    check("composer-branch-switched")], { projectFolders: true, projectSelected: true }),
  scene("composer-branch-slow", "A switch Git made but answered too late shows a toast and the actual branch", [...openFolder, wait(branchDetail),
    hover(branchRow), wait(branchDraft), click(branchDraft), wait(".toast"), click(workFolder),
    { action: "wait-text", selector: branchDetail, text: "draft" }, check("composer-branch-slow")], { projectFolders: true, projectSelected: true, branchSwitchSlow: true }),
  // The composer's + menu (R-UI-166): files, the folder, slash commands, then apps and skills as submenus of switches that are the member's settings.
  scene("nav-layer-plus", "Back closes the apps submenu and leaves the composer menu open", [
    ...plusOpen, click('#app-popover [data-plus="apps"]'), wait('#app-submenu [data-app]'),
    sideButton("back"), waitGone("#app-submenu"), sideButton("forward"), waitGone("#app-submenu"), wait("#app-popover.composer-plus"), check("composer-plus-menu"),
  ], plusFixture),
  scene("composer-plus-menu", "The composer's + opens one menu: files with its shortcut, the folder, slash commands, then apps and skills with chevrons, each row with its own icon", [...plusOpen, check("composer-plus-menu")], plusFixture),
  scene("composer-plus-apps", "應用程式 opens beside its row: browse, manage, a line, then every connected app with its own mark and a switch in the member's colour", [...plusOpen, click('#app-popover [data-plus="apps"]'), wait('#app-submenu [data-app]'), check("composer-plus-apps")], plusFixture),
  scene("composer-plus-skills", "技能 opens beside its row: the member's skills each with a switch, a line, then 管理技能", [...plusOpen, click('#app-popover [data-plus="skills"]'), wait('#app-submenu [data-skill]'), check("composer-plus-skills")], plusFixture),
  scene("composer-plus-apps-saved", "An app switched off in the + menu is off in the member's 工具 tab, which 管理應用程式 opens", [...plusOpen, click('#app-popover [data-plus="apps"]'), wait('#app-submenu [data-app]'), click('#app-submenu [data-app]'), wait('#app-submenu [data-app][aria-checked="false"]'), click('#app-submenu [data-plus="manage-apps"]'), wait('.ms-pane:not([hidden]) [data-k="ms-tools"]'), wait('.ms-pane [data-ms="tool"][aria-checked="false"]'), check("composer-plus-apps-saved")], plusFixture),
  scene("composer-plus-skills-saved", "A skill switched off in the + menu is off in the member's 技能與指令 tab, which 管理技能 opens", [...plusOpen, click('#app-popover [data-plus="skills"]'), wait('#app-submenu [data-skill]'), click('#app-submenu [data-skill]'), wait('#app-submenu [data-skill][aria-checked="false"]'), click('#app-submenu [data-plus="manage-skills"]'), wait('.ms-pane:not([hidden]) [data-k="ms-skills"]'), wait('.ms-pane [data-ms="skill-toggle"][aria-checked="false"]'), check("composer-plus-skills-saved")], plusFixture),
  scene("primary-contact-set", "換成其他角色, then 小森, hands the chief's place on without changing rooms, tasks or conversations", [...primaryMenu(), click('.mb-primary-picker [data-id="2"]'), click('.mb-primary-picker [data-dlg="set"]'), wait('.mb-col .mb-chief[data-member="2"]'), member(1), { action: "open-details" }, ...gear, wait(".ms-pane .ms-face"), check("primary-set")]),
  scene("primary-room-chief", "The current chief wears the room crown and writes its one wrap-up", [{ action: "member-column", collapsed: false }, room(1), wait(".au-room-wrapup"), check("primary-room-chief")], { primaryMember: 1, roomWrapup: true }),
  scene("chat", "Conversation with public progress, replies and an attachment", [wait(".ra .chat-message[data-reply]"), check("conversation-design")]),
  scene("message-text-colour", "A message's text is the normal text colour whatever its kind (reply, timed progress) or its turn's state (done, running, failed, denied, expired, stopped)", [wait(".ra .chat-message[data-reply]"), check("message-text-colour")]),
  scene("conversation-share", "Share sits at the header's right, opposite the status light, in a member's conversation", [
    member(1), wait('.mb-head [data-act="share-member"]:not([hidden])'), check("conversation-share"),
    click('.mb-head [data-act="share-member"]'), wait('#app-popover .menu-action'), check("conversation-share-menu"),
  ]),
  scene("plain-bot-chat", "Raphael's stored two-message 《答。…》 reply reads plainly", [wait(".ra .chat-message[data-reply]"), check("conversation-design"), check("plain-bot-chat")], { splitReply: true }),
  scene("centred-system-events", "Hand-off, consultation and meeting lines centred between question and answer", [wait("[data-handoff-group]"), check("centred-system-events")], { systemEvents: true }),
  scene("bot-ask-centred", "The asker's chat names the colleague it asked in one centred line that opens their conversation on the question and the answer",
    [member(2), wait('[data-handoff="x71"]'), check("bot-ask-centred"), click('[data-handoff="x71"]'), wait('.peer-chat'), check("bot-ask-expanded")], { colleagues: 1 }),
  scene("peer-chat", "The line opens the real conversation between two members in place",
    [wait('[data-handoff="61"]'), click('[data-handoff="61"] .event-count'), wait('.peer-chat'), check("peer-chat")], { peerChat: true }),
  scene("message-identifiers", "Identifiers with underscores keep them in the owner's words and in a member's reply",
    [wait('[data-handoff="61"]'), check("message-identifiers-thread")], { peerChat: true, identifiers: true }),
  scene("message-identifiers-peer", "Identifiers with underscores keep them in a hand-off between two members",
    [wait('[data-handoff="61"]'), click('[data-handoff="61"] .event-count'), wait('.peer-chat'), check("message-identifiers-peer")], { peerChat: true, identifiers: true }),
  scene("peer-chat-close", "Close chat returns to the thread and the line",
    [wait('[data-handoff="61"]'), click('[data-handoff="61"] .event-count'), wait('.peer-chat'), click('.peer-close'), check("peer-chat-closed")], { peerChat: true }),
  scene("bot-message-from-centred", "A colleague's question is one centred 與 X 的 N 則訊息 line where it came in the asked member's chat",
    [member(1), wait('[data-exchange="71"]'), check("bot-message-from")], { colleagues: 1 }),
  scene("bot-exchange-count", "Work a colleague handed over is a turn in the receiver's chat, under who it came from",
    [member(1), wait('.exchange-event'), check("bot-exchange-count")], { colleagues: 2 }),
  scene("bot-exchange-expanded", "The line opens the two members' conversation on what was asked",
    [member(1), wait('.exchange-event'), click('.exchange-event .event-count'), wait('.mb-chat:not([hidden]) > .peer-chat'), check("bot-exchange-expanded")], { colleagues: 2 }),
  scene("slash-usage", "The app's /usage leads the slash menu under 內建", [type(".composer .cmp-input", "/"), wait('.slash-menu [data-value="app:usage"]'), check("slash-app-first"), check("slash-commands")], { commands: [{ id: 1, member_id: 0, name: "review", description: "整理研究重點", template: "整理研究重點" }] }),
  scene("slash-usage-opened", "Choosing /usage opens Settings › 用量 and sends nothing", [type(".composer .cmp-input", "/usa"), wait('.slash-menu [data-value="app:usage"]'), click('.slash-menu [data-value="app:usage"]'), wait('[data-usage-tab="overview"]'), check("slash-usage-opened")]),
  scene("slash-commands", "Slash command menu follows the slash character", [type(".composer .cmp-input", "/"), wait(".slash-menu"), check("slash-commands")], { commands: [{ id: 1, member_id: 0, name: "review", description: "整理研究重點", template: "整理研究重點" }] }),
  scene("slash-many", "Thirty skills under a / are one list that scrolls, as the @ menu: no 下一頁", [type(".composer .cmp-input", "/"), wait(".slash-menu"), check("slash-many"), check("slash-commands")],
    { skills: Array.from({ length: 30 }, (_, index) => ({ id: 300 + index, member_id: 0, name: `skill-${index}`, slash_name: `skill-${index}`, description: `整理第 ${index + 1} 類資料，寫成可以直接使用的摘要與清單`, enabled: true, source: "owner" })) }),
  // R-MENU-05: a / opens the menu wherever it begins a word, as an @ does; a / inside a word or an address does not.
  scene("slash-after-words", "Slash menu opens beside a slash typed after other words", [type(".composer .cmp-input", "請幫我整理這份報告"), type(".composer .cmp-input", "請幫我整理這份報告 /"), wait(".slash-menu"), check("slash-after-words")], slashAfterWords),
  // The app's /usage stands first in the menu (R-SLASH-APP-01): one arrow down reaches the member's /review.
  scene("slash-after-words-pick", "Picking a name after words puts it where the slash was", [type(".composer .cmp-input", "請幫我整理這份報告 /"), wait(".slash-menu"), key("ArrowDown"), key("Tab"), check("slash-after-words-picked")], slashAfterWords),
  scene("slash-inside-word", "A slash inside an address or a word closes the menu and opens none", [type(".composer .cmp-input", "請看 /"), wait(".slash-menu"), type(".composer .cmp-input", "請看 https://example.com/review 或 a/b"), waitGone("#app-popover"), check("slash-inside-word")], slashAfterWords),
  scene("composer-task-stop","Running private task uses the same composer slot", [wait('.composer[data-task-state="running"] .cmp-voice'), check('p04-task-slot')], {running:true}),
  scene("running", "Conversation while a reply is being prepared", [wait('.live-presence'), check("conversation-running")], { running: true }),
  { ...scene("running-motion", "A reply that has just started: its dots move inside their row, held at the top of their bounce, and it says once what is happening", [wait('.live-presence'), { action: "freeze-motion", at: 600 }, check("work-dots")], { running: "fresh" }), motion: true },
  scene("admin-approval", "Raphael's approval survives a concurrent member question", [
    wait('.ask-card-host:not([hidden])'),
    { action: "main-event", event: { type: "AgentQuestion", id: "concurrent-member", member_id: 1, prefix: "問", text: "要儲存研究摘要嗎？", tier: "T2", timeout_ms: 30_000 } },
    member(1), wait('.ask-card-host[data-id="concurrent-member"]:not([hidden])'),
    member(0), wait('.ask-card-host:not([data-id="concurrent-member"]):not([hidden])'), check("admin-approval"),
  ], { adminApproval: "create" }),
  scene("admin-approval-batch", "One approval lists eight members and the new group", [wait('.ask-card-host:not([hidden])'), check("admin-approval-batch")], { adminApproval: "batch" }),
  scene("admin-approval-long", "Complete long instructions remain readable in the approval card", [wait('.ask-card-host:not([hidden])'), check("admin-approval-long")], { adminApproval: "long" }),
  scene("admin-delete-approval", "Deleting a member requires explicit approval, in words with no JSON", [wait('.ask-card-host[data-tier="T3"]:not([hidden])'), check("admin-approval")], { adminApproval: "delete" }),
  // One press of 是 answers it: the scene presses once and the card settles.
  scene("admin-delete-approved", "One press of the yes settles the card of a change that cannot be undone", [wait('.ask-card-host[data-tier="T3"]:not([hidden])'), click('.ask-yes'), wait('.composer:not([hidden])'), check("admin-answered-once")], { adminApproval: "delete" }),
  // Several changes in one turn are one card with a line each and one yes.
  scene("admin-delete-many", "Three changes that cannot be undone are one card, a line each, in the owner's language", [wait('.ask-card-host[data-tier="T3"]:not([hidden])'), check("admin-delete-many")], { adminApproval: "deleteMany" }),
  scene("admin-delete-many-approved", "One press of the yes answers all three changes once, and the card settles", [wait('.ask-card-host[data-tier="T3"]:not([hidden])'), click('.ask-yes'), wait('.composer:not([hidden])'), check("admin-answered-once")], { adminApproval: "deleteMany" }),
  scene("admin-approved", "Approve creation and select the live member", [wait('.ask-card-host:not([hidden])'), click('.ask-yes'), member(8), { action: "open-details" }, wait('.mb-det:not([hidden])'), check("admin-created")], { adminApproval: "create" }),
  scene("admin-denied", "Declining creation leaves the team unchanged", [wait('.ask-card-host:not([hidden])'), click('.ask-no'), wait('.composer:not([hidden])'), check("admin-denied")], { adminApproval: "create" }),
  scene("member-draft", "Editable member draft cards in the conversation", [wait('.draft-panel:not([hidden])'), check("member-draft")], { adminApproval: "draft" }),
  scene("member-draft-edit", "Owner edits a member draft and removes another before confirming", [wait('.draft-panel:not([hidden])'), click('[data-draft-id="draft-1"] [data-draft-act="more"]'), type('[data-draft-id="draft-1"] [data-draft-field="role"]', "首席營運長"), click('[data-draft-id="draft-3"] [data-draft-act="remove"]'), check("member-draft-edit")], { adminApproval: "draft" }),
  scene("member-draft-done", "Confirmed drafts settle into a summary and add members to the column", [wait('.draft-panel:not([hidden])'), click('[data-draft-act="confirm"]'), check('member-draft-submitted'), wait('.draft-done'), click('[data-act="draft-done"]'), wait('.draft-done.is-open'), check("member-draft-done")], { adminApproval: "draft" }),
  scene("empty", "Raphael's conversation without turns is the ordinary layout: an empty thread and the composer docked at the bottom, no start screen", [wait(".ra-dock .composer"), check("conversation-empty")], { turns: [] }),
  scene("member-empty", "A slime's conversation without turns (its greeting did not come) is the same ordinary layout, the composer docked at the bottom", [member(1), wait(".ra-dock .composer"), check("conversation-empty")], { turns: [], greetRefused: true }),
  // 新增角色 is one small dialog over the dimmed window: the slime, the name, the shared picker, 取消 and 建立.
  scene("member-maker", "新增角色 is a small centred dialog: the large slime, the name under it, the tabbed picker, 取消 and a 建立 that waits for a name", [...makerOpen, check("member-maker")]),
  scene("nav-layer-maker", "Back keeps an unsaved member name, then closes the clean maker. Forward restores its avatar tab", [
    ...makerOpen, type("#mb-new-name", "Robin"), click('.cr-dialog [data-slime-tab="gray"]'),
    wait('.cr-dialog [data-slime-tab="gray"][aria-selected="true"]'), sideButton("back"), check("nav-maker-draft"),
    type("#mb-new-name", ""), sideButton("back"), waitGone(".cr-dialog"),
    sideButton("forward"), wait('.cr-dialog [data-slime-tab="gray"][aria-selected="true"]'),
  ]),
  scene("member-maker-chosen", "A tab moves nothing, a slime changes the large one, a name makes 建立 pressable", [...makerOpen, check("member-maker-box"), click('.cr-dialog [data-slime-tab="purple"]'), check("member-maker-tab"), click('.cr-dialog [data-slime-character="horn-lavender"]'), type("#mb-new-name", "小葵"), check("member-maker-chosen")]),
  scene("member-maker-made", "建立 opens the member, which speaks first and asks what it is for", [...makerOpen, ...makerGoggles, click('.cr-dialog [data-dlg="create"]'), waitGone(".cr-dialog"), { action: "wait-text", selector: ".page-agent .ra-body", text: "小綠" }, check("member-maker-made")]),
  scene("member-maker-enter", "Enter in the name makes the member as 建立 does", [...makerOpen, ...makerGoggles, key("Enter"), waitGone(".cr-dialog"), { action: "wait-text", selector: ".page-agent .ra-body", text: "小綠" }, check("member-maker-made")]),
  scene("member-maker-greeting", "While its own model writes the greeting, the new member is typing and nothing is put in the owner's mouth", [...makerOpen, ...makerGoggles, click('.cr-dialog [data-dlg="create"]'), waitGone(".cr-dialog"), check("member-maker-greeting")], { greetingPending: true }),
  scene("member-maker-taken", "A name another member has is refused in the dialog: it stays open with the name kept and nothing is made", [...makerOpen, type("#mb-new-name", "小森"), click('.cr-dialog [data-dlg="create"]'), wait('.cr-dialog #mb-new-name[aria-invalid="true"]'), check("member-maker-taken")]),
  scene("member-maker-escape", "Escape closes 新增角色 and nothing is made", [...makerOpen, type("#mb-new-name", "小綠"), key("Escape"), waitGone(".cr-dialog"), check("member-maker-closed")]),
  scene("member-maker-x", "The × closes 新增角色 and nothing is made", [...makerOpen, type("#mb-new-name", "小綠"), click('.cr-dialog .mb-dlg-head [data-dlg="close"]'), waitGone(".cr-dialog"), check("member-maker-closed")]),
  scene("member-maker-cancel", "取消 closes 新增角色 and nothing is made", [...makerOpen, type("#mb-new-name", "小綠"), click('.cr-dialog [data-dlg="cancel"]'), waitGone(".cr-dialog"), check("member-maker-closed")]),
  // Complete workflows exercised through the real page.
  scene("member-delete-ask", "A member without a computer is asked about the same way: its name, one sentence, Cancel and Delete", [
    member(2), { action: "member-column", collapsed: false }, click('.mb-col [data-member-more="2"]'), click('#app-popover [data-pick="delete"]'), wait(".mb-dialog.mb-confirm"),
    check("member-delete-ask"), check("delete-confirmation")]),
  scene("member-delete","A member is deleted from its ⋯ menu after the confirmation: its row leaves and a notice says so", [
    member(2), { action: "member-column", collapsed: false }, click('.mb-col [data-member-more="2"]'), click('#app-popover [data-pick="delete"]'), wait(".mb-dialog"),
    click('.mb-dialog [data-dlg="delete"]'), waitGone('.mb-col [data-member="2"]'), check("member-deleted")]),
  // The panel's close is one of the window edges' soft round buttons (R-UI-16), so it has a surface.
  scene("details", "Title opens member details", [...details, click('.mb-det-head'), check("details-pointer-focus")]),
  scene("raphael-details", "Title opens Raphael details", [{ action: "open-details" }, check("member-details")]),
  ...[0, 1].map(id => scene(`speaker-draft-${id ? "member" : "chief"}`, "Every speaker can turn the shared draft preference off in details settings", [
    member(id), { action: "open-details" }, ...gear, ...msKind('tools'), wait('.ms-pane [data-ms="draft"][aria-checked="true"]'),
    click('.ms-pane [data-ms="draft"]'), wait('.ms-pane [data-ms="draft"][aria-checked="false"]'), check('settings-draft-grouped'),
  ])),
  scene("speaker-draft-profile", "The member settings page holds the draft preference as one switch row with the page's own words", [
    ...details, ...gear, ...msKind('tools'), wait('.ms-pane [data-ms="draft"][aria-checked="true"]'),
  ]),
  scene("composer-model-small", "The composer's model menu opens as a small card: the model and its depth, nothing else", [click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-now .mc-range'), check("composer-model-small"), check("depth-fill-covers-thumb"), check("emblem-sharp")]),
  scene("composer-model-favorites", "What the owner starred in Settings comes first in its provider's list, one press from the model", [click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-pick'), click('.cb-pick'), wait('.cb-menu .cb-list [data-model]'), check("composer-model-browse"), check("composer-favorites")]),
  scene("composer-model-sources", "One card on the composer: the provider's mark at the top left lists the connected providers, and a provider pressed lists its models under a centred title", [member(1), click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-now'), check("composer-model-small"), click('.cb-src'), wait('.cb-menu .cb-source'), check("composer-model-browse"), check("composer-model-providers"), click('.cb-menu [data-cb-source="cli:codex"]'), wait('.cb-menu [data-model="cli:codex:gpt-6.1"]'), check("composer-model-browse"), click('.cb-menu .cb-back'), wait('.cb-menu .cb-source'), click('.cb-menu [data-cb-source="cli:claude"]'), wait('.cb-menu [data-model="cli:claude:claude-sonnet-5-5"]'), check("composer-model-browse"), click('.cb-menu .cb-back'), click('.cb-menu .cb-back'), wait('.cb-now:not([hidden]) .cb-pick'), check("composer-model-small")]),
  scene("composer-model-same", "Whatever the source, the card is the same: the source, the model, one ruler of depth", [click('.composer .cmp-model .mp-trigger'), wait('.cb-now .mc-range'), check("composer-card-same"),
    ...[["cli:claude", "cli:claude:claude-sonnet-5-5"], ["cli:codex", "cli:codex:gpt-6.1"], ["cli:gemini", "cli:gemini:gemini-pro"], ["openrouter", "maker/model-40"], ["openrouter", "maker/no-depth"], ["chatgpt", "@chatgpt:gpt-6-sol"]].flatMap(([source, model]) => [click('.cb-src'), click(`.cb-menu [data-cb-source="${source}"]`), click(`.cb-menu [data-model="${model}"]`), wait(`.cb-now:not([hidden]) .cb-pick`), waitGone(`.cb-menu [data-model="${model}"]`), check("composer-card-same")])], { chatgptSignedIn: true, modelsMany: true }),
  scene("composer-model-long", "A long list is one list that scrolls inside the card, with a search above it", [click('.composer .cmp-model .mp-trigger'), wait('.cb-now'), click('.cb-src'), click('.cb-menu [data-cb-source="openrouter"]'), wait('.cb-search'), check("composer-model-browse"), check("composer-model-long"), type('.cb-search', 'Model 40'), wait('.cb-list [data-model="maker/model-40"]'), check("composer-model-browse")], { modelsMany: true }),
  scene("composer-model-none", "With nothing connected the card says so and its one button leads to 新增供應商", [click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-none'), check("composer-model-none")], { noSources: true }),
  scene("composer-model-none-add", "新增供應商 on the empty card opens the list of every way to connect, subscriptions first", [click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-none'), click('.cb-menu .cb-add-first'), wait('#pv-dialog'), check("provider-directory")], { noSources: true }),
  scene("composer-model-off", "A model whose provider was turned off stays shown and says the provider is not connected", [click('.composer .cmp-model .mp-trigger'), wait('.cb-menu .cb-now .is-off'), check("composer-model-off")], { openrouterOff: true }),
  scene("composer-model-menu", "Choosing a model turns the card back to it, with the depth of thought to drag", [member(1), click('.composer .cmp-model .mp-trigger'), wait('.cb-menu'), click('.cb-src'), click('.cb-menu [data-cb-source="cli:codex"]'), click('.cb-menu [data-model="cli:codex:gpt-6.1"]'), wait('.cb-menu .mc-range'), check("composer-model-menu"), { action: "slider-stop", selector: ".cb-menu .mc-range", level: "last" }, { action: "wait-text", selector: ".cb-menu .cb-now .cb-effort", text: "極高" }, check("composer-model-depth")]),
  scene("composer-opened-calm", "Opening a conversation puts the caret in the composer, and its line stays quiet: a jump lights nothing", [member(1), wait(".composer .cmp-input"), check("composer-line-calm")]),
  scene("composer-engaged", "Pressed into, the empty composer's line brightens while the owner is in it", [member(1), click(".composer .cmp-input"), wait(".composer[data-engaged]"), check("composer-line-engaged")]),
  scene("composer-long-link", "A long link pasted into the composer stands whole in the link colour, and the words around it read normally", [linked(".composer .cmp-input"), wait(".composer .cmp-input .cmp-link"), check("composer-url-chip")]),
  scene("composer-long-link-sent", "The link goes out whole, exactly as it stood in the field (the sent bubble itself is room-long-link's)", [linked(".composer .cmp-input"), wait(".composer .cmp-input .cmp-link"), key("Enter"), waitGone(".composer .cmp-input .cmp-link"), check("composer-link-sent")]),
  // R-UI-168: a mistyped address is corrected a letter at a time, at its end and inside it.
  scene("composer-link-edit", "Backspace at a link's end takes one letter, and the caret moves into it to take another; it stays a link", [paste(".composer .cmp-input", { text: LONG_LINK }), wait(".composer .cmp-input .cmp-link"), key("Backspace"), key("ArrowLeft"), key("ArrowLeft"), key("Backspace"), check("composer-link-edit")]),
  scene("room-long-link", "A group's composer treats a long link the same", [room(1), linked("#room-message"), wait(".au-room-pane .composer .cmp-input .cmp-link"), check("composer-url-chip"), key("Enter"), wait(".au-room-message .message-link"), check("room-link-sent")]),
  scene("room-composer-files", "An image pasted or dropped into a group comes to its composer with its picture", [...twoPictures, check("room-composer-files")]),
  scene("room-composer-drop-sign", "Dragging a file over a group shows the same sign as a conversation, above the composer", [room(1), dropFile(".au-room-pane .ra-stage", "dropped.png", { hold: true }), wait(".au-room-pane .attachment-drop:not([hidden])"), check("room-drop-sign")]),
  scene("nav-layer-picture", "Back puts away the picture and leaves the drafts in the same group. Forward restores the picture", [
    ...twoPictures, click(".au-room-pane .composer .cmp-pic"), wait(".media-lightbox .lb-img"),
    sideButton("back"), waitGone(".media-lightbox"), wait(".au-room-pane .composer .cmp-chip + .cmp-chip"),
    sideButton("forward"), wait(".media-lightbox .lb-img"),
  ]),
  scene("room-draft-picture-opened", "A picture waiting on the composer opens large when its thumbnail is pressed", [...twoPictures, click(".au-room-pane .composer .cmp-pic"), wait(".media-lightbox .lb-img"), check("room-picture-opened")]),
  scene("room-files-sent", "A picture sent to a group shows in its message and opens large", [...twoPictures, key("Enter"), wait('.au-room-message .attachment-picture img[src^="http://raphael-media.localhost/"]'), check("room-files-sent"), check("owner-pictures-row"), click(".au-room-message .attachment-picture"), wait(".media-lightbox .lb-img"), check("room-picture-opened")]),
  scene("room-files-words-sent", "Pictures sent to a group with words: the message's actions stand beside the words' bubble, not between the pictures and it", [...twoPictures, type("#room-message", "請看這兩張畫面"), key("Enter"), wait('.au-room-message .owner-message .attachment-picture img[src^="http://raphael-media.localhost/"]'), check("owner-picture-actions")]),
  scene("room-question-card", "A member's permission question waits in the group, above its composer, and the group's row says so", [room(1), wait('.au-room-pane .ra-bgq .permission-card'), check("room-question-card")], { roomQuestion: true }),
  scene("question-reminder", "A question that opens elsewhere is announced in one floating button", [member(1), { action: "main-event", event: { type: "WorkerChanged", task_id: 950, state: "waiting", running: true } }, wait('.toast button[data-question-room]'), check("question-reminder")], { roomQuestion: true, roomQuestionLate: true }),
  scene("member-brain-saved", "In a member's conversation the composer chooses that member's model and finds it there again, moving no one else", [member(1), click('.composer .cmp-model .mp-trigger'), wait('.cb-menu'), click('.cb-src'), click('.cb-menu [data-cb-source="cli:codex"]'), click('.cb-menu [data-model="cli:codex:gpt-6.1"]'), wait('.cb-now:not([hidden]) .cb-pick'), check("member-brain-saved"), click('.composer .cmp-model .mp-trigger'), waitGone('.cb-menu'), click('.composer .cmp-model .mp-trigger'), click('.cb-src'), click('.cb-menu [data-cb-source="cli:codex"]'), wait('.cb-menu [data-model="cli:codex:gpt-6.1"][aria-checked="true"]'), check("member-brain-saved")]),
  scene("raphael-skills", "Raphael uses the same skills as every member: a name with a switch, and a view of its own with the text, and a delete that asks in the red dialog, which is final", [{ action: "open-details" }, ...gear, click('.ms-pane .ms-nav [data-cat="skills"]'), wait('.ms-pane .ms-nav [data-cat="skills"][aria-current="page"]'), wait('.ms-pane [data-ms="skill-open"][data-id="31"]'), click('.ms-pane [data-ms="skill-open"][data-id="31"]'), wait('.ms-pane #ms-skill-text'), check("growing-skills"), click('.ms-pane [data-ms="skill-more"]'), click('#app-popover [data-pick]'), wait('.mb-delete'), click('.mb-delete [data-dlg="delete"]'), waitGone('.ms-pane [data-ms="skill-open"][data-id="31"]'), check("skill-deleted-final")], { skills: [learnedSkill(0), sharedSourceSkill], memberSettings: true }),
  // A routine is read, not filled in; its member changes it in the conversation.
  scene("details-routine-view", "A routine opens to read: when it runs, who runs it and its instructions, with nothing to type, save or delete", [...details, wait('.mb-det [data-det="routine-open"]'), click('.mb-det [data-det="routine-open"]'), wait('.mb-dialog.rv-dialog'), check("routine-view")]),
  scene("details-routine-hover", "Under the pointer the whole routine row lights, its switch inside it", [...details, wait('.mb-det [data-det="routine-open"]'), hover('.mb-det [data-det="routine-open"]'), check("routine-row-hover")]),
  scene("details-closed", "Scrim or title closes details after expanding the member column", [{ action: "member-column", collapsed: false }, ...details, { action: "close-details" }, wait('.conversation-trigger[aria-expanded="false"]')]),
  // Raphael's and every member's settings are one page (member-settings.ts); the old panel tabs are its rows and views.
  ...["routines", "skills", "commands", "notify"].map(tab => scene(`details-${tab}`, `Member ${tab} pane`, [...details, ...(tab === "routines" ? [] : gear), ...(tab === "skills" ? [...msKind('skills'), click('.ms-pane [data-ms="skill-open"][data-id="31"]'), wait('.ms-pane #ms-skill-text'), check("growing-skills")]
    : tab === "commands" ? [...msKind('skills'), click('.ms-pane [data-ms="command-open"]'), wait('.ms-pane #ms-command-name')]
    : tab === "notify" ? [...msKind('notify'), wait('.ms-pane [data-ms="notify"]')] : [])], tab === "skills" ? { skills: [learnedSkill(1), sharedSourceSkill], memberSettings: true } : { memberSettings: true })),
  scene("voice-flyer-emblem", "In voice, Raphael's emblem is the corner's own renderer, listening and following the voice as with Alt held", [wait(".page-agent:not([hidden]) .composer .cmp-voice"), { action: "press-voice" }, { action: "emit", events: [{ type: "Dictation", phase: "listening", agent: true, member_id: 0 }, { type: "VoiceLevel", value: 0.6 }], wait: 900 }, wait(".ra-flyer canvas.ra-flyer-emblem"), check("voice-flyer-emblem")], { voicePress: true, emblem: true }),
  scene("voice-flyer-empty", "In voice over an empty conversation Raphael's emblem flies to just above the docked composer, as in any conversation: there is no empty page to land on", [wait(".page-agent:not([hidden]) .composer .cmp-voice"), { action: "press-voice" }, { action: "emit", events: [{ type: "Dictation", phase: "listening", agent: true, member_id: 0 }, { type: "VoiceLevel", value: 0.6 }], wait: 900 }, wait(".ra-flyer canvas.ra-flyer-emblem"), check("voice-flyer-emblem"), check("voice-flyer-above-composer")], { voicePress: true, emblem: true, turns: [] }),
  scene("chat-setup-cards", "In the member's conversation: the Slack bot token card with where to make the bot, a pairing to allow, and the template card", [member(1), wait('[data-template-card-id="tpl-1"]'), scroll('[data-secret-card="card-slack"]'), check("chat-setup-cards")], { chatCards: true }),
  scene("chat-pairing-bottom", "A pairing code that came later is the last thing in the conversation, and the field asks about the setup that waits", [member(1), wait('[data-pairing-card="pair-late"]'), check("chat-pairing-bottom")], { chatCards: true, latePairing: true }),
  scene("chat-pairing-allowed", "Allowing a pairing answers in the card", [member(1), wait('[data-pairing-card="pair-1"]'), scroll('[data-pairing-card="pair-1"]'), click('[data-pairing-card="pair-1"] [data-act="pairing-allow"]'), wait('[data-pairing-card="pair-1"][data-card-state="approved"]')], { chatCards: true }),
  scene("member-avatar", "A press on the member's face in its panel opens the picker: a row of tabs and the open group's slimes", [...details, click('.mb-panel-identity [data-det="avatar"]'), wait("#app-popover"), check("slime-picker-shape")]),
  scene("member-edit", "The member settings page: the face, the name and the role in place, the kinds on the left and the first one beside them", [...details, ...gear, wait('.ms-pane [data-k="ms-tools"]')], { memberSettings: true }),
  scene("composer", "Composer attachment menu", composer),
  scene("mode", "Composer permission modes from the safest to the least safe, each with its icon and what it does", [...composer, wait("#app-popover [data-mode]"), check("permission-menu")]),
  scene("mode-bypass-confirm", "Choosing 全部允許 opens the red delete dialog that says what it opens and what still asks", [...composer, wait('#app-popover [data-mode="bypass"]'), click('#app-popover [data-mode="bypass"]'), wait(".mb-confirm.mb-delete"), check("permission-bypass-confirm")]),
  scene("actions", "An answer's menu has its reactions above Reply and Copy", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="more-message"]'), wait("#app-popover"), check("message-menu")]),
  scene("reaction-bar", "An answer's react button opens a pill of five quick reactions and a slot for every emoji", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="react-message"]'), wait("#app-popover.reaction-bar"), check("reaction-bar")]),
  scene("emoji-picker", "Every emoji in one card: a search field, one grid of eight columns under section labels, and a footer naming the emoji under the pointer", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="react-message"]'), click('#app-popover [data-quick="+"]'), wait("#app-popover.emoji-picker .emoji-cell"), hover('#app-popover .emoji-cell[data-emoji="😂"]'), check("emoji-picker")]),
  scene("header-pill-hover", "The header's face and name are one soft pill that lights a step and shows a › under the pointer", [member(1), hover(".mb-chat .conversation-trigger"), check("header-pill")]),
  scene("emoji-picker-speed","Every emoji opens quickly: the first time within 700 ms (it took 1.34 s), and again within 120 ms with no long task", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="react-message"]'), { ...click('#app-popover [data-quick="+"]'), measure: { name: "emoji-picker-open", budgetMs: 700, maxLongTaskMs: 600, readySelector: "#app-popover.emoji-picker .emoji-cell" } }, wait("#app-popover.emoji-picker .emoji-cell"),
    key("Escape"), click('.ra .chat-message[data-reply] [data-act="react-message"]'), { ...click('#app-popover [data-quick="+"]'), measure: { name: "emoji-picker-reopen", budgetMs: 120, maxLongTaskMs: 50, readySelector: "#app-popover.emoji-picker .emoji-cell" } }, wait("#app-popover.emoji-picker .emoji-cell")]),
  scene("emoji-search","Search filters the grid in place to emoji whose names match, with no section labels", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="react-message"]'), click('#app-popover [data-quick="+"]'), wait("#app-popover.emoji-picker .emoji-cell"), type("#app-popover.emoji-picker input", "愛心"), check("emoji-search")]),
  scene("reply", "Quote a reply into the composer", [hover(".ra .chat-message[data-reply]"), click('.ra .chat-message[data-reply] [data-act="reply-message"]')]),
  // Opening a long conversation from the sidebar, cold and coming back.
  scene("conversation-open-cost", "Opening a long conversation from the sidebar draws its newest turn within the budget, cold and coming back", [member(2), { action: "open-cost", from: 2, to: 1, newest: 300050, rounds: 3,
    limits: { coldMs: 1500, warmMs: 1000 }, first: ["conversations.list", "agent.history.list"], once: ["agent.history.list"], never: ["members.list"] }],
    { heavyThread: { member: 1, count: 50, newest: 300050 } }),
  scene("search", "Search conversation messages", [search("研究"), wait("[data-message-result]")]),
  scene("search-target", "Navigate to a message search match", [search("研究"), click("[data-message-result]"), wait(".is-search-target")]),
  scene("tooltip", "A message action beside an answer names its icon in the one app tooltip", [hover('.ra .chat-message[data-reply] .message-actions [data-act="reply-message"]'), check("message-action-tooltip")]),
  scene("room", "Room conversation", [room(1), wait(".au-room-thread .chat-message"), check("composer-row-fits")]),
  ...["member", "room"].flatMap(context => {
    const base = context === "member" ? [member(1)] : [room(1)];
    const form = context === "member" ? ".mb-chat:not(.au-room-pane) .composer" : ".au-room-pane .composer";
    return [scene(`${context}-composer-learn`, `${context} dictated name correction reaches the dictionary`, [...base,
      { action: "dictation-paste", selector: `${form} .cmp-input`, text: dictationText.before },
      type(`${form} .cmp-input`, dictationText.after), check("composer-pair"), click(`${form} .cmp-send`), check("composer-learn"), check("composer-pair")], { dictationText }),
      // A member's conversation is never empty: the fewest it holds is its own greeting.
      scene(`${context}-composer-empty`, context === "member" ? "member empty composer under its greeting alone" : "room empty composer", [...base, check("composer-pair")], context === "room" ? { messages: [], turns: [] } : { turns: [{ id: 502, member_id: 1, conversation_id: 11, session_id: "greeting-1", created_at_ms: 1792807154000, question: "", route: "greeting", source: "greeting", prefix: "", text: "嗨，我是小晴 👋 想讓我先幫你分擔哪件事？", status: "done", cost_usd: 0, messages: [], steps: [], attachments: [] }] }),
      scene(`${context}-text`, `${context} composer draft`, [...base, type(`${form} .cmp-input`, "請整理今天的研究進度。"), check("composer-pair"), ...(context === "member" ? [check("skill-learned-notice")] : [])], context === "member" ? { turns: [{ id: 501, member_id: 1, conversation_id: 11, session_id: "look-skill", created_at_ms: 1792807154000, question: "整理研究摘要", route: "answer", source: "app", prefix: "", text: "研究摘要已整理完成。", status: "done", cost_usd: 0, messages: [{ seq: 1, kind: "event", text: JSON.stringify({ type: "skill_learned", name: "research-summary" }), at_ms: 1792807155000 }], steps: [], attachments: [] }] } : {}),
      scene(`${context}-composer-hover`, `${context} composer send hover`, [...base, type(`${form} .cmp-input`, "請整理今天的研究進度。"), hover(`${form} .cmp-send`), wait('.message-tooltip:not([hidden])'), check("composer-pair")])];
  }),
].map(scene => ['connector-app','connector-key-form'].includes(scene.name) ? {...scene, captureColumn:true} : scene);
