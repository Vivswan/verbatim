// The store members the core calls by id alone: an id minted outside the file name's grammar, a read that threw
// for a session the harness has not written instead of saying none yet, a file list naming a session that is not
// there or missing its subagent files, or a pick of the wrong session would each break the probe before its first
// turn. The registry test holds the lines every plug-in keeps (a fresh id each mint, none yet in an empty home);
// here the harness's own grammar and a home with another session in it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { validate, version } from "uuid";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  files,
  mint,
  pick,
  sessionPath,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readById, readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { FULL_SESSION, profile, WORKSPACE, withScratch, writeUnder } from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

const OTHER = "22222222-2222-4222-8222-222222222222";

test("mint gives a session id in the file name's grammar", () => {
  const id = mint();

  expect(validate(id)).toBe(true);
  expect(version(id)).toBe(4);
});

// A document's trajectory ids in its order: the session's, then each sidechain's.
function trajectoryIds(document: SessionDocument): string[] {
  return document.trajectory.trajectories.map((trajectory) => trajectory.trajectory_id);
}

test("an unwritten session beside the written one reads as none yet with no files; the written session reads by id as the trajectories written, in their order, and names its file and the subagent files beside it", async () => {
  const source = await readSession(FULL_SESSION);
  await withScratch(async (home) => {
    const written = await writeUnder(source, profile(), placedAt(home, WORKSPACE));

    expect(await readById(home, OTHER)).toBeUndefined();
    expect(files(home, OTHER)).toEqual([]);
    expect(trajectoryIds(await documentRead(harness.session, home, written.sessionId))).toEqual(
      trajectoryIds(source),
    );
    expect(files(home, written.sessionId)).toEqual([...written.paths].sort());
    expect(pick(home)).toBe(written.sessionId);
  });
});

test("a .jsonl under a project folder whose name is no UUID is no session: alone it leaves the home empty for pick, and beside the written session it raises no ambiguity", async () => {
  await withScratch(async (home) => {
    const notes = sessionPath(home, WORKSPACE, "notes");
    mkdirSync(dirname(notes), { recursive: true });
    writeFileSync(notes, "not a session\n");

    expect(() => pick(home)).toThrow(`no session under ${home}`);

    const written = await writeUnder(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );

    expect(pick(home)).toBe(written.sessionId);
    expect(files(home, written.sessionId)).toEqual([...written.paths].sort());
  });
});

test("a session file that is there and is not one this version writes is raised from read, never answered as none yet: the control for absence", async () => {
  await withScratch(async (home) => {
    const path = sessionPath(home, WORKSPACE, OTHER);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not a session\n");

    await expect(readById(home, OTHER)).rejects.toThrow();
  });
});

test.each(["../other", "a/b", "", "not-a-uuid", "11111111-1111-4111-8111-11111111111g"])(
  "the id %j is refused by name before any path is built, by read, files, and the locator",
  async (id) => {
    await withScratch(async (home) => {
      await expect(readById(home, id)).rejects.toThrow("is not a UUID");
      expect(() => files(home, id)).toThrow("is not a UUID");
    });
  },
);

// The task store's place taken by a regular file is no store: the session's files are its own, and nothing is raised.
test("a regular file where the task store directory would be leaves files() with the session's own, not a raised lookup", async () => {
  await withScratch(async (home) => {
    const written = await writeUnder(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );
    expect(existsSync(join(home, "tasks"))).toBe(false);
    writeFileSync(join(home, "tasks"), "not a folder");

    expect(files(home, written.sessionId)).toEqual([...written.paths].sort());
  });
});
