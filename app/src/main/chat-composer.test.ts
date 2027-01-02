// @vitest-environment happy-dom
import { composerWave, voiceLevel, waveColumns } from "./composer-wave";
import { recording } from "./test-support/voice";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { draftFileHTML } from "./attachments";
const api=vi.hoisted(()=>({composerVoice:vi.fn(),ownerQuestionAnswer:vi.fn(),core:vi.fn(),savePicture:vi.fn(),saveAttachment:vi.fn(),attachmentSource:vi.fn(async()=>"")}));
vi.mock("./api",()=>api);
import { createChatComposer, permissionWordFits } from "./chat-composer";
import { richFieldOf } from "./composer-rich-field";
import { watchChipRows } from "./chip-scroll";
import { setLocale, t } from "./i18n";
import { ico } from "./ui";
import { readFileSync } from "node:fs";

const isMic = (button: Element): boolean => { const icon = document.createElement("template"); icon.innerHTML = ico("mic"); return button.childElementCount === 1 && button.firstElementChild!.isEqualNode(icon.content.firstElementChild); };
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
beforeEach(()=>{document.body.innerHTML="";vi.clearAllMocks();api.composerVoice.mockReset();setLocale("en");api.core.mockImplementation(async method => method === "settings.get" ? { settings: { action_mode: "ask" } } : {});});
const composers: ReturnType<typeof createChatComposer>[] = [];
const compose: typeof createChatComposer = options => { const view = createChatComposer(options); composers.push(view); return view; };
afterEach(() => { for (const view of composers.splice(0)) view.dispose(); });
function mount(send=vi.fn().mockResolvedValue(undefined)) {const view=compose({placeholder:()=>"Room message",send});document.body.append(view.el);return {view,send};}

test("page provenance follows its draft across restoration, localization and failed delivery", async () => {
 const {view,send}=mount(vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined));
 view.setDraft("Owner words\n");
 expect(view.placePageText("p1","Page words <b>")).toBe(true);
 expect(view.input.value).toBe("Owner words\nPage words <b>");
 expect(send).not.toHaveBeenCalled();
 const saved=view.snapshot(),note=view.el.querySelector<HTMLElement>(".cmp-page-note")!;
 view.setDraft("Another conversation");expect(note.hidden).toBe(true);
 view.setDraft(saved.text,saved.files,saved.pageId);expect(note.hidden).toBe(false);
 setLocale("zh-TW");expect(note.textContent).toBe("這段文字來自頁面，確認後再送出");
 view.el.requestSubmit();await flush();expect(note.hidden).toBe(false);
 expect(view.snapshot().pageId).toBe("p1");
 view.el.requestSubmit();await flush();expect(note.hidden).toBe(true);
 expect(send).toHaveBeenCalledTimes(2);
 view.el.hidden=true;expect(view.placePageText("p2","Stale page")).toBe(false);
});

test("each page append undoes and redoes with its page and leaves adjacent typing separate", () => {
  const { view, send } = mount();
  const { editor } = richFieldOf(view.input)!;
  const edit = (text: string) => editor.view.dispatch(editor.state.tr.insertText(text));
  edit("Typed");
  const heard = vi.fn();
  view.input.addEventListener("input", heard);
  view.placePageText("one", "First");
  view.placePageText("two", "Second");
  expect(heard).toHaveBeenCalledTimes(2);
  edit("!");
  for (const [text, page] of [["Typed\nFirst\nSecond", "two"], ["Typed\nFirst", "one"], ["Typed", undefined], ["", undefined]]) {
    expect(editor.commands.undo()).toBe(true);
    expect(view.input.value).toBe(text);
    expect(view.snapshot().pageId).toBe(page);
  }
  expect(view.el.querySelector<HTMLElement>(".cmp-page-note")!.hidden).toBe(true);
  for (const page of [undefined, "one", "two", "two"]) {
    expect(editor.commands.redo()).toBe(true);
    expect(view.snapshot().pageId).toBe(page);
  }
  expect(view.input.value).toBe("Typed\nFirst\nSecond!");
  expect(send).not.toHaveBeenCalled();
  view.dispose();
});

function pageComposer(opened = () => "p1") {
  const thread = document.createElement("ol");
  thread.innerHTML = '<li data-owner-page="p1" data-card-state="asked" data-owner-question="original"></li>';
  const send = vi.fn().mockResolvedValue(undefined), settled = vi.fn();
  const view = compose({ placeholder: () => "Message", send, pages: { thread, opened, settled } });
  document.body.append(view.el);
  return { thread, send, view, settled };
}

test("a page's pending question is answered only after the owner submits the composer", async () => {
  const { thread, send, view, settled } = pageComposer();
  let reject!: (error: Error) => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValue({ status: "answered", accepted: true });
  view.placePageText("p1", "Chosen date");
  expect(api.ownerQuestionAnswer).not.toHaveBeenCalled();
  view.el.requestSubmit();
  view.el.requestSubmit();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith("original", "Chosen date");
  expect(view.snapshot()).toMatchObject({ text: "Chosen date", pageId: "p1" });
  reject(new Error("core is not running"));
  await flush();
  expect(view.snapshot()).toMatchObject({ text: "Chosen date", pageId: "p1", failed: true });
  expect(view.el.querySelector(".composer-failure .card-failure-note")).not.toBeNull();
  expect(thread.querySelector("[data-card-retry]")).toBeNull();
  thread.replaceChildren();
  view.el.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  await flush();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(2);
  expect(api.ownerQuestionAnswer).toHaveBeenLastCalledWith("original", "Chosen date");
  expect(view.snapshot()).toEqual({ text: "", files: [] });
  expect(settled.mock.calls).toEqual([[false], [true]]);
  expect(send).not.toHaveBeenCalled();
  view.dispose();
});

test("an unaccepted answer stays in the page composer and a late success keeps newer words", async () => {
  const { view } = pageComposer();
  api.ownerQuestionAnswer.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: "answered", accepted: true });
  view.setDraft("Answer");
  view.el.requestSubmit();
  await flush();
  expect(view.snapshot()).toMatchObject({ text: "Answer", failed: true });
  view.el.querySelector<HTMLButtonElement>("[data-card-retry]")!.click();
  view.input.value = "New words";
  view.input.dispatchEvent(new Event("input"));
  await flush();
  expect(view.snapshot()).toEqual({ text: "New words", files: [] });
  view.dispose();
});

test("room sends clear immediately and accept more messages while delivery is pending", async () => {
 const complete: (() => void)[] = [];
 const {view,send}=mount(vi.fn(()=>new Promise<void>(resolve=>complete.push(resolve))));
 view.setDraft("First");view.el.requestSubmit();expect(view.input.value).toBe("");
 view.input.value="Second";view.input.dispatchEvent(new Event("input"));view.el.requestSubmit();
 expect(send.mock.calls.map(call=>call[0])).toEqual(["First","Second"]);
 complete[0]();complete[1]();await flush();expect(view.input.value).toBe("");
});
test("failed delivery retains a draft and Enter retries; IME Enter never submits",async()=>{
 const {view,send}=mount(vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined));view.setDraft("Hello");
 view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}));expect(send).not.toHaveBeenCalled();
 view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));await flush();expect(view.input.value).toBe("Hello");
 view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));await flush();expect(send).toHaveBeenCalledTimes(2);expect(view.input.value).toBe("");
});
test("switching rooms while a send completes preserves the new room draft",async()=>{
 let complete!:()=>void;const {view}=mount(vi.fn(()=>new Promise<void>(resolve=>{complete=resolve;})));view.setDraft("Old room");view.el.requestSubmit();view.setDraft("New room");complete();await flush();expect(view.input.value).toBe("New room");
});
test("failed delivery preserves voice correction evidence for a retry, and learns only after delivery",async()=>{
 const {view}=mount(vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined));
 view.say("Please use Sample Tool Ex");
 view.input.value="Please use SampleToolX";view.input.dispatchEvent(new Event("input"));
 view.el.requestSubmit();await flush();expect(api.core).not.toHaveBeenCalledWith("dictionary.correct",expect.anything());
 api.core.mockResolvedValue({learned:[]});view.el.requestSubmit();await flush();
 expect(api.core).toHaveBeenCalledWith("dictionary.correct",{edits:[{before:"Please use Sample Tool Ex",after:"Please use SampleToolX"}]});
});
test("a sentence brought back and left as it is is not among the words a composer hands on to be kept", async () => {
 const view=compose({placeholder:()=>"Message",send:vi.fn(),history:async()=>["Sent before, see https://example.com/a/b"]});document.body.append(view.el);
 const up=()=>{view.input.setSelectionRange(0,0);view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true,cancelable:true}));};
 up();await flush();
 expect(view.input.value).toBe("Sent before, see https://example.com/a/b");
 expect(view.unsent().text).toBe("");
 view.setDraft("Half written",[],"p1");up();await flush();
 expect(view.input.value).toContain("Sent before");
 expect(view.unsent()).toMatchObject({text:"Half written",pageId:"p1"});
});
test("composer buttons do not also trigger an enclosing member composer",()=>{
 const outer=document.createElement("section"),handler=vi.fn();outer.addEventListener("click",handler);const {view}=mount();outer.append(view.el);document.body.append(outer);view.el.querySelector<HTMLButtonElement>(".cmp-attach")!.click();expect(handler).not.toHaveBeenCalled();
});

