// The store members the core calls by id alone: an id minted outside the locator's grammar, a read that threw for
// a session the harness has not written instead of saying none yet, a file list for a session that is not there,
// a file at the session's place that is no session passing as none yet, or a pick of the wrong session would each
// break the probe before its first turn.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SESSION_ID_GRAMMAR } from "../../../../src/harnesses/example/harness/records.ts";
import { files, locate, mint, pick } from "../../../../src/harnesses/example/session/locate.ts";
import { readSession } from "../../../../src/harnesses/example/session/read.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { exampleProfile, SESSION_ID, sessionWith } from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

const STEPS = [{ source: "user", content: [{ type: "text", text: "Hello." }] }] as const;

test("mint gives an id the locator accepts, a different one each time", () => {
  const first = mint();

  expect(first).toMatch(SESSION_ID_GRAMMAR);
  expect(() => locate("/some/home", first)).not.toThrow();
  expect(mint()).not.toBe(first);
});

test("an unwritten session reads as none yet with no files; once written it reads back and names its one file", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-identity-test-"));
  const target = {
    home: join(scratch.path, "home"),
    userHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };

  expect(await readSession(target.home, SESSION_ID)).toBeUndefined();
  expect(files(target.home, SESSION_ID)).toEqual([]);

  await write(sessionWith(STEPS), exampleProfile(), target);

  expect((await readSession(target.home, SESSION_ID))?.trajectory.trajectories[0]?.steps).toEqual(
    STEPS,
  );
  expect(files(target.home, SESSION_ID)).toEqual([locate(target.home, SESSION_ID)]);
});

test("a file at the session's place that is no session file is refused by name, not read as none yet", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-identity-test-"));
  const home = join(scratch.path, "home");
  const path = locate(home, SESSION_ID);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "not a session\n");

  await expect(readSession(home, SESSION_ID)).rejects.toThrow(
    `${path} is not an example session file`,
  );
  expect(files(home, SESSION_ID)).toEqual([path]);
});

test("pick names the written session's id and refuses an empty home", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-identity-test-"));
  const target = {
    home: join(scratch.path, "home"),
    userHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };

  expect(() => pick(target.home)).toThrow("no example session under");

  await write(sessionWith(STEPS), exampleProfile(), target);

  expect(pick(target.home)).toBe(SESSION_ID);
});
