// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { draftFileHTML } from "./attachments";
const api=vi.hoisted(()=>({roomTranscribe:vi.fn(),ownerQuestionAnswer:vi.fn(),core:vi.fn(),savePicture:vi.fn(),saveAttachment:vi.fn(),attachmentSource:vi.fn(async()=>"")}));
vi.mock("./api",()=>api);
import { createChatComposer, drawTaskSlot, permissionWordFits, wavBytes } from "./chat-composer";
import { richFieldOf } from "./composer-rich-field";
import { watchChipRows } from "./chip-scroll";
import { setLocale, t } from "./i18n";
import { ico } from "./ui";
import { readFileSync } from "node:fs";

const isMic = (button: Element): boolean => { const icon = document.createElement("template"); icon.innerHTML = ico("mic"); return button.childElementCount === 1 && button.firstElementChild!.isEqualNode(icon.content.firstElementChild); };
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
beforeEach(()=>{document.body.innerHTML="";vi.clearAllMocks();setLocale("en");api.core.mockImplementation(async method => method === "settings.get" ? { settings: { action_mode: "ask" } } : {});});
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
test("voice shows Send while recording and its next press delivers the combined draft once",async()=>{
 const stopTrack=vi.fn(),stop=vi.fn();let recorder:any;Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop:stopTrack}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;ondataavailable?:(e:any)=>void;constructor(){recorder=this;}start(){this.state="recording";}stop(){stop();this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0,0.5])});close=async()=>{};});
 api.roomTranscribe.mockResolvedValue({text:"Please use Sample Tool Ex"});const {view,send}=mount();view.setDraft("Typed first");view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();await flush();expect(view.el.dataset.taskState).toBe("recording");expect(view.el.querySelector(".cmp-voice .cmp-plane")).not.toBeNull();expect(recorder.state).toBe("recording");expect(stop).not.toHaveBeenCalled();
 expect(view.el.querySelector<HTMLButtonElement>(".cmp-send")!.disabled).toBe(true);view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();await flush();expect(stop).toHaveBeenCalledOnce();expect(stopTrack).toHaveBeenCalledOnce();expect(send).toHaveBeenCalledExactlyOnceWith("Typed first Please use Sample Tool Ex", []);expect(view.input.value).toBe("");expect(api.roomTranscribe).toHaveBeenCalledOnce();
 vi.unstubAllGlobals();
});
test("the permission's word shows exactly while the row holds it beside the model's first letters, and does not flicker at the edge (R-UI-160)", () => {
  const row = { fixed: 64, gaps: 12, modeWide: 90, modelNeed: 118 };
  expect(permissionWordFits({ ...row, room: 284, shown: true })).toBe(true);
  expect(permissionWordFits({ ...row, room: 283, shown: true })).toBe(false);
  expect(permissionWordFits({ ...row, room: 283.6, shown: true })).toBe(true);
  expect(permissionWordFits({ ...row, room: 284.5, shown: false })).toBe(false);
  expect(permissionWordFits({ ...row, room: 285, shown: false })).toBe(true);
});

test("WAV encoding produces mono PCM with correct sample rate and clipping",()=>{
 const bytes=wavBytes([new Float32Array([-2,0,2])],16000),view=new DataView(bytes.buffer);expect(new TextDecoder().decode(bytes.slice(0,4))).toBe("RIFF");expect(view.getUint32(24,true)).toBe(16000);expect(view.getUint16(22,true)).toBe(1);expect(view.getInt16(44,true)).toBe(-32768);expect(view.getInt16(48,true)).toBe(32767);
});

test("speech completion cannot automatically submit text placed by a page", async () => {
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop(){}}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0])});close=async()=>{};});
 api.roomTranscribe.mockResolvedValue({text:"Owner dictation"});
 try {
  const {view,send}=mount();view.placePageText("p1","Page words");
  const voice=view.el.querySelector<HTMLButtonElement>('.cmp-voice')!;
  voice.click();await flush();voice.click();await flush();
  expect(send).not.toHaveBeenCalled();
  expect(view.input.value).toBe("Page words Owner dictation");
  view.el.requestSubmit();await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith("Page words Owner dictation",[]);
 } finally {vi.unstubAllGlobals();}
});

test("denied microphone permission says why and preserves the typed draft", async () => {
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockRejectedValue(new DOMException("denied","NotAllowedError"))}});
 const {view,send}=mount();view.setDraft("Keep my words");view.el.querySelector<HTMLButtonElement>('.cmp-voice')!.click();await flush();
 expect(document.querySelector('.toasts')?.textContent).toContain('Microphone access was denied');
 expect(view.input.value).toBe('Keep my words');expect(send).not.toHaveBeenCalled();
});