test("a pending learning response does not keep a delivered composer busy",async()=>{
 api.core.mockImplementation(()=>new Promise(()=>{}));const {view,send}=mount();
 view.say("Please use Sample Tool Ex");
 view.input.value="Please use SampleToolX";view.input.dispatchEvent(new Event("input"));view.el.requestSubmit();await flush();
 expect(send).toHaveBeenCalledOnce();expect(view.input.value).toBe("");
 view.input.value="Next message";view.input.dispatchEvent(new Event("input"));
 expect(view.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(false);
});
test("a file waiting in the composer is copied, saved or removed from its right-click menu",async()=>{
 const {view}=mount();api.savePicture.mockResolvedValue(true);api.saveAttachment.mockResolvedValue(true);
 const write=vi.fn().mockResolvedValue(undefined);vi.stubGlobal("ClipboardItem",class{constructor(readonly items:Record<string,Promise<Blob>>){}});Object.defineProperty(navigator,"clipboard",{configurable:true,value:{write}});
 view.setDraft("keep",[{name:"shot.png",mime:"image/png",data:btoa("PNG")},{name:"notes.txt",mime:"text/plain",data:btoa("notes")},{name:"old.png",mime:"image/png",data:"",stored_id:"a".repeat(32)+".png"}]);view.draw();
 const menu=(selector:string):string[]=>{view.el.querySelector(selector)!.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:40,clientY:40}));return [...document.querySelectorAll<HTMLElement>(".mb-menu [data-pick]")].map(item=>item.dataset.pick!);};
 const pick=async(id:string):Promise<void>=>{document.querySelector<HTMLElement>(`.mb-menu [data-pick="${id}"]`)!.click();await flush();};
 expect(menu(".cmp-chip:nth-child(1) .cmp-pic")).toEqual(["copy","save","remove"]);await pick("copy");
 const copied=write.mock.calls[0]![0][0] as {items:Record<string,Promise<Blob>>};expect(await (await copied.items["image/png"]!).text()).toBe("PNG");
 expect(menu(".cmp-chip:nth-child(1) .cmp-pic")).toEqual(["copy","save","remove"]);await pick("save");
 expect(api.savePicture).toHaveBeenCalledWith("shot.png",new TextEncoder().encode("PNG"));
 expect(menu(".cmp-chip:nth-child(2)")).toEqual(["save","remove"]);await pick("save");
 expect(api.savePicture).toHaveBeenLastCalledWith("notes.txt",new TextEncoder().encode("notes"));
 expect(menu(".cmp-chip:nth-child(3) .cmp-pic")).toEqual(["copy","save","remove"]);await pick("save");
 expect(api.saveAttachment).toHaveBeenCalledWith("a".repeat(32)+".png","old.png");
 expect(menu(".cmp-chip:nth-child(1) .cmp-pic")).toEqual(["copy","save","remove"]);await pick("remove");
 expect([...view.el.querySelectorAll(".cmp-file .cmp-chip")].map(chip=>chip.querySelector(".cmp-chip-t")?.textContent??chip.querySelector(".cmp-pic")!.getAttribute("aria-label"))).toEqual(["notes.txt","old.png"]);
 expect(view.input.value).toBe("keep");vi.unstubAllGlobals();
});
test("a waiting file menu returns to its button, a neighbour or the message field", async () => {
  const { view } = mount();
  view.setDraft("Keep", ["a.txt", "b.txt", "c.png"].map(name => ({ name, mime: name.endsWith(".png") ? "image/png" : "text/plain", data: "YQ==" })));
  const buttons = () => [...view.el.querySelectorAll<HTMLElement>(".cmp-chip")].map(chip => chip.querySelector("button")!);
  const open = (at: number) => buttons()[at].parentElement!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
  const remove = (at: number) => { open(at); document.querySelector<HTMLElement>('.mb-menu [data-pick="remove"]')!.click(); };
  open(1);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(document.activeElement).toBe(buttons()[1]);
  remove(1);
  expect(document.activeElement).toBe(buttons()[1]);
  expect(document.activeElement?.classList.contains("cmp-pic")).toBe(true);
  remove(1);
  expect(document.activeElement).toBe(buttons()[0]);
  remove(0);
  expect(document.activeElement).toBe(view.input);
  expect(view.input.value).toBe("Keep");
});

test("Remove still targets the same file when the read finishes under its menu", async () => {
  let finish!: (data: ArrayBuffer) => void;
  const file = new File(["first"], "report.pdf");
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { finish = resolve; }) });
  const { view, send } = mount();
  const el = view.el;
  view.addFiles([file, new File(["second"], "report.pdf")]); await flush();
  el.querySelector(".cmp-chip")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  finish(new Uint8Array([1]).buffer); await flush();
  expect(el.querySelectorAll(".cmp-chip[aria-busy]")).toHaveLength(0);
  document.querySelector<HTMLElement>('.mb-menu [data-pick="remove"]')!.click();
  expect(document.activeElement).toBe(el.querySelector(".cmp-chip button"));
  expect(el.querySelectorAll(".cmp-chip")).toHaveLength(1);
  el.querySelector<HTMLButtonElement>(".cmp-send")!.click(); await flush();
  expect(send.mock.lastCall![1]).toMatchObject([{ data: btoa("second") }]);
  view.dispose();
});

test("attachment-only delivery uses the shared composer and keeps the file on failure",async()=>{
 const {view,send}=mount(vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined));const picker=view.el.querySelector<HTMLInputElement>(".cmp-picker")!;
 Object.defineProperty(picker,"files",{value:[{name:"notes.txt",type:"text/plain",size:5,arrayBuffer:async()=>new TextEncoder().encode("notes").buffer}]});picker.dispatchEvent(new Event("change"));await flush();
 expect(view.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(false);view.el.requestSubmit();await flush();expect(view.el.querySelector(".cmp-file")!.textContent).toContain("notes.txt");
 view.el.requestSubmit();await flush();expect(send).toHaveBeenLastCalledWith("",[{name:"notes.txt",mime:"text/plain",data:btoa("notes")}]);expect(view.el.querySelector<HTMLElement>(".cmp-file")!.hidden).toBe(true);
});

test("a room offers Send while its file is busy and waits for its bytes",async()=>{
 const {view,send}=mount();const picker=view.el.querySelector<HTMLInputElement>(".cmp-picker")!;let read!:(buffer:ArrayBuffer)=>void;
 Object.defineProperty(picker,"files",{value:[{name:"notes.txt",type:"text/plain",size:5,arrayBuffer:()=>new Promise<ArrayBuffer>(resolve=>{read=resolve;})}]});picker.dispatchEvent(new Event("change"));
 const chip=view.el.querySelector<HTMLElement>(".cmp-file .cmp-chip")!;
 expect(chip.textContent).toContain("notes.txt");expect(chip.getAttribute("aria-busy")).toBe("true");
 const button = view.el.querySelector<HTMLButtonElement>(".cmp-send")!;
 view.setTaskState("running");
 expect(button.disabled).toBe(false);
 expect(view.snapshot().files).toMatchObject([{ name: "notes.txt", pending: true }]);
 button.click(); view.el.requestSubmit(); await flush();
 expect(button.disabled).toBe(false);
 expect(button.getAttribute("aria-busy")).toBe("true");
 expect(send).not.toHaveBeenCalled();
 read(new TextEncoder().encode("notes").buffer);await flush();
 expect(button.hasAttribute("aria-busy")).toBe(false);
 expect(view.el.querySelector(".cmp-chip")).toBeNull();
 expect(send).toHaveBeenCalledExactlyOnceWith("",[{name:"notes.txt",mime:"text/plain",data:btoa("notes")}]);
});

