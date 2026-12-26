/// <reference types="node" />
import { readFileSync } from "node:fs";
import { type Element as TestElement, Window } from "happy-dom";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { emptyConnectionsView } from "../connections";
import { emptyRulesView } from "../safety-rules";
import { emptyServicesView } from "../services";
import { emptyProvidersView } from "../providers";
import { setLocale, t } from "../i18n";
import { ico } from "../ui";
import { computerHostHealthHTML } from "../computer-location";
import type { LanguageGroup } from "../languages";
import type { BrainSettings, CatalogModel, DeviceSettings, LocalModel, ModelCatalog, SettingsPane, Status } from "../types";
import {
  APPEARANCES,
  PANES,
  STANDALONE_PANE,
  canonicalPane,
  HOTKEY_ROWS,
  RETENTIONS,
  type SettingsView,
  loadingHTML,
  settingsMicrophones,
  modelPickerLook,
  paneHTML,
  paneListHTML,
  priceTexts,
  WORKER_COST_CAPS,
} from "./settings-view";

afterEach(() => setLocale("zh-TW"));

test("Safety has no setting for local commands: the stored mode applies", () => {
  const html = tab("safety");
  expect(html).not.toContain('data-k="local-commands"');
  expect(html).not.toContain("本機指令");
  expect(html).not.toContain("每次詢問");
});

test("Models has its own settings navigation entry and provider page", () => {
  expect(paneListHTML()).toContain('data-pane="models"');
  expect(tab("models", { providers: { ...emptyProvidersView(), state: "ready" } })).toContain("新增供應商");
});

const NOW = Date.UTC(2026, 9, 20, 6, 0);
const REALTEK = "麥克風排列 (Realtek(R) Audio)";

const device: DeviceSettings = {
  dictation_keys: ["AltRight"],
  dictation_mode: "toggle",
  paste_last_keys: ["AltRight+KeyV"],
  agent_keys: ["AltRight+Space"],
  tidy_keys: ["AltRight+KeyT"],
  microphone: null,
  emblem_size: 150,
  subtitles: "on",
  appearance: "system",
  ui_language: "zh-TW",
  autostart: false,
  onboarded: true,
  computer_apps: [],
};
const brain: BrainSettings = {
  monthly_limit_usd: 10,
  cleanup_model: "openai/gpt-6-luna",
  languages: ["zh-TW", "en-US"],
  history_retention_days: 30,
  stt_engine: "cloud",
  stt_cloud_model: "elevenlabs/scribe-v2",
  agent_model: "openai/gpt-6-luna",
  agent_city: "台北",
};
const model = (id: string, name: string, provider: string, price: Partial<CatalogModel>, stt = false): CatalogModel => ({
  id, name, provider, input_per_mtok: null, output_per_mtok: null, per_minute: null, free: false, variable_price: false,
  context_length: stt ? null : 1_000_000, created_at_ms: NOW, capabilities: {},
  roles: stt ? { stt: { usable: true, reason: null } } : { cleanup: { usable: true, reason: null }, answer: { usable: true, reason: null } },
  ...price,
});
const catalog: ModelCatalog = {
  llm: [
    model("openai/gpt-6-luna", "GPT-6 Luna", "OpenAI", { input_per_mtok: 0.1, output_per_mtok: 0.4 }),
    model("anthropic/claude-haiku-5.5", "Claude Haiku 5.5", "Anthropic", { input_per_mtok: 1, output_per_mtok: 5 }),
  ],
  stt: [model("elevenlabs/scribe-v2", "Scribe v2", "ElevenLabs", { per_minute: 0.0067 }, true)],
  fetched_at_ms: NOW,
  source: "live",
  replaced: [],
};
const openrouter: Status["openrouter"] = {
  state: "ok", latency_ms: 120, checked_at_ms: NOW, error: null, key: null,
  usage: { daily: 0.5, weekly: 1, monthly: 3.21, total: 9, limit: null, limit_remaining: null },
};
const spend: Status["spend"] = { month_usd: 1.2, today_usd: 0.1, limit_usd: 10, forecast_usd: 2.5, daily: [] };
const GROUPS: LanguageGroup[] = [
  { id: "zh", name: "中文", variants: [{ id: "zh-TW", name: "繁體中文（台灣）" }, { id: "zh-HK", name: "繁體中文（香港）" }] },
  { id: "en", name: "English", variants: [{ id: "en-US", name: "English (United States)" }, { id: "en-GB", name: "English (United Kingdom)" }] },
  { id: "ja", name: "日本語", variants: [{ id: "ja-JP", name: "日本語" }] },
];

const LOCAL_MODELS: LocalModel[] = [
  { name: "qwen3-asr", title: "Qwen3-ASR", languages: ["zh", "en"], note: "dictionary", size: 878_702_423, ready: true },
  { name: "sensevoice", title: "SenseVoice", languages: ["zh", "en"], note: "fast", size: 163_002_883, ready: true },
];
const view = (over: Partial<SettingsView> = {}): SettingsView => ({
  pane: "general", device, brain, hasKey: true, openrouter, spend, catalog,
  devices: { devices: [{ index: 0, name: REALTEK, is_default: true }], selected: null, automatic_device: REALTEK },
  altgr: false, version: "0.1.0",
  languageGroups: GROUPS, now: NOW, connections: emptyConnectionsView(),
  localModels: LOCAL_MODELS, localDownload: null, ...over,
});

test("appearance is a section of 一般: one theme dropdown and the language, without a preview gallery", () => {
  for (const pane of ["general", "appearance"] as const) {
    const html = paneHTML(view({ pane }));
    expect(html).toContain('data-k="appearance"');
    expect(html).toContain('data-k="ui-language"');
    expect(html).not.toContain("極致黑");
    expect(html).not.toContain('skin-preview');
    expect(html).not.toContain('data-skin-choice');
  }
  expect(canonicalPane("appearance")).toBe("general");
});
test("no bot is set in Settings: Telegram, Slack and Discord live in each member's panel", () => {
  for (const id of ["general", "dictation", "agent", "connections", "usage", "about"] as const) expect(tab(id)).not.toContain("data-msg");
  expect(canonicalPane("messaging")).toBe("general");
});

