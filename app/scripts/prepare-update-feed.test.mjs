import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareUpdateFeed } from "./prepare-update-feed.mjs";
const { test } = process.env.VITEST ? await import("vitest") : await import("node:test");

test("publication requires both version-bound assets and never writes a partial feed", () => {
  const cache = new URL("../.test-cache/", import.meta.url);
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(new URL("feed-", cache));
  const win = "Raphael-1.2.3-windows-x64-setup.exe";
  const mac = "Raphael-1.2.3-macos-arm64.app.tar.gz";
  const signature = (name, version) => Buffer.from(
    ["untrusted comment: test", "fixture", "trusted comment: file:" + name + "\tversion:" + version, "fixture"].join("\n")
  ).toString("base64");
  const notes = 'Release notes\nwith "quotes" and $shell characters.';
  const writeFeed = () => prepareUpdateFeed(directory, "1.2.3", notes);
  const path = join(directory, "latest.json");
  try {
    const list = name => name + ".files.json";
    writeFileSync(join(directory, win), "Windows fixture");
    writeFileSync(join(directory, win + ".sig"), signature(win, "1.2.3"));
    assert.throws(writeFeed, /ENOENT.*files\.json/);
    writeFileSync(join(directory, list(win)), "{}");
    assert.throws(writeFeed, /ENOENT.*pack/);
    writeFileSync(join(directory, win + ".pack"), "");
    assert.throws(writeFeed, /Missing updater artifact: .*pack/);
    writeFileSync(join(directory, win + ".pack"), "Windows pieces");
    writeFileSync(join(directory, list(win) + ".sig"), signature(list(win), "1.2.2"));
    assert.throws(writeFeed, /bind this release version/);
    writeFileSync(join(directory, list(win) + ".sig"), signature(list(win), "1.2.3"));
    assert.throws(writeFeed, /ENOENT/);
    for (const part of ["", ".files.json", ".pack"]) writeFileSync(join(directory, mac + part), "Mac fixture");
    writeFileSync(join(directory, list(mac) + ".sig"), signature(list(mac), "1.2.3"));
    assert.throws(writeFeed, /ENOENT/);
    writeFileSync(join(directory, mac + ".sig"), signature(mac, "1.2.2"));
    assert.throws(writeFeed, /bind this release version/);
    assert.equal(existsSync(path), false);
    writeFileSync(join(directory, mac + ".sig"), signature(mac, "1.2.3") + "\r\n");
    writeFeed();
    const feed = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(feed.notes, notes);
    assert.equal(feed.version, "1.2.3");
    assert.deepEqual(Object.keys(feed.platforms).sort(), ["darwin-aarch64", "windows-x86_64"]);
    for (const [platform, name] of [["darwin-aarch64", mac], ["windows-x86_64", win]]) {
      const url = "https://github.com/Jheng-Kai/Raphael/releases/download/v1.2.3/" + name;
      assert.deepEqual(feed.platforms[platform], {
        url,
        signature: signature(name, "1.2.3"),
        files: { index: url + ".files.json", signature: signature(name + ".files.json", "1.2.3"), pack: url + ".pack" },
      });
    }
    assert.throws(writeFeed, /EEXIST/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