test.each(["words", "add", "remove", "room", "failure", "close"])("a room sends no changed draft after waiting for a read (%s)", async action => {
  const { view, send } = mount();
  view.setDraft("Draft");
  let finish!: () => void;
  const file = new File(["first"], "one.txt");
  Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>((resolve, reject) => {
    finish = () => action === "failure" ? reject(new Error()) : resolve(new Uint8Array([1]).buffer);
  }) });
  view.addFiles([file]); await flush();
  view.el.requestSubmit();
  expect(view.el.querySelector(".cmp-send[aria-busy=true]")).not.toBeNull();
  if (action === "words") { view.input.value = "Changed"; view.input.dispatchEvent(new Event("input")); }
  if (action === "add") view.addFiles([new File(["second"], "two.txt")]);
  if (action === "remove") view.el.querySelector<HTMLButtonElement>(".chip-x")!.click();
  if (action === "room") view.setDraft("Draft");
  if (action === "close") view.dispose();
  finish(); await flush();
  expect(send).not.toHaveBeenCalled();
  expect(view.el.querySelector(".cmp-send[aria-busy]")).toBeNull();
  if (action === "failure") expect(document.querySelector(".toast")?.textContent).toContain("one.txt");
  view.dispose();
});

test("plus only attaches, and the permission mode is its own named control on the model menu's card, with what each mode does", async () => {
 const {view}=mount();
 const picker=view.el.querySelector<HTMLInputElement>(".cmp-picker")!,pick=vi.spyOn(picker,"click");
 view.el.querySelector<HTMLButtonElement>(".cmp-attach")!.click();
 expect(pick).toHaveBeenCalledTimes(1);expect(document.querySelector("#app-popover")).toBeNull();
 expect(view.el.querySelector(".cmp-mode")!.getAttribute("aria-haspopup")).toBe("dialog");
 view.el.querySelector<HTMLButtonElement>(".cmp-mode")!.click();await flush();
 expect(document.getElementById("app-popover")!.getAttribute("role")).toBe("dialog");
 expect(document.querySelector("#app-popover.menu.cb-menu > .cb-modes")).not.toBeNull();
 const rows=[...document.querySelectorAll<HTMLElement>("#app-popover [data-mode]")];
 expect(rows.map(row=>row.dataset.mode)).toEqual(["ask","plan","direct","bypass"]);
 expect(rows.every(row=>row.getAttribute("role")==="radio"&&row.querySelector(":scope > svg.i")&&row.querySelector(".cb-name small")?.textContent)).toBe(true);
 expect(rows.filter(row=>row.getAttribute("aria-checked")==="true").map(row=>row.dataset.mode)).toEqual(["ask"]);
 api.core.mockImplementation(async method => method === "settings.get" ? { settings: { action_mode: "plan" } } : {});
 document.querySelector<HTMLButtonElement>('#app-popover [data-mode="plan"]')!.click();await flush();
 expect(api.core).toHaveBeenCalledWith("settings.set",{key:"action_mode",value:"plan"});
 expect(view.el.querySelector(".cmp-mode span")!.textContent).toBe("Plan");
 expect(view.el.querySelector<HTMLElement>(".cmp-mode")!.dataset.mode).toBe("plan");
});
test("a refused permission stays off in every composer and the reopened menu", async () => {
  const buttons = [mount(), mount()].map(({ view }) => view.el.querySelector<HTMLButtonElement>(".cmp-mode")!);
  await flush();
  api.core.mockRejectedValueOnce(new Error("refused"));
  buttons[0].click();
  document.querySelector<HTMLElement>('#app-popover [data-mode="plan"]')!.click();
  buttons[1].click();
  await flush();
  expect(buttons.map(button => button.dataset.mode)).toEqual(["ask", "ask"]);
  expect(document.querySelector('#app-popover [aria-checked="true"]')?.getAttribute("data-mode")).toBe("ask");
  buttons[0].click();
  expect(document.querySelector('#app-popover [data-mode="ask"] .cb-check')).not.toBeNull();
  expect(document.querySelectorAll("#app-popover .cb-check")).toHaveLength(1);
});

test("two permission choices keep the last saved mode despite a late read and a refusal", async () => {
  let release!: () => void, finishRead!: () => void;
  api.core.mockImplementationOnce(() => new Promise(resolve => { finishRead = () => resolve({ settings: { action_mode: "ask" } }); }));
  const buttons = [mount(), mount()].map(({ view }) => view.el.querySelector<HTMLButtonElement>(".cmp-mode")!);
  await flush();
  api.core.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ settings: { action_mode: "plan" } }); }))
    .mockRejectedValueOnce(new Error("refused"));
  buttons[0].click();
  document.querySelector<HTMLElement>('#app-popover [data-mode="plan"]')!.click();
  buttons[1].click();
  document.querySelector<HTMLElement>('#app-popover [data-mode="direct"]')!.click();
  buttons[1].click();
  await flush();
  expect(api.core.mock.calls.filter(([method]) => method === "settings.set")).toHaveLength(1);
  release(); await flush();
  finishRead(); await flush();
  expect(api.core.mock.calls.filter(([method]) => method === "settings.set")).toHaveLength(2);
  expect(buttons.map(button => button.dataset.mode)).toEqual(["plan", "plan"]);
  expect(document.querySelector('#app-popover [aria-checked="true"]')?.getAttribute("data-mode")).toBe("plan");
  expect(document.querySelectorAll("#app-popover .cb-check")).toHaveLength(1);
  expect(document.querySelector('#app-popover [data-mode="plan"] .cb-check')).not.toBeNull();
});

test("全部允許 is entered only through the red delete dialog, and Cancel keeps the mode that was chosen", async () => {
 const {view}=mount();
 const choose=async()=>{view.el.querySelector<HTMLButtonElement>(".cmp-mode")!.click();await flush();document.querySelector<HTMLButtonElement>('#app-popover [data-mode="bypass"]')!.click();await flush();};
 await flush();
 const before=view.el.querySelector(".cmp-mode span")!.textContent;
 expect(before).not.toBe("Allow all");
 await choose();
 const dialog=document.querySelector<HTMLElement>(".mb-delete")!;
 expect(dialog.textContent).toContain("Turn on Allow all?");
 expect(dialog.textContent).toContain("Members will not ask for your approval before any action");
 expect(dialog.textContent).toContain("This raises the risk of data loss or leaks.");
 expect(dialog.querySelector('[data-dlg="delete"]')!.textContent).toBe("Allow all");
 expect(api.core).not.toHaveBeenCalledWith("settings.set",{key:"action_mode",value:"bypass"});
 dialog.querySelector<HTMLButtonElement>('[data-dlg="cancel"]')!.click();await flush();
 expect(document.querySelector(".mb-delete")).toBeNull();
 expect(api.core).not.toHaveBeenCalledWith("settings.set",{key:"action_mode",value:"bypass"});
 expect(view.el.querySelector(".cmp-mode span")!.textContent).toBe(before);
 api.core.mockImplementation(async method => method === "settings.get" ? { settings: { action_mode: "bypass" } } : {});
 await choose();
 document.querySelector<HTMLButtonElement>('.mb-delete [data-dlg="delete"]')!.click();await flush();
 expect(api.core).toHaveBeenCalledWith("settings.set",{key:"action_mode",value:"bypass"});
 expect(view.el.querySelector(".cmp-mode span")!.textContent).toBe("Allow all");
 expect(view.el.querySelector<HTMLElement>(".cmp-mode")!.dataset.mode).toBe("bypass");
});
function voiceRun() {
  const run = recording();
  api.composerVoice.mockImplementationOnce(run.open);
  return run;
}

test("voice shows Send while recording and its next press delivers the combined draft once", async () => {
  const run = voiceRun(), { view, send } = mount();
  view.setDraft("Typed first");
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  expect(mic.disabled).toBe(true);
  expect(view.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(true);
  run.send({ phase: "listening" });
  expect(view.el.dataset.taskState).toBe("recording");
  expect(mic.querySelector(".cmp-plane")).not.toBeNull();
  expect(mic.getAttribute("aria-pressed")).toBe("true");
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up"]);
  mic.click();
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "down", "up"]);
  run.send({ phase: "processing" });
  expect(mic.getAttribute("aria-label")).toBe("Send");
  expect(mic.disabled).toBe(true);
  expect(send).not.toHaveBeenCalled();
  run.send("Please use Sample Tool Ex");
  run.send("Duplicate");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Typed first Please use Sample Tool Ex", []);
  expect(view.input.value).toBe("");
  expect(isMic(mic)).toBe(true);
  expect(api.composerVoice).toHaveBeenCalledOnce();
});

