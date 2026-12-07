import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { python, scopedFiles, stripFiles, stripText } from "./strip-comments.mjs";

const lines = (...rows) => rows.join("\n");
const strippedPython = (...texts) => python({ texts }).texts;

describe("TypeScript and JavaScript", () => {
  it("removes every comment and leaves strings, templates and regular expressions as they were", () => {
    const source = lines(
      'const a = "// not a comment"; // a comment',
      "const b = '/* nor this */';",
      'const c = `a // b ${"/*"} c`;',
      "const d = /\\/\\/[\"'`]/g;",
      "/** A doc. */",
      "export function e(): number {",
      "  // a line of its own",
      "",
      "  return f(a, /* named */ b, /* first */ c) + g(d /* last */); /* trailing */",
      "}",
      "",
    );
    expect(stripText("a.ts", source)).toEqual({
      text: lines(
        'const a = "// not a comment";',
        "const b = '/* nor this */';",
        'const c = `a // b ${"/*"} c`;',
        "const d = /\\/\\/[\"'`]/g;",
        "export function e(): number {",
        "  return f(a, b, c) + g(d);",
        "}",
        "",
      ),
      found: [[1, "// a comment"], [5, "/** A doc. */"], [7, "// a line of its own"], [9, "/* named */"], [9, "/* first */"], [9, "/* last */"], [9, "/* trailing */"]],
    });
  });

  it("keeps the directives that tools read", () => {
    const source = lines(
      '/// <reference types="node" />',
      "// @vitest-environment happy-dom",
      'import x from "y"; // eslint-disable-line no-console',
      "const z = import(/* @vite-ignore */ x);",
      "// @ts-expect-error",
      'const w: number = "a";',
      "",
    );
    expect(stripText("a.test.ts", source)).toEqual({ text: source, found: [] });
  });

  it("keeps the line endings, the byte order mark and the missing final newline, and leaves no more blank lines than were there", () => {
    const source = '\ufeff// header\r\n\r\nimport a from "a";\r\n\r\n// about b\r\n\r\nconst b = 1;\r\n// end';
    const { text } = stripText("a.mjs", source);
    expect(text).toBe('\ufeffimport a from "a";\r\n\r\nconst b = 1;');
    expect(stripText("a.mjs", text)).toEqual({ text, found: [] });
  });
});

describe("Rust", () => {
  it("removes comments and doc comments, and leaves raw strings, char literals, lifetimes and attributes as they were", () => {
    const kept = [
      "fn f<'a>(x: &'a str) -> char {",
      '    let raw = r#"// not "a" comment /* */"#;',
      '    let plain = r"/* nor */";',
      '    let bytes = br"// no";',
      "    let quote = '\"';",
      "    let slash = '/';",
      '    let s = "// \\" /* */";',
      "    'outer: loop { break 'outer; }",
      "    let _ = (raw, plain, bytes, quote, slash, s, x);",
      "    '\\''",
      "}",
    ];
    const source = lines(
      "//! Crate docs.",
      "#![allow(dead_code)]",
      "",
      "/// A doc.",
      "#[derive(Debug)]",
      "struct A<'a> {",
      "    text: &'a str, // trailing",
      "}",
      "",
      ...kept.slice(0, 7),
      "    /* outer /* nested */ still outer */",
      ...kept.slice(7),
      "",
    );
    const { text, found } = stripText("a.rs", source);
    expect(text).toBe(lines("#![allow(dead_code)]", "", "#[derive(Debug)]", "struct A<'a> {", "    text: &'a str,", "}", "", ...kept, ""));
    expect(found.map(([line]) => line)).toEqual([1, 4, 7, 17]);
    expect(stripText("a.rs", text)).toEqual({ text, found: [] });
  });
});

describe("CSS", () => {
  it("removes comments and leaves quoted text as it was", () => {
    const source = lines(
      "/* heading */",
      ".a::before { content: \"/* not */\"; background: url('x//y'); }",
      "",
      ".b /* between */ .c { color: red; /* why */ }",
      "",
    );
    const { text } = stripText("a.css", source);
    expect(text).toBe(lines(".a::before { content: \"/* not */\"; background: url('x//y'); }", "", ".b .c { color: red; }", ""));
  });
});

