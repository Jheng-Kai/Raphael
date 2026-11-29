// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { servicesSetKey, servicesStatus, speechTest } from "./api";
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
}));

test("Tools saves the speech provider and a separate voice for each provider", async () => {
  setLocale("en");
  let brain = { speech_provider: "edge", speech_edge_voice: "en-US-AriaNeural" } as BrainSettings;
  const changeSetting = vi.fn(async (key: keyof BrainSettings, value: string | boolean) => {
    brain = { ...brain, [key]: value };
    if (key === "speech_enabled") setReplySpeechEnabled(value !== false);
  });
  const openai: SpeechOption = {
    id: "openai", name: "OpenAI", needs_key: true, has_key: false, has_service_key: false, key_optional: false,
    voices: [{ id: "alloy", name: "Alloy" }, { id: "nova", name: "Nova" }],
    default_voice: "alloy", models: ["gpt-4o-mini-tts", "tts-1"],
  };
  const status = {
    search: { options: [], enabled: true, service: "brave" },
    read: { options: [], enabled: false, service: "builtin" },
    pdf: { options: [], enabled: false, service: "builtin" },
    vision: { enabled: true, model: "", resolved_model: "", supports_images: true },
    speech: { service: "edge", enabled: true, options: [openai] },
  } satisfies ServicesStatus;
  vi.mocked(servicesStatus).mockImplementation(async () => ({
    ...status, speech: { ...status.speech, service: brain.speech_provider ?? "edge" },
  }));
  vi.mocked(servicesSetKey).mockImplementation(async () => { openai.has_key = openai.has_service_key = true; return { ok: true }; });
  vi.mocked(speechTest).mockResolvedValue({ ok: true });
  const render = (): void => { document.body.innerHTML = servicesHTML(services.view(), "", brain); };
  const services = createServices({ visible: () => true, redraw: render, brain: () => brain, changeSetting });
  const click = (selector: string): void => { services.click(document.querySelector(selector)!); };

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
    document.querySelector<HTMLInputElement>("#svc-key-openai")!.value = " synthetic-key ";
    click('[data-svc="save"]');
    await vi.waitFor(() => expect(document.querySelector("#svc-key-openai")).toBeNull());
    expect(servicesSetKey).toHaveBeenCalledWith("openai", "synthetic-key");
    expect(document.querySelector('[data-svc="replace"]')).not.toBeNull();
    click('[data-svc="speech-test"]');
    await vi.waitFor(() => expect(speechTest).toHaveBeenCalledWith("openai"));
    await vi.waitFor(() => expect(document.querySelector("#svc-dialog")?.textContent).toContain("Test passed"));
    click('[data-svc="replace"]');
    expect(document.querySelector<HTMLInputElement>("#svc-key-openai")?.value).toBe("");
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
    expect(brain.speech_edge_voice).toBe("en-US-AriaNeural");
  } finally {
    services.reset();
    setReplySpeechEnabled(true);
  }
});