test("the microphone shares the plus surface and a recording shares the Send fill", () => {
  const styles = readFileSync("src/main/styles.css", "utf8");
  const composer = readFileSync("src/main/agent.css", "utf8");
  expect(composer).toMatch(/\.composer\[data-recording\] \.cmp-bar :is\(\.cmp-mode, \.cmp-work, \.cmp-model\) \{ display: none; \}/);
  expect(composer).toMatch(/\.composer\[data-recording\] \.cmp-wave \{ display: block; flex: 1;/);
  expect(composer).toMatch(/\.cmp-wave \{[^}]*min-width: 0;[^}]*color: var\(--text\)/);
  expect(composer).toMatch(/\.btn\.cmp-keep \{ flex: none; width: var\(--pa-cmp-btn\); height: var\(--pa-cmp-btn\);[^}]*border-radius: var\(--r-pill\); background: var\(--fill\)/);
  const { view } = mount();
  const mic = view.el.querySelector(".cmp-voice")!;
  const neutral = ".page-agent .cmp-bar .btn:is(.cmp-attach, .cmp-voice)";
  expect(styles).toContain(neutral + " { width: var(--pa-cmp-btn);");
  expect(styles).toContain(neutral + ':is(:hover, [aria-expanded="true"]):not(:disabled) { background: var(--float-ctl-hover);');
  expect(styles).toContain(neutral + ":active:not(:disabled) { background: var(--pressed);");
  expect(mic.matches(".composer .cmp-bar .cmp-pair .btn:not(.task-action, .icon)")).toBe(true);
  const run = voiceRun();
  view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();
  run.send({ phase: "listening" });
  expect(mic.matches(".btn.task-action")).toBe(true);
  expect(styles).not.toMatch(/\.cmp-voice[^{}]*aria-pressed[^{}]*\{[^}]*background:\s*transparent/);
  expect(composer).toMatch(/\.composer \.cmp-bar \.cmp-pair \.btn\.task-action \{[^}]*background: var\(--round-fill, var\(--accent\)\)[^}]*color: var\(--round-ink, var\(--on-accent\)\)/);
  expect(composer).toContain(":is(.mb-chat, .side-chat)[data-member-bubble] .composer .cmp-pair { --round-fill: var(--member-bubble); --round-ink: var(--mic-ink);");
});

test.each(["pointer", "Enter", " "] as const)("holding the microphone with %s releases once and returns speech to its box", async key => {
  const run = voiceRun(), send = vi.fn().mockResolvedValue(undefined);
  const view = compose({ placeholder: () => "Message", send, holdToTalk: () => true });
  document.body.append(view.el);
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  if (key === "pointer") {
    mic.setPointerCapture = vi.fn();
    mic.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 2, button: 0 }));
    expect(mic.setPointerCapture).toHaveBeenCalledWith(2);
  } else {
    mic.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    mic.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, repeat: true }));
  }
  run.send({ phase: "listening" });
  expect(run.edge.mock.calls.flat()).toEqual(["start"]);
  expect(view.el.querySelector<HTMLButtonElement>(".cmp-keep")!.hidden).toBe(true);
  expect(view.el.querySelector(".cmp-voice")).toBe(mic);
  if (key === "pointer") {
    mic.dispatchEvent(new PointerEvent("pointerup", { pointerId: 2 }));
    mic.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 2 }));
    mic.dispatchEvent(new MouseEvent("click", { detail: 1 }));
  } else document.dispatchEvent(new KeyboardEvent("keyup", { key }));
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up"]);
  run.send({ phase: "processing" });
  run.send("The answer");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("The answer", []);
});

test("a toggle keypress in another box cannot take the recording or its words", async () => {
  const run = voiceRun(), first = mount(), other = mount();
  const firstKey = first.view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const secondKey = other.view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const press = (key: HTMLButtonElement) => {
    key.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  };
  press(firstKey);
  run.send({ phase: "listening" });
  press(secondKey);
  expect(isMic(secondKey)).toBe(true);
  expect(api.composerVoice).toHaveBeenCalledOnce();
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up"]);
  press(firstKey);
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "down", "up"]);
  run.send("Here");
  await flush();
  expect(first.send).toHaveBeenCalledExactlyOnceWith("Here", []);
  expect(other.send).not.toHaveBeenCalled();
});

test("the permission's word shows exactly while the row holds it beside the model's first letters, and does not flicker at the edge (R-UI-160)", () => {
  const row = { fixed: 64, gaps: 12, modeWide: 90, modelNeed: 118 };
  expect(permissionWordFits({ ...row, room: 284, shown: true })).toBe(true);
  expect(permissionWordFits({ ...row, room: 283, shown: true })).toBe(false);
  expect(permissionWordFits({ ...row, room: 283.6, shown: true })).toBe(true);
  expect(permissionWordFits({ ...row, room: 284.5, shown: false })).toBe(false);
  expect(permissionWordFits({ ...row, room: 285, shown: false })).toBe(true);
});

test("speech completion cannot automatically submit text placed by a page", async () => {
  const run = voiceRun(), { view, send } = mount();
  view.placePageText("p1", "Page words");
  const voice = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  voice.click();
  run.send({ phase: "listening" });
  voice.click();
  run.send("Owner dictation");
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(view.input.value).toBe("Page words Owner dictation");
  view.el.requestSubmit();
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Page words Owner dictation", []);
});

test("a microphone refusal from the shell preserves the typed draft and resets the button", () => {
  const run = voiceRun(), { view, send } = mount();
  view.setDraft("Keep my words");
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const placeholder = view.input.placeholder;
  mic.click();
  expect(view.el.dataset.recording).toBeUndefined();
  expect(view.el.querySelector(".cmp-voice-state")!.textContent).toBe("");
  expect(view.input.placeholder).toBe(placeholder);
  expect(isMic(mic)).toBe(true);
  expect(mic.disabled).toBe(true);
  run.send({ notice: "Microphone unavailable" });
  run.send({ phase: "failed" });
  expect(document.querySelector(".toasts")!.textContent).toContain("Microphone unavailable");
  expect(view.input.value).toBe("Keep my words");
  expect(mic.disabled).toBe(false);
  expect(isMic(mic)).toBe(true);
  expect(send).not.toHaveBeenCalled();
});

test("a cancelled permission request cannot release a later recording", async () => {
  const first = voiceRun(), next = voiceRun(), { view, send } = mount();
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  view.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(first.edge).toHaveBeenLastCalledWith("cancel");
  mic.click();
  next.send({ phase: "listening" });
  first.send({ phase: "failed" });
  await flush();
  expect(view.el.dataset.taskState).toBe("recording");
  expect(next.edge.mock.calls.flat()).toEqual(["start", "up"]);
  expect(send).not.toHaveBeenCalled();
});

test.each([false, true])("silence keeps the draft without a word and a failed recognition is named (%s)", async failed => {
  const run = voiceRun(), { view, send } = mount();
  view.setDraft("Keep my words");
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  run.send({ phase: "listening" });
  if (failed) run.edge.mockRejectedValueOnce(new Error("Synthetic transcription failure"));
  mic.click();
  if (!failed) run.send("");
  await flush();
  if (failed) expect(run.edge).toHaveBeenLastCalledWith("cancel");
  const said = document.querySelector(".toasts .toast")?.textContent ?? "";
  if (failed) expect(said).toContain("Voice input could not be processed");
  else expect(said).toBe("");
  expect(view.input.value).toBe("Keep my words");
  expect(send).not.toHaveBeenCalled();
  expect(view.el.dataset.taskState).toBe("idle");
});

test("a voice delivery failure keeps the combined draft and learns corrections only on a successful retry", async () => {
  const run = voiceRun(), { view, send } = mount(vi.fn().mockRejectedValueOnce(new Error("Synthetic delivery failure")).mockResolvedValue(undefined));
  view.setDraft("Use");
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  run.send({ phase: "listening" });
  mic.click();
  run.send("Sample Tool Ex");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Use Sample Tool Ex", []);
  expect(view.input.value).toBe("Use Sample Tool Ex");
  expect(document.querySelector(".conversation-card")?.textContent).toContain("Could not send");
  view.input.value = "Use SampleToolX";
  view.input.dispatchEvent(new Event("input"));
  view.el.requestSubmit();
  await flush();
  expect(api.core).toHaveBeenCalledWith("dictionary.correct", { edits: [{ before: "Sample Tool Ex", after: "SampleToolX" }] });
});

test("one Escape discards a room recording without sending audio for transcription", async () => {
  const run = voiceRun(), { view, send } = mount();
  view.setDraft("Keep this");
  view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();
  run.send({ phase: "listening" });
  view.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await flush();
  expect(view.el.querySelector("[data-cancel-armed]")).toBeNull();
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "cancel"]);
  expect(send).not.toHaveBeenCalled();
  expect(view.input.value).toBe("Keep this");
});

