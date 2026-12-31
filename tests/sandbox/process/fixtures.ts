// What the sandbox tests share: the claim the tests of a claimed workspace ask for, the trajectory that records it,
// and the one measurement of whether the fence auto picks here shows a tree at the claim, or refuses it for a
// reason the host gave. The TMPDIR scope that makes "nothing left behind" a readable fact is
// tests/helpers/host/env.ts's; a plain scratch directory is `mkdtempDisposableSync`, which both runtimes supply.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { AUTO_ORDER, firstWorking } from "../../../src/sandbox/fence/select/pick.ts";
import type {
  FailedFence,
  FenceBackend,
  FenceProbe,
} from "../../../src/sandbox/fence/select/records.ts";
import { runtimeRoot } from "../../../src/sandbox/process/home.ts";
import { mountsFor } from "../../../src/sandbox/process/run.ts";
import { withRecordedCwd } from "../../harnesses/example/harness/fixtures.ts";
import { atifText } from "../../helpers/atif/text.ts";

/** The claim the tests of a claimed workspace ask for: a path under an entry every host has, which no test machine is expected to hold. */
export const CLAIM = "/home/example/project";

/** The kinds of failure a host gives: nothing to run, or a control it would not give what it needs. A claim with no plan, or a control that broke, is a reading to investigate, never a host's refusal. */
export const HOST_REFUSALS: ReadonlySet<FailedFence["kind"]> = new Set(["absent", "refused"]);

/** The fence auto picks here shows a tree at the claim: which fence, and its tool. */
export interface ClaimShown {
  readonly placed: true;
  readonly fence: string;
  readonly tool: string;
}

/** No fence here shows a tree at the claim: every backend's probe, each failed by a reason the host gave. */
export interface ClaimRefused {
  readonly placed: false;
  readonly probes: readonly FailedFence[];
}

/** The measurement: whether the fence auto picks here shows a tree at the claim, or refuses it for a reason the host gave. */
export type MeasuredClaim = ClaimShown | ClaimRefused;

/** The fresh member `fresh` with the claim recorded as its cwd, written as `claiming.atif.jsonl` under `dir`. */
export async function claimingAtif(fresh: string, dir: string): Promise<string> {
  const path = join(dir, "claiming.atif.jsonl");
  const recorded = withRecordedCwd((await readAtifFile(fresh)).document, CLAIM);
  await writeFile(path, atifText(recorded));

  return path;
}

/** The shape a refusal's probes must match: each backend, its tool, and the kind of its failure, as measured. */
export function failedAs(
  probes: readonly FailedFence[],
): readonly Pick<FailedFence, "fence" | "tool" | "works" | "kind">[] {
  return probes.map(({ fence, tool, works, kind }) => ({ fence, tool, works, kind }));
}

// The probes no host gave, a working backend after them or not: a broken control or a claim with no plan.
function unmeasured(probes: readonly FenceProbe[]): FailedFence[] {
  return probes.flatMap((probe) => (probe.works || HOST_REFUSALS.has(probe.kind) ? [] : [probe]));
}

/**
 * Measure whether the fence auto picks here (or the `candidates` given, in a test of the measurement) shows a tree
 * at `at` for a run of `binary`, or refuses it for reasons the host gave; the test that needs auto then runs the
 * branch the measurement names, and never skips.
 *
 * @throws {Error} a backend failed for a reason the host did not give (the claim has no plan, a control broke), whatever came after it: a reading to investigate
 */
export async function measuredClaim(
  at: string,
  binary: Binary,
  candidates: readonly FenceBackend[] = AUTO_ORDER,
): Promise<MeasuredClaim> {
  using runtime = runtimeRoot();
  const placing = { at, mounts: (root: string) => mountsFor(root, runtime.path, binary, []) };
  const found = await firstWorking(candidates, placing);
  const raised = unmeasured(found.probes);
  if (raised.length > 0) {
    const listed = raised.map((p) => `${p.fence} (${p.tool}) ${p.kind}: ${p.reason}`).join("\n  ");
    throw new Error(`a probe at ${at} failed for a reason the host did not give:\n  ${listed}`);
  }

  if (found.working !== undefined) {
    return { placed: true, fence: found.working.name, tool: found.working.tool };
  }

  return { placed: false, probes: found.probes };
}
