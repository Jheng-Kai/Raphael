import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import settingsScenes from "./scenes/settings.mjs";
import { installMock } from "./mock-ipc.js";
import { checkRendered } from "./checks.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
describe("shared look IPC boundary", () => {
  it("starts separate tasks for the same member and counts each idea once", async () => {
    const target = {};
    const { data } = installMock(fixture, { fixture: { proactive: "ideas" } }, target);
    const cards = () => data.turns.filter(turn => turn.messages?.some(line => line.kind === "event" && line.text.includes('"task_card"')));
    const count = cards().length;
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    const before = await call("proactive.overview");
    const started = await Promise.all([1, 4, 1].map(id => call("proactive.proposal_start", { id })));
    const after = await call("proactive.overview");
    expect(started.map(({ task }) => task.out)).toEqual([1, 1, 1]);
    expect(started[0].task.id).toBe(started[2].task.id);
    expect(started[0].task.conversation_id).not.toBe(started[1].task.conversation_id);
    expect(after.counts.active).toBe(before.counts.active + 2);
    expect(after.proposals.map(item => item.id)).toEqual([2, 3]);
    expect(cards()).toHaveLength(count + 1);
    expect(JSON.parse(cards().at(-1).messages[0].text).task_id).toBe(started[1].task.id);
  });

  it("the feed keeps a single quiet card while a task waits and finishes", () => {
    const state = installMock(fixture, { fixture: { proactive: "member" } }, {});
    const task = state.proactiveTasks().find(item => item.state === "needs");
    const feed = () => state.data.turns.filter(turn => turn.messages?.some(line => line.kind === "event" &&
      line.text.includes('"type":"task_card"') && JSON.parse(line.text).task_id === task.id));
    const [start] = feed();
    expect(feed()).toHaveLength(1);
    expect(start.question).toBe("");
    expect(start.quote).toBeUndefined();
    expect(start.text).toBe("");
    expect(start.messages.map(line => line.kind)).toEqual(["event"]);
    state.proactiveFinish(task.id);
    expect(feed()).toEqual([start]);
    const result = state.proactiveTasks().find(item => item.id === task.id);
    expect(state.data.turns.find(turn => turn.id === result.report_turn_id)).toMatchObject({ conversation_id: task.conversation_id, text: result.status });
  });

  it("returns the permission card turn alone from a shared session", async () => {
    const target = {}, { data } = installMock(fixture, { fixture: { chatMetadata: "reaction", ownerThinking: true, stopShown: "card" } }, target);
    const current = data.turns.find(turn => turn.id === 8201), earlier = data.turns.find(turn => turn.id === 8200);
    earlier.session_id = current.session_id;
    const params = { member_id: current.member_id, session_id: current.session_id, turn_id: current.id };
    const result = await target.__TAURI_INTERNALS__.invoke("core_call", { method: "agent.history.stop", params });
    expect(result.returned).toEqual([{ turn_id: current.id, session_id: current.session_id, text: current.question, attachments: current.attachments, quote: current.quote }]);
    expect(data.turns).toContain(earlier);
    expect(data.turns).not.toContain(current);
  });
  it("serves the composer performance fixture through normal reads", async () => {
    const target = {}, { data } = installMock(fixture, { fixture: { typingPerformance: "Analyst" } }, target);
    const call = (method, params) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    const conversation = data.conversations.find(item => item.member_id === 0 && item.is_default);
    const { turns } = await call("agent.history.list", { member_id: 0, conversation_id: conversation.id, limit: 400 });
    const { skills } = await call("members.skills.list", { member_id: 0 });
    expect(turns).toHaveLength(400);
    expect(turns.every(turn => turn.messages.length > 1 && turn.steps.length > 0)).toBe(true);
    expect(turns.filter(turn => turn.drafts.length)).toHaveLength(50);
    expect(data.members).toHaveLength(25);
    expect(skills).toHaveLength(150);
    expect(data.skillLibrary[0].skills).toHaveLength(60);
  });
  it("keeps member-store empty, offline and warning variants at the IPC boundary", async () => {
    for (const variant of [{storeEmpty:true}, {storeOffline:true}, {storeWarning:true}]) {
      const target = {}, state = installMock(fixture, {fixture:variant}, target);
      const call = params => target.__TAURI_INTERNALS__.invoke("core_call", {method:"members.template",params});
      const catalogue = await call({action:"catalog"});
      expect(catalogue.entries).toHaveLength(variant.storeWarning ? 4 : 0);
      expect(catalogue.offline).toBe(!!variant.storeOffline);
      if (variant.storeWarning) {
        const before = state.data.members.length;
        const preview = await call({action:"catalog-preview",catalog_id:"research"});
        expect(preview.findings).toEqual([{kind:"injection",path:"template.instructions"}]);
        expect(preview.template.instructions).not.toBe(fixture.memberCatalog.templates.research.instructions);
        expect(state.data.members).toHaveLength(before);
      }
      expect(state.errors).toEqual([]);
    }
  });
  it("installs a plugin set once, preserves its member choice on update and removes every set capability", async () => {
    const source = {kind:"plugin",name:"desk",version:"1.0.0",source:"local:C:/synthetic/plugin",skills:[{name:"write",description:"Write"},{name:"check",description:"Check"}],commands:[{name:"review",description:"Review",set_kind:"command"}]};
    const target = {}, state = installMock(fixture,{fixture:{skillSources:[source]}},target);
    const call=(method,params)=>target.__TAURI_INTERNALS__.invoke("core_call",{method,params});
    const first=await call("members.skills.import",{member_id:0,shared:true,plugin:true,source:source.source});
    expect(first.skills).toHaveLength(3); expect(state.data.skillSets).toHaveLength(1);
    await call("members.skills.update",{member_id:0,id:first.skills[0].id,enabled:false});
    await call("members.skills.import",{member_id:0,shared:true,set_id:first.set.id});
    expect((await call("members.skills.list",{member_id:0})).skills[0].enabled).toBe(false);
    await call("members.skills.delete",{member_id:0,shared:true,set_id:first.set.id});
    expect((await call("members.skills.list",{member_id:0})).skills).toEqual([]);
    expect(state.data.skillSets).toEqual([]); expect(state.errors).toEqual([]);
  });
  it("keeps shared imports distinct from Raphael's own skills and grants each member independently", async () => {
    const target = {}, state = installMock(fixture, { fixture: { skillSources: [{ source: "local:C:/synthetic/writer", name: "writer", description: "Write" }] } }, target);
    const call = (method, params) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    state.data.skills = [{ id: 20, member_id: 0, name: "private", description: "Own", source: "owner", enabled: true }];
    expect((await call("members.skills.list", {member_id:0,shared:true})).skills).toEqual([]);
    expect((await call("members.skills.list", {member_id:0,discover:true})).sources).toHaveLength(1);
    const {skill} = await call("members.skills.import", {member_id:0,shared:true,source:state.data.skillSources[0].source});
    expect((await call("members.skills.list", {member_id:0})).skills).toHaveLength(2);
    await call("members.skills.update", {member_id:0,id:skill.id,enabled:false});
    expect((await call("members.skills.list", {member_id:0})).skills.find(s=>s.id===skill.id).enabled).toBe(false);
    expect((await call("members.skills.list", {member_id:1})).skills[0]).toMatchObject({id:skill.id,shared:true,enabled:true});
    await expect(call("members.skills.update", {member_id:0,id:skill.id,text:"Changed"})).rejects.toThrow("shared library");
  });
  it("keeps room message timestamps renderable before and after bringing a pending question", async () => {
    const target = {}, state = installMock(fixture, {fixture:{ownerQuestion:"pending-room"}}, target);
    const invoke = (method, params) => target.__TAURI_INTERNALS__.invoke("core_call", {method, params});
    const checkTimes = async () => {
      const { messages } = await invoke("rooms.messages", {room_id:1});
      expect(messages.length).toBeGreaterThan(12);
      for (const message of messages) expect(Number.isFinite(new Date(message.created).getTime())).toBe(true);
      return messages;
    };
    const before = await checkTimes();
    const question = before.flatMap(message => message.turn?.owner_questions ?? [])[0];
    const moved = await invoke("owner_questions.bring", {id:question.id});
    const after = await checkTimes();
    expect(after.reduce((newest, message) => message.created > newest.created ? message : newest).turn_id).toBe(moved.turn_id);
    expect(state.errors).toEqual([]);
  });
  it("offers connected event choices and returns ordinary detected conditions without creating", async () => {
    const target = {}, state=installMock(fixture, {}, target);
    const call=(params={})=>target.__TAURI_INTERNALS__.invoke("core_call",{method:"routines.list",params});
    const before=state.data.routines.length;
    expect((await call()).events.some(e=>e.id==='gmail-mail')).toBe(true);
    const picked=await call({member_id:1,event:'gmail-mail',value:''});
    expect(picked.when.event.items).toBe('data.results.0.response.data.messages');
    expect(picked.when.event.arguments.tools[0].arguments).toEqual({max_results:20,include_payload:false,verbose:false});
    expect(state.data.routines).toHaveLength(before);
    const created=await target.__TAURI_INTERNALS__.invoke('core_call',{method:'routines.create',params:{member_id:1,title:'Sample',prompt:'Review',when:picked.when}});
    expect(created.routine.app_name).toBe('Gmail');
    const empty={}; installMock(fixture,{fixture:{eventUndetectable:true}},empty);
    expect((await empty.__TAURI_INTERNALS__.invoke('core_call',{method:'routines.list',params:{event:'gmail-mail'}})).event_error).toBeTruthy();
  });
  it("keeps Calendar's detected numeric path and moving window through create and reopen", async () => {
    const target = {}; installMock(fixture, {}, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke('core_call', {method, params});
    const picked = await call('routines.list', {member_id:1,event:'calendar-event'});
    expect(picked.when.event).toMatchObject({items:'data.results.0.response.data.items',id:'id',since:{arg:'updatedMin',format:'iso'},
      arguments:{tools:[{tool_slug:'GOOGLECALENDAR_EVENTS_LIST',arguments:{calendarId:'primary',maxResults:50,singleEvents:true,orderBy:'updated'}}]}});
    const {routine} = await call('routines.create', {member_id:1,title:'Sample',prompt:'Review',when:picked.when});
    expect((await call('routines.list',{member_id:1})).routines.find(r=>r.id===routine.id).when).toEqual(picked.when);
  });
  it("keeps both existing-copy and no-copy drafts available to the real mail scenes", () => {
    for (const copy of ['', 'reviewer@example.com']) {
      const target = {}, state = installMock(fixture, {fixture:{mailDraft:'draft',mailCopy:copy}}, target);
      expect(state.data.turns.flatMap(turn => turn.drafts ?? []).find(draft => draft.id === 'mail-1').cc).toBe(copy);
    }
  });
  it("keeps a newer database's update under way while its state is polled, and rests it when there is none", async () => {
    for (const [fixtureState, state] of [[{ newerDatabase: true }, "installing"], [{ newerDatabase: true, newerUpdate: "idle" }, "idle"]]) {
      const target = {}; installMock(fixture, { fixture: fixtureState }, target);
      for (const action of ["install", "status"]) expect((await target.__TAURI_INTERNALS__.invoke("update_control", { action })).state).toBe(state);
    }
  });
  it("keeps a connected message draft through one failed approval and its original retry", async () => {
    const target = {}; installMock(fixture, {fixture:{permissionCard:'tool',cardMessagePreview:true,cardPermissionFailure:true}}, target);
    const invoke = target.__TAURI_INTERNALS__.invoke;
    const question = await invoke('agent_question_open', {});
    const read = async () => (await invoke('core_call', {method:'agent.history.list',params:{member_id:0}})).turns.flatMap(turn => turn.permissions ?? []).find(card => card.id === question.id);
    const before = await read(); expect(before.message).toEqual({workspace:'範例工作室',to:'#規劃',thread:'123.456',body:'請確認範例排程，並回覆方便討論的時間。'});
    await expect(invoke('agent_question_answer', {id:question.id,approved:true})).rejects.toThrow('Synthetic approval unavailable');
    expect((await read()).message).toEqual(before.message); expect((await read()).state).toBe('pending');
    await invoke('agent_question_answer', {id:question.id,approved:true});
    expect((await read()).message).toEqual(before.message); expect((await read()).state).toBe('allowed');
  });
  it("the card sheet exposes the same live desktop work as its conversation turn", async () => {
    const target = {}, state = installMock(fixture, {fixture: {cardDeck: true}}, target);
    const desktop = await target.__TAURI_INTERNALS__.invoke("core_call", {method: "computer.viewer_status", params: {member_id: 1}});
    expect(desktop).toMatchObject({state: "running", works: [{turn_id: 980, state: "waiting_control", request_id: "sheet-request"}]});
    expect(state.data.turns[0].id).toBe(desktop.works[0].turn_id);
  });
  it("records caption calls once without changing the fixture conversation", async () => {
    const target = {}, state = installMock(fixture, {}, target);
    for (const action of ['minimize','toggle_maximize','close','start_dragging']) {
      await expect(target.__TAURI_INTERNALS__.invoke(`plugin:window|${action}`)).resolves.toBeUndefined();
      expect(state.calls.filter(call=>call.command===`plugin:window|${action}`)).toHaveLength(1);
    }
    expect(state.errors).toEqual([]);
    expect(state.data.turns).toEqual(fixture.turns);
  });
  it.each(["http", "stdio", "secret", "room"])("keeps the MCP %s scene card separate from its variant selector", async variant => {
    const target = {}; installMock(fixture, { fixture: { mcpProposal: variant } }, target);
    const history = await target.__TAURI_INTERNALS__.invoke("core_call", { method: "agent.history.list", params: { member_id: 1, conversation_id: 11 } });
    const card = history.turns.find(turn => turn.id === 946).connection_proposals[0];
    expect(card.fields.name).toBe("Sample");
    expect(card.fields.transport).toBe(variant === "stdio" ? "stdio" : "http");
  });
  it("keeps event routines exclusive of schedules and resets their baseline only when the condition changes", async () => {
    const target = {}; installMock(fixture, {}, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    const when = { app: "gmail", event: { tool: "mcp:gmail/messages", arguments: {}, items: "", id: "id" }, filter: { field: "sender", equals: "client@example.com" } };
    const { routine } = await call("routines.create", { member_id: 1, title: "Client mail", prompt: "Draft a reply", when });
    expect(routine).toMatchObject({ when, schedule: null, last_checked: null, last_error: "" });
    const updated = (await call("routines.update", { id: routine.id, when: { ...when, filter: { ...when.filter, equals: "owner@example.com" } } })).routine;
    expect(updated).toMatchObject({ schedule: null, last_checked: null, last_error: "", when: { filter: { equals: "owner@example.com" } } });
    const schedule = { kind: "daily", time: "09:00" };
    expect((await call("routines.update", { id: routine.id, schedule })).routine).toMatchObject({ when: null, schedule });
  });
  it("returns offline link metadata without fetching a table cell's URL or thumbnail", async () => {
    const target = {}, state = installMock(fixture, {}, target);
    const url = 'https://example.com/research';
    const preview = await target.__TAURI_INTERNALS__.invoke('core_call', { method: 'links.preview', params: { url } });
    expect(preview).toEqual({ url, site: 'example.com', title: '範例網頁標題', description: '這一頁的摘要很長：從產品的來歷、每一種尺寸與顏色、材質與保養方式，一路說到配送、退換貨與保固的每一條細節，沒有人會在預覽裡讀完它。', thumbnail: null });
    const other = await target.__TAURI_INTERNALS__.invoke('core_call', { method: 'links.preview', params: { url: 'https://x.com/a' } });
    expect(other).toEqual({ url: 'https://x.com/a', site: 'x.com', title: '', description: '', thumbnail: null });
    expect(state.errors).toEqual([]);
  });
  it("lists what the owner typed as the core does: typed private turns, newest first, a repeat in a row once, or what a scene states", async () => {
    const target = {}, data = structuredClone(fixture);
    data.turns.push(...[["one", "app"], ["said aloud", "voice"], ["two", "app"], ["two", "app"]].map(([question, source], index) => ({ ...data.turns[0], id: 900 + index, question, source })));
    installMock(data, {}, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    const { texts } = await call("agent.history.sent");
    expect(texts.slice(0, 2)).toEqual(["two", "one"]);
    expect(texts).not.toContain("said aloud");
    expect((await call("agent.history.sent", { limit: 1 })).texts).toEqual(["two"]);
    const stated = {}; installMock(fixture, { fixture: { typedHistory: ["b", "a"] } }, stated);
    expect((await stated.__TAURI_INTERNALS__.invoke("core_call", { method: "agent.history.sent", params: {} })).texts).toEqual(["b", "a"]);
  });
  it("accepts only the declared native correction snapshot without duplicating acceptance rules", async () => {
    const target = {}, edit = { before: "Please use Sample Too", after: "Please use SampleToolX" };
    const state = installMock(fixture, { fixture: { dictationText: edit } }, target);
    const call = (params) => target.__TAURI_INTERNALS__.invoke("core_call", { method: "dictionary.correct", params });
    expect(await call({ edits: [edit] })).toEqual({ learned: ["SampleToolX"], undo: "synthetic-correction-batch" });
    expect(state.errors).toEqual([]);
    await expect(call({ edits: [{ ...edit, after: "A different edit" }] })).rejects.toThrow("fixture edit");
  });

  it("projects room previews, timestamps and unread from messages, preserving summaries after reading", async () => {
    const target = {}; installMock(fixture, {}, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", {method, params});
    const latest = fixture.messages.filter(message => message.room_id === 1).at(-1);
    const before = (await call("rooms.list")).rooms.find(room => room.id === 1);
    expect(before).toMatchObject({preview:latest.text, last_at:latest.created, unread:true});
    expect((await call("rooms.list")).rooms.find(room => room.id === 2)).toMatchObject({preview:"", last_at:null, unread:false});
    await call("rooms.update", {room_id:1, read:true, read_through:latest.id});
    expect((await call("rooms.list")).rooms.find(room => room.id === 1)).toMatchObject({preview:latest.text, last_at:latest.created, unread:false});
    await call("rooms.send", {room_id:1, text:"Owner follow-up", request_id:"summary"});
    expect((await call("rooms.list")).rooms.find(room => room.id === 1)).toMatchObject({preview:"Owner follow-up", last_at:fixture.now, unread:false});
  });
  it("does not replace a room summary with empty, pass, running or failed member replies", async () => {
    const target = {}, data = structuredClone(fixture);
    const latest = data.messages.filter(message => message.room_id === 1).at(-1);
    for (const [status, text] of [["done", " （PASS）。 "], ["done", ""], ["running", "Pending"], ["error", "Failure"]]) {
      data.messages.push({...latest, id:data.messages.at(-1).id + 1, status, text});
    }
    data.rooms[0].read_message_id = latest.id;
    installMock(data, {}, target);
    const {rooms} = await target.__TAURI_INTERNALS__.invoke("core_call", {method:"rooms.list", params:{}});
    expect(rooms.find(room => room.id === 1)).toMatchObject({preview:latest.text, last_at:latest.created, unread:false});
  });
  it("loads the one-member and eight-member sidebar roster without replacing its fixture data with the flag", async () => {
    const target = {}; installMock(fixture, { fixture: { sidebarMany: true } }, target);
    const invoke = (method) => target.__TAURI_INTERNALS__.invoke('core_call', { method, params: {} });
    const roster = await invoke('members.list');
    expect(roster.members.filter(member => member.group_id === 1)).toHaveLength(1);
    expect(roster.members.filter(member => member.id && member.group_id === null)).toHaveLength(8);
    expect(roster.members.find(member => member.id === 3).model).toBe('cli:claude:haiku');
    expect((await invoke('brains.cli')).clis.find(cli => cli.id === 'codex').models.some(model => model.name === 'GPT-6.1 Sol')).toBe(true);
  });
  it("holds fifteen members in three folders and numbers a place the way the core does (sidebarDrag)", async () => {
    const target = {}; installMock(fixture, { fixture: { sidebarDrag: true } }, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke('core_call', { method, params });
    const roster = await call('members.list');
    expect(roster.members.filter(member => member.id)).toHaveLength(15);
    expect(roster.groups.map(group => group.id)).toEqual([1, 2, 3]);
    expect([1, 2, 3, null].map(group => roster.members.filter(member => member.id && member.group_id === group).length)).toEqual([5, 5, 3, 2]);
    await call('members.update', { id: 5, position: 1 });
    const moved = await call('members.list');
    expect(moved.members.map(member => member.id).slice(0, 5)).toEqual([0, 1, 5, 2, 3]);
    expect(moved.members.filter(member => member.id).map(member => member.position)).toEqual(Array.from({ length: 15 }, (_, place) => place));
    await call('groups.update', { id: 3, position: 0 });
    expect((await call('members.list')).groups.map(group => [group.id, group.position])).toEqual([[3, 0], [1, 1], [2, 2]]);
  });
  it("the usage page reads the allowances and a period's analytics, as the shell allows, and the month's spend stays the ledger's", async () => {
    const target = {};
    const state = installMock(fixture, {}, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    expect((await call("usage.allowances")).brains.length).toBeGreaterThan(0);
    expect((await call("status.get")).spend.month_usd).toBeCloseTo(1.24);
    const week = await call("usage.analytics", { range: "7d" }), month = await call("usage.analytics", { range: "30d" });
    expect([week.days.length, month.days.length, week.days.at(-1), month.cost_by.member.series.length]).toEqual([7, 30, "2026-10-24", 6]);
    expect(week.cost_by.purpose.series.map(series => series.key)).toEqual(["agent", "memory", "cleanup", "stt", "image", "__other__"]);
    expect(week.cost_by.purpose.series.every(series => series.values.length === 7)).toBe(true);
    for (const reading of [week, month]) {
      const total = reading.spend.api_usd + reading.spend.plan_usd;
      for (const grouping of Object.values(reading.cost_by)) {
        expect(grouping.total).toBeCloseTo(total);
        expect(grouping.series.reduce((sum, series) => sum + series.total, 0)).toBeCloseTo(total);
      }
    }
    const context = await call("usage.context", { conversation_id: 80 });
    expect([context.conversation_id, context.request.prompt, context.request.input + context.request.cache_read]).toEqual([80, 61800, 61800]);
    const { estimated, tools, tool_results, ...rest } = context.request.makeup;
    expect([estimated, Object.values(rest).reduce((a, b) => a + b, 0) + tools.builtin + tools.connected + Object.values(tool_results).reduce((a, b) => a + b, 0)]).toEqual([true, 61800]);
    for (const retired of ["usage.runs", "usage.export"]) await expect(call(retired, { range: "month" })).rejects.toThrow(`Unmocked IPC: ${retired}`);
    state.errors.length = 0;
  });
  it("usageEmpty has no subscriptions and nothing spent", async () => {
    const target = {};
    installMock(fixture, { fixture: { usageEmpty: true } }, target);
    const call = (method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    expect((await call("usage.allowances")).brains).toEqual([]);
    expect((await call("status.get")).spend.month_usd).toBe(0);
    expect((await call("usage.analytics", { range: "7d" })).cost_by.member.series).toEqual([]);
    expect((await call("usage.context", { conversation_id: 80 })).request).toBeNull();
  });
  it.each([undefined, -1])("rejects an approval without an explicit existing source turn (%s)", turn_id => {
    const data = structuredClone(fixture);
    data.adminQuestions.draft.turn_id = turn_id;
    expect(() => installMock(data, { fixture: { adminApproval: "draft" } }, {})).toThrow("Approval fixture requires its explicit source turn");
  });
  it("puts running state in the typed turn of Raphael's one conversation and leaves its spoken question alone", async () => {
    const target = {};
    installMock(fixture, { fixture: { running: true } }, target);
    const history = conversation_id => target.__TAURI_INTERNALS__.invoke('core_call', { method: 'agent.history.list', params: { member_id: 0, conversation_id } });
    const turns = (await history(1)).turns;
    const turn = turns.find(item => item.id === 1);
    expect(turn.status).toBe('running');
    expect(turn.messages.some(message => message.kind === 'reply')).toBe(false);
    expect(turns.find(item => item.id === 90).status).toBe('done');
  });
  it("takes back only the named spoken request no bubble answered yet and delivers an announced spoken answer, leaving the typed turn alone", async () => {
    const target = {};
    installMock(fixture, { fixture: { spokenRunning: true, arrivals: [{ ...fixture.turns[0], id: 91, session_id: "look-spoken-later" }] } }, target);
    const invoke = target.__TAURI_INTERNALS__.invoke;
    const history = conversation_id => invoke("core_call", { method: "agent.history.list", params: { member_id: 0, conversation_id } });
    const typed = (await history(1)).turns.find(turn => turn.id === 1);
    const spoken = (await history(1)).turns.find(turn => turn.id === 90);
    expect(spoken.status).toBe("running");
    const stopped = await invoke("core_call", { method: "agent.history.stop", params: { session_id: "look-spoken", member_id: 0 } });
    expect(stopped.stopped).toBe(true);
    expect(stopped.returned.map(item => item.text)).toEqual([spoken.question]);
    expect((await history(1)).turns.some(turn => turn.id === 90)).toBe(false);
    target.__look.emit({ type: "AgentTurn", turn_id: 91, member_id: 0 });
    expect((await history(1)).turns.map(turn => turn.id)).toContain(91);
    expect((await history(1)).turns.find(turn => turn.id === 1)).toEqual(typed);
  });
  it.each([true, false])("settles draft approval in the typed turn and leaves the spoken question beside it (%s)", async approved => {
    const target = {};
    installMock(fixture, { fixture: { adminApproval: "draft" } }, target);
    const invoke = target.__TAURI_INTERNALS__.invoke;
    const history = conversation_id => invoke("core_call", { method: "agent.history.list", params: { member_id: 0, conversation_id } });
    const spoken = (await history(1)).turns.find(item => item.id === 90);
    const waiting = (await history(1)).turns.find(item => item.status === "confirm");
    expect(waiting).toBeTruthy();
    const question = await invoke("agent_question_open");
    await invoke("agent_question_answer", { id: question.id, approved, drafts: question.drafts });
    const turn = (await history(1)).turns.find(item => item.id === waiting.id);
    expect(turn.status).toBe(approved ? "done" : "denied");
    expect(turn.text).toBe(approved ? "已建立 COO、PM、RD" : "已取消建立成員。");
    if (approved) expect(turn.detail.split("\n")).toHaveLength(3);
    expect((await history(1)).turns.find(item => item.id === 90)).toEqual(spoken);
  });
  it("initializes rendered owner-view helpers before checking a reply and rejects progress in final messages", () => {
    const answer = { textContent: "需要重新登入並授予讀取權限。", checkVisibility: () => true, getBoundingClientRect: () => ({ width: 400, height: 40 }) };
    vi.stubGlobal("document", { querySelectorAll: () => [answer] });
    vi.stubGlobal("window", { __look: { calls: [{ method: "agent.history.list", params: { member_id: 0 } }] } });
    try {
      expect(checkRendered("live-scenario-owner-view").answers).toBe(1);
      window.__look.calls[0].params = { conversation_id: 1 };
      expect(checkRendered("live-scenario-owner-view").scope).toBe("personal");
      answer.textContent += "正在查看";
      expect(() => checkRendered("live-scenario-owner-view")).toThrow("progress stays outside");
    } finally { vi.unstubAllGlobals(); }
  });
  it("replays the Guardian owner-view event/history contract without changing personal scope", async () => {
    const target = {};
    installMock(fixture, { fixture: { liveScenarioOwnerView: true } }, target);
    const result = await target.__TAURI_INTERNALS__.invoke("core_call", { method: "agent.history.list", params: { member_id: 0, conversation_id: 1 } });
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]).toMatchObject({ source: "app", member_id: 0, conversation_id: 1 });
    expect(result.turns[0].messages.map(message => message.kind)).toEqual(["progress", "reply"]);
    expect(result.turns[0].messages[1].text).not.toContain("正在");
  });
  it("settles an approval in its source conversation after spoken history is prepended", async () => {
    const target = {};
    installMock(fixture, { fixture: { adminApproval: "draft" } }, target);
    const invoke = target.__TAURI_INTERNALS__.invoke;
    const question = await invoke("agent_question_open");
    const spokenBefore = structuredClone(target.__look.data.turns.find(turn => turn.conversation_id === 4));
    await invoke("agent_question_answer", { id: question.id, approved: true, drafts: question.drafts });
    const formal = (await invoke("core_call", { method: "agent.history.list", params: { member_id: 0, conversation_id: 1 } })).turns;
    expect(formal.some(turn => turn.status === "done" && turn.text.startsWith("已建立"))).toBe(true);
    expect(target.__look.data.turns.find(turn => turn.conversation_id === 4)).toEqual(spokenBefore);
  });
  it("creates the approved member in the promised group with an empty conversation", async () => {
    const target = {};
    installMock(fixture, { fixture: { adminApproval: "create" } }, target);
    const invoke = target.__TAURI_INTERNALS__.invoke;
    const question = await invoke("agent_question_open");
    await invoke("agent_question_answer", { id: question.id, approved: true });
    const roster = await invoke("core_call", { method: "members.list" });
    const created = roster.members.find(member => member.id === 8);
    expect(roster.groups.find(group => group.id === created.group_id)?.name).toBe("個人公司");
    expect(created.preview).toBe("");
    expect(created.last_at).toBeNull();
  });
  it("isolates conversations by member and turns by conversation", async () => {
    const target = {};
    installMock(fixture, {}, target);
    const call = (method, params) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
    expect((await call("conversations.list", { member_id: 1 })).conversations.map(c => c.id)).toEqual([11]);
    expect((await call("agent.history.list", { member_id: 0, conversation_id: 2 })).turns).toEqual([]);
    expect((await call("agent.history.list", { member_id: 1, conversation_id: 11 })).turns[0].member_id).toBe(1);
  });
  it("registers native event channels and emits settings changes", async () => {
    const target = {};
    installMock(fixture, {}, target);
    const events = [];
    await target.__TAURI_INTERNALS__.invoke("main_events", { channel: { onmessage(event) { events.push(event); } } });
    await target.__TAURI_INTERNALS__.invoke("device_settings_set", { patch: { appearance: "dark" } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(events[0].settings.appearance).toBe("dark");
  });
  it("stamps when a core call began and was answered, after the core's latency, without changing the trace", async () => {
    const target = {};
    const state = installMock(fixture, { fixture: { coreLatencyMs: 30 } }, target);
    const asked = target.__TAURI_INTERNALS__.invoke("core_call", { method: "settings.get" });
    expect(state.calls.at(-1).t1).toBeUndefined();
    await asked;
    const call = state.calls.at(-1);
    expect(call.t1 - call.t0).toBeGreaterThanOrEqual(25);
    expect(Object.keys(call)).toEqual(["command", "method", "params"].filter(key => key in call));
  });
  it("fails unsupported IPC even if the app catches the rejection", async () => {
    const target = {};
    const state = installMock(fixture, {}, target);
    await expect(target.__TAURI_INTERNALS__.invoke("core_call", { method: "new.feature.list" })).rejects.toThrow("Unmocked IPC: new.feature.list");
    expect(state.errors).toEqual(["Unmocked IPC: new.feature.list"]);
  });
  it("models idle Escape cancellation while rejecting unsupported native hotkeys", async () => {
    const target = {};
    const state = installMock(fixture, {}, target);
    await expect(target.__TAURI_INTERNALS__.invoke("window_hotkey", { kind: "cancel" })).resolves.toBeUndefined();
    expect(state.calls).toContainEqual({ command: "window_hotkey", kind: "cancel" });
    expect(state.errors).toEqual([]);
    await expect(target.__TAURI_INTERNALS__.invoke("window_hotkey", { kind: "dictation_down" })).rejects.toThrow("Unmocked IPC: window_hotkey");
    await expect(target.__TAURI_INTERNALS__.invoke("window_hotkey", { kind: "unknown" })).rejects.toThrow("Unmocked IPC: window_hotkey");
    expect(state.errors).toEqual(["Unmocked IPC: window_hotkey", "Unmocked IPC: window_hotkey"]);
  });
  it("starts each scene from isolated fixture data", async () => {
    const first = {}, second = {};
    installMock(fixture, { fixture: { turns: [], problem: true }, theme: "dark", locale: "ja" }, first);
    installMock(fixture, {}, second);
    const invoke = (target, method) => target.__TAURI_INTERNALS__.invoke("core_call", { method });
    expect((await invoke(first, "agent.history.list")).turns).toEqual([]);
    expect((await invoke(first, "status.get")).openrouter.state).toBe("no_key");
    expect((await invoke(second, "agent.history.list")).turns).toHaveLength(2);
    expect((await invoke(second, "status.get")).openrouter.state).toBe("ok");
    expect((await first.__TAURI_INTERNALS__.invoke("device_settings_get")).ui_language).toBe("ja");
  });
});

describe("the apps and the private skills at the IPC boundary", () => {
  const ask = (target, method, params = {}) => target.__TAURI_INTERNALS__.invoke("core_call", { method, params });
  const toolkit = (slug, over = {}) => ({ id: `composio:${slug}`, kind: "composio", name: slug, status: "ACTIVE", enabled: true, enabled_tools: [`${slug}_one`, `${slug}_two`], disabled_tools: [], accounts: [{ id: `ca_${slug}`, status: "ACTIVE" }], ...over });
  const google = { id: "google", kind: "google", status: "ACTIVE", enabled: true, enabled_tools: ["gmail_list_messages", "calendar_list_events"], disabled_tools: [] };

  it("the first-run sign-in scene earns its check with a usable tool", async () => {
    const target = {};
    installMock(fixture, settingsScenes.find(scene => scene.name === "onboarding-services"), target);
    await ask(target, "connectors.connect", { toolkit: "gmail" });
    const { apps } = await ask(target, "integrations.inventory");
    expect(apps.find(app => app.id === "composio:gmail")).toMatchObject({ state: "ready", connected: true, tools: 1 });
  });

  it("counts the apps whose tools can be called now and lists the others with their state, as the core's inventory does", async () => {
    const target = {};
    installMock(fixture, { fixture: { servers: [], managedConnectors: [
      toolkit("notion"), toolkit("slack", { status: "INITIALIZING" }), toolkit("linear", { status: "FAILED" }), toolkit("trello", { enabled: false }),
      toolkit("jira", { disabled_tools: ["jira_one", "jira_two"] }), google, toolkit("gmail"), toolkit("googlecalendar"),
    ] } }, target);
    const inventory = await ask(target, "integrations.inventory");
    expect(Object.fromEntries(inventory.apps.map(app => [app.id, app.state]))).toEqual({
      "composio:notion": "ready", "composio:slack": "needs_sign_in", "composio:linear": "error", "composio:trello": "disabled", "composio:jira": "no_tools",
      google: "ready", "composio:gmail": "duplicate", "composio:googlecalendar": "duplicate" });
    expect([inventory.state, inventory.count]).toEqual(["complete", 2]);
    expect(inventory.apps.filter(app => app.connected).map(app => app.id)).toEqual(["composio:notion", "google"]);
  });

  it("gives the roster of a model the same inventory and the same count as the sidebar and the page", async () => {
    const target = {};
    installMock(fixture, {}, target);
    const inventory = await ask(target, "integrations.inventory");
    const { team_context } = await ask(target, "members.list");
    expect([team_context.inventory_state, team_context.connected, team_context.apps]).toEqual(["complete", inventory.count, inventory.apps]);
    await ask(target, "connectors.disconnect", { id: "composio:notion" });
    expect((await ask(target, "integrations.inventory")).count).toBe(inventory.count - 1);
    await ask(target, "connectors.set_tools", { id: "google", enabled: false });
    const after = await ask(target, "integrations.inventory");
    expect(after.count).toBe(inventory.count - 2);
    expect((await ask(target, "members.list")).team_context.connected).toBe(after.count);
  });

  it("is an inventory that cannot be read when the scene says so", async () => {
    const target = {};
    installMock(fixture, { fixture: { inventoryUnreadable: true } }, target);
    expect(await ask(target, "integrations.inventory")).toEqual({ state: "unknown", count: null, apps: [] });
    const { team_context } = await ask(target, "members.list");
    expect([team_context.inventory_state, team_context.connected]).toEqual(["unknown", null]);
  });

  it("reads, edits, switches and deletes a skill of a member as the core does, and refuses a document it cannot keep", async () => {
    const target = {};
    const skill = (id, name, over = {}) => ({ id, member_id: 1, name, description: `Use for ${name}`, enabled: true, source: "owner/repo", ...over });
    const state = installMock(fixture, { fixture: { skills: [skill(7, "summary"), skill(8, "notes", { text: "---\nname: notes\ndescription: Use for notes\n---\nBody" })] } }, target);
    const list = async () => (await ask(target, "members.skills.list", { member_id: 1 })).skills;
    expect((await list()).map(item => Object.keys(item).includes("text"))).toEqual([false, false]);
    const read = await ask(target, "members.skills.read", { member_id: 1, id: 7 });
    expect(read.text).toBe("---\nname: summary\ndescription: Use for summary\n---\n");
    expect(read.skill).toMatchObject({ id: 7, name: "summary" });
    const edited = "---\nname: summaries\ndescription: Use for a summary of a thread\n---\nStart with the verdict.";
    const answered = await ask(target, "members.skills.update", { member_id: 1, id: 7, text: edited });
    expect(answered.skill).toMatchObject({ name: "summaries", description: "Use for a summary of a thread", enabled: true });
    expect((await ask(target, "members.skills.read", { member_id: 1, id: 7 })).text).toBe(edited);
    for (const [text, message] of [["no frontmatter", "name must not be empty"], ["---\nname: x\n---\n", "description must not be empty"],
      ["---\nname: Notes\ndescription: Use\n---\n", "a skill with that name already exists"]])
      await expect(ask(target, "members.skills.update", { member_id: 1, id: 7, text })).rejects.toThrow(message);
    expect((await ask(target, "members.skills.read", { member_id: 1, id: 7 })).text).toBe(edited);
    expect((await ask(target, "members.skills.update", { member_id: 1, id: 8, enabled: false })).skill.enabled).toBe(false);
    await expect(ask(target, "members.skills.read", { member_id: 2, id: 7 })).rejects.toThrow("no such member skill");
    expect(await ask(target, "members.skills.delete", { member_id: 1, id: 7 })).toEqual({ deleted: true });
    expect((await list()).map(item => item.id)).toEqual([8]);
    expect(state.errors).toEqual([]);
  });
});

describe("the window's commands", () => {
  it("every command api.ts invokes is answered by the look's mock", () => {
    const api = readFileSync(new URL("../../src/main/api.ts", import.meta.url), "utf8");
    const mock = readFileSync(new URL("./mock-ipc.js", import.meta.url), "utf8");
    const commands = [...new Set([...api.matchAll(/invoke(?:<[^>]*>)?\(\s*["']([a-z_:|]+)["']/g)].map(match => match[1]))];
    expect(commands.length).toBeGreaterThan(30);
    expect(commands.filter(command => !mock.includes(`"${command}"`) && !mock.includes(`'${command}'`))).toEqual([]);
  });
});

it("a repeated owner answer is accepted only for the same stored result", async () => {
  const target = {}, { data } = installMock(fixture, { fixture: {} }, target);
  data.turns.push({ id: 12345, member_id: 0, owner_questions: [{ id: "date", state: "asked" }] });
  const answer = text => target.__TAURI_INTERNALS__.invoke("core_call", { method: "owner_questions.answer", params: { id: "date", answer: text } });
  expect(await answer("Monday")).toEqual({ status: "answered", accepted: true });
  expect(await answer("Tuesday")).toEqual({ status: "answered", accepted: false });
  expect(await answer(" Monday ")).toEqual({ status: "answered", accepted: true });
});

it("a member recording returns speech to its draft without adding a turn", async () => {
  const target = {}, { data } = installMock(fixture, { fixture: { ownerVoice: "answer" } }, target);
  const { invoke } = target.__TAURI_INTERNALS__;
  const { id: conversationId, member_id: memberId } = data.conversations[0];
  const count = data.turns.length, heard = vi.fn();
  const draft = {};
  Object.defineProperty(draft, "onmessage", { value: heard, enumerable: false });
  await invoke("window_hotkey", { kind: "agent_down", memberId, conversationId, composer: { id: 1, draft } });
  await invoke("window_hotkey", { kind: "agent_up", memberId, conversationId, composer: { id: 1 } });
  await invoke("window_hotkey", { composer: { id: 1, keep: true } });
  expect(heard.mock.calls.flat()).toEqual([{ phase: "listening" }, { phase: "processing" }, data.conversationSamples.voiceReply.question]);
  expect(data.turns).toHaveLength(count);
});

it("a group recording shows listening only on its own composer channel", async () => {
  const target = {}, { data } = installMock(fixture, {}, target);
  const { invoke } = target.__TAURI_INTERNALS__;
  const count = data.turns.length, heard = vi.fn(), events = vi.fn();
  const draft = Object.defineProperty({}, "onmessage", { value: heard });
  const channel = Object.defineProperty({}, "onmessage", { value: events });
  await invoke("main_events", { channel });
  await invoke("window_hotkey", { kind: "agent_down", composer: { id: 14, draft } });
  await invoke("window_hotkey", { kind: "agent_up", composer: { id: 14 } });
  expect(heard).toHaveBeenCalledExactlyOnceWith({ phase: "listening" });
  expect(events).not.toHaveBeenCalled();
  expect(data.turns).toHaveLength(count);
});

it("a visible composer answers only after Send and keeps its original conversation", async () => {
  const target = {}, { data } = installMock(fixture, { fixture: { ownerVoice: "answer" } }, target);
  const { invoke } = target.__TAURI_INTERNALS__;
  const { id: conversationId, member_id: memberId } = data.conversations[0];
  const count = data.turns.length, heard = vi.fn();
  const draft = Object.defineProperty({}, "onmessage", { value: heard });
  const press = (kind, start) => invoke("window_hotkey", { kind, memberId, conversationId, composer: { id: 5, ...(start ? { draft } : {}) } });
  await press("agent_down", true);
  await press("agent_up");
  for (const visible of [false, true]) await invoke("window_hotkey", { composer: { id: 5, visible } });
  expect(data.turns).toHaveLength(count);
  await press("agent_down");
  await press("agent_up");
  expect(data.turns).toHaveLength(count + 1);
  expect(data.turns.at(-1)).toMatchObject({ member_id: memberId, conversation_id: conversationId });
  expect(heard.mock.calls.flat()).toEqual([{ phase: "listening" }, { phase: "processing" }, { phase: "pasted" }]);
});