test("the microphone stays beside Stop through acknowledgment, running and waiting", async () => {
  const stopTask = vi.fn().mockResolvedValue(undefined), send = vi.fn().mockResolvedValue(undefined);
  const view = compose({ placeholder: () => "Message", send, stopTask });
  document.body.append(view.el);
  const stop = view.el.querySelector<HTMLButtonElement>(".cmp-stop")!;
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  expect(stop.hidden).toBe(true);
  view.setDraft("Start");
  view.el.requestSubmit();
  await flush();
  expect(view.el.dataset.taskState).toBe("ack");
  for (const state of ["ack", "running", "waiting"] as const) {
    view.setTaskState(state);
    expect(stop.hidden || stop.disabled || mic.hidden || mic.disabled).toBe(false);
    expect(stop.getAttribute("aria-label")).toBe("Stop");
    expect(isMic(mic)).toBe(true);
  }
  stop.click();
  await flush();
  expect(stopTask).toHaveBeenCalledOnce();
  expect(api.composerVoice).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
  view.setTaskState("idle");
  expect(stop.hidden).toBe(true);
  expect(mic.dataset.tooltip).toBe(t("agent.voice"));
});

test.each(["empty", "text", "picture"] as const)("the %s draft keeps its microphone and only a draft adds Send", draft => {
  const { view } = mount();
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const send = view.el.querySelector<HTMLButtonElement>(".cmp-send")!;
  const stop = view.el.querySelector<HTMLButtonElement>(".cmp-stop")!;
  if (draft !== "empty") view.setDraft(draft === "text" ? "Here" : "", draft === "picture" ? [picture] : []);
  expect(send.previousElementSibling).toBe(mic);
  expect([mic.hidden, mic.disabled, isMic(mic), stop.hidden]).toEqual([false, false, true, true]);
  expect([send.hidden, send.disabled]).toEqual([draft === "empty", draft === "empty"]);
});

const picture = { name: "leaf.png", mime: "image/png", data: "dGVzdA==" };

test("a dictated side follow-up is sent while the answer runs, as in the main composer", async () => {
  const run = voiceRun(), send = vi.fn().mockResolvedValue(undefined);
  const view = compose({ sideChat: true, placeholder: () => "Question", send, stopTask: vi.fn() });
  document.body.append(view.el);
  view.setDraft("", [picture]);
  view.setTaskState("running");
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  run.send({ phase: "listening" });
  mic.click();
  run.send("Look here");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Look here", [picture]);
  expect(view.input.value).toBe("");
});

test("Send and Stop take turns beside the microphone during work and Escape arms only Stop", async () => {
  const run = voiceRun(), stopTask = vi.fn().mockResolvedValue(undefined), send = vi.fn().mockResolvedValue(undefined);
  const view = compose({ placeholder: () => "Message", send, stopTask });
  const hidden = readFileSync("src/main/agent.css", "utf8").split("\n")
    .filter(line => line.includes(".cmp-pair") && line.includes("display: none")).map(line => line.split("{")[0].trim()).join(", ");
  document.body.append(view.el);
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const buttons = () => {
    const excluded = new Set(document.querySelectorAll(hidden));
    return [...view.el.querySelectorAll<HTMLButtonElement>(".cmp-pair button")]
      .filter(button => !button.hidden && !excluded.has(button)).map(button => button.getAttribute("aria-label"));
  };
  view.setTaskState("running");
  expect(buttons()).toEqual([t("agent.voice"), "Stop"]);
  view.input.value = "About";
  view.input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(buttons()).toEqual([t("agent.voice"), "Send"]);
  view.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(buttons()).toEqual([t("agent.voice"), "Stop"]);
  mic.click();
  run.send({ phase: "listening" });
  expect(buttons()).toEqual(["Send"]);
  expect(mic.querySelector(".cmp-plane")).not.toBeNull();
  expect(mic.dataset.tooltip).toBe("Send");
  expect(mic.hasAttribute("title")).toBe(false);
  mic.click();
  run.send("tomorrow");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("About tomorrow", []);
  expect(stopTask).not.toHaveBeenCalled();
  expect(buttons()).toEqual([t("agent.voice"), "Stop"]);
  expect(view.el.querySelector(".cmp-voice")).toBe(mic);
});

test("one Escape discards pending transcription and a late result cannot affect a new recording", async () => {
  const first = voiceRun(), next = voiceRun(), { view, send } = mount();
  const voice = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  voice.click();
  first.send({ phase: "listening" });
  voice.click();
  first.send({ phase: "processing" });
  expect(voice.getAttribute("aria-label")).toBe("Send");
  expect(voice.disabled).toBe(true);
  view.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(first.edge).toHaveBeenLastCalledWith("cancel");
  expect(view.el.querySelector("[data-cancel-armed]")).toBeNull();
  expect(view.el.dataset.taskState).toBe("idle");
  voice.click();
  next.send({ phase: "listening" });
  first.send("Discard this old transcript");
  await flush();
  expect(view.input.value).toBe("");
  expect(send).not.toHaveBeenCalled();
  expect(voice.getAttribute("aria-pressed")).toBe("true");
  expect(view.el.dataset.taskState).toBe("recording");
});

test.each(["starting", "listening", "transcribing"] as const)("a room starting work during %s keeps the recording and sends its draft once", async phase => {
  const run = voiceRun(), { view, send } = mount();
  view.setDraft("Typed", [picture]);
  const mic = view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  mic.click();
  if (phase === "starting") view.setTaskState("running");
  run.send({ phase: "listening" });
  if (phase === "listening") view.setTaskState("running");
  expect(mic.getAttribute("aria-label")).toBe("Send");
  mic.click();
  run.send({ phase: "processing" });
  if (phase === "transcribing") view.setTaskState("running");
  expect(mic.disabled).toBe(true);
  expect(view.el.dataset.taskState).toBe("recording");
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "down", "up"]);
  run.send("and spoken");
  await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Typed and spoken", [picture]);
  expect(isMic(mic)).toBe(true);
  expect(view.el.dataset.taskState).toBe("running");
  view.setTaskState("idle");
  view.input.value = "Typed after";
  view.input.dispatchEvent(new Event("input"));
  expect(mic.disabled).toBe(false);
  expect(view.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(false);
});

