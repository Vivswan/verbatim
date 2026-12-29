// The store members the core calls by id alone: a conversation id minted outside the store's grammar, a read that
// threw for a conversation the harness has not written instead of saying none yet, a file list naming a database
// that is not there, or a pick among several would each break the probe before its first turn.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { validate, version } from "uuid";
import { CONVERSATION_ID_GRAMMAR } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { files, locate, pick } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { readSession } from "../../../../src/harnesses/antigravity/session/read.ts";
import { mint } from "../../../../src/harnesses/antigravity/session/write.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { CONVERSATION, withScratch } from "./shared.ts";

const ID = "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0";
const OTHER = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1";

// The fixture conversation built where the locator places `id` under the home.
function placeFixture(home: string, id: string): string {
  const path = locate(home, id);
  mkdirSync(dirname(path), { recursive: true });
  buildFixture(CONVERSATION, path);

  return path;
}

test("mint gives a conversation id in the store's grammar, a different one each time", () => {
  const first = mint();

  expect(validate(first)).toBe(true);
  expect(version(first)).toBe(4);
  expect(first).toMatch(CONVERSATION_ID_GRAMMAR);
  expect(mint()).not.toBe(first);
});

test("an unwritten conversation reads as none yet with no files, in an empty home and beside another; the fixture reads back and names its database", async () => {
  await withScratch(async (home) => {
    expect(await readSession(home, ID)).toBeUndefined();
    expect(files(home, ID)).toEqual([]);

    const path = placeFixture(home, ID);

    expect(await readSession(home, OTHER)).toBeUndefined();
    expect(files(home, OTHER)).toEqual([]);
    expect((await readSession(home, ID))?.trajectory.trajectories).toHaveLength(1);
    expect(files(home, ID)).toEqual([path]);
  });
});

test("a database that is there and is not a conversation store is raised from read, never answered as none yet: the control for absence", async () => {
  await withScratch(async (home) => {
    const path = locate(home, OTHER);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not a database");

    await expect(readSession(home, OTHER)).rejects.toThrow();
  });
});

test("pick names the one conversation a home holds by its id, and a home the harness has made no directory in yet holds none", async () => {
  await withScratch((home) => {
    expect(() => pick(home)).toThrow("no conversation to pick");

    placeFixture(home, ID);

    expect(pick(home)).toBe(ID);
  });
});
