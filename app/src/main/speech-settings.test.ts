// @vitest-environment happy-dom
// Speech output in Settings › tools: the provider pages inside the tab, the key that tests itself on save, the model
// menu (a provider's own list or the documented models) and the voice. The core is faked.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { servicesSetKey, servicesStatus, speechModels, speechTest, speechVoices } from "./api";
import { setLocale } from "./i18n";
import { readAloudActionHTML } from "./timeline";
import { setReplySpeechEnabled } from "./reply-speech";
import { createServices, servicesHTML } from "./services";
import type { BrainSettings, ServicesStatus, SpeechOption } from "./types";

vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  servicesStatus: vi.fn(),
  servicesSetKey: vi.fn(),
  speechTest: vi.fn(),
  speechModels: vi.fn(),
  speechVoices: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  setLocale("en");
});
afterEach(() => {
  setReplySpeechEnabled(true);
  document.body.innerHTML = "";
});

const option = (over: Partial<SpeechOption> & Pick<SpeechOption, "id">): SpeechOption => ({
  name: over.id, needs_key: true, has_key: false, has_service_key: false, key_optional: false,
  voices: [], default_voice: "", models: [], ...over,
});

/** The Tools tab's speech page, drawn from a fake core; `options` are what the core lists. */
function setup(options: SpeechOption[], saved: Partial<BrainSettings> = {}) {
  let brain = { speech_provider: "edge", ...saved } as BrainSettings;
  const changeSetting = vi.fn(async (key: keyof BrainSettings, value: string | boolean) => {
    brain = { ...brain, [key]: value };
    if (key === "speech_enabled") setReplySpeechEnabled(value !== false);
  });
  const status = (): ServicesStatus => ({
    search: { options: [], enabled: true, service: "brave" },
    read: { options: [], enabled: false, service: "builtin" },
    pdf: { options: [], enabled: false, service: "builtin" },
    vision: { enabled: true, model: "", resolved_model: "", supports_images: true },
    speech: { service: brain.speech_provider ?? "edge", enabled: true, options },
  });
  vi.mocked(servicesStatus).mockImplementation(async () => status());
  const render = (): void => { document.body.innerHTML = servicesHTML(services.view(), "", brain); };
  const services = createServices({ visible: () => true, redraw: render, brain: () => brain, changeSetting });
  const click = (selector: string): void => {
    const target = document.querySelector(selector);
    expect(target, selector).not.toBeNull();
    services.click(target!);
  };
  /** Opens the page of `provider` and waits for what the page reads when it opens. */
  async function openPage(provider: string): Promise<void> {
    await services.load();
    click('[data-k="svc-open:speech"]');
    click(`[data-k="svc-svc:${provider}"]`);
    await vi.waitFor(() => expect(document.querySelector("#svc-dialog")).not.toBeNull());
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }
  const menuValues = (): string[] => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map(item => item.dataset.value ?? "");
  return { services, click, openPage, changeSetting, menuValues, brain: () => brain };
}