test("a cancelled permission request cannot release a later recording", async () => {
 let reject!:(error:Error)=>void;const stopTrack=vi.fn();
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockImplementationOnce(()=>new Promise((_resolve,no)=>{reject=no;})).mockResolvedValue({getTracks:()=>[{stop:stopTrack}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 try {
  const {view,send}=mount(),voice=view.el.querySelector<HTMLButtonElement>('.cmp-voice')!;
  voice.click();await flush();view.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await flush();
  voice.click();await flush();reject(new Error('Late old permission failure'));await flush();
  expect(view.el.dataset.taskState).toBe('recording');expect(stopTrack).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  view.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await flush();
 } finally {vi.unstubAllGlobals();}
});

test.each([false,true])("unrecognized or failed speech retains the draft and names the voice failure (%s)",async failed=>{
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop(){}}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0])});close=async()=>{};});
 if(failed)api.roomTranscribe.mockRejectedValue(new Error('Synthetic transcription failure'));else api.roomTranscribe.mockResolvedValue({text:''});
 try{
  const {view,send}=mount();view.setDraft('Keep my words');const voice=view.el.querySelector<HTMLButtonElement>('.cmp-voice')!;
  voice.click();await flush();voice.click();await flush();
  expect(document.querySelector('.toasts')?.textContent).toContain(failed?'Voice input could not be processed':'No speech was recognized');
  expect(view.input.value).toBe('Keep my words');expect(send).not.toHaveBeenCalled();expect(view.el.dataset.taskState).toBe('idle');
 }finally{vi.unstubAllGlobals();}
});

test("a voice delivery failure keeps the combined draft and learns corrections only on a successful retry", async () => {
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop(){}}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0])});close=async()=>{};});
 api.roomTranscribe.mockResolvedValue({text:'Sample Tool Ex'});
 try {
  const {view,send}=mount(vi.fn().mockRejectedValueOnce(new Error('Synthetic delivery failure')).mockResolvedValue(undefined));view.setDraft('Use');
  const voice=view.el.querySelector<HTMLButtonElement>('.cmp-voice')!;voice.click();await flush();voice.click();await flush();
  expect(send).toHaveBeenCalledExactlyOnceWith('Use Sample Tool Ex',[]);expect(view.input.value).toBe('Use Sample Tool Ex');
  expect(document.querySelector('.conversation-card')?.textContent).toContain('Could not send');
  view.input.value='Use SampleToolX';view.input.dispatchEvent(new Event('input'));view.el.requestSubmit();await flush();
  expect(api.core).toHaveBeenCalledWith('dictionary.correct',{edits:[{before:'Sample Tool Ex',after:'SampleToolX'}]});
 } finally {vi.unstubAllGlobals();}
});

test("one Escape discards a room recording without sending audio for transcription",async()=>{
 const stopTrack=vi.fn(),stop=vi.fn();
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop:stopTrack}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){stop();this.state="inactive";this.onstop?.();}});
 try {
  const {view,send}=mount();view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();await flush();
  view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
  await flush();
  expect(view.el.querySelector("[data-cancel-armed]")).toBeNull();
  expect(stop).toHaveBeenCalledOnce();expect(stopTrack).toHaveBeenCalledOnce();expect(api.roomTranscribe).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();expect(view.input.value).toBe("");
 } finally {vi.unstubAllGlobals();}
});

test("task Stop owns the slot through ack, running and waiting, independently of send completion",async()=>{
 const stopTask=vi.fn().mockResolvedValue(undefined),send=vi.fn().mockResolvedValue(undefined);
 const view=compose({placeholder:()=>"Message",send,stopTask});document.body.append(view.el);
 view.setDraft("Start");view.el.requestSubmit();expect(view.el.dataset.taskState).toBe("ack");
 await flush();expect(view.el.dataset.taskState).toBe("ack");
 for(const state of ["running","waiting"] as const){view.setTaskState(state);expect(view.el.querySelector(".cmp-voice")!.getAttribute("aria-label")).toBe("Stop");}
 view.el.querySelector<HTMLButtonElement>(".cmp-voice")!.click();await flush();expect(stopTask).toHaveBeenCalledOnce();
 expect(send).toHaveBeenCalledOnce();view.setTaskState("idle");expect(view.el.dataset.taskState).toBe("idle");
 expect(view.el.querySelector<HTMLElement>(".cmp-voice")!.dataset.tooltip).not.toBe("Stop");
});

