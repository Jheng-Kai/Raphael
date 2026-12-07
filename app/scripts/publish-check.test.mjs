import { describe, expect, it } from "vitest";
import { addedLines, commitMessage, rangeHits, subjectHit, textHits, treeHits } from "./publish-check.mjs";

const sample = (text) => text.replaceAll("~", "");
const identity = ["someone", "c:\\work\\someone", "c:/work/someone", "someone@corp.test"];
const rules = (text, kinds) => [...new Set(textHits(sample(text), { identity, kinds }).map((hit) => hit.rule))];

describe("public text is English", () => {
  it.each([["The speech page 語音輸出 opens"], ["A quote 「like this」"], ["A note in Japanese ひらがな"], ["Korean 한국어"]])("%s", (text) => {
    expect(rules(text)).toContain("language");
  });
  it("passes English, code, keys and links", () => {
    expect(rules("Speech output gets its own page (`speech.read`, https://example.com/docs, #381).")).toEqual([]);
  });
});

describe("no account of who said, asked or decided what", () => {
  it.each([
    ["The own~er asked for a new page."],
    ["The maint~ainer said the list was too long."],
    ["A user reported that the voice never starts."],
    ["Done on the own~er's instruction."],
    ["As the own~er wanted, the switch is on by default."],
    ["Per the maint~ainer's request the row moved."],
    ["It needs the own~er's keys."],
    ["Read from the own~er's own database."],
    ["An own~er-approved exception keeps the old row."],
  ])("%s", (text) => {
    expect(rules(text)).toContain("speech");
  });
  it.each([
    ["A user asks a member to read a file and the member reads it."],
    ["The owner's bubble keeps the member's colour."],
    ["When the owner sends a picture, it stands at its own size."],
    ["The owner question card stays above the composer."],
    ["A card waits while an owner question is still asked."],
    ["An owner message that was sent stays at the bottom."],
    ["The scenes owner-question-asked and owner-question-order-answered pass, and so does the flag --owner-approved-real-smoke."],
  ])("product behaviour passes: %s", (text) => {
    expect(rules(text)).toEqual([]);
  });
});

describe("no person tied to a day", () => {
  it.each([["own~er, 11/29: no screenshots"], ["The maint~ainer on 2026-11-29 chose the free model"], ["11/29 own~er note"]])("%s", (text) => {
    expect(rules(text)).toContain("dated");
  });
  it("a rule row's own date is data", () => {
    expect(rules("| R-TTS-01 | 2026-11-29 | The owner hears a reply read aloud. |")).toEqual([]);
  });
});

describe("no personal build, path, address or machine", () => {
  it("names of personal test builds", () => {
    expect(rules("Built own~er-1129c from the branch")).toContain("build");
    expect(rules("The scene owner-question-pending-room passes")).toEqual([]);
  });
  it.each([["Copied to D:\\Apps\\x"], ["Read /Users/alex/notes.txt"], ["Logs under /home/alex/logs"], ["See C:/Data"]])("path: %s", (text) => {
    expect(rules(text)).toContain("path");
  });
  it.each([["/home/cua/workspace is the container's"], ["https://example.com/a:b"], ["/Users/<name>/Library"]])("not a path of anyone's: %s", (text) => {
    expect(rules(text)).not.toContain("path");
  });
  it("e-mail addresses other than placeholders", () => {
    expect(rules("Write to alex@corp.test")).toContain("email");
    expect(rules("By 123+bot@users.noreply.github.com and a@example.com")).toEqual([]);
  });
  it("this machine's own user name, folder and e-mail, as whole words", () => {
    expect(rules("Ran as someone on the laptop", ["local"])).toEqual(["local"]);
    expect(rules("Under C:/work/someone/app", ["local"])).toEqual(["local"]);
    expect(rules(String.raw`"path": "C:\\work\\someone\\app"`, ["local"])).toEqual(["local"]);
    expect(rules("Mail someone@corp.test", ["local"])).toEqual(["local"]);
    expect(rules("Everyone and someones", ["local"])).toEqual([]);
  });
  it("markers that keep CI from running", () => {
    expect(rules("fix(app): a thing [skip ci]")).toContain("skip");
    expect(rules("skip-checks: true")).toContain("skip");
  });
  it("the provenance marks of repo-clean", () => {
    expect(rules("Own~er's request: a fixed width")).toContain("owner");
  });
});

