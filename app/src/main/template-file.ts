import { describeError } from "./format";
import { t } from "./i18n";

export const TEMPLATE_VERSION = 1;

export type TemplateProblem = "notTemplate" | "newer" | "damaged" | "secret" | "tooLarge";

const PROBLEM_KEYS = {
  notTemplate: "template.file.notTemplate", newer: "template.file.newer", damaged: "template.file.damaged",
  secret: "template.file.secret", tooLarge: "template.file.tooLarge",
} as const;

export class TemplateFileError extends Error {
  constructor(readonly problem: TemplateProblem) {
    super(problem);
    this.name = "TemplateFileError";
  }
  get text(): string { return t(PROBLEM_KEYS[this.problem]); }
}

export function parseTemplateFile(text: string): Record<string, unknown> {
  const body = text.replace(/^\uFEFF/, "");
  let value: unknown;
  try { value = JSON.parse(body); }
  catch { throw new TemplateFileError(body.trimStart().startsWith("{") ? "damaged" : "notTemplate"); }
  if (typeof value !== "object" || value === null || Array.isArray(value) || (value as Record<string, unknown>).format !== "raphael-member") {
    throw new TemplateFileError("notTemplate");
  }
  const version = (value as Record<string, unknown>).version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) throw new TemplateFileError("damaged");
  if (version > TEMPLATE_VERSION) throw new TemplateFileError("newer");
  return value as Record<string, unknown>;
}

const INVALID_PARAMS = /^\[-32602\]/;

export function templateErrorText(error: unknown, from: "file" | "store" = "file"): string {
  if (error instanceof TemplateFileError) return error.text;
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!INVALID_PARAMS.test(text)) return describeError(error);
  if (from === "store") return t(/not open/i.test(text) ? "store.notOpen" : "store.unavailable");
  if (/private credentials/i.test(text)) return new TemplateFileError("secret").text;
  if (/too large/i.test(text)) return new TemplateFileError("tooLarge").text;
  return new TemplateFileError("damaged").text;
}