test("Tools saves the speech provider and a separate voice for each provider", async () => {
  const openai = option({
    id: "openai", name: "OpenAI",
    voices: [{ id: "alloy", name: "Alloy" }, { id: "nova", name: "Nova" }],
    default_voice: "alloy", models: ["gpt-4o-mini-tts", "tts-1"],
  });
  const { services, click, changeSetting, brain } = setup([openai], { speech_edge_voice: "en-US-AriaNeural" });
  vi.mocked(servicesSetKey).mockImplementation(async () => { openai.has_key = openai.has_service_key = true; return { ok: true }; });
  vi.mocked(speechTest).mockResolvedValue({ ok: true });
  try {
    await services.load();
    const speech = document.querySelector('.svc-item[data-id="speech"]')!;
    const search = document.querySelector('.svc-item[data-id="search"]')!;
    expect(speech.className).toBe(search.className);
    expect(Array.from(speech.children, node => node.className)).toEqual(Array.from(search.children, node => node.className));
    expect(speech.textContent).toContain("Speech output");
    expect(readAloudActionHTML()).toContain('data-act="read-aloud"');
    click('[data-k="svc-toggle:speech"]');
    await vi.waitFor(() => expect(document.querySelector('[data-k="svc-toggle:speech"]')?.getAttribute("aria-checked")).toBe("false"));
    expect(readAloudActionHTML()).toBe("");
    click('[data-k="svc-open:speech"]');
    click('[data-k="svc-svc:openai"]');
    expect(document.querySelector<HTMLButtonElement>('[data-k="svc-use"]')?.disabled).toBe(true);
    // there is no button to test: saving the key is the test
    expect(document.querySelector('[data-svc="speech-test"]')).toBeNull();
    document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = " synthetic-key ";
    click('[data-svc="save"]');
    await vi.waitFor(() => expect(document.querySelector("#svc-key-openai")).toBeNull());
    expect(servicesSetKey).toHaveBeenCalledWith("openai", "synthetic-key");
    await vi.waitFor(() => expect(speechTest).toHaveBeenCalledExactlyOnceWith("openai"));
    await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.ok")?.textContent).toContain("Test passed"));
    expect(document.querySelector("#svc-dialog .svc-tested.ok svg")).not.toBeNull();
    expect(document.querySelector('[data-svc="replace"]')).not.toBeNull();
    click('[data-svc="replace"]');
    expect(document.querySelector<HTMLInputElement>("#svc-key-openai")?.value).toBe("");
    expect(document.querySelector(".svc-tested")).toBeNull();
    click('[data-svc="cancel-replace"]');
    click('[data-svc="speech-model"]');
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent === "tts-1")!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-svc="speech-model"]')?.textContent).toContain("tts-1"));
    expect(changeSetting).toHaveBeenCalledWith("speech_openai_model", "tts-1");
    click('[data-svc="speech-voice"]');
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent?.includes("Nova"))!.click();
    await vi.waitFor(() => expect(changeSetting).toHaveBeenCalledWith("speech_openai_voice", "nova"));
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-k="svc-use"]')?.disabled).toBe(false));
    click('[data-k="svc-use"]');
    await vi.waitFor(() => expect(changeSetting).toHaveBeenCalledWith("speech_provider", "openai"));
    await vi.waitFor(() => expect(readAloudActionHTML()).toContain('data-act="read-aloud"'));
    expect(brain().speech_edge_voice).toBe("en-US-AriaNeural");
  } finally {
    services.reset();
  }
});

test("a key that fails its test says why, in words, and a key that is not saved is not tested", async () => {
  const openai = option({ id: "openai", name: "OpenAI", models: ["tts-1"], voices: [{ id: "alloy", name: "Alloy" }] });
  const { services, click, openPage } = setup([openai]);
  vi.mocked(servicesSetKey).mockResolvedValue({ ok: true });
  vi.mocked(speechTest).mockResolvedValue({ error: "auth" });
  await openPage("openai");
  document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = "   ";
  click('[data-svc="save"]');
  await Promise.resolve();
  expect(servicesSetKey).not.toHaveBeenCalled();
  expect(speechTest).not.toHaveBeenCalled();
  document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = "synthetic-key";
  openai.has_key = true;
  click('[data-svc="save"]');
  await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.err")).not.toBeNull());
  expect(document.querySelector(".svc-tested.err")?.textContent?.trim()).not.toBe("");
  expect(document.querySelector(".svc-tested.err")?.textContent).not.toContain("auth");
  expect(document.querySelector(".svc-tested.ok")).toBeNull();
  services.reset();
});

test("while the test runs the page says it is testing", async () => {
  const openai = option({ id: "openai", name: "OpenAI", models: ["tts-1"], voices: [{ id: "alloy", name: "Alloy" }] });
  const { services, click, openPage } = setup([openai]);
  vi.mocked(servicesSetKey).mockResolvedValue({ ok: true });
  let finish!: (value: { ok: boolean }) => void;
  vi.mocked(speechTest).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await openPage("openai");
  document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = "synthetic-key";
  openai.has_key = true;
  click('[data-svc="save"]');
  await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.testing")?.textContent).toBe("Testing…"));
  finish({ ok: true });
  await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.ok")).not.toBeNull());
  expect(document.querySelector(".svc-tested.testing")).toBeNull();
  services.reset();
});

test("a Fish Audio voice id is a field, saved with the setting and then tested; without a key it is only saved", async () => {
  const fish = option({ id: "fish_audio", name: "Fish Audio", has_key: true, has_service_key: true, models: ["s2-pro"] });
  const { services, click, openPage, changeSetting } = setup([fish]);
  vi.mocked(speechTest).mockResolvedValue({ ok: true });
  await openPage("fish_audio");
  expect(document.querySelector('[data-svc="speech-voice"]')).toBeNull();
  const field = document.querySelector<HTMLInputElement>("#svc-speech-voice-id")!;
  field.value = "  synthetic-voice-id  ";
  click('[data-svc="speech-save-voice"]');
  await vi.waitFor(() => expect(speechTest).toHaveBeenCalledExactlyOnceWith("fish_audio"));
  expect(changeSetting).toHaveBeenCalledWith("speech_fish_audio_voice", "synthetic-voice-id");
  await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.ok")).not.toBeNull());
  services.reset();

  vi.mocked(speechTest).mockClear();
  const bare = option({ id: "fish_audio", name: "Fish Audio", models: ["s2-pro"] });
  const second = setup([bare]);
  await second.openPage("fish_audio");
  document.querySelector<HTMLInputElement>("#svc-speech-voice-id")!.value = "synthetic-voice-id";
  second.click('[data-svc="speech-save-voice"]');
  await vi.waitFor(() => expect(second.changeSetting).toHaveBeenCalledWith("speech_fish_audio_voice", "synthetic-voice-id"));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(speechTest).not.toHaveBeenCalled();
  second.services.reset();
});

