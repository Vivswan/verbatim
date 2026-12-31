// The settings stage reads every change from the control as a candidate's effect, and a run writes under the
// sandbox as it goes: a session, a directory at a path a laid value named. Left there, what one run wrote would read
// as the next candidate's effect in whichever scope the sandbox served. So the roots a run can write under are kept
// as laid and put back before every run.

import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tempRoot } from "../../../shared/temp.ts";

/** The laid state of a sandbox's writable roots: `restore` puts every root back as laid; disposing removes the kept copy. */
export interface LaidState extends Disposable {
  restore(): void;
}

// How a root is copied there and back: as a tree, links as links spelled as they are, times kept, so the copy is
// the laid root and nothing a run reads tells the two apart.
const AS_LAID = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true } as const;

/**
 * `roots`, each an existing directory, as they stand now, kept under a temp root of their own.
 *
 * @throws {Error} a root cannot be copied
 */
export function laidState(roots: readonly string[]): LaidState {
  const kept = tempRoot("verbatim-laid-");
  const copies = roots.map((root, index) => ({ root, copy: join(kept.path, String(index)) }));
  try {
    for (const { root, copy } of copies) cpSync(root, copy, AS_LAID);
  } catch (error) {
    kept[Symbol.dispose]();
    throw error;
  }

  return {
    restore(): void {
      for (const { root, copy } of copies) {
        rmSync(root, { recursive: true, force: true });
        cpSync(copy, root, AS_LAID);
      }
    },
    [Symbol.dispose](): void {
      kept[Symbol.dispose]();
    },
  };
}
