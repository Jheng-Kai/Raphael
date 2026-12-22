// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve(__dirname, "../../../core/src/raphael_core/computer", "host_page.py"), "utf-8");
const PRIVATE_FORM = /PRIVATE_FORM = """([\s\S]*?)"""/.exec(source)![1];

function ownerStep(html: string): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  const drawn = (element: Element | null): boolean => !element || (element as HTMLElement).style?.display !== "none" && drawn(element.parentElement);
  Element.prototype.getClientRects = function (this: Element) { return (drawn(this) ? [{ width: 256, height: 60 }] : []) as never; };
  return new Function("document", "getComputedStyle", `return (${PRIVATE_FORM})()`)(page, () => ({ visibility: "visible" })) as string;
}

const frame = (title: string, src: string): string => `<iframe title="${title}" src="${src.replace(/&/g, "&amp;")}"></iframe>`;
const answer = (name: string, value: string): string => `<textarea name="${name}" style="display:none">${value}</textarea>`;
const anchor = (size: string): string => frame("reCAPTCHA", `https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=${size}`);
const BADGE = `<div class="grecaptcha-badge"><div class="grecaptcha-logo">${anchor("invisible")}</div>${answer("g-recaptcha-response", "")}</div>`;
const PICTURES = `<div><div>${frame("recaptcha challenge expires in two minutes", "https://www.google.com/recaptcha/api2/bframe?hl=en&k=key")}</div></div>`;
const recaptcha = (value: string): string => `<div class="g-recaptcha"><div><div>${anchor("normal")}</div>${answer("g-recaptcha-response", value)}</div></div>`;
const hcaptcha = (value: string): string => `<div class="h-captcha">${frame("Widget containing checkbox for hCaptcha security challenge",
  "https://newassets.hcaptcha.com/captcha/v1/a/static/hcaptcha.html#frame=checkbox&id=0")}${answer("h-captcha-response", value)}</div>`;
const turnstile = (value: string): string => `<div class="cf-turnstile">${frame("Widget containing a Cloudflare security challenge",
  "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if")}<input type="hidden" name="cf-turnstile-response" value="${value}"></div>`;
const WORDS = "<h1>Opening hours</h1><p>Monday to Friday, 9 to 18.</p>";

test("a page that only carries the badge of an invisible reCAPTCHA needs no step of the owner", () => {
  expect([ownerStep(WORDS), ownerStep(WORDS + BADGE), ownerStep(`${WORDS}<form>${anchor("invisible")}</form>`)]).toEqual(["", "", ""]);
});

test.each([["reCAPTCHA", recaptcha], ["hCaptcha", hcaptcha], ["Turnstile", turnstile]])("%s is a step of the owner until it has its answer", (_name, widget) => {
  expect([ownerStep(`<form>${widget("")}<button>Send</button></form>`), ownerStep(`<form>${widget("solved-token")}<button>Send</button></form>`)]).toEqual(["captcha", ""]);
});

test("an open picture challenge is a step of the owner, beside a badge and beside another widget that is solved", () => {
  expect([ownerStep(WORDS + BADGE + PICTURES), ownerStep(recaptcha("solved-token") + PICTURES)]).toEqual(["captcha", "captcha"]);
});

test("of two widgets the one without an answer is still a step of the owner", () => {
  expect(ownerStep(`<form>${recaptcha("solved-token")}</form><form>${hcaptcha("")}</form>`)).toBe("captcha");
});

test("a sign-in form is found beside a CAPTCHA that asks nothing", () => {
  expect(ownerStep(`<form><input type="password"></form>${BADGE}`)).toBe("sign_in");
});