test("a provider that lists its own models offers that list, and keeps a saved model the list leaves out", async () => {
  const gemini = option({
    id: "gemini", name: "Gemini", has_key: true, has_service_key: true, lists_models: true,
    models: ["documented-model"], voices: [{ id: "Kore", name: "Kore" }],
  });
  vi.mocked(speechModels).mockResolvedValue({ models: [{ id: "listed-a", name: "Listed A" }, { id: "listed-b", name: "Listed B" }] });
  const { services, click, openPage, menuValues } = setup([gemini], { speech_gemini_model: "saved-elsewhere" });
  await openPage("gemini");
  expect(speechModels).toHaveBeenCalledExactlyOnceWith("gemini");
  await vi.waitFor(() => expect(document.querySelector('[data-svc="speech-model"]')).not.toBeNull());
  // the saved model is still the one in use, though the account's list does not name it
  expect(document.querySelector('[data-svc="speech-model"]')?.textContent).toContain("saved-elsewhere");
  click('[data-svc="speech-model"]');
  expect(menuValues()).toEqual(["saved-elsewhere", "listed-a", "listed-b"]);
  expect(menuValues()).not.toContain("documented-model");
  services.reset();
});

test("a provider that lists its own models starts on the first of the list when no model is saved", async () => {
  const gemini = option({ id: "gemini", name: "Gemini", has_key: true, lists_models: true, models: ["documented-model"] });
  vi.mocked(speechModels).mockResolvedValue({ models: [{ id: "listed-a", name: "Listed A" }, { id: "listed-b", name: "Listed B" }] });
  const { services, openPage } = setup([gemini]);
  await openPage("gemini");
  await vi.waitFor(() => expect(document.querySelector('[data-svc="speech-model"]')?.textContent).toContain("listed-a"));
  services.reset();
});

test("when the provider's list cannot be read or is empty, the documented models are offered", async () => {
  const gemini = option({ id: "gemini", name: "Gemini", has_key: true, lists_models: true, models: ["documented-a", "documented-b"] });
  for (const answer of [Promise.reject(new Error("offline")), Promise.resolve({ models: [] })]) {
    vi.mocked(speechModels).mockReturnValue(answer);
    const { services, click, openPage, menuValues } = setup([gemini]);
    await openPage("gemini");
    click('[data-svc="speech-model"]');
    expect(menuValues()).toEqual(["documented-a", "documented-b"]);
    services.reset();
    document.body.innerHTML = "";
  }
});

test("the provider's models are asked for only with a key and only when the provider lists them", async () => {
  const cases: [string, Partial<SpeechOption>, boolean][] = [
    ["lists models and has a key", { lists_models: true, has_key: true }, true],
    ["lists models but has no key", { lists_models: true, has_key: false }, false],
    ["has a key but documents its models", { has_key: true }, false],
    ["neither lists nor has a key", {}, false],
  ];
  for (const [name, over, asked] of cases) {
    vi.mocked(speechModels).mockClear();
    vi.mocked(speechModels).mockResolvedValue({ models: [{ id: "listed-a", name: "Listed A" }] });
    const { services, openPage } = setup([option({ id: "gemini", name: "Gemini", models: ["documented-a", "documented-b"], ...over })]);
    await openPage("gemini");
    expect(speechModels, name).toHaveBeenCalledTimes(asked ? 1 : 0);
    services.reset();
    document.body.innerHTML = "";
  }
});

test("a provider that does not list models falls back to its first documented model when the saved one is not documented", async () => {
  const openai = option({ id: "openai", name: "OpenAI", has_key: true, has_service_key: true, models: ["gpt-4o-mini-tts", "tts-1"], voices: [{ id: "alloy", name: "Alloy" }] });
  const { services, click, openPage, menuValues } = setup([openai], { speech_openai_model: "retired-model" });
  await openPage("openai");
  expect(speechModels).not.toHaveBeenCalled();
  expect(document.querySelector('[data-svc="speech-model"]')?.textContent).toContain("gpt-4o-mini-tts");
  click('[data-svc="speech-model"]');
  expect(menuValues()).toEqual(["gpt-4o-mini-tts", "tts-1"]);
  services.reset();
});

