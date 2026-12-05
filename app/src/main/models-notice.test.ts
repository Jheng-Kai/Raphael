// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import * as notices from "./models-notice";
import { setLocale } from "./i18n";

afterEach(() => { document.body.innerHTML = ""; setLocale("zh-TW"); });

test("answers with no model are said by name with the one button that opens their choice", () => {
  document.body.innerHTML = notices.modelMissingHTML();
  expect(document.querySelector(".model-missing")?.textContent).toBe("回答還沒選模型");
  expect(document.querySelector('[data-model-missing="answer"]')?.textContent).toBe("選擇模型");
  expect(document.body.textContent).not.toMatch(/OpenRouter|金鑰/);
});

test("a feature with no model is never announced in the window: the window has no way to toast it", () => {
  expect(Object.keys(notices)).toEqual(["modelMissingHTML"]);
  expect(document.querySelector(".toast")).toBeNull();
});