describe("a commit subject or pull request title", () => {
  it.each([["fix(speech): speak a reply sentence by sentence"], ["feat: add a page"], ["chore(release)!: 3.0.0"], ["Merge branch 'main' into fix/a"], ['Revert "fix(a): b"']])("passes: %s", (subject) => {
    expect(subjectHit(subject)).toBeNull();
  });
  it.each([["Speech page"], ["fix speech page"], ["Fix(speech): b"], [`fix(speech): ${"a".repeat(70)}`]])("is refused: %s", (subject) => {
    expect(subjectHit(subject)?.rule).toBe("subject");
  });
});

describe("commit messages and branches", () => {
  it("a commit message is read without the lines git strips", () => {
    expect(commitMessage("fix: a thing\n\nWhy.\n# Please enter the commit message\n# ------------------------ >8 ------------------------\n+diff 語音")).toBe("fix: a thing\n\nWhy.");
  });
  it("finds the lines a diff adds, with their numbers", () => {
    const diff = "diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1,0 +3,2 @@\n+first\n+second\n@@ -9 +11 @@\n-old\n+third\n";
    expect(addedLines(diff)).toEqual([
      { path: "a.md", line: 3, text: "first" },
      { path: "a.md", line: 4, text: "second" },
      { path: "a.md", line: 11, text: "third" },
    ]);
  });
  it("checks every commit message in full and added lines by kind: prose for accounts, code for the machine's own", () => {
    const diff = [
      "+++ b/docs/notes.md", "@@ -0,0 +1,2 @@", `+${sample("The own~er asked for a wider row.")}`, "+The row is wider.",
      "+++ b/app/src/a.ts", "@@ -0,0 +1,2 @@", `+${sample('const note = "the own~er asked";')}`, '+const home = "C:/work/someone/app";',
      "+++ b/app/package-lock.json", "@@ -0,0 +1 @@", "+someone",
    ].join("\n");
    const git = (args) => ({ "merge-base": "base\n", log: `aaaaaaaaa1\0feat(app): wider rows\n\nThe own~er asked.\n\0bbbbbbbbb2\0fix(app): 語音\n\0`.replaceAll("~", ""), diff }[args[0]]);
    const hits = rangeHits("origin/main", "HEAD", { identity, git }).map(({ where, line, rule }) => `${where}:${line}:${rule}`);
    expect(hits).toEqual(["commit aaaaaaaaa:3:speech", "commit bbbbbbbbb:1:language", "docs/notes.md:1:speech", "app/src/a.ts:2:local"]);
  });
});

describe("the whole tree", () => {
  const files = { "docs/notes.md": sample("The own~er asked for a wider row.\nSee C:/Data"), "app/src/a.ts": sample('const note = "the own~er asked";\nconst home = "C:/work/someone/app";'), "app/src/fixtures/screen.txt": "A:\\Example\\notes" };
  it("reads every tracked file by kind: prose for accounts, code and fixtures for the machine's own", () => {
    const hits = treeHits({ identity, paths: [...Object.keys(files), ""], read: (path) => files[path] }).map(({ where, line, rule }) => `${where}:${line}:${rule}`);
    expect(hits).toEqual(["docs/notes.md:1:speech", "docs/notes.md:2:path", "app/src/a.ts:2:local"]);
  });
  it("holds no line the publishing rules refuse", () => {
    expect(treeHits().map(({ where, line, rule, text }) => `${where}:${line}:${rule}: ${text.slice(0, 120)}`)).toEqual([]);
  }, 120_000);
});
