// Picking the wrong rollout would convert or resume another thread without a word: the id must select among
// several, one alone must be found without an id, and more than one without an id must stop and say so. An id
// with no rollout must locate to a path that is not there, since the launcher's seed and the profile build's
// snapshot before a first turn test the located path's existence, as they do for every store.
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { lay, locate } from "../../../../src/harnesses/codex/session/locate.ts";
import { readSession } from "../../../../src/harnesses/codex/session/read.ts";
import { FIXTURES } from "../harness/fixtures.ts";

const FIRST = "00000000-0000-4000-8000-000000000001";
const SECOND = "00000000-0000-4000-8000-000000000002";
const UNKNOWN = "00000000-0000-4000-8000-000000000009";

// A home with one rollout per id, owned by the scope that runs `run`: made inside it and removed on every exit,
// so a failed file write leaves nothing behind.
function withHome<T>(ids: readonly string[], run: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "verbatim-codex-locate-"));
  try {
    for (const [index, id] of ids.entries()) {
      const day = join(home, "sessions", "2026", "03", `0${index + 1}`);
      mkdirSync(day, { recursive: true });
      writeFileSync(join(day, `rollout-2026-03-0${index + 1}T09-00-00-${id}.jsonl`), "");
      writeFileSync(join(day, "notes.txt"), "");
    }

    return run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("an id selects its rollout among several, by the id in the file name; an id with none locates to the absent path its seed would take", () => {
  withHome([FIRST, SECOND], (home) => {
    expect(locate(home, SECOND)).toBe(
      join(home, "sessions", "2026", "03", "02", `rollout-2026-03-02T09-00-00-${SECOND}.jsonl`),
    );

    const absent = locate(home, UNKNOWN);
    expect(existsSync(absent)).toBe(false);
  });
});

test("without an id, one rollout is found and two are refused with the count", () => {
  withHome([FIRST], (one) => {
    withHome([FIRST, SECOND], (two) => {
      expect(locate(one)).toContain(FIRST);
      expect(() => locate(two)).toThrow("2 rollouts under");
      expect(() => locate(join(one, "sessions", "2026"))).toThrow();
    });
  });
});

// A dropped rollout keeps its own name and day when the name is a rollout name carrying its id; a copy under any
// other name lands under the UTC day of its session_meta timestamp with a fresh name, and `pick` finds either.
test("lay puts a raw rollout under its own day and name, or freshly named under its session_meta day (an unlistable name included), where pick and read find it; a file with no session_meta or a non-UUID id is refused", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lay-"));
  const named = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), named);
  const kept = join(scratch.path, "kept");
  const fresh = join(scratch.path, "fresh");

  await lay(named, kept);
  await lay(join(FIXTURES, "text-turn.jsonl"), fresh);

  expect(locate(kept)).toBe(join(kept, "sessions", "2026", "03", "05", basename(named)));
  expect(locate(fresh)).toBe(
    join(fresh, "sessions", "2026", "03", "04", `rollout-2026-03-04T09-00-00-${FIRST}.jsonl`),
  );
  const read = await readSession(fresh, FIRST);
  expect(read?.trajectory.trajectories[0]?.steps.length).toBeGreaterThan(0);

  const unlistable = join(scratch.path, `rollout-2026-03-05T10-00-60-${FIRST}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), unlistable);
  const relisted = join(scratch.path, "relisted");
  await lay(unlistable, relisted);
  expect(locate(relisted)).toBe(
    join(relisted, "sessions", "2026", "03", "04", `rollout-2026-03-04T09-00-00-${FIRST}.jsonl`),
  );

  const misnamed = join(scratch.path, "misnamed.jsonl");
  writeFileSync(
    misnamed,
    `${JSON.stringify({
      timestamp: "2026-03-04T09:00:00.000Z",
      ordinal: 0,
      type: "session_meta",
      payload: { id: "example", timestamp: "2026-03-04T09:00:00.000Z" },
    })}\n`,
  );
  await expect(lay(misnamed, join(scratch.path, "misnamed-home"))).rejects.toThrow("no UUID");

  const bare = join(scratch.path, "notes.jsonl");
  writeFileSync(bare, '{"timestamp":"2026-03-04T09:00:00.000Z","type":"event_msg","payload":{}}\n');
  await expect(lay(bare, join(scratch.path, "bare"))).rejects.toThrow("session_meta");
  expect(existsSync(join(scratch.path, "bare", "sessions"))).toBe(false);
});

// A reverted session's history continues from another rollout, which lay does not follow: laying its own file
// alone would read back a session short of the turns it kept, so both marks of one are refused before anything lands.
test("lay refuses a reverted session's rollout by its name's rollout id and by its session_meta's history_base, and lays nothing", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-reverted-"));
  const byName = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}_${SECOND}.jsonl`);
  copyFileSync(join(FIXTURES, "text-turn.jsonl"), byName);
  const byMeta = join(scratch.path, `rollout-2026-03-05T10-00-00-${FIRST}.jsonl`);
  writeFileSync(
    byMeta,
    `${JSON.stringify({
      timestamp: "2026-03-05T10:00:00.000Z",
      type: "session_meta",
      payload: {
        id: FIRST,
        timestamp: "2026-03-05T10:00:00.000Z",
        history_base: { rollout_id: SECOND, ordinal: 2 },
      },
    })}\n`,
  );

  await expect(lay(byName, join(scratch.path, "by-name"))).rejects.toThrow("rollout id after");
  await expect(lay(byMeta, join(scratch.path, "by-meta"))).rejects.toThrow("history_base");
  expect(existsSync(join(scratch.path, "by-name", "sessions"))).toBe(false);
  expect(existsSync(join(scratch.path, "by-meta", "sessions"))).toBe(false);
});
