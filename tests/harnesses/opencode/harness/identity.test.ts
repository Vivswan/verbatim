// The store members the core calls by id alone: an id minted without the `ses_` prefix the harness demands, a read
// that threw for a home with no store or a store without the session instead of saying none yet, a file list that
// left a WAL sidecar behind, or a pick of a child session would each break the probe before its first turn. The
// registry test holds the lines every plug-in keeps (a fresh id each mint, none yet in an empty home); here the
// by-id members' own grammar, the pick of the only root, a store without the session, and the file list.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Slug } from "@opencode/core/util/slug";
import { Identifier } from "@opencode/schema/identifier";
import { files, holds, pick } from "../../../../src/harnesses/opencode/session/locate.ts";
import { readSession } from "../../../../src/harnesses/opencode/session/read.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { mint, write } from "../../../../src/harnesses/opencode/session/write.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { FRESH, WORKSPACE } from "./foreign.ts";
import {
  buildStore,
  fixture,
  PROFILE,
  type RowsFixture,
  type SchemaFixture,
  tableRows,
} from "./store.ts";

setDefaultTimeout(STORE_CAP);

const ROOT = "ses_example000000000000000000root";
const CHILD = "ses_example00000000000000000child";
const ABSENT = "ses_nowhere0000000000000000000000";
const SESSION_ID = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;

/** The fixture store built under `home`. */
function buildFixtureStore(home: string): void {
  buildStore(home, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
}

// The harness mints a session id as Session.ID.create (@opencode/schema/session-id): `ses_`, Identifier.create's
// descending spelling of the instant and a counter in twelve hex digits, then fourteen random characters. With the
// clock held at one instant, the first nine hex digits are that instant's alone; the counter's digits and the
// random tail differ between two mints.
test("mint gives an id with the harness's prefix, the harness's spelling of the instant, and a random tail", () => {
  const instant = Date.parse("2026-02-01T08:00:00.000Z");
  using clock = spyOn(Date, "now").mockReturnValue(instant);
  const minted = [mint(), mint()];
  const spelled = Identifier.create(true, instant).slice(0, 9);

  expect(clock).toHaveBeenCalled();
  for (const id of minted) {
    expect(id).toMatch(SESSION_ID);
    expect(id.slice(4, 13)).toBe(spelled);
  }
  expect(minted[0]?.slice(13, 16)).not.toBe(minted[1]?.slice(13, 16));
  expect(minted[0]?.slice(16)).not.toBe(minted[1]?.slice(16));
});

// 2.7.0 mints a message id as Identifier.ascending (@opencode/schema/identifier): the instant's low bits and a
// counter packed into twelve hex digits, then fourteen random characters. A slug is an adjective and a noun off
// its lists (@opencode/core/util/slug, by Math.random). The writer mints both the same way, the id given the row's
// creation time, so the store holds nothing the harness could not have written.
test("a message row minted for a step from elsewhere spells its creation as the harness's id does, and a minted slug is the harness's own", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-identity-"));
  using random = spyOn(Math, "random").mockReturnValue(0);
  const database = (await write(FRESH, PROFILE, placedAt(home.path, WORKSPACE))).paths[0] ?? "";
  const [session] = tableRows(database, "session_v2", "id");
  const messages = tableRows(database, "session_message", "seq");
  const ids = messages.map((row) => String(row.id));

  expect(random).toHaveBeenCalled();
  expect(session?.slug).toBe(Slug.create());
  expect(ids).toHaveLength(FRESH.trajectory.trajectories[0]?.steps.length ?? 0);
  expect(ids).toEqual([...ids].sort());
  for (const row of messages) {
    expect(row.id).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(String(row.id).slice(4, 13)).toBe(
      Identifier.create(false, Number(row.time_created)).slice(0, 9),
    );
  }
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