test("a provider with one model shows no model menu, and a provider without a key shows no test result", async () => {
  const edge = option({ id: "edge", name: "Edge TTS", needs_key: false, models: ["edge-tts"], voices: [{ id: "en-US-AriaNeural", name: "en-US-AriaNeural" }] });
  const { services, openPage } = setup([edge]);
  await openPage("edge");
  expect(document.querySelector('[data-svc="speech-model"]')).toBeNull();
  expect(document.querySelector('[data-svc="speech-voice"]')).not.toBeNull();
  expect(document.querySelector(".svc-tested")).toBeNull();
  expect(speechTest).not.toHaveBeenCalled();
  expect(speechVoices).not.toHaveBeenCalled();
  services.reset();
});

/** Each card of the provider's page as the rows it holds: a row by its label, a line under a row by its class. */
const cardRows = (): string[][] => [...document.querySelectorAll("#svc-dialog .svc-card")].map(card =>
  [...card.children].map(child => child.matches(".row") ? child.querySelector(":scope > .lbl")!.textContent ?? "" : child.className));

test("a keyed provider's page is two cards: the key row with its test result under it, then the model and voice rows", async () => {
  const openai = option({
    id: "openai", name: "OpenAI", voices: [{ id: "alloy", name: "Alloy" }], default_voice: "alloy", models: ["gpt-4o-mini-tts", "tts-1"],
  });
  const { services, click, openPage } = setup([openai]);
  vi.mocked(servicesSetKey).mockImplementation(async () => { openai.has_key = openai.has_service_key = true; return { ok: true }; });
  vi.mocked(speechTest).mockResolvedValue({ ok: true });
  await openPage("openai");
  expect(cardRows()).toEqual([["API key"], ["Model", "Voice"]]);
  document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = "synthetic-key";
  click('[data-svc="save"]');
  await vi.waitFor(() => expect(document.querySelector("#svc-dialog .svc-tested.ok")).not.toBeNull());
  // the result is a line under the key's row in its card, never a block of its own
  expect(cardRows()).toEqual([["API key", "svc-tested ok"], ["Model", "Voice"]]);
  const key = document.querySelector('.svc-card > .row[data-svc-line="openai"] > .ctl')!;
  expect([...key.children].map(child => child.className)).toEqual(["val", "btn icon row", "btn icon danger row svc-remove"]);
  // the foot holds the one primary action, and the page holds no other
  expect(document.querySelectorAll("#svc-dialog .btn.pri")).toHaveLength(1);
  expect(document.querySelector("#svc-dialog .svc-acts > .btn.pri")?.textContent).toBe("Use OpenAI");
  services.reset();
});

test("a key that comes from another service can be replaced here but not removed", async () => {
  const gemini = option({ id: "gemini", name: "Google Gemini", has_key: true, has_service_key: false, voices: [{ id: "Kore", name: "Kore" }], models: ["gemini-3-flash-preview-tts"] });
  const { services, openPage } = setup([gemini]);
  await openPage("gemini");
  expect(document.querySelector('[data-svc="replace"]')).not.toBeNull();
  expect(document.querySelector('[data-svc="clear"]')).toBeNull();
  services.reset();
});

test("Fish Audio puts Save beside the voice ID field and Edge shows its fixed model without a key card", async () => {
  const fish = option({ id: "fish_audio", name: "Fish Audio", has_key: true, has_service_key: true, models: ["s2-pro"] });
  const first = setup([fish]);
  await first.openPage("fish_audio");
  expect(cardRows()).toEqual([["API key"], ["Model", "Voice model ID"]]);
  const voice = document.querySelector("#svc-speech-voice-id")!.closest(".ctl")!;
  expect([...voice.children].map(child => child.tagName + "." + child.className)).toEqual(["LABEL.field", "BUTTON.btn"]);
  first.services.reset();
  const edge = option({ id: "edge", name: "Edge TTS", needs_key: false, models: ["edge-tts"], voices: [{ id: "en-US-AriaNeural", name: "en-US-AriaNeural" }] });
  const second = setup([edge]);
  await second.openPage("edge");
  expect(cardRows()).toEqual([["Model", "Voice"]]);
  expect(document.querySelector("#svc-dialog .svc-card .val")?.textContent).toBe("edge-tts");
  second.services.reset();
});
