// The store members the core calls by id alone: a conversation id minted outside the store's grammar, a read that
// threw for a conversation the harness has not written instead of saying none yet, a file list naming a database
// that is not there, or a pick among several would each break the probe before its first turn. The registry test
// holds the lines every plug-in keeps (a fresh id each mint, none yet in an empty home); here the harness's own
// grammar and a home with another conversation in it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { validate, version } from "uuid";
import { CONVERSATION_ID_GRAMMAR } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { files, locate, pick } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { readSession } from "../../../../src/harnesses/antigravity/session/read.ts";
import { mint } from "../../../../src/harnesses/antigravity/session/write.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { CONVERSATION, withScratch } from "./shared.ts";

setDefaultTimeout(STORE_CAP);

const ID = "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0";
const OTHER = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1";

// The fixture conversation built where the locator places `id` under the home.
function placeFixture(home: string, id: string): string {
  const path = locate(home, id);
  mkdirSync(dirname(path), { recursive: true });
  buildFixture(CONVERSATION, path);

  return path;
}

test("mint gives a conversation id in the store's grammar", () => {
  const id = mint();

  expect(validate(id)).toBe(true);
  expect(version(id)).toBe(4);
  expect(id).toMatch(CONVERSATION_ID_GRAMMAR);
});

test("an unwritten conversation beside another reads as none yet with no files; the fixture reads back and names its database", async () => {
  await withScratch(async (home) => {
    const path = placeFixture(home, ID);

    expect(await readSession(home, OTHER)).toBeUndefined();
    expect(files(home, OTHER)).toEqual([]);
    expect((await readSession(home, ID))?.trajectory.trajectories).toHaveLength(1);
    expect(files(home, ID)).toEqual([path]);

    // The WAL sidecars a running process holds its rows in come with the database while they stand.
    writeFileSync(`${path}-wal`, "");
    writeFileSync(`${path}-shm`, "");
    expect(files(home, ID)).toEqual([path, `${path}-wal`, `${path}-shm`]);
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
