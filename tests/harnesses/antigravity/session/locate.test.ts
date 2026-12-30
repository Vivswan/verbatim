// `locate` is how `from` finds a conversation without an id; picking one of several silently, or inventing a path
// for an empty home, would convert the wrong conversation without a word.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lay, locate, pick } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { readSession } from "../../../../src/harnesses/antigravity/session/read.ts";
import { buildFixture, readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { CONVERSATION, withScratch } from "../harness/shared.ts";

// Each case builds a SQLite store, so the file takes the store tests' cap.
setDefaultTimeout(STORE_CAP);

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

// A dropped conversation is its database named by its id, with the brain mirror agy keeps beside the store when
// the owner dropped that too; both land where this store and agy look, and the id is read off the file's name.
test("lay copies a raw <id>.db into the conversation directory and a brain/<id>/ folder beside it into the store's brain, where pick and read find it; a name off the id grammar is refused", async () => {
  await withScratch(async (dir) => {
    const id = readFixture(CONVERSATION).trajectory.cascade_id;
    const drop = join(dir, "drop");
    mkdirSync(join(drop, "brain", id, "logs"), { recursive: true });
    buildFixture(CONVERSATION, join(drop, `${id}.db`));
    writeFileSync(join(drop, "brain", id, "logs", "transcript.jsonl"), "");
    const home = join(dir, "home");

    await lay(join(drop, `${id}.db`), home);

    expect(pick(home)).toBe(id);
    expect(existsSync(locate(home, id))).toBe(true);
    expect(
      existsSync(
        join(dir, "home", ".gemini/antigravity-cli/brain", id, "logs", "transcript.jsonl"),
      ),
    ).toBe(true);
    const read = await readSession(home, id);
    expect(read?.trajectory.sessions[0]?.session_id).toBe(id);

    writeFileSync(join(drop, "a b.db"), "");
    await expect(lay(join(drop, "a b.db"), join(dir, "other"))).rejects.toThrow('"a b"');
    expect(existsSync(join(dir, "other"))).toBe(false);
  });
});

// The owner may name the database where agy keeps it, inside the store's conversation directory, where the mirror
// sits beside that directory and not beside the file.
test("lay finds the brain mirror beside the conversation directory when the database is still in its store, and carries the WAL sidecar", async () => {
  await withScratch(async (dir) => {
    const id = readFixture(CONVERSATION).trajectory.cascade_id;
    const store = join(dir, "store", ".gemini", "antigravity-cli");
    mkdirSync(join(store, "conversations"), { recursive: true });
    mkdirSync(join(store, "brain", id), { recursive: true });
    buildFixture(CONVERSATION, join(store, "conversations", `${id}.db`));
    writeFileSync(join(store, "conversations", `${id}.db-wal`), "");
    writeFileSync(join(store, "brain", id, "note"), "");
    const home = join(dir, "home");

    await lay(join(store, "conversations", `${id}.db`), home);

    expect(existsSync(join(home, ".gemini/antigravity-cli/brain", id, "note"))).toBe(true);
    expect(existsSync(`${locate(home, id)}-wal`)).toBe(true);
    expect(pick(home)).toBe(id);
  });
});

// The same drop named bare from inside the conversation directory: the directory's name is read off the resolved
// path, so the mirror beside it is still found.
test("lay given the bare database name from inside the conversation directory still carries the mirror beside that directory", async () => {
  await withScratch(async (dir) => {
    const id = readFixture(CONVERSATION).trajectory.cascade_id;
    const store = join(dir, "store", ".gemini", "antigravity-cli");
    mkdirSync(join(store, "conversations"), { recursive: true });
    mkdirSync(join(store, "brain", id), { recursive: true });
    buildFixture(CONVERSATION, join(store, "conversations", `${id}.db`));
    writeFileSync(join(store, "brain", id, "note"), "");
    const home = join(dir, "home");
    const before = process.cwd();
    process.chdir(join(store, "conversations"));
    try {
      await lay(`${id}.db`, home);
    } finally {
      process.chdir(before);
    }

    expect(existsSync(join(home, ".gemini/antigravity-cli/brain", id, "note"))).toBe(true);
    expect(pick(home)).toBe(id);
  });
});

// A regular file named brain beside the database is no mirror: the database lays alone and nothing is raised.
test("lay takes a regular file named brain beside the database as no mirror and lays the database alone", async () => {
  await withScratch(async (dir) => {
    const id = readFixture(CONVERSATION).trajectory.cascade_id;
    const drop = join(dir, "drop");
    mkdirSync(drop, { recursive: true });
    buildFixture(CONVERSATION, join(drop, `${id}.db`));
    writeFileSync(join(drop, "brain"), "not a folder");
    const home = join(dir, "home");

    await lay(join(drop, `${id}.db`), home);

    expect(pick(home)).toBe(id);
    expect(existsSync(join(home, ".gemini/antigravity-cli/brain"))).toBe(false);
  });
});
