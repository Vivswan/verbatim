// Where a session is found under a home: the one session with or without its id, two with the id alone, the
// folder name's cut and suffix for two workspaces alike in their first characters, and a session asked for before
// the harness wrote it, which is none and so are its files, never a path that does not exist.

import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  files,
  locate,
  sessionPath,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import { FULL_HOME, FULL_SESSION, SESSION_ID, withScratch } from "../harness/fixtures.ts";
import { OTHER_ID, row, withSession } from "../harness/lines.ts";

test("the one session in a home is located with or without its id; an id not written yet is none; two need the id; none is an error", async () => {
  expect(locate(FULL_HOME)).toBe(FULL_SESSION);
  expect(locate(FULL_HOME, SESSION_ID)).toBe(FULL_SESSION);
  expect(locate(FULL_HOME, OTHER_ID)).toBeUndefined();
  await withSession([row({})], (path) => {
    const home = join(path, "..", "..", "..");
    mkdirSync(join(home, "projects", "-other-work"), { recursive: true });
    writeFileSync(
      join(home, "projects", "-other-work", `${SESSION_ID}.jsonl`),
      `${row({ sessionId: SESSION_ID })}\n`,
    );
    expect(() => locate(home)).toThrow(/2 sessions.*--id/);
    expect(locate(home, SESSION_ID)).toEndWith(`-other-work/${SESSION_ID}.jsonl`);
  });
  await withScratch((empty) => {
    expect(() => locate(empty)).toThrow(/no session under/);
  });
});

test("two workspaces alike in their first 200 converted characters get session folders with the same cut and a suffix of their own", () => {
  const home = "/home/example/.claude";
  const one = `/home/example/${"w".repeat(230)}`;
  const other = `/home/example/${"w".repeat(229)}x`;
  const folder = (workspace: string): string =>
    basename(dirname(sessionPath(home, workspace, SESSION_ID)));
  const [first, second] = [folder(one), folder(other)];
  expect(first.slice(0, 201)).toBe(`${one.replace(/[^A-Za-z0-9]/g, "-").slice(0, 200)}-`);
  expect(second.slice(0, 201)).toBe(first.slice(0, 201));
  expect(second).not.toBe(first);
  expect(sessionPath(home, "/home/example/project", SESSION_ID)).toBe(
    `${home}/projects/-home-example-project/${SESSION_ID}.jsonl`,
  );
});

// The probe runner and `from` ask for a session by id before the harness has written it; a path that does not exist
// stood in for none and left the two readings apart.
test("a session asked for before the harness wrote it is none, and so are its files", async () => {
  await withScratch((home) => {
    expect(locate(home, OTHER_ID)).toBeUndefined();
    expect(files(home, OTHER_ID)).toEqual([]);
  });
});
