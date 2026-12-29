// `locate` is how `from` finds a conversation without an id; picking one of several silently, or inventing a path
// for an empty home, would convert the wrong conversation without a word.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { locate } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { withScratch } from "../harness/shared.ts";

const STORE = ".gemini/antigravity-cli/conversations";

function homeWith(dir: string, ids: readonly string[]): string {
  const conversations = join(dir, STORE);
  mkdirSync(conversations, { recursive: true });
  for (const id of ids) writeFileSync(join(conversations, `${id}.db`), "");
  writeFileSync(join(conversations, "notes.txt"), "");

  return dir;
}

test("an id names its database whether or not the file exists yet", async () => {
  await withScratch((dir) => {
    expect(locate(homeWith(dir, []), "abc")).toBe(join(dir, STORE, "abc.db"));
  });
});

test("no id picks the only conversation, ignoring other files", async () => {
  await withScratch((dir) => {
    expect(locate(homeWith(dir, ["only"]))).toBe(join(dir, STORE, "only.db"));
  });
});

test("no id refuses an empty home and a home with several conversations, naming them", async () => {
  await withScratch((dir) => {
    expect(() => locate(homeWith(dir, []))).toThrow("no conversation");
  });
  await withScratch((dir) => {
    expect(() => locate(homeWith(dir, ["b", "a"]))).toThrow("2 conversations (a, b)");
  });
});

test.each(["../../escape", "a/b", ".", "..", "", "-leading"])("the id %j refuses by name", (id) => {
  expect(() => locate("/tmp/example-home", id)).toThrow(JSON.stringify(id));
});
