// What the sandbox tests share: a TMPDIR scope that makes "nothing left behind" a readable fact, the scratch
// folder being empty once the code under test has disposed its tree, and the one measurement of whether the fence
// auto picks here shows a tree at a claim. A plain scratch directory is `mkdtempDisposableSync`, which both
// runtimes supply.

import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Binary } from "../../../src/harnesses/contract/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { mountsFor } from "../../../src/sandbox/process/run.ts";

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

/** The claim the tests of a claimed workspace ask for: a path under an entry every host has, which no test machine is expected to hold. */
export const CLAIM = "/home/example/project";

/** The measurement: whether the fence auto picks here shows a tree at `at`, which fence, and the skip reason when not. */
export interface MeasuredClaim {
  readonly at: string;
  readonly placed: boolean;
  readonly fence: string;
  readonly tool: string;
  readonly skipped: string;
}

/** Measure once per file whether the fence auto picks here shows a tree at `at` for a run of `binary`; every case then runs or skips on it. */
export async function measuredClaim(at: string, binary: Binary): Promise<MeasuredClaim> {
  const picked = await pickFence("auto", () => {}, {
    at,
    mounts: (root) => mountsFor(root, binary),
  });
  const { placing, backend } = picked;
  if (placing === undefined) throw new Error(`the pick answered no claim at ${at}`);

  const placed = placing.placed;
  const reason = placing.placed ? "" : placing.reason;

  return {
    at,
    placed,
    fence: backend.name,
    tool: backend.tool,
    skipped: placed ? "" : ` (skipped: ${backend.name} shows no tree at ${at}: ${reason})`,
  };
}
