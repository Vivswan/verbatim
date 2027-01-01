// The store members the core calls by id alone: an id minted without the `ses_` prefix the harness demands, a read
// that threw for a home with no store or a store without the session instead of saying none yet, a file list that
// left a WAL sidecar behind, or a pick of a child session would each break the probe before its first turn. The
// registry test holds the lines every plug-in keeps (a fresh id each mint, none yet in an empty home); here the
// by-id members' own grammar, the pick of the only root, a store without the session, and the file list.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { files, holds, pick } from "../../../../src/harnesses/opencode/session/locate.ts";
import { readSession } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { mint, mintSlug } from "../../../../src/harnesses/opencode/session/write.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { buildStore, fixture, type RowsFixture, type SchemaFixture } from "./store.ts";

setDefaultTimeout(STORE_CAP);

const ROOT = "ses_example000000000000000000root";
const CHILD = "ses_example00000000000000000child";
const ABSENT = "ses_nowhere0000000000000000000000";
const SESSION_ID = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;

/** The fixture store built under `home`. */
function buildFixtureStore(home: string): void {
  buildStore(home, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
}

test("mint gives an id with the harness's prefix, the time in hex, and a random tail", () => {
  expect(mint()).toMatch(SESSION_ID);
});

// The tails come from randomInt, which samples each alphabet evenly; the shape is what the store's own slugs have,
// pinned on several draws (two valid draws may coincide, so no draw is held unequal to another).
test("a minted slug is the writer's prefix and six lowercase letters on every draw", () => {
  for (let draw = 0; draw < 8; draw++) expect(mintSlug()).toMatch(/^verbatim-[a-z]{6}$/);
});

test("a home with no store holds nothing, and a store without the session reads as none yet with no files; the fixture root reads back with its database", async () => {
  using empty = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  buildFixtureStore(home.path);

  expect(holds(empty.path, ROOT)).toBe(false);
  expect(holds(home.path, ABSENT)).toBe(false);
  expect(await readSession(home.path, ABSENT)).toBeUndefined();
  expect(files(home.path, ABSENT)).toEqual([]);

  const document = await readSession(home.path, ROOT);
  const database = databasePath(home.path);

  expect(document?.trajectory.trajectories.map((entry) => entry.trajectory_id)).toEqual([
    ROOT,
    CHILD,
  ]);
  expect(files(home.path, ROOT)).toEqual([database]);

  writeFileSync(`${database}-wal`, "");

  expect(files(home.path, ROOT)).toEqual([database, `${database}-wal`]);
});

test("a store that is there and is another version's is raised from read, never answered as none yet: the control for absence", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  const database = databasePath(home.path);
  mkdirSync(dirname(database), { recursive: true });
  new DatabaseSync(database).close();

  await expect(readSession(home.path, ROOT)).rejects.toThrow("OpenCode store has no table");
});

test("pick names the only top-level session, never the child, and refuses a home with no store", () => {
  using empty = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  buildFixtureStore(home.path);

  expect(pick(home.path)).toBe(ROOT);
  expect(() => pick(empty.path)).toThrow("no OpenCode store at");
});
