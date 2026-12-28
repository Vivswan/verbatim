// Picking the wrong rollout would convert or resume another thread without a word: the id must select among
// several, one alone must be found without an id, and more than one without an id must stop and say so.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locate } from "../../../../src/harnesses/codex/session/locate.ts";

const FIRST = "00000000-0000-4000-8000-000000000001";
const SECOND = "00000000-0000-4000-8000-000000000002";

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

test("an id selects its rollout among several, by the id in the file name", () => {
  withHome([FIRST, SECOND], (home) => {
    expect(locate(home, SECOND)).toBe(
      join(home, "sessions", "2026", "03", "02", `rollout-2026-03-02T09-00-00-${SECOND}.jsonl`),
    );
    expect(() => locate(home, "00000000-0000-4000-8000-000000000009")).toThrow(
      "no rollout for thread",
    );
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
