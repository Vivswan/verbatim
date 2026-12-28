// Picking the wrong rollout would convert or resume another thread without a word: the id must select among
// several, one alone must be found without an id, and more than one without an id must stop and say so. An id
// with no rollout must locate to a path that is not there, since the launcher's seed and the profile build's
// snapshot before a first turn test the located path's existence, as they do for every store.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locate } from "../../../../src/harnesses/codex/session/locate.ts";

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
