// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { servicesStatus } from "./api";
import { setLocale } from "./i18n";
import { createServices, servicesHTML } from "./services";
import type { BrainSettings, ServicesStatus } from "./types";

vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  servicesStatus: vi.fn(),
}));

test("Tools saves the speech provider and a separate voice for each provider", async () => {
  setLocale("en");
  let brain = { speech_provider: "edge", speech_edge_voice: "en-US-AriaNeural" } as BrainSettings;
  const changeSetting = vi.fn(async (key: keyof BrainSettings, value: string | boolean) => {
    brain = { ...brain, [key]: value };
  });
  const status = {
    search: { options: [], enabled: false, service: "none" },
    read: { options: [], enabled: false, service: "builtin" },
    pdf: { options: [], enabled: false, service: "builtin" },
    vision: { enabled: true, model: "", resolved_model: "", supports_images: true },
    speech: { provider: "edge", providers: {
      edge: { voices: ["en-US-AriaNeural"], default_voice: "en-US-AriaNeural" },
      openai: { voices: ["alloy", "nova"], default_voice: "alloy" },
    } },
  } satisfies ServicesStatus;
  vi.mocked(servicesStatus).mockResolvedValue(status);
  const render = (): void => { document.body.innerHTML = servicesHTML(services.view(), "", brain); };
  const services = createServices({ visible: () => true, redraw: render, brain: () => brain, changeSetting });
  await services.load();
  expect(document.body.textContent).toContain("Speech output");
  const choose = (key: string, label: string): void => {
    services.click(document.querySelector(`[data-svc="speech-${key}"]`)!);
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(button => button.textContent?.includes(label))!.click();
  };
  choose("provider", "OpenAI");
  await vi.waitFor(() => expect(changeSetting).toHaveBeenCalledWith("speech_provider", "openai"));
  await vi.waitFor(() => expect(document.querySelector('[data-svc="speech-voice"]')?.textContent).toContain("Alloy"));
  choose("voice", "Nova");
  await vi.waitFor(() => expect(changeSetting).toHaveBeenCalledWith("speech_openai_voice", "nova"));
  expect(brain.speech_edge_voice).toBe("en-US-AriaNeural");
});