test("the members' map of the app names every Settings tab in order and sends no one to Settings for a memory", () => {
  const core = (file: string): string => readFileSync(path.resolve(import.meta.dirname, "../../../../core/src/raphael_core", file), "utf8");
  const map = /Settings has these tabs, in this order: ([^.]+)\./.exec(core("agent/self_check.py"))?.[1] ?? "";
  setLocale("en");
  expect([...map.matchAll(/(?:^|;\s+)([^(;]+?) \(/g)].map((tab) => tab[1].trim()))
    .toEqual(PANES.filter((pane) => pane.id !== STANDALONE_PANE).map((pane) => pane.title()));
  expect(core("agent/self_check.py")).toContain("No page shows or edits a memory");
  expect(core("management.py")).not.toMatch(/"memory\.[a-z_]+", "[^"]*Settings/);
});

test("no tab of Settings shows memory, and an old link to the memory tab lands on General", () => {
  expect(PANES.map((p) => p.id as string)).not.toContain("memory");
  expect(paneListHTML()).not.toContain("memory");
  expect(canonicalPane("memory")).toBe("general");
  const general = tab("general");
  for (const pane of [...PANES.map((p) => p.id), "memory" as const]) {
    const html = tab(pane);
    expect(html).not.toMatch(/data-mem|mem-entry|共同記憶/);
    expect(html).not.toMatch(/data-import|data-memory-import|匯入記憶/);
  }
  expect(tab("memory")).toBe(general);
});

test("shared safety rules and the always-allowed apps live in Safety", () => {
  const rules = { ...emptyRulesView(), status: [{ id: 1, action: "Payment", verdict: "ask" as const, position: 1 }] };
  const html = tab("safety", { rules });
  expect(html).toContain("data-rules-section");
  expect(html).not.toContain('data-k="local-commands"');
  expect(html).not.toContain('data-k="computer-host"');
  expect(tab("tools", { rules })).not.toContain("data-rules-section");
});

test.each(["zh-TW", "en", "ja"] as const)("shared safety wording names no one and no word for them all in %s", locale => {
  setLocale(locale);
  for (const key of ["rules.placeholder", "rules.action", "rules.err.empty"] as const) {
    expect(t(key)).not.toMatch(/Raphael|拉斐爾|ラファエル|成員|メンバー|\bmembers?\b/i);
  }
});

test("Tools contains five shared service rows", () => {
  const agent = tab("tools", { services: emptyServicesView() });
  expect(agent).toContain("<h2>服務</h2>");
  expect(agent.indexOf("data-svc-section")).toBeGreaterThan(agent.indexOf('data-k="worker-cap"'));
  expect(agent.match(/data-k="svc-open:/g)).toHaveLength(5);
  expect(agent).not.toContain("data-model-picker");
  expect(agent).not.toContain('data-k="svc-search"');
  const picker = tab("agent", { services: { ...emptyServicesView(), open: { kind: "vision", service: "model" } }, brain: { ...brain, vision_model: "anthropic/claude-haiku-5.5" } });
  expect(picker).toMatch(/<span class="mp-slot" data-model-picker="vision"><button type="button" class="sel mp-trigger"[^>]*data-k="svc-vision">/);
  expect(picker).toContain('<strong class="mp-tname">Claude Haiku 5.5</strong>');
  expect(tab("agent", { services: { ...emptyServicesView(), open: { kind: "vision", service: "model" } } })).toContain('<strong class="mp-tname">與回答模型相同</strong>');
  for (const id of ["general", "dictation", "connections", "usage", "about"] as const) {
    expect(tab(id, { services: emptyServicesView() })).not.toContain("data-svc");
  }
});

test("Tools uses the General and Models template with neutral rows at rest", () => {
  const window = new Window({ settings: { disableCSSFileLoading: true } });
  try {
    const { document } = window;
    const css = ["styles.css", "settings-polish.css", "connections.css", "services.css"]
      .map(file => readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8").replace(/@import[^;]+;/g, "")).join("\n");
    document.head.innerHTML = `<style>${css}</style>`;
    const panes = ["general", "models", "tools"] as const;
    document.body.innerHTML = `<div class="modal-body">${panes.map(pane =>
      `<div class="set-content" data-test-pane="${pane}">${tab(pane, { services: emptyServicesView() })}</div>`).join("")}</div>`;
    const header = (pane: string) => document.querySelector(`[data-test-pane="${pane}"] > .set-head`)!;
    const tools = document.querySelector("section.sgroup[data-svc-section]")!;
    const rows = [...tools.querySelectorAll(":scope > .slist > .row")];
    const style = (part: TestElement) => window.getComputedStyle(part);
    for (const [pane, selector] of [["general", ".appearance-settings"], ["models", ".models-page"]]) {
      expect([...header("tools").children].map(child => [child.tagName, child.className]))
        .toEqual([...header(pane).children].map(child => [child.tagName, child.className]));
      const other = document.querySelector(`${selector} > .sgroup`)!;
      expect(style(tools.querySelector(":scope > h2")!).fontSize).toBe(style(other.querySelector(":scope > h2")!).fontSize);
      expect(style(tools.lastElementChild!).borderTopWidth).toBe(style(other.querySelector(":scope > .slist")!).borderTopWidth);
      expect(style(rows[0]!).minHeight).toBe(style(other.querySelector(":scope > .slist > .row")!).minHeight);
    }
    expect(rows.map(row => row.getAttribute("data-id"))).toEqual(["search", "read", "vision", "pdf", "speech", "flights", "hotels", "products"]);
    for (const [index, row] of rows.entries()) {
      expect(row.matches(".row.row-open")).toBe(index < 5);
      expect(row.querySelector(":scope > .lbl > .t + .d")?.textContent).toBeTruthy();
      expect(row.querySelector(":scope > .ctl > .tg")).not.toBeNull();
      if (index < 5) expect(row.querySelector(":scope > .ctl > .tg + .btn.icon.row")).not.toBeNull();
      else expect(row.querySelectorAll(":scope > .ctl > *")).toHaveLength(1);
      expect(row.matches(":focus-within")).toBe(false);
      expect(row.matches('[aria-current], [aria-selected], .selected')).toBe(false);
      expect(["", "transparent", "rgba(0, 0, 0, 0)"]).toContain(style(row).backgroundColor);
      expect(["", "none"]).toContain(style(row).boxShadow);
    }
  } finally { window.happyDOM.abort(); }
});

test("Settings tab pages use shared list rows outside their picker dialogs (R-UI-187)", () => {
  const browser = new Window();
  try {
    const { document } = browser;
    for (const pane of PANES) {
      if (pane.id === STANDALONE_PANE) continue;
      document.body.innerHTML = tab(pane.id, { services: emptyServicesView() });
      document.querySelectorAll(".pv-dialog").forEach(dialog => dialog.remove());
      expect(document.querySelector(".cs-list, .cs-item, .pv-grid"), pane.id).toBeNull();
      const safety = pane.id === "safety";
      if (!safety) expect(document.querySelector(".rules-list"), pane.id).toBeNull();
      const selectors = [
        '[data-svc-section] > .slist > [data-svc="open"]', ".svc-srv", ".cli-card", ".pv-item", ".pv-create",
        ".skl-entry", ".vault-row", ".rules-row:not(.is-editing)", '.about .row:has([data-act="license"], [data-act="help"])',
      ];
      for (const row of document.querySelectorAll(selectors.join(", "))) {
        if (safety && row.matches(".vault-row, .rules-row")) continue;
        if (pane.id === "about" && row.matches(".slist.about > .row")) continue;
        expect(row.matches(".slist > .row.row-open"), pane.id).toBe(true);
      }
    }
  } finally {
    browser.happyDOM.abort();
  }
});

const tab = (pane: SettingsPane, over: Partial<SettingsView> = {}): string => paneHTML(view({ pane, ...over }));

test("the About card keeps hover on its own buttons (R-UI-187)", () => {
  const window = new Window();
  try {
    const { document } = window;
    document.body.innerHTML = tab("about");
    const rows = [...document.querySelectorAll(".slist.about > .row")];
    expect(rows).toHaveLength(3);
    expect(rows.some(row => row.classList.contains("row-open"))).toBe(false);
    expect(rows.slice(1).map(row => row.querySelector("button.icon[data-act]")?.getAttribute("data-act")))
      .toEqual(["help", "license"]);
  } finally {
    window.happyDOM.abort();
  }
});

test("About names the version once, at its top, with no update section, switch or release page", () => {
  const html = tab("about");
  expect(html).toContain('<span class="val num">');
  expect(html).not.toMatch(/data-updates|data-k="auto-update"|data-act="update-|data-act="update-releases"/);
});

test.each(["zh-TW", "en", "ja"] as const)("About exposes localized help and feedback in %s", locale => {
  setLocale(locale);
  const html = tab("about");
  expect(html).toContain('data-act="help"');
  expect(html).toContain(t("nav.help"));
});

test.each([catalog, "loading", "failed"] as const)("a CLI answer is priced as subscription regardless of API catalog availability", (source) => {
  expect(priceTexts(view({ catalog: source, brain: { ...brain, agent_model: "cli:codex" } }))["quick-model"]).toBe("訂閱");
});

test.each([catalog, "loading", "failed"] as const)("a ChatGPT plan answer is priced as subscription regardless of API catalog availability", (source) => {
  expect(priceTexts(view({ catalog: source, brain: { ...brain, agent_model: "@chatgpt:gpt-5" } }))["quick-model"]).toBe("訂閱");
});

test("an inherited quick price keeps the catalog identity when effort is selected", () => {
  const plain = priceTexts(view());
  const selected = priceTexts(view({ brain: { ...brain, agent_model: brain.agent_model + "?effort=high", quick_model: "" } }));
  expect(selected["quick-model"]).toBe(plain["quick-model"]);
});
const IDS = PANES.map((p) => p.id);
const LOCALES = ["zh-TW", "en", "ja"] as const;

const buttons = (html: string): string[] => html.match(/<button\b[^>]*>/g) ?? [];
const groups = (html: string): string[] => [...html.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1]);
const names = (html: string): string[] => [...html.matchAll(/<div class="t">(.*?)<\/div>/g)].map((m) => m[1]);
function rowOf(html: string, name: string): string {
  const rows = html.split(/(?=<div class="row[ "]|<section)/);
  const found = rows.find((r) => r.includes(`<div class="t">${name}</div>`));
  if (!found) throw new Error(`no row called ${name}`);
  return found;
}
const described = (html: string): string[] =>
  html.split(/(?=<div class="row[ "])/).filter((r) => r.includes('<div class="d">')).map((r) => /<div class="t">(.*?)<\/div>/.exec(r)![1]);

describe("the tabs", () => {
  test("are ordered General, Models, Usage, Tools, Team skills, Dictation, Safety and About", () => {
    expect(IDS).toEqual(["general", "models", "usage", "tools", "skills", "dictation", "safety", "about", "connections"]);
    expect(PANES.find((p) => p.id === "usage")!.icon).toBe("gauge");
    const titles = {
      "zh-TW": ["一般", "模型", "用量", "工具", "團隊技能", "聽寫與快捷鍵", "安全", "關於", "連結應用程式"],
      en: ["General", "Models", "Usage", "Tools", "Team skills", "Dictation & shortcuts", "Safety", "About", "Connect apps"],
      ja: ["一般", "モデル", "使用量", "ツール", "チームのスキル", "音声入力とショートカット", "安全", "アプリ情報", "アプリを連携"],
    };
    for (const locale of LOCALES) {
      setLocale(locale);
      expect(PANES.map((p) => p.title())).toEqual(titles[locale]);
    }
  });

  test("sit flat: no group names and no search", () => {
    const list = paneListHTML();
    expect([...list.matchAll(/data-pane="(\w+)"/g)].map((m) => m[1])).toEqual(["general", "models", "usage", "tools", "skills", "dictation", "safety", "about"]);
    expect(list).not.toContain("nav-group");
    expect(list).not.toContain("set-search");
  });

  test("every tab is a real button and links of before land on their new tab", () => {
    expect(paneListHTML().match(/<button type="button" class="nav" data-pane="\w+" aria-current="false">/g)).toHaveLength(8);
    expect(canonicalPane("usage")).toBe("usage");
    expect(paneListHTML()).not.toContain('data-pane="agent"');
    expect(canonicalPane("agent")).toBe("tools");
    expect(canonicalPane("appearance")).toBe("general");
    expect(canonicalPane("messaging")).toBe("general");
  });

  test("each opens with its name alone: no line under it", () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const id of IDS) {
        const html = tab(id);
        const title = PANES.find((p) => p.id === id)!.title();
        const head = `<h1 id="set-title" tabindex="-1">${title.replace("&", "&amp;")}</h1>`;
        expect(html).not.toContain("set-purpose");
        if (id === "connections") expect(html).toMatch(/<div class="cs-bar" data-stick>.*?<\/div><button type="button" class="sel cs-add"[^>]*data-k="conn-add"/s);
        const headerStart = id === "connections" ? '<div class="cs cs-apps"><header class="cs-top">' : '<header class="set-head">';
        expect(html.startsWith(headerStart + head)).toBe(true);
        expect(html).not.toContain("close-button");
        expect(html).not.toContain("models-refresh");
        expect(html).not.toContain('class="purpose"');
      }
    }
  });

  test("keeps the pane title while settings are being read", () => {
    const html = loadingHTML(view({ pane: "usage" }));
    expect(html).toContain('<h1 id="set-title" tabindex="-1">用量</h1>');
    expect(html).not.toContain('<p class="purpose">');
    expect(html).toContain("settings-skeleton");
  });
});