const png=(name="shot.png",size=4)=>new File([new Uint8Array(size)],name,{type:"image/png"});
const paste=(input:HTMLTextAreaElement,files:File[],text="")=>{const event=Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{files,getData:()=>text}});input.dispatchEvent(event);return event;};
test("an image pasted into the composer is attached with its picture, and its words stay in the field",async()=>{
 const {view,send}=mount();const event=paste(view.input,[png()],"caption");expect(event.defaultPrevented).toBe(true);await flush();await new Promise(resolve=>setTimeout(resolve));await flush();
 expect(view.input.value).toBe("caption");
 expect(view.el.querySelector<HTMLImageElement>(".cmp-chip img.cmp-thumb")!.src).toContain("data:image/png;base64,");
 expect(view.el.querySelector(".cmp-chip .cmp-pic")!.getAttribute("aria-label")).toBe("shot.png");
 expect(view.el.querySelector(".cmp-chip")!.textContent!.trim()).toBe("");
 view.el.querySelector<HTMLButtonElement>(".cmp-chip .cmp-pic")!.click();
 expect(document.querySelector<HTMLImageElement>(".media-lightbox .lb-img")!.src).toContain("data:image/png;base64,");
 document.querySelector<HTMLButtonElement>('.media-lightbox [data-lb="close"]')!.click();
 expect(view.el.querySelectorAll(".cmp-chip")).toHaveLength(1);
 view.el.requestSubmit();await flush();
 expect(send).toHaveBeenCalledWith("caption",[{name:"shot.png",mime:"image/png",data:"AAAAAA=="}]);
});
test("several files that fail to read in one room choice produce one notice and no send", async () => {
  const {view, send} = mount();
  view.setDraft("Keep this");
  const files = ["one.txt", "two.txt", "three.txt"].map(name => {
    const file = new File(name === "two.txt" ? [] : ["data"], name);
    vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error());
    return file;
  });
  view.addFiles(files);
  view.el.requestSubmit();
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(view.input.value).toBe("Keep this");
  expect(document.querySelectorAll(".toast")).toHaveLength(1);
  expect(document.querySelector(".toast")!.textContent).toContain("one.txt (+2)");
});
test("too many files says so and the first ones stay",async()=>{
 const {view}=mount();view.addFiles(Array.from({length:21},(_,i)=>png(`${i}.png`)));await new Promise(resolve=>setTimeout(resolve,10));await flush();
 expect(view.el.querySelectorAll(".cmp-chip")).toHaveLength(20);
 expect(document.querySelector(".toasts")?.textContent??"").toContain("20");
});
test("the files wait in one row that the mouse wheel scrolls sideways, and every picture and its × stay buttons in order",async()=>{
 vi.stubGlobal("ResizeObserver",class{observe(){}unobserve(){}disconnect(){}});
 const stop=watchChipRows(document.body);
 try{
  const {view}=mount();view.addFiles(Array.from({length:12},(_,i)=>png(`${i}.png`)));await new Promise(resolve=>setTimeout(resolve,10));await flush();
  const row=view.el.querySelector<HTMLElement>(".cmp-files[data-chip-row]")!,strip=row.querySelector<HTMLElement>(":scope > .cmp-file[data-chip-scroll]")!;
  expect(strip.hidden).toBe(false);
  expect(strip.querySelectorAll(":scope > .cmp-chip")).toHaveLength(12);
  expect([...row.querySelectorAll<HTMLButtonElement>(":scope > button[data-chip-step]")].map(button=>button.tabIndex)).toEqual([-1,-1]);
  Object.defineProperty(strip,"scrollWidth",{configurable:true,value:12*64});Object.defineProperty(strip,"clientWidth",{configurable:true,value:400});
  const wheel=new WheelEvent("wheel",{deltaY:120,bubbles:true,cancelable:true});strip.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);expect(strip.scrollLeft).toBe(120);
  const scroll = vi.spyOn(strip, "scrollBy").mockImplementation(() => {});
  for (const dir of [1, -1]) {
    row.querySelector<HTMLButtonElement>(`[data-chip-step="${dir}"]`)!.click();
    expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ left: dir * 280 }));
  }
  expect(scroll).toHaveBeenCalledTimes(2);
  const buttons=[...strip.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.map(button=>button.classList.contains("cmp-pic")?"picture":button.classList.contains("chip-x")?"remove":"other")).toEqual(Array.from({length:12},()=>["picture","remove"]).flat());
  expect(buttons.every(button=>button.tabIndex===0)).toBe(true);
 }finally{stop();vi.unstubAllGlobals();}
});
test("a file still being read does not reach the next room's draft",async()=>{
 const {view}=mount();view.addFiles([png()]);view.setDraft("Other room");await new Promise(resolve=>setTimeout(resolve,10));await flush();
 expect(view.el.querySelectorAll(".cmp-chip")).toHaveLength(0);
 expect(view.el.querySelector<HTMLElement>(".cmp-file")!.hidden).toBe(true);
});
test("typing does not draw the picture again",async()=>{
 const {view}=mount();view.addFiles([png()]);await new Promise(resolve=>setTimeout(resolve,10));await flush();
 const chip=view.el.querySelector(".cmp-chip");view.input.value="words";view.input.dispatchEvent(new Event("input"));
 expect(view.el.querySelector(".cmp-chip")).toBe(chip);
});


test("a delivered paste starts the next draft filename at the base name", async () => {
 const {view}=mount();
 paste(view.input,[],'x'.repeat(2000));await new Promise(resolve=>setTimeout(resolve,0));await flush();
 expect(view.el.querySelector('.cmp-chip-t')!.textContent).toBe('Pasted text.txt');
 view.el.requestSubmit();await flush();
 paste(view.input,[],'y'.repeat(2000));await new Promise(resolve=>setTimeout(resolve,0));await flush();
 expect(view.el.querySelector('.cmp-chip-t')!.textContent).toBe('Pasted text.txt');
});

test("the composer is marked while the owner is in it, never by a focus the app gives it (R-UI-118)", () => {
 const {view}=mount(),outside=document.createElement("button");document.body.append(outside);
 view.input.focus();
 expect(view.el.hasAttribute("data-engaged")).toBe(false);
 view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"a",bubbles:true}));
 expect(view.el.hasAttribute("data-engaged")).toBe(true);
 outside.focus();
 expect(view.el.hasAttribute("data-engaged")).toBe(false);
 view.input.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));view.input.focus();
 expect(view.el.hasAttribute("data-engaged")).toBe(true);
 view.el.querySelector<HTMLElement>(".cmp-attach")!.focus();
 expect(view.el.hasAttribute("data-engaged")).toBe(true);
});
test("a waiting file is one line: a 16 px mark, the name and its remove button right after it",()=>{
 const css=readFileSync("src/main/agent.css","utf8").replace(/\r\n/g,"\n");
 expect(css).toContain(".cmp-chip { position: relative; display: flex; flex: 0 0 auto; align-items: center; gap: var(--sp-2); height: var(--h-ctl-sm);");
 expect(css).toContain(".cmp-chip-t { min-width: 0; max-width: 240px; }");
 expect(css).toContain('.cmp-chip[aria-busy="true"] .cmp-tile, .cmp-chip[aria-busy="true"] .cmp-thumb { visibility: hidden; }');
});

test("a waiting picture is a tile of itself without its name, with the remove button inside its corner", () => {
  const css = readFileSync("src/main/agent.css", "utf8").replace(/\r\n/g, "\n");
  const chip = document.createElement("span");
  chip.innerHTML = draftFileHTML({ name: "shot.png", mime: "image/png", size: 2048 }, 'data-file="1"');
  const [picture, remove] = [...chip.querySelectorAll("button")];
  expect([chip.textContent!.trim(), picture!.getAttribute("aria-label")]).toEqual(["", "shot.png"]);
  expect(picture!.title).toMatch(/^shot\.png · /);
  expect(picture!.nextElementSibling).toBe(remove);
  expect(css).toContain("--pa-wait-pic: calc(2 * var(--sp-6));");
  expect(css).toContain(".cmp-thumb { display: block; width: auto; height: var(--pa-wait-pic); min-width: var(--pa-wait-pic); max-width: 116px; object-fit: cover; object-position: left top; }");
  expect(css).toContain("border-radius: var(--r-item); background: var(--surface-2); }");
  const edge = (name: string): string => css.split("\n").find(line => line.startsWith(`${name}::after {`))!.slice(name.length);
  expect(edge(".cmp-pic")).toBe(edge(".attachment-picture"));
  expect(css).toMatch(/\.cmp-pic \+ \.chip-x \{ position: absolute; [^}]*width: 20px; opacity: 0;/);
  expect(css).toContain('.composer .cmp-chip .cmp-pic + .chip-x::before { content: ""; position: absolute; inset: 0; border-radius: var(--r-pill); background: var(--photo-dim); }');
  expect(css).toContain(".composer .cmp-chip .cmp-pic + .chip-x > .i { position: relative; color: var(--photo-mark); }");
  expect(css).toContain(".composer .cmp-chip:is(:hover, :focus-within) .cmp-pic + .chip-x { opacity: 1; }");
  expect(css).toContain("@media (hover: none) { .composer .cmp-chip .cmp-pic + .chip-x { opacity: 1; } }");
  expect(css).toContain('.cmp-chip[aria-busy="true"] .cmp-thumb { width: var(--pa-wait-pic); }');
  expect(css).toContain(".cmp-files:has(.cmp-pic) { margin: 0 0 calc(-1 * var(--sp-1)); }");
});

test("an answer cannot clear identical words in a replacement draft", async () => {
  const { view } = pageComposer();
  let accept!: () => void;
  api.ownerQuestionAnswer.mockReturnValueOnce(new Promise(resolve => { accept = () => resolve({ status: "answered", accepted: true }); }));
  view.setDraft("Same words");
  view.el.requestSubmit();
  view.setDraft("Same words");
  accept();
  await flush();
  expect(view.input.value).toBe("Same words");
});

test.each(["placed", "restored"])("undo and redo of an empty box restore and remove a %s page with its words", async how => {
  const { view, send } = pageComposer(() => "another");
  if (how === "placed") view.placePageText("p1", "Monday");
  else view.setDraft("Monday", [], "p1");
  const { editor } = richFieldOf(view.input)!;
  const note = view.el.querySelector<HTMLElement>(".cmp-page-note")!;
  editor.commands.selectAll();
  editor.commands.deleteSelection();
  expect(view.input.value).toBe("");
  expect(view.snapshot().pageId).toBeUndefined();
  expect(note.hidden).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(editor.commands.undo()).toBe(true);
    expect(view.input.value).toBe("Monday");
    expect(view.snapshot().pageId).toBe("p1");
    expect(note.hidden).toBe(false);
    if (cycle === 0) {
      expect(editor.commands.redo()).toBe(true);
      expect(view.input.value).toBe("");
      expect(view.snapshot().pageId).toBeUndefined();
      expect(note.hidden).toBe(true);
    }
  }
  api.ownerQuestionAnswer.mockResolvedValueOnce({ status: "answered", accepted: true });
  view.el.requestSubmit(); await flush();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledExactlyOnceWith("original", "Monday");
  expect(send).not.toHaveBeenCalled();
});