test("the slot's one button is the send glyph while recording and Stop only once something is sent, never a second control",()=>{
 const view=compose({placeholder:()=>"Message",send:vi.fn().mockResolvedValue(undefined)});document.body.append(view.el);
 const button=view.el.querySelector<HTMLButtonElement>(".cmp-voice")!,sendLabel=view.el.querySelector(".cmp-send")!.getAttribute("aria-label");
 expect(isMic(button)).toBe(true);
 drawTaskSlot(view.el,"recording");
 expect(view.el.dataset.taskState).toBe("recording");expect(view.el.querySelector(".cmp-voice")).toBe(button);
 expect(button.querySelector(".cmp-plane")).not.toBeNull();expect(button.querySelector("svg.i")).toBeNull();
 expect(button.getAttribute("aria-label")).toBe(sendLabel);expect(button.dataset.tooltip).toBe(sendLabel);expect(button.hasAttribute("title")).toBe(false);
 expect(button.type).toBe("button");expect(button.disabled).toBe(false);expect(button.classList.contains("task-action")).toBe(true);
 drawTaskSlot(view.el,"recording",true);expect(button.disabled).toBe(false);
 drawTaskSlot(view.el,"ack");
 expect(button.querySelector(".cmp-plane")).toBeNull();expect(button.querySelector("svg")).not.toBeNull();expect(button.getAttribute("aria-label")).toBe("Stop");
 drawTaskSlot(view.el,"idle");expect(view.el.querySelector(".cmp-voice")).toBe(button);
});

test("one Escape discards pending transcription and a late result cannot affect a new recording",async()=>{
 const stopTrack=vi.fn();let finish!:(value:{text:string})=>void;
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop:stopTrack}]})}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0])});close=async()=>{};});
 api.roomTranscribe.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 try{
  const {view,send}=mount(),voice=view.el.querySelector<HTMLButtonElement>(".cmp-voice")!;
  voice.click();await flush();voice.click();await flush();
  expect(api.roomTranscribe).toHaveBeenCalledOnce();expect(voice.disabled).toBe(true);
  view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));await flush();
  expect(view.el.querySelector("[data-cancel-armed]")).toBeNull();
  expect(view.el.dataset.taskState).toBe("idle");
  voice.click();await flush();expect(voice.getAttribute("aria-pressed")).toBe("true");
  finish({text:"Discard this old transcript"});await flush();
  expect(view.input.value).toBe("");expect(send).not.toHaveBeenCalled();
  expect(voice.getAttribute("aria-pressed")).toBe("true");expect(view.el.dataset.taskState).toBe("recording");
  view.input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));await flush();
 }finally{vi.unstubAllGlobals();}
});

test.each(["starting","transcribing"] as const)("a room that starts working while the owner's voice is %s leaves Send and the voice button working once it is idle again",async phase=>{
 let grant!:(stream:unknown)=>void;let finish!:(value:{text:string})=>void;
 Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:vi.fn(()=>phase==="starting"?new Promise(resolve=>{grant=resolve;}):Promise.resolve({getTracks:()=>[{stop(){}}]}))}});
 vi.stubGlobal("MediaRecorder",class {state="inactive";onstop?:()=>void;start(){this.state="recording";}stop(){this.state="inactive";this.onstop?.();}});
 vi.stubGlobal("AudioContext",class {decodeAudioData=async()=>({numberOfChannels:1,sampleRate:16000,getChannelData:()=>new Float32Array([0])});close=async()=>{};});
 api.roomTranscribe.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 try{
  const {view}=mount(),voice=view.el.querySelector<HTMLButtonElement>(".cmp-voice")!,send=view.el.querySelector<HTMLButtonElement>(".cmp-send")!;
  voice.click();await flush();
  if(phase==="transcribing"){voice.click();await flush();expect(api.roomTranscribe).toHaveBeenCalledOnce();}
  expect(voice.disabled).toBe(true);
  view.setTaskState("running");
  if(phase==="starting")grant({getTracks:()=>[{stop(){}}]});else finish({text:"Late words"});
  await flush();
  view.setTaskState("idle");
  view.input.value="Typed after";view.input.dispatchEvent(new Event("input"));
  expect(voice.disabled).toBe(false);expect(send.disabled).toBe(false);
 }finally{vi.unstubAllGlobals();}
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