describe("Python", { timeout: 180_000 }, () => {
  it("removes comments and docstrings, and a body left with nothing gets pass", () => {
    const source = lines(
      '"""The module."""',
      "",
      "import os  # why",
      "",
      "# A note.",
      "",
      'HASH = "#" + f"{os.sep}#"',
      "",
      "",
      "class Empty(Exception):",
      '    """Nothing else."""',
      "",
      "",
      "def f():",
      '    """Says one."""',
      "",
      "    return 1",
      '    """A stray string."""',
      "",
    );
    const [result] = strippedPython(source);
    expect(result.error).toBeNull();
    expect(result.text).toBe(
      lines("import os", "", 'HASH = "#" + f"{os.sep}#"', "", "", "class Empty(Exception):", "    pass", "", "", "def f():", "    return 1", ""),
    );
    expect(result.found.map(([line]) => line)).toEqual([3, 5, 1, 11, 15, 18]);
    expect(strippedPython(result.text)[0]).toEqual({ text: result.text, found: [], error: null });
  });

  it("keeps the docstrings the program reads: the help text of a module that reads __doc__, and an MCP tool's description", () => {
    const source = lines(
      '"""Prints a report."""',
      "import argparse",
      "",
      "parser = argparse.ArgumentParser(description=__doc__)",
      "",
      "",
      "@server.tool()",
      "def look(topic: str) -> str:",
      '    """Look something up."""',
      "    return topic",
      "",
      "",
      '@server.tool(description="Count the notes.")',
      "def count() -> int:",
      '    """Not read."""',
      "    return 0",
      "",
    );
    const [result] = strippedPython(source);
    expect(result.text).toBe(source.replace('    """Not read."""\n', ""));
  });

  it("keeps the directives that tools read, without the words after them", () => {
    const source = lines(
      "#!/usr/bin/env python3",
      "# -*- coding: utf-8 -*-",
      "from a import b  # noqa: F401  (the fixture)",
      "c = b()  # type: ignore[call-arg]",
      "",
    );
    const [result] = strippedPython(source);
    expect(result.text).toBe(source.replace("  (the fixture)", ""));
    expect(result.found).toEqual([[3, "# noqa: F401  (the fixture)"]]);
  });

  it("keeps the line endings and the byte order mark of a Python file", () => {
    const [result] = strippedPython('\ufeff"""Doc."""\r\nx = 1  # one\r\n');
    expect(result.text).toBe("\ufeffx = 1\r\n");
  });
});

describe("License notices", { timeout: 180_000 }, () => {
  it("keeps the license notice of adapted code, and turns one in a docstring into a comment", () => {
    const notice = "Adapted from Upstream (MIT); see app/scripts/release-licenses.";
    expect(stripText("a.ts", lines(`// ${notice}`, "// About a.", "export const a = 1;", "")).text).toBe(lines(`// ${notice}`, "export const a = 1;", ""));
    expect(stripText("a.rs", lines("//! Crate docs.", `//! ${notice}`, "", "fn a() {}", "")).text).toBe(lines(`//! ${notice}`, "", "fn a() {}", ""));
    const [result] = strippedPython(lines('"""The module.', "", notice, '"""', "", "import os  # why", ""));
    expect(result.text).toBe(lines(`# ${notice}`, "", "import os", ""));
    expect(strippedPython(result.text)[0]).toEqual({ text: result.text, found: [], error: null });
  });
});

describe("this repository", () => {
  it("has no comment or docstring in its code but the directives, the license notices and the docstrings the program reads", () => {
    const results = stripFiles(scopedFiles());
    expect(results.filter((entry) => entry.error).map((entry) => `${entry.path}: ${entry.error}`)).toEqual([]);
    expect(results.flatMap(({ path, found }) => found.map(([line, text]) => `${path}:${line}: ${text}`))).toEqual([]);
  }, 180_000);

  it("names the upstream project and license in every file listed as adapted, and lists every file that points at the notices", () => {
    const notices = "core/packaging/licenses/NOTICES.md";
    const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const read = (path) => readFileSync(join(repository, path), "utf8");
    const listed = new Map();
    let work = null;
    for (const row of read(notices).split("## Files that carry adapted code")[1].split(/\r?\n/)) {
      const heading = /^(\S+) \(([^)]+)\):$/.exec(row), file = /^- `([^`]+)`/.exec(row);
      if (heading) work = { name: heading[1], license: heading[2] };
      else if (file && work) listed.set(file[1], work);
    }
    const pointer = `; see ${notices}.`;
    const noticeOf = (path) => read(path).split(/\r?\n/).find((row) => row.includes("Adapted from ") && row.endsWith(pointer)) ?? "";
    expect(listed.size).toBeGreaterThan(0);
    expect([...listed].filter(([path, { name, license }]) => !noticeOf(path).includes(`Adapted from ${name}`) || !noticeOf(path).includes(`(${license})`)).map(([path]) => path)).toEqual([]);
    expect(scopedFiles().filter((path) => read(path).includes(pointer) && !listed.has(path))).toEqual([]);
  }, 180_000);
});