test("a replacement history keeps the page on remaining words through unrelated edits", () => {
  const { view } = mount();
  view.placePageText("plan", "Check /re");
  view.input.value = "Check /review ";
  view.input.dispatchEvent(new Event("input"));
  const { editor } = richFieldOf(view.input)!;
  editor.view.dispatch(editor.state.tr.insertText("first"));
  expect(editor.commands.undo()).toBe(true);
  expect(view.input.value).toBe("Check /review ");
  expect(view.snapshot().pageId).toBe("plan");
  expect(editor.commands.redo()).toBe(true);
  expect(view.snapshot().pageId).toBe("plan");
  view.input.value = "";
  expect(view.el.querySelector<HTMLElement>(".cmp-page-note")!.hidden).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText("Fresh"));
  editor.commands.undo();
  editor.commands.redo();
  expect(view.snapshot().pageId).toBeUndefined();
});

test("arrow history leaves the page with its draft and brings them back together", async () => {
  const view = compose({ placeholder: () => "Message", send: vi.fn(), history: async () => ["Earlier"] });
  document.body.append(view.el);
  view.placePageText("plan", "Today");
  const press = (key: string) => view.input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  press("ArrowUp"); await flush();
  expect(view.snapshot()).toEqual({ text: "Earlier", files: [] });
  press("ArrowDown");
  expect(view.snapshot()).toEqual({ text: "Today", pageId: "plan", files: [] });
});

test.each(["cancelled", "answered"])("a question already %s leaves the words for a separate press with no Retry", async status => {
  const { view, settled, send } = pageComposer();
  api.ownerQuestionAnswer.mockResolvedValueOnce({ status, accepted: false });
  view.placePageText("p1", "Monday");
  view.el.requestSubmit();
  await flush();
  expect(settled).toHaveBeenCalledExactlyOnceWith(true);
  expect(view.snapshot()).toMatchObject({ text: "Monday", pageId: "p1" });
  expect(view.el.querySelector(".composer-failure [role=alert]")?.textContent).toBe(t("backend.questionGone"));
  expect(view.el.querySelector("[data-card-retry]")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  view.el.requestSubmit();
  await flush();
  expect(api.ownerQuestionAnswer).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("Monday", []);
  expect(view.el.querySelector(".composer-failure")).toBeNull();
});

test.each([false, true])("the listening row keeps its right button and draft through Stop and recognition with a side box %s", async sideChat => {
  const run = voiceRun(), send = vi.fn().mockResolvedValue(undefined);
  const view = compose({ sideChat, placeholder: () => "Ask here", send });
  document.body.append(view.el);
  const bar = view.el.querySelector(".cmp-bar")!;
  const mic = bar.querySelector<HTMLButtonElement>(".cmp-voice")!;
  const stop = bar.querySelector<HTMLButtonElement>(".cmp-keep")!;
  const status = view.el.querySelector('.cmp-voice-state[role="status"]')!;
  expect(bar.contains(status)).toBe(false);
  const model = bar.querySelector(".cmp-model")!, mode = bar.querySelector(".cmp-mode")!;
  const canvas = bar.querySelector("canvas")!;
  model.textContent = "Chosen model";
  expect(bar.lastElementChild?.firstElementChild).toBe(mic);
  expect(stop.hidden).toBe(true);
  expect(canvas.getAttribute("aria-hidden")).toBe("true");
  mic.click();
  run.send({ phase: "listening" });
  expect(stop.getAttribute("aria-label")).toBe("Stop and turn into text");
  expect(bar.querySelector<HTMLButtonElement>(".cmp-attach")!.hidden).toBe(false);
  expect(bar.querySelector(".cmp-attach")!.nextElementSibling).toBe(canvas);
  expect(canvas.nextElementSibling).toBe(stop);
  expect(view.input.placeholder).toBe("Listening…");
  expect(status.textContent).toBe(view.input.placeholder);
  expect(stop.hidden || stop.disabled).toBe(false);
  const icon = document.createElement("template"); icon.innerHTML = ico("stop");
  expect(stop.firstElementChild!.isEqualNode(icon.content.firstElementChild)).toBe(true);
  expect(bar.lastElementChild?.firstElementChild).toBe(mic);
  expect(view.el.dataset.recording).toBe("listening");
  view.input.value = "Keep these";
  view.input.dispatchEvent(new Event("input", { bubbles: true }));
  const announced = status.firstChild;
  run.send({ level: 0.7 });
  view.draw();
  expect(status.firstChild).toBe(announced);
  stop.click();
  stop.click();
  view.el.requestSubmit();
  expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "keep"]);
  run.send({ phase: "processing" });
  expect(view.el.dataset.recording).toBe("processing");
  expect([stop.disabled, mic.disabled]).toEqual([true, true]);
  expect(view.input.placeholder).toBe(t("agent.hearing"));
  expect(status.textContent).toBe(view.input.placeholder);
  expect(view.input.value).toBe("Keep these");
  expect(bar.lastElementChild?.firstElementChild).toBe(mic);
  run.send("words");
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(view.input.value).toBe("Keep these words");
  expect([view.input.selectionStart,view.input.selectionEnd]).toEqual([16,16]);
  expect(document.activeElement).toBe(view.input);
  expect(view.input.placeholder).toBe("Ask here");
  expect(view.el.dataset.recording).toBeUndefined();
  expect(stop.hidden).toBe(true);
  expect(status.textContent).toBe("");
  expect(bar.querySelector(".cmp-mode")).toBe(mode);
  expect(bar.querySelector(".cmp-model")).toBe(model);
  expect(model.textContent).toBe("Chosen model");
  view.el.requestSubmit();
  expect(send).toHaveBeenCalledExactlyOnceWith("Keep these words", []);
});

test("only changes to the recording box's visibility move the level between the box and the overlay", () => {
  const run = voiceRun(), { view } = mount();
  let intersect!: (visible: boolean) => void;
  const disconnected = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(handler: (args: { isIntersecting: boolean }[]) => void) {
      intersect = visible => handler([{ isIntersecting: visible }]);
    }
    observe() {}
    disconnect = disconnected;
  });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();
    run.send({ phase: "listening" });
    window.dispatchEvent(new Event("blur"));
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "hidden"]);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    intersect(false);
    view.draw();
    intersect(true);
    run.send({ notice: "Microphone is quiet" });
    expect(document.querySelector(".toasts")?.textContent).toContain("Microphone is quiet");
    expect(view.el.dataset.recording).toBe("listening");
    view.el.querySelector<HTMLButtonElement>(".cmp-keep")!.click();
    window.dispatchEvent(new Event("blur"));
    run.send("Words");
    expect(disconnected).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("focus"));
    expect(run.edge.mock.calls.flat()).toEqual(["start", "up", "hidden", "visible", "hidden", "visible", "keep", "hidden"]);
  } finally {
    hidden.mockRestore();
    vi.unstubAllGlobals();
  }
});

const spacing = 5000 / 58;
const steady = (level: number) => new Map(Array.from({ length: 100 }, (_, i) => [i, level]));

test("the wave keeps room noise flat and lifts a quiet voice as the last loud peak recedes", () => {
  for (const value of [0, 0.03, 0.1, 0.14]) {
    const { level } = voiceLevel(value, 0, 33);
    expect(waveColumns(180, steady(level), 4500).every(column => column.height === 2.25)).toBe(true);
  }
  const loud = voiceLevel(1, 0, 33);
  const soft = voiceLevel(0.3, 0, 33);
  const after = voiceLevel(0.3, loud.peak, 33);
  const later = voiceLevel(0.3, loud.peak, 2000);
  expect(loud.level).toBe(1);
  expect(soft.level).toBeGreaterThan(0.5);
  expect(after.level).toBeLessThan(later.level);
  expect(later.level).toBeLessThan(soft.level);
  expect(voiceLevel(0.3, loud.peak, 5000).level).toBeCloseTo(soft.level);
});

test("rounded columns glide at 58 pixels per second and rise gently between the faded ends", () => {
  const full = steady(1), at = 48 * spacing;
  const first = waveColumns(160, full, at), after = waveColumns(160, full, at + 50);
  expect(first[0]).toEqual({ x: 160 - 2.25 / 2, height: 2.25, opacity: 0 });
  expect(first[0].x - first[1].x).toBeCloseTo(5);
  expect(first[0].x - after[0].x).toBeCloseTo(58 * 0.05);
  expect(after[0].height).toBeGreaterThan(2.25);
  expect(after[0].height).toBeLessThan(5);
  expect(waveColumns(160, full, at + 450)[5].height).toBeCloseTo(16);
  expect(first[12]).toMatchObject({ height: 16, opacity: 0.7 });
  const silent = waveColumns(160, new Map(), at + 60);
  expect(silent[0].opacity).toBeCloseTo(0.13);
  expect(silent[1].opacity).toBeCloseTo(0.26);
  expect(silent[30].opacity).toBeCloseTo(0.26 * silent[30].x / 24);
  const before = waveColumns(160, full, at - 0.001);
  for (const [i, column] of first.slice(1).entries()) {
    expect(column.height).toBeCloseTo(before[i].height, 3);
    expect(column.x).toBeCloseTo(before[i].x, 3);
  }
});

