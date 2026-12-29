// The store members the core calls by id alone: a thread id minted outside the rollout name's grammar, a read
// that threw for a thread the harness has not written instead of saying none yet, a file list naming a rollout
// that is not there, or a pick among several would each break the probe before its first turn.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validate, version } from "uuid";
import { ROLLOUT_FILE_NAME } from "../../../../src/harnesses/codex/harness/records.ts";
import { files, pick } from "../../../../src/harnesses/codex/session/locate.ts";
import { readSession } from "../../../../src/harnesses/codex/session/read.ts";
import { mint } from "../../../../src/harnesses/codex/session/write.ts";

const FIXTURE = resolve(import.meta.dir, "../../../fixtures/sessions/codex/text-turn.jsonl");
const OTHER = "00000000-0000-4000-8000-000000000002";

/** The fixture rollout placed under `home` by the thread id its session_meta line carries. */
function placeRollout(home: string): { id: string; path: string } {
  const text = readFileSync(FIXTURE, "utf8");
  const meta = JSON.parse(text.split("\n")[0] ?? "{}") as { payload: { id: string } };
  const day = join(home, "sessions", "2026", "03", "04");
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-2026-03-04T09-00-00-${meta.payload.id}.jsonl`);
  writeFileSync(path, text);

  return { id: meta.payload.id, path };
}

test("mint gives a thread id in the rollout name's grammar, a different one each time", () => {
  const first = mint();

  expect(validate(first)).toBe(true);
  expect(version(first)).toBe(4);
  expect(`rollout-2026-03-04T09-00-00-${first}.jsonl`).toMatch(ROLLOUT_FILE_NAME);
  expect(mint()).not.toBe(first);
});

test("an unwritten thread reads as none yet with no files, in an empty home and beside another thread; the fixture thread reads back and names its rollout", async () => {
  using empty = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-identity-"));
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-identity-"));
  const { id, path } = placeRollout(home.path);

  expect(await readSession(empty.path, OTHER)).toBeUndefined();
  expect(files(empty.path, OTHER)).toEqual([]);
  expect(await readSession(home.path, OTHER)).toBeUndefined();
  expect(files(home.path, OTHER)).toEqual([]);
  expect((await readSession(home.path, id))?.trajectory.trajectories[0]?.trajectory_id).toBe(id);
  expect(files(home.path, id)).toEqual([path]);
});

test("pick names the one thread a home holds by its id, not its path, and refuses an empty home", () => {
  using one = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-identity-"));
  using empty = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-identity-"));
  const { id } = placeRollout(one.path);

  expect(pick(one.path)).toBe(id);
  expect(() => pick(empty.path)).toThrow("no rollout under");
});

test("a rollout that is there and is not one this version writes is raised from read, never answered as none yet: the control for absence", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-identity-"));
  const day = join(home.path, "sessions", "2026", "03", "04");
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-2026-03-04T09-00-00-${OTHER}.jsonl`), "not a rollout\n");

  await expect(readSession(home.path, OTHER)).rejects.toThrow();
});
