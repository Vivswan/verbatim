// A private temp root for one test: TMPDIR points at it while it lives, so every mkdtemp a command or helper
// makes lands inside and what it leaves is countable; disposal restores TMPDIR (by deletion when it was unset,
// since assigning undefined would set the string "undefined") and removes the root.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A scratch root that is TMPDIR until disposed. */
export interface TmpRoot extends Disposable {
  readonly path: string;

  /** What is under the root right now, sorted. */
  entries(): string[];
}

/** Make the root and point TMPDIR at it. */
export function tmpRoot(prefix: string): TmpRoot {
  const previous = process.env.TMPDIR;
  const path = mkdtempSync(join(tmpdir(), prefix));
  process.env.TMPDIR = path;

  return {
    path,
    entries: () => readdirSync(path).sort(),
    [Symbol.dispose]: () => {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(path, { recursive: true, force: true });
    },
  };
}