test("a bell over nearby speech smooths both sides of a syllable and keeps steps under a fifth of full height", () => {
  const pulse = waveColumns(250, new Map([[30, 1]]), 42.5 * spacing);
  expect(pulse[11].height).toBeGreaterThan(pulse[10].height);
  expect(pulse[9].height).toBeCloseTo(pulse[13].height);
  expect((pulse[9].height - 2.25) / (pulse[11].height - 2.25)).toBeCloseTo(Math.exp(-0.5 * (2 * spacing / 170) ** 2));
  const speech = new Map([0, 0.3, 1, 0.8, 0.2, 0.6, 0.8, 0, 0, 0.3, 0.85, 0.5, 0.9, 0.6, 0.7, 1, 0, 0, 0].entries());
  const ahead = waveColumns(250, speech, 7.5 * spacing);
  expect(ahead[2].height).toBeGreaterThan(waveColumns(250, new Map([...speech].slice(0, 5)), 7.5 * spacing)[2].height);
  for (const levels of [speech, steady(1)]) {
    let largest = 0;
    for (let ms = 0; ms < 3600; ms += 8) {
      const columns = waveColumns(250, levels, ms);
      for (let i = 1; i < columns.length; i++) largest = Math.max(largest, Math.abs(columns[i].height - columns[i - 1].height));
    }
    expect(largest).toBeLessThan(16 * 0.2);
  }
});

test("recognition fades into a single low passing swell and reduced motion advances only whole columns", () => {
  const levels = steady(1);
  const at = 4000;
  const row = (ms: number) => waveColumns(280, levels, at + ms, false, ms);
  const highest = (columns: ReturnType<typeof row>) => columns.reduce((a, b) => a.height > b.height ? a : b);
  expect(row(0)).toEqual(waveColumns(280, levels, at));
  expect(highest(row(100)).height).toBeLessThan(16);
  expect(highest(row(100)).height).toBeGreaterThan(16 * 0.42);
  for (const ms of [300, 600, 900]) {
    const columns = row(ms);
    const crest = highest(columns);
    expect(crest.height).toBeGreaterThan(6.6);
    expect(crest.height).toBeLessThanOrEqual(16 * 0.42);
    const peaks = columns.filter((c, i) => c.height > (columns[i - 1]?.height ?? 2.25) && c.height >= (columns[i + 1]?.height ?? 2.25));
    expect(peaks).toHaveLength(1);
    expect(columns[0].opacity).toBeLessThan(0.1);
    expect(columns[columns.length - 1].opacity).toBeLessThan(0.1);
  }
  expect(highest(row(300)).x).toBeGreaterThan(highest(row(600)).x);
  expect(Math.abs(highest(row(600)).x - highest(row(600 + 1000 / 0.55)).x)).toBeLessThan(5);
  const still = waveColumns(280, levels, at, true, 0);
  expect(still.every(c => c.height === 2.25)).toBe(true);
  expect(waveColumns(280, levels, at + 550, true, 550)).toEqual(still);
  const sample = new Map([[10, 1]]);
  const steps = (tick: number) => waveColumns(280, sample, tick * spacing, true);
  expect(steps(18.2)).toEqual(steps(18.9));
  expect(highest(steps(18.9)).x - highest(steps(19.1)).x).toBe(5);
});

function waveCanvas() {
  const canvas = document.createElement("canvas");
  const painted = {
    globalAlpha: 0, setTransform: vi.fn(), clearRect: vi.fn(() => painted.roundRect.mockClear()),
    beginPath: vi.fn(), roundRect: vi.fn((x: number, y: number, w: number, h: number, r: number): number[] => [x, y, w, h, r, painted.globalAlpha]), fill: vi.fn(),
  };
  vi.spyOn(canvas, "getContext").mockReturnValue(painted as unknown as CanvasRenderingContext2D);
  Object.defineProperties(canvas, { clientWidth: { value: 140 }, clientHeight: { value: 20 } });
  const scale = vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(2);
  const clock = vi.spyOn(window.performance, "now").mockReturnValue(0);
  const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(17);
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const wave = composerWave(canvas);
  return {
    canvas, painted, wave, hidden, frames, cancel,
    at(ms: number) { clock.mockReturnValue(ms); },
    paint() {
      frames.mock.calls[frames.mock.calls.length - 1][0](clock());
      return painted.roundRect.mock.results.map(result => result.value);
    },
    dispose() {
      wave.show(false, false);
      for (const spy of [scale, clock, frames, cancel, hidden]) spy.mockRestore();
    },
  };
}

test("the same microphone samples give identical listening and recognition frames at 60 and 120 Hz", () => {
  function pictures(hz: number) {
    const recorder = waveCanvas();
    const result = [];
    try {
      recorder.wave.show(true, false);
      for (let i = 1; i <= 2 * hz; i++) {
        const ms = i * 1000 / hz;
        recorder.at(ms);
        if (i % (hz / 30) === 0) recorder.wave.level(0.5 + 0.4 * Math.sin(ms / 70));
        if (ms === 1200) recorder.wave.show(true, true);
        const picture = recorder.paint();
        if (i % (hz / 60) === 0) result.push(picture);
      }
    } finally {
      recorder.dispose();
    }
    return result;
  }
  const frames = pictures(60);
  expect(frames).toHaveLength(120);
  expect(frames[50]).not.toEqual(frames[51]);
  expect(pictures(120)).toEqual(frames);
});

test("the one wave canvas draws in device pixels and stops painting when hidden or idle", () => {
  const { wave, canvas, painted, frames, cancel, hidden, at, paint, dispose } = waveCanvas();
  try {
    wave.level(1);
    expect(frames).not.toHaveBeenCalled();
    wave.show(true, false);
    expect([canvas.width, canvas.height]).toEqual([280, 40]);
    expect(painted.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(painted.roundRect.mock.calls.every(([, y, w, h, r]) => y === 8.875 && w === 2.25 && h === 2.25 && r === 1.125)).toBe(true);
    for (let ms = 0; ms < 1400; ms += 33) {
      at(ms);
      wave.level(1);
      wave.level(0.1);
    }
    at(1400);
    paint();
    expect(painted.roundRect.mock.calls.some(([, y, w, h]) => w === 2.25 && h > 15 && y + h / 2 === 10)).toBe(true);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(cancel).toHaveBeenCalledWith(17);
    frames.mockClear();
    wave.level(1);
    expect(frames).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(frames).toHaveBeenCalledOnce();
    wave.show(true, true);
    at(2000);
    paint();
    expect(painted.roundRect.mock.calls.some(([, , , h]) => h > 2.25 && h <= 6.72)).toBe(true);
    wave.show(false, false);
    const count = painted.clearRect.mock.calls.length;
    frames.mockClear();
    window.dispatchEvent(new Event("resize"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(frames).not.toHaveBeenCalled();
    expect(painted.clearRect).toHaveBeenCalledTimes(count);
  } finally {
    dispose();
  }
});

test("reduced motion stops the wave clock during recognition and changing it never restarts a hidden box", () => {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const query = vi.spyOn(window, "matchMedia").mockReturnValue(motion);
  const reduced = vi.spyOn(motion, "matches", "get").mockReturnValue(true);
  const schedule = vi.spyOn(window, "setTimeout");
  const unschedule = vi.spyOn(window, "clearTimeout");
  const { wave, frames, painted, dispose } = waveCanvas();
  try {
    wave.show(true, false);
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), Math.ceil(spacing));
    const timer = schedule.mock.results[schedule.mock.results.length - 1].value;
    schedule.mockClear();
    wave.show(true, true);
    expect(unschedule).toHaveBeenCalledWith(timer);
    expect(schedule).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    expect(painted.roundRect.mock.calls.every(([, , , height]) => height === 2.25)).toBe(true);
    reduced.mockReturnValue(false);
    motion.dispatchEvent(new Event("change"));
    expect(frames).toHaveBeenCalledOnce();
    wave.show(false, false);
    motion.dispatchEvent(new Event("change"));
    expect(frames).toHaveBeenCalledOnce();
  } finally {
    dispose();
    for (const spy of [query, reduced, schedule, unschedule]) spy.mockRestore();
  }
});
