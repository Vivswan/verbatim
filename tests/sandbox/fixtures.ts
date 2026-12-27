// What the sandbox tests share: a TMPDIR scope that makes "nothing left behind" a readable fact, the scratch
// folder being empty once the code under test has disposed its tree. A plain scratch directory is
// `mkdtempDisposableSync`, which both runtimes supply.

import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A TMPDIR pointed at a fresh scratch folder; `leftovers` is what the code under test left there. */
export interface TmpdirScope extends Disposable {
  readonly path: string;
  leftovers(): readonly string[];
}

/** Point TMPDIR at a fresh scratch folder until the scope ends, then put it back and remove the folder. */
export function tmpdirScope(prefix: string): TmpdirScope {
  const previous = process.env.TMPDIR;
  const scratch = mkdtempDisposableSync(join(tmpdir(), prefix));
  process.env.TMPDIR = scratch.path;

  return {
    path: scratch.path,
    leftovers: () => readdirSync(scratch.path),
    [Symbol.dispose]: () => {
      if (previous === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = previous;
      }

      scratch[Symbol.dispose]();
    },
  };
}