describe("the rules for every tab, in every language", () => {
  test("an action is a button with a shape and a choice is a dropdown or a switch: nothing else can be clicked", () => {
    for (const locale of LOCALES) {
      setLocale(locale);
      for (const id of IDS) {
        for (const over of [{}, { hasKey: false }, { brain: null }, { altgr: true }]) {
          const html = tab(id, over);
          for (const tag of buttons(html)) expect(tag).toMatch(/class="(btn[ "]|sel[ "]|tg|tab"|ca-item[ "])/);
          expect(html).not.toMatch(/quiet|class="link"|<a\b/);
        }
      }
    }
  });

  test("no tab shows the options of a setting in a row: no segmented controls, radio rows or chips", () => {
    for (const id of IDS) {
      const doc = new Window().document;
      doc.body.innerHTML = tab(id);
      doc.querySelector(".vault .tabs")?.remove();
      doc.querySelector(".cs-chips")?.remove();
      const html = doc.body.innerHTML;
      expect(html).not.toMatch(/role="radio|aria-pressed|class="tabs"|class="chip|lchip/);
    }
  });

  test("a line under a row's name only where the setting would otherwise be set wrong", () => {
    expect(described(tab("general"))).toEqual(["時區", "在背景整理記憶", "保持喚醒"]);
    expect(described(tab("dictation"))).toEqual(["聽寫", "自動加入字典"]);
    expect(described(tab("models"))).toEqual(["拉斐爾的快速提問", "整理文字", "語音轉文字", "畫圖", "做影片"]);
    expect(described(tab("usage"))).toEqual([]);
  });
});

describe("一般", () => {
  test("General leaves remembered projects to the composer", () => {
    const withProjects = tab("general", { brain: { ...brain, project_folders: ["C:\\Example\\Repo", "D:\\Example\\Notes"] } });
    expect(withProjects).toBe(tab("general", { brain: { ...brain, project_folders: [] } }));
  });
  test("General shows the next-message prediction switch on by default and respects a saved off value", () => {
    const switchPattern = (value: boolean) => new RegExp(`<button(?=[^>]*role="switch")(?=[^>]*aria-checked="${value}")(?=[^>]*data-k="next-message-prediction")`);
    expect(tab("general")).toMatch(switchPattern(true));
    expect(tab("general", { brain: { ...brain, next_message_prediction: false } })).toMatch(switchPattern(false));
  });
  test("General shows the background memory switch on by default, says whose model it spends and respects a saved off value", () => {
    const switchPattern = (value: boolean) => new RegExp(`<button(?=[^>]*role="switch")(?=[^>]*aria-checked="${value}")(?=[^>]*data-k="memory-background")`);
    expect(tab("general")).toMatch(switchPattern(true));
    expect(tab("general")).toContain(t("settings.memoryBackgroundHelp"));
    expect(tab("general", { brain: { ...brain, memory_background: false } })).toMatch(switchPattern(false));
  });
  test("General keeps the computer awake for scheduled routines through its own switch, which waits for the shell's answer", () => {
    const switchPattern = (value: boolean, disabled = false) => new RegExp(`<button(?=[^>]*role="switch")(?=[^>]*aria-checked="${value}")(?=[^>]*data-k="keep-awake")${disabled ? "(?=[^>]*disabled)" : "(?![^>]*disabled)"}`);
    expect(tab("general", { keepAwake: true })).toMatch(switchPattern(true));
    expect(tab("general", { keepAwake: false })).toMatch(switchPattern(false));
    expect(tab("general", { keepAwake: true })).toContain(t("auto.keepAwake"));
    expect(tab("general", { keepAwake: null })).toMatch(switchPattern(false, true));
    expect(tab("general", { keepAwake: true, keepAwakeSaving: true })).toMatch(switchPattern(true, true));
  });
  test("General groups its sections: you, appearance and Raphael, the bots live elsewhere, and no way back into the guide", () => {
    const html = tab("general");
    expect(html).not.toContain("data-msg-section");
    expect(groups(html)).toEqual(["關於你", t("skin.title"), t("agent.title")]);
    expect(names(html).slice(0, 3)).toEqual([t("settings.067"), t("settings.059"), "時區"]);
    expect(html).not.toContain("導覽");
  });

  test("offers light, dark, or as Windows is, in that order", () => {
    expect(APPEARANCES.map((c) => c.label)).toEqual(["跟隨系統", "淺色", "深色"]);
    setLocale("en");
    expect(APPEARANCES.map((c) => c.label)).toEqual(["Follow system", "Light", "Dark"]);
  });
});

describe("聽寫", () => {
  test("is how a dictation starts, how Raphael listens, what it learns, then how long the history is kept", () => {
    const html = tab("dictation");
    expect(groups(html)).toEqual(["快捷鍵", "開始方式", "聆聽方式", "字典", "聽寫紀錄"]);
    expect(names(html)).toEqual(["聽寫", "聽寫", "問拉斐爾", "整理選取文字", "貼上上一次", "取消", "聽寫方式", "你說的語言", "麥克風", "自動加入字典", "保留聽寫紀錄"]);
  });

  test("learning from corrections is a switch that is off until the owner turns it on", () => {
    const off = rowOf(tab("dictation"), "自動加入字典");
    expect(off).toMatch(/class="tg"[^>]*data-k="auto-learn"/);
    expect(off).toContain('aria-checked="false"');
    expect(off).toContain("額度");
    const on = rowOf(tab("dictation", { device: { ...device, auto_learn: true } }), "自動加入字典");
    expect(on).toContain('aria-checked="true"');
  });

  test("lists every shortcut read-only as key caps, with one 編輯 at the section's top right and no pencil on any row", () => {
    const html = tab("dictation");
    const shortcuts = html.slice(html.lastIndexOf('<div class="row', html.indexOf('data-row="hotkey"')), html.indexOf("</section>", html.indexOf("set-shortcuts")));
    const dictate = rowOf(shortcuts, "聽寫");
    expect(dictate).toContain('data-row="hotkey"');
    expect(dictate).toContain("<kbd>右 Alt</kbd>");
    expect(rowOf(html, "貼上上一次")).toContain('data-row="paste-hotkey"');
    expect(rowOf(html, "貼上上一次")).toContain("<kbd>V</kbd>");
    expect(rowOf(html, "取消")).toContain("<kbd>Esc</kbd>");
    for (const name of ["聽寫", "問拉斐爾", "整理選取文字", "貼上上一次", "取消"]) expect(buttons(rowOf(shortcuts, name)), name).toEqual([]);
    expect(html).not.toContain(ico("pencil"));
    expect(html).not.toMatch(/data-act="rec/);
    const section = html.slice(html.indexOf('<section class="sgroup set-shortcuts">'), html.indexOf('<div class="row', html.indexOf("set-shortcuts")));
    expect(section).toContain(`<div class="data-heading"><h2>快捷鍵</h2><button type="button" class="btn sm" data-act="keys-edit" data-k="keys-edit">編輯</button></div>`);
    expect(html.match(/data-act="keys-edit"/g)).toHaveLength(1);
    expect(rowOf(html, "聽寫方式")).toMatch(/class="sel"[^>]*data-k="mode"/);
  });

  test("warns about Right Alt only when the keyboard uses it as AltGr", () => {
    expect(tab("dictation", { altgr: true })).toContain("AltGr");
    expect(tab("dictation")).not.toContain("AltGr");
    expect(tab("dictation", { altgr: true, device: { ...device, dictation_keys: ["F9"], agent_keys: ["ControlLeft+Space"] } })).not.toContain("AltGr");
  });

  test("has one row for the languages, a dropdown that opens the picker of languages and their variants", () => {
    const row = rowOf(tab("dictation"), "你說的語言");
    expect(buttons(row)).toHaveLength(1);
    expect(row).toContain('class="sel lang-sel" aria-haspopup="dialog"');
    expect(row).toContain("<span>繁體中文（台灣）、English (United States)</span>");
  });

  test("shows the microphone by a short name, with the whole name in the list and the tooltip, and a meter under it", () => {
    const row = rowOf(tab("dictation"), "麥克風");
    expect(row).toContain('<span class="mic-ctl"><button type="button" class="sel"');
    expect(row).toContain("<span>自動（麥克風排列）</span>");
    expect(row).toContain(`title="自動偵測（目前：${REALTEK}）"`);
    expect(row).toContain(`<span class="meter" aria-hidden="true">${"<i></i>".repeat(46)}</span></span>`);
    expect(buttons(row)).toHaveLength(1);
    const choices = settingsMicrophones(view());
    expect(choices.map((c) => c.label)).toEqual(["自動偵測（目前：麥克風排列）", REALTEK]);
    expect(choices.map((c) => c.short)).toEqual(["自動（麥克風排列）", "麥克風排列"]);
    expect(choices[0].title).toBe(`自動偵測（目前：${REALTEK}）`);
  });

  test("fits a long microphone name to the dropdown and the menu, the whole name in the tooltip", () => {
    const cut = "麥克風 (5- HyperX Cloud II Core Wi";
    const devices = { devices: [{ index: 0, name: cut, is_default: true }, { index: 1, name: REALTEK, is_default: false }], selected: null, automatic_device: cut };
    const row = rowOf(tab("dictation", { devices }), "麥克風");
    expect(row).toContain("<span>自動（HyperX Cloud II…）</span>");
    expect(row).toContain(`title="自動偵測（目前：${cut}）"`);
    const choices = settingsMicrophones(view({ devices }));
    expect(choices.map((c) => c.label)).toEqual(["自動偵測（目前：HyperX Cloud II Core Wi…）", cut, REALTEK]);
    expect(choices.map((c) => c.short)).toEqual(["自動（HyperX Cloud II…）", "HyperX Cloud II Core Wi…", "麥克風排列"]);
    const chosen = rowOf(tab("dictation", { devices, device: { ...device, microphone: cut } }), "麥克風");
    expect(chosen).toContain("<span>HyperX Cloud II Core Wi…</span>");
    expect(chosen).toContain(`title="${cut}"`);
  });

  test("keeps a chosen microphone that is not plugged in, said so", () => {
    const choices = settingsMicrophones(view({ device: { ...device, microphone: "USB Mic (C-Media)" } }));
    expect(choices[choices.length - 1]).toEqual({ value: "USB Mic (C-Media)", label: "USB Mic (C-Media)（未連接）", short: "USB Mic（未連接）" });
  });

  test("offers the dictation and correction-learning switches without a media switch", () => {
    const html = tab("dictation");
    expect(html.match(/class="tg"/g)).toHaveLength(2);
    expect(html).toContain('data-k="dictation-enabled"');
    expect(html).toContain('data-k="auto-learn"');
    expect(html).not.toMatch(/pause-media|data-k="learn"/);
  });
});

describe("拉斐爾", () => {
  test("moved rows keep their existing field ids and shortcut row", () => {
    expect(rowOf(tab("dictation"), "問拉斐爾")).toContain('data-row="agent-hotkey"');
    expect(tab("general")).toContain('data-k="routine-timezone"');
  });

  test("hides the retired background cost cap", () => {
    const html = tab("agent");
    expect(html).not.toContain('data-k="worker-cap"');
    expect(tab("agent", { brain: { ...brain, worker_cost_cap_usd: 0.5 } })).not.toContain("US$0.50");
    expect(WORKER_COST_CAPS.map((c) => c.value)).toEqual(["0.1", "0.2", "0.5", "1", "2", "5", "10", "20"]);
  });

  test("has no Telegram: it is in 一般's 訊息平台", () => {
    expect(tab("agent")).not.toContain("Telegram");
  });

  test("lists the shortcuts in the order of use: 聽寫, 問拉斐爾, 整理選取文字, 貼上上一次, then Esc", () => {
    const html = tab("dictation");
    const row = rowOf(html, "整理選取文字");
    expect(row).toContain('data-row="tidy-hotkey"');
    expect(row).toContain("<kbd>右 Alt</kbd>");
    expect(row).toContain("<kbd>T</kbd>");
    const at = (name: string): number => html.indexOf(`<div class="t">${name}</div>`);
    const order = ["聽寫", "問拉斐爾", "整理選取文字", "貼上上一次", "取消"].map(at);
    expect(order.every((place) => place >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(HOTKEY_ROWS).toEqual({ dictation_keys: "hotkey", agent_keys: "agent-hotkey", tidy_keys: "tidy-hotkey", paste_last_keys: "paste-hotkey" });
  });

  test("names the tidy key in English, and says it is not set when no key is", () => {
    setLocale("en");
    expect(rowOf(tab("dictation"), "Tidy selected text")).toContain('data-row="tidy-hotkey"');
    expect(tab("dictation")).toContain('data-act="keys-edit" data-k="keys-edit">Edit</button>');
    setLocale("zh-TW");
    const none = rowOf(tab("dictation", { device: { ...device, tidy_keys: [] } }), "整理選取文字");
    expect(none).toContain("尚未設定");
    expect(buttons(none)).toEqual([]);
    const older = { ...device } as Partial<DeviceSettings>;
    delete older.tidy_keys;
    expect(rowOf(tab("dictation", { device: older as DeviceSettings }), "整理選取文字")).toContain("尚未設定");
  });

  test("says a missing shortcut is not set", () => {
    const html = tab("dictation", { device: { ...device, agent_keys: [] } });
    expect(html).not.toContain('class="purpose"');
    expect(rowOf(html, "問拉斐爾")).toContain("尚未設定");
  });

  test("warns about Right Alt under their key only when the keyboard uses it as AltGr", () => {
    const html = tab("dictation", { altgr: true });
    expect(html).toContain("AltGr");
    const notes = [...html.matchAll(/AltGr/g)].map((m) => m.index!);
    expect(notes.length).toBeGreaterThanOrEqual(2);
    expect(notes[0]).toBeGreaterThan(html.indexOf('data-row="hotkey"'));
    expect(notes[0]).toBeLessThan(html.indexOf('data-row="agent-hotkey"'));
    expect(notes[notes.length - 1]).toBeGreaterThan(html.indexOf('data-row="agent-hotkey"'));
    expect(notes[notes.length - 1]).toBeLessThan(html.indexOf('data-row="tidy-hotkey"'));
    expect(tab("agent")).not.toContain("AltGr");
    expect(tab("dictation", { altgr: true, device: { ...device, dictation_keys: ["F9"], agent_keys: ["ControlLeft+Space"] } })).not.toContain("AltGr");
  });

  test("General keeps it simple: no emblem size, subtitles, start with Windows or weather city to set", () => {
    const html = tab("general");
    for (const gone of ['data-k="size"', 'data-k="subtitles"', 'data-k="autostart"', 'id="agent-city"']) expect(html).not.toContain(gone);
  });
});

describe("Models", () => {
  test("the model the app ships is no choice while OpenRouter has no key, said only once the providers are read (R-DEFAULT-04)", () => {
    const ready = { ...emptyProvidersView(), state: "ready" as const };
    for (const role of ["cleanup", "answer", "stt"] as const) {
      expect(modelPickerLook(view({ providers: emptyProvidersView() }), role).shipped, role).toBeUndefined();
      expect(modelPickerLook(view({ providers: ready }), role).shipped, role).toBe({ cleanup: "openai/gpt-6-luna", answer: "openai/gpt-6-luna", stt: "elevenlabs/scribe-v2" }[role]);
    }
    expect(modelPickerLook(view({ providers: ready }), "image").shipped).toBeUndefined();
  });

  test("puts providers and model choices on Models with no views inside, and this month's spending and the allowances on Usage", () => {
    const html = tab("models");
    expect(groups(html)).toEqual(["使用的模型", "訂閱帳號", "供應商"]);
    expect(names(html)).toEqual(["拉斐爾的快速提問", "整理文字", "語音轉文字", "畫圖", "做影片"]);
    expect(html).not.toContain('data-row="agent-model"');
    expect(html.indexOf('data-pv="directory"')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('data-pv="directory"')).toBeGreaterThan(html.indexOf('data-row="stt-model"'));
    expect(html).not.toContain('data-row="raphael-spend"');
    expect(html).not.toContain("data-usage-host");
    expect(html).not.toContain("data-fallback");
    expect(html).not.toMatch(/role="tablist"|data-models-tab|models-panel/);
    expect(html.indexOf('<div class="models-page"><section class="sgroup">')).toBeGreaterThan(0);
    const usage = tab("usage");
    expect(names(usage)).toEqual([]);
    expect(usage.indexOf('data-row="raphael-spend"')).toBeLessThan(usage.indexOf("data-usage-host"));
    expect(usage).toContain('<p class="spend-label">本月花費<small class="spend-aside">不包括訂閱花費</small></p>');
    expect(usage).not.toContain("OpenRouter 帳號本月用量");
    expect(usage).toContain("data-usage-host");
    expect(usage).not.toContain("data-model-picker");
    expect(usage).not.toContain("<h2>用量</h2>");
    expect(usage).not.toContain('data-pv="directory"');
  });

  test("this month's spending is the spending card: the amount, the share of the monthly limit as a bar, the month's end", () => {
    const card = (over: Partial<SettingsView>): string => /<div class="spend-card"[\s\S]*?<\/div><\/section>/.exec(tab("usage", over))![0];
    const full = card({});
    expect(full).toContain('<p class="spend-value"><strong class="num">US$1.20</strong></p>');
    expect(full).toContain('role="progressbar" aria-label="每月上限" aria-valuemin="0" aria-valuemax="100" aria-valuenow="12"><i style="width:12%">');
    expect(full).toContain("照目前速度，月底約 US$2.50 ·\u00a0上限 US$10.00，已用 12%");
    expect(card({ spend: { ...spend, month_usd: 14 } })).toContain('aria-valuenow="100"');
    expect(card({ spend: { ...spend, month_usd: 0 } })).toContain('aria-valuenow="0"></div>');
    const unknown = card({ spend: null });
    expect(unknown).toContain("暫時無法取得");
    expect(unknown).not.toContain("progressbar");
  });

  test("with no monthly limit the card says 未設上限 and draws no bar, and its gear at the top right opens the limit", () => {
    const usage = tab("usage", { spend: { ...spend, limit_usd: null }, brain: { ...brain, monthly_limit_usd: null } });
    const card = /<div class="spend-card"[\s\S]*?<\/div><\/section>/.exec(usage)![0];
    expect(card).toContain("照目前速度，月底約 US$2.50 ·\u00a0未設上限");
    expect(card).not.toContain("progressbar");
    expect(card).toMatch(/<button type="button" class="btn icon row spend-cap" aria-label="每月上限" title="每月上限" data-act="usage-cap" data-k="usage-cap" aria-haspopup="dialog" aria-expanded="false"><svg[^>]*>[\s\S]*?<\/svg><\/button><\/div><\/section>$/);
    expect(tab("usage", { brain: null })).toMatch(/data-act="usage-cap"[^>]*disabled>/);
  });

  test("概覽 opens on the card, whose title 本月花費 says in small type that subscriptions are not in it, with no heading or line above", () => {
    const usage = tab("usage");
    expect(usage).toMatch(/<div class="usage-content" id="usage-panel-overview"[^>]*><section class="sgroup usage-month"><div class="spend-card" data-row="raphael-spend"><p class="spend-label">本月花費<small class="spend-aside">不包括訂閱花費<\/small><\/p>/);
    expect(usage).not.toContain('class="ua-note"');
    expect(usage).not.toContain("<h2>這個月</h2>");
  });

  test("用量 has two small tabs, 概覽 and 分析, drawn with the shared tabs, and 分析 draws its period's sections", () => {
    const overview = tab("usage");
    expect(overview).toMatch(/<div class="tabs plain" role="tablist" aria-label="用量">/);
    expect([...overview.matchAll(/data-usage-tab="(\w+)"/g)].map((m) => m[1])).toEqual(["overview", "analysis"]);
    expect(overview).toMatch(/<button type="button" class="tab" role="tab" aria-selected="true" id="usage-tab-overview"[^>]*>概覽<\/button>/);
    expect(overview).toContain('id="usage-panel-analysis" role="tabpanel" aria-labelledby="usage-tab-analysis" hidden></div>');
    const analysis = tab("usage", { usageTab: "analysis", analysis: { range: "7d", group: "purpose", data: null, people: new Map() } });
    expect(analysis).toMatch(/<button type="button" class="tab" role="tab" aria-selected="true" id="usage-tab-analysis"[^>]*>分析<\/button>/);
    expect(analysis).not.toContain('data-row="raphael-spend"');
    expect(analysis).not.toContain("data-usage-host");
    expect(analysis).toContain('<h2>花費紀錄</h2>');
    expect(analysis).toContain('<div class="page-loading" role="status" aria-label="正在載入用量…">');
  });

  test("分析 starts with 詳細分析, a switch that is off until the owner turns it on for the member panel", () => {
    const off = tab("usage", { usageTab: "analysis", analysis: { range: "7d", group: "purpose", data: null, people: new Map() } });
    expect(off).toMatch(/id="usage-panel-analysis"[^>]*><section class="sgroup"><div class="slist">/);
    const row = rowOf(off, "詳細分析");
    expect(row).toMatch(/class="tg"[^>]*data-k="detailed-analysis"/);
    expect(row).toContain('aria-checked="false"');
    expect(row).toContain("成員側欄");
    const on = rowOf(tab("usage", { usageTab: "analysis", analysis: { range: "7d", group: "purpose", data: null, people: new Map() }, device: { ...device, detailed_analysis: true } }), "詳細分析");
    expect(on).toContain('aria-checked="true"');
    expect(tab("usage")).not.toContain('data-k="detailed-analysis"');
  });

  test("usage asks for no OpenRouter key, with or without one: that key is OpenRouter's card among the providers", () => {
    for (const over of [{}, { hasKey: false }, { openrouter: { ...openrouter, state: "error" as const, error: "auth" } }]) {
      const usage = tab("usage", over);
      expect(usage).not.toContain("<h2>OpenRouter</h2>");
      expect(usage).not.toContain('id="key-input"');
      expect(usage).not.toMatch(/data-act="(key-paste|key-replace|key-menu|or-check)"/);
    }
  });

  test("puts the provider and the price of what is chosen under each model's name, its picker beside, one self-contained row each", () => {
    const html = tab("models");
    for (const [name, k, role, price, chosen, source] of [
      ["語音轉文字", "stt-model", "stt", "每分鐘 US$0.0067", "Scribe v2", "OpenRouter"],
      ["整理文字", "model", "cleanup", "輸入 US$0.10 / 輸出 US$0.40 約每百萬字", "GPT-6 Luna", "OpenRouter"],
      ["拉斐爾的快速提問", "quick-model", "answer", "輸入 US$0.10 / 輸出 US$0.40 約每百萬字", "GPT-6 Luna", "OpenRouter ·\u00a0與回答模型相同"],
    ]) {
      const row = rowOf(html, name);
      expect(row).toContain(`data-row="${k}"`);
      expect(row).toContain(
        `<div class="d"><span class="mp-from">${source}</span> <span class="price num" data-price="${k}"><span class="price-part">${price}</span></span></div></div>` +
          `<div class="ctl"><span class="mp-slot" data-model-picker="${role}"><button type="button" class="sel mp-trigger" aria-haspopup="dialog"`,
      );
      expect(row).toMatch(new RegExp(`data-k="${k}">.*<strong class="mp-tname">${chosen}</strong>.*<svg`));
      expect(row).not.toContain("mp-tprice");
      expect(buttons(row).filter((tag) => tag.includes('class="sel mp-trigger"'))).toHaveLength(1);
      expect(row).not.toContain('class="models-purpose-note"');
      expect(row).not.toContain('data-fallback');
    }
    expect(priceTexts(view()).note).toBe("價格來自 OpenRouter，今天更新。實際花費依 OpenRouter 選用的供應商而定。");
    expect(tab("models")).not.toContain('data-price="note"');
  });

  test("gives each picker the catalog, what is chosen and the row's name", () => {
    const look = modelPickerLook(view(), "answer");
    expect(look).toMatchObject({ role: "answer", key: "quick-model", label: "拉斐爾的快速提問", current: "openai/gpt-6-luna", catalog, loading: false, showPrice: false, disabled: false });
    expect(modelPickerLook(view({ brain: { ...brain, stt_cloud_model: "openai/gpt-transcribe" } }), "stt").current).toBe("openai/gpt-transcribe");
  });

  test("gives the speech-to-text picker the local models, and the others none", () => {
    expect(modelPickerLook(view(), "stt").local).toEqual({ models: LOCAL_MODELS, active: null, fallback: null, download: null });
    expect(modelPickerLook(view(), "cleanup").local).toBeUndefined();
    expect(modelPickerLook(view(), "answer").local).toBeUndefined();
  });

  test("the local model is in use when the engine is local, and is qwen3-asr until another is chosen", () => {
    const local = { ...brain, stt_engine: "local" };
    expect(modelPickerLook(view({ brain: local }), "stt").local?.active).toBe("qwen3-asr");
    expect(modelPickerLook(view({ brain: { ...local, stt_local_model: "sensevoice" } }), "stt").local?.active).toBe("sensevoice");
    expect(modelPickerLook(view({ brain: { ...brain, stt_local_model: "sensevoice" } }), "stt").local?.active).toBeNull();
    expect(modelPickerLook(view({ brain: { ...brain, stt_local_model: "sensevoice" } }), "stt").local?.fallback).toBe("sensevoice");
    expect(modelPickerLook(view({ brain: { ...brain, stt_local_model: null } }), "stt").local?.fallback).toBeNull();
    expect(modelPickerLook(view({ brain: { ...local, stt_local_model: "sensevoice" } }), "stt").local?.fallback).toBeNull();
  });

  test("a download under way, and the catalogue while it is read, reach the picker", () => {
    const download = { name: "sensevoice", done: 5, total: 10 };
    expect(modelPickerLook(view({ localDownload: download }), "stt").local?.download).toEqual(download);
    expect(modelPickerLook(view({ localModels: "loading" }), "stt").local?.models).toBe("loading");
  });

  test("the cloud model stays the picker's choice, also while the local engine is in use", () => {
    const local = view({ brain: { ...brain, stt_engine: "local", stt_local_model: "sensevoice" } });
    expect(modelPickerLook(local, "stt").current).toBe("elevenlabs/scribe-v2");
    const row = rowOf(tab("models", { brain: { ...brain, stt_engine: "local", stt_local_model: "sensevoice" } }), "語音轉文字");
    expect(row).toContain('<strong class="mp-tname">SenseVoice</strong><span class="mp-source">本機</span>');
    expect(row).toContain('<div class="d"><span class="mp-from">本機</span> <span');
    expect(row).toContain('data-price="stt-model"><span class="price-part">免費</span></span>');
  });

  test("a local model in use wears no mark of the cloud model kept for later (issue 232)", () => {
    const trigger = (html: string): string => /<button type="button" class="sel mp-trigger"[^>]*>([\s\S]*?)<\/button>/.exec(rowOf(html, "語音轉文字"))![1]!;
    const local = trigger(tab("models", { brain: { ...brain, stt_engine: "local", stt_local_model: "sensevoice" } }));
    expect(local.startsWith('<span class="mp-ttext"><strong class="mp-tname">SenseVoice</strong>')).toBe(true);
    const cloud = trigger(tab("models"));
    expect(cloud.indexOf('<span class="mp-ttext">')).toBeGreaterThan(0);
  });

  test("gives each picker the favourites of its own role, none when the core has not said", () => {
    const starred = { ...brain, model_favorites: { cleanup: ["a/b"], answer: ["c/d", "e/f"] } };
    expect(modelPickerLook(view({ brain: starred }), "cleanup").favorites).toEqual(["a/b"]);
    expect(modelPickerLook(view({ brain: starred }), "answer").favorites).toEqual(["c/d", "e/f"]);
    expect(modelPickerLook(view({ brain: starred }), "stt").favorites).toEqual([]);
    expect(modelPickerLook(view(), "cleanup").favorites).toEqual([]);
    expect(modelPickerLook(view({ brain: null }), "cleanup").favorites).toEqual([]);
  });

  test("says the prices are coming, and shows none it could not get", () => {
    expect(rowOf(tab("models", { catalog: "loading" }), "整理文字")).toContain(">價格載入中…</span>");
    expect(modelPickerLook(view({ catalog: "loading" }), "cleanup")).toMatchObject({ catalog: null, loading: true });
    expect(modelPickerLook(view({ catalog: "failed" }), "cleanup")).toMatchObject({ catalog: null, loading: false });
    expect(priceTexts(view({ catalog: "failed" }))).toEqual({ model: "", "quick-model": "", "stt-model": "", note: "目前無法取得模型價格。" });
    expect(tab("models", { catalog: "failed" })).toContain('目前無法取得模型價格。');
  });

  test("shows a saved model the catalog does not have by its id, with an unknown price", () => {
    const row = rowOf(tab("models", { brain: { ...brain, cleanup_model: "x/old" } }), "整理文字");
    expect(row).toContain('<strong class="mp-tname">old</strong>');
    expect(row).toContain('data-price="model"><span class="price-part">價格未知</span></span>');
  });
});

test("the dictation switch leads the shortcuts, hides only dictation shortcuts when off, and keeps the microphone while the voice key is set", () => {
  setLocale("en");
  const window = new Window();
  const root = window.document.createElement("div");
  for (const dictation of [undefined, true, false]) {
    root.innerHTML = tab("dictation", { device: { ...device, dictation }, microphone: "undecided" });
    const section = root.querySelector(".set-shortcuts .slist")!;
    const toggle = section.querySelector('[data-k="dictation-enabled"]')!;
    expect(section.firstElementChild?.contains(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe(String(dictation !== false));
    expect(section.firstElementChild?.textContent).toContain("Off: the dictation shortcuts and the Dictation page are turned off.");
    expect([...section.querySelectorAll("[data-row]")].map(row => row.getAttribute("data-row"))).toEqual(
      dictation === false ? ["agent-hotkey"] : ["hotkey", "agent-hotkey", "tidy-hotkey", "paste-hotkey"],
    );
    expect(!!root.querySelector('[data-act="mic-ask"]')).toBe(true);
  }
  root.innerHTML = tab("dictation", { device: { ...device, dictation: false, agent_keys: [] }, microphone: "undecided" });
  expect(root.querySelector('[data-act="mic-ask"]')).toBeNull();
});

test("the shortcuts say above them what macOS still has to allow, by the name System Settings shows, and nothing once it is allowed", () => {
  setLocale("en");
  const root = new Window().document.createElement("div");
  root.innerHTML = tab("dictation", { accessibility: { list: "Device Control and Data Access", full: null, asks: false } });
  const note = root.querySelector(".missing-note")!;
  expect(note.textContent).toContain("System Settings > Privacy & Security > Device Control and Data Access");
  expect(root.innerHTML.indexOf("missing-note")).toBeLessThan(root.innerHTML.indexOf("set-shortcuts"));
  root.innerHTML = tab("dictation", { accessibility: null });
  expect(root.querySelector(".missing-note")).toBeNull();
});

describe("dictation history retention", () => {
  test("lives at the end of 聽寫, there is no Data page, and its old link opens 聽寫", () => {
    expect(groups(tab("dictation")).slice(-1)).toEqual(["聽寫紀錄"]);
    expect(paneListHTML()).not.toContain('data-pane="data"');
    expect(canonicalPane("data")).toBe("dictation");
    expect(tab("dictation")).not.toContain('data-act="data-clear"');
  });

  test("a choice in a Settings row is its value and a chevron in the shared chip: a line and no fill of its own", () => {
    const window = new Window({ settings: { disableCSSFileLoading: true } });
    try {
      const css = ["styles.css", "settings-polish.css"].map(file => readFileSync(path.resolve(import.meta.dirname, "..", file), "utf8").replace(/@import[^;]+;/g, "")).join("\n");
      window.document.head.innerHTML = `<style>${css}</style>`;
      window.document.body.innerHTML = `<div class="modal-body">${tab("dictation")}</div>`;
      const style = window.getComputedStyle(window.document.querySelector('.modal-body [data-k="retention"]')!);
      expect(["transparent", "rgba(0, 0, 0, 0)"]).toContain(style.backgroundColor);
      expect([style.height, style.borderTopWidth, style.borderTopLeftRadius, style.fontSize]).toEqual(["32px", "1px", "8px", "13px"]);
    } finally { window.happyDOM.abort(); }
  });

  test("keeps the dictation history for a choice of days, a dropdown that shows the one in force", () => {
    const row = rowOf(tab("dictation"), "保留聽寫紀錄");
    expect(row).toMatch(/<button type="button" class="sel"[^>]*aria-label="保留聽寫紀錄" title="30 天" data-k="retention">/);
    expect(RETENTIONS.map((c) => c.value)).toEqual(["1", "7", "30", "365", "36500"]);
    expect(rowOf(tab("dictation", { brain: { ...brain, history_retention_days: 36_500 } }), "保留聽寫紀錄")).toContain("一直保留");
    expect(rowOf(tab("dictation", { brain: { ...brain, history_retention_days: 90 } }), "保留聽寫紀錄")).toContain("90 天");
  });
});

describe("關於", () => {
  test("has the version, and help and the license behind icons, no text buttons", () => {
    const html = tab("about", { version: "0.2.0" });
    expect(rowOf(html, "版本")).toContain(">0.2.0</span>");
    expect(rowOf(html, "開源授權")).toMatch(/<button type="button" class="btn icon row" aria-label="查看"[^>]*data-act="license">/);
    expect(rowOf(html, "開源授權")).toContain(ico("right"));
    expect(rowOf(html, t("nav.help"))).toMatch(/<button type="button" class="btn icon row"[^>]*data-act="help">/);
    expect(rowOf(html, t("nav.help"))).toContain(ico("external"));
  });

  test("shows no number while the version is not known, rather than one written in the code", () => {
    expect(rowOf(tab("about", { version: "" }), "版本")).toContain('<span class="val num"></span>');
  });
});

describe("while the core does not answer", () => {
  test("the tabs that need it say so, and its settings cannot be changed; this computer's still can", () => {
    const down = { brain: null };
    for (const id of ["general", "appearance", "dictation", "agent", "usage"] as const) expect(tab(id, down)).toContain("core-note");
    expect(tab("about", down)).not.toContain("core-note");
    expect(rowOf(tab("dictation", down), "保留聽寫紀錄")).toMatch(/data-k="retention" disabled>/);
    const dictation = tab("dictation", down);
    expect(rowOf(dictation, "你說的語言")).toMatch(/data-k="languages" disabled>/);
    expect(rowOf(dictation, "麥克風")).not.toContain("disabled");
    expect(rowOf(dictation, "聽寫")).not.toContain("disabled");
    expect(tab("general", down)).toMatch(/data-k="routine-timezone"[^>]*disabled>/);
    expect(rowOf(tab("dictation", down), "問拉斐爾")).not.toContain("disabled");
    const usage = tab("usage", down);
    expect(usage).not.toContain('id="limit-input"');
    expect(usage).toMatch(/data-act="usage-cap"[^>]*disabled>/);
    for (const name of ["語音轉文字", "整理文字", "拉斐爾的快速提問"]) expect(rowOf(tab("models", down), name)).toMatch(/data-k="[\w-]+" disabled>/);
  });
});

describe("電腦", () => {
  test("the safety tab has no 電腦操作 section and no per-app menu", () => {
    const html = tab("safety", { device: { ...device, computer_apps: [{ exe: "excel.exe", name: "Microsoft Excel" }] } });
    expect(html).not.toContain("電腦操作");
    expect(html).not.toContain("computer-menu");
    expect(html).not.toContain("Microsoft Excel");
  });

  test("the computer's location is not a Settings row", () => {
    expect(tab("safety")).not.toContain("docker-download");
    expect(tab("safety")).not.toContain('data-k="computer-host"');
  });

  test('host health separates states and offers an exact copyable repair where it must be run', () => {
    const command = `ssh studio-mini "echo 'export PATH=\\$PATH:/Applications/Docker.app/Contents/Resources/bin' >> ~/.zshenv"`;
    const html = computerHostHealthHTML({host:'studio-mini',ok:false,checks:[{kind:'docker_path',ok:false,command}]});
    expect(html).toContain('data-computer-host-health');
    expect(html).not.toContain('非互動 SSH PATH');
    expect(html).toContain('遠端登入時找不到 Docker');
    expect(html).toContain('在這台電腦的終端機');
    expect(html).not.toContain('那台 Mac 的終端機');
    expect(html).toContain('data-computer-host-repair');
    expect(html).toContain('data-act="copy-code"');
    expect(html).toContain('~/.zshenv');
    expect(html).toContain('/Applications/Docker.app/Contents/Resources/bin');
    expect(computerHostHealthHTML({host:'studio-mini',ok:false,checks:[{kind:'docker_path',ok:false}]})).not.toContain('data-computer-host-repair');
  });

});

