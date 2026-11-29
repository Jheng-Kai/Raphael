import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { publishedText, refusal, workingFolder } from "./publish-gate.mjs";

const identity = ["someone"];
const files = { [resolve("/work/repo", "body.md")]: "## What and why\n\nThe page 語音 opens.\n" };
const read = (path) => files[path] ?? "";
const refuse = (command, branch = () => []) => refusal(command, "/work/repo", { identity, read, branch });

describe("the text a command publishes", () => {
  it("is found inline, in a heredoc, in a here-string and in a named file", () => {
    expect(publishedText('gh pr create --title "fix(a): b" --body "c d"', "/w")).toBe("fix(a): b\nc d");
    expect(publishedText("cat > b.md <<'EOF'\nline one\nEOF\ngh pr edit 1 --body-file b.md", "/w")).toBe("line one");
    expect(publishedText("git commit -F msg.txt @'\nfix(a): b\n'@", "/w")).toContain("fix(a): b");
    expect(publishedText("gh pr edit 2 --body-file body.md", "/work/repo", read)).toContain("語音");
    expect(publishedText("gh api repos/x/y/issues/1/comments -F body=@body.md", "/work/repo", read)).toContain("語音");
  });
  it("leaves out fields that are not text files", () => {
    expect(publishedText("gh api graphql -F number=3 -f query=x", "/w", () => "never")).toBe("");
  });
  it("follows the last cd before the command", () => {
    expect(workingFolder("cd /work/repo && cd sub && gh pr view", "/elsewhere")).toBe(resolve("/work/repo/sub"));
  });
});

describe("a command is refused", () => {
  it("when a pull request, comment, release or workflow run carries text that breaks the rules", () => {
    expect(refuse("gh pr edit 2 --body-file body.md")).toContain("language:");
    expect(refuse('gh pr comment 2 --body "Ran as someone"')).toContain("local:");
    expect(refuse('gh workflow run release.yml -f release_notes="新版"')).toContain("language:");
  });
  it("when a pull request title or a commit subject is not the commit format", () => {
    expect(refuse('gh pr create --title "Speech page" --body "Speech output gets a page."')).toContain("subject:");
    expect(refuse('gh pr edit 2 --title "fix(speech): speak a reply sentence by sentence"')).toBe("");
    expect(refuse('git commit -m "update things"')).toContain("subject:");
    expect(refuse('git commit -m "Merge branch \'main\' into fix/a"')).toBe("");
  });
  it("when a commit message breaks them", () => {
    expect(refuse('git commit -m "fix(a): b [skip ci]"')).toContain("skip:");
    expect(refuse('git -C /work/repo commit -m "fix(a): b"')).toBe("");
  });
  it("when a pushed branch holds a break", () => {
    const branch = () => [{ where: "docs/a.md", line: 3, rule: "speech", text: "a report" }];
    expect(refuse("git push -u origin feat/x", branch)).toContain("docs/a.md:3: speech");
    expect(refuse("git push -u origin feat/x")).toBe("");
  });
  it("never for a command that publishes nothing", () => {
    expect(refuse('echo "語音" && git status && gh pr view 2')).toBe("");
  });
});
