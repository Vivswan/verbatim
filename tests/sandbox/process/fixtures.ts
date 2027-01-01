// What the sandbox tests share: the claim the tests of a claimed workspace ask for, the trajectory that records it,
// and the one measurement of whether the fence auto picks here shows a tree at the claim, or refuses it for a
// reason the host gave, a layered removal its overlay refuses among them, read as the fence tests read it. The TMPDIR scope that makes "nothing left behind" a readable fact is
// tests/helpers/host/env.ts's; a plain scratch directory is `mkdtempDisposableSync`, which both runtimes supply.

import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writable } from "empathic/access";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { AUTO_ORDER, firstWorking } from "../../../src/sandbox/fence/select/pick.ts";
import { planFor } from "../../../src/sandbox/fence/select/plan.ts";
import type {
  FailedFence,
  FenceBackend,
  FenceProbe,
  PlacedWorkspace,
} from "../../../src/sandbox/fence/select/records.ts";
import { runtimeRoot } from "../../../src/sandbox/process/home.ts";
import { mountsFor } from "../../../src/sandbox/process/run.ts";
import { withRecordedCwd } from "../../harnesses/example/harness/fixtures.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { overlayReading, refusedRemoval, TEMP } from "../fence/backends/fixtures.ts";

/** The claim the tests of a claimed workspace ask for: a path under an entry every host has, which no test machine is expected to hold. */
export const CLAIM = "/home/example/project";

/** The kinds of failure a host gives: nothing to run, or a control it would not give what it needs. A claim with no plan, or a control that broke, is a reading to investigate, never a host's refusal. */
export const HOST_REFUSALS: ReadonlySet<FailedFence["kind"]> = new Set(["absent", "refused"]);

/** Whether a claim beside the temp directory is one the plan holds at all: a temp directory under an entry the host's root provides (/dev/shm, /run) leaves the link cases nothing to show, and they skip by name. */
export const CLAIMABLE = !(
  "refused" in
  planFor({
    at: join(realpathSync(tmpdir()), "example", "project"),
    workspace: { kind: "bind", tree: join(realpathSync(tmpdir()), "example", "tree") },
    root: join(realpathSync(tmpdir()), "example", "root"),
    needed: [],
    readOnly: [],
    searched: [],
    configured: [],
    fresh: [],
  })
);

/** A writable directory under another top-level entry than the temp directory's, one bwrap remakes (`--dev`): Linux's shared-memory tmpfs; none on a host without one, which has no such case to show. */
export const OUTSIDE_ENTRY = ["/dev/shm"].find(writable);

/** The fence auto picks here shows a tree at the claim: which fence, and its tool. */
interface ClaimShown {
  readonly placed: true;
  readonly fence: string;
  readonly tool: string;
}

/** No fence here shows a tree at the claim: every backend's probe, each failed by a reason the host gave. */
interface ClaimRefused {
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

// The probes no host gave, a working backend after them or not: a broken control or a claim with no plan. A
// layered probe broken at the placement control's own removal is the host's where the backend's overlay, measured
// apart under `scratch`, takes the mount and refuses the removal by the same code (the fence tests read it so).
async function unmeasured(
  probes: readonly FenceProbe[],
  workspace: PlacedWorkspace,
  candidates: readonly FenceBackend[],
  scratch: string,
): Promise<FailedFence[]> {
  const raised: FailedFence[] = [];
  for (const probe of probes) {
    if (probe.works || HOST_REFUSALS.has(probe.kind)) continue;
    const backend = candidates.find(
      (each) => each.name === probe.fence && each.tool === probe.tool,
    );
    if (workspace.kind === "overlay" && probe.kind === "broken" && backend !== undefined) {
      const under = join(scratch, probe.tool);
      mkdirSync(under);
      if (refusedRemoval(probe, await overlayReading(backend, under))) continue;
    }
    raised.push(probe);
  }

  return raised;
}

/**
 * Measure whether the fence auto picks here (or the `candidates` given, in a test of the measurement) shows a tree
 * at `at` for a run of `binary`, the sandbox's own tree bound there or the caller's directory `workspace` names
 * layered under an upper, or refuses it for reasons the host gave; the test that needs auto then runs the branch
 * the measurement names, and never skips.
 *
 * @throws {Error} a backend failed for a reason the host did not give (the claim has no plan, a control broke apart from the host's refusal of a layered removal), whatever came after it: a reading to investigate
 */
export async function measuredClaim(
  at: string,
  binary: Binary,
  workspace: PlacedWorkspace,
  candidates: readonly FenceBackend[] = AUTO_ORDER,
): Promise<MeasuredClaim> {
  using runtime = runtimeRoot();
  using scratch = mkdtempDisposableSync(join(TEMP, "verbatim-measured-claim-"));
  const placing = {
    at,
    workspace,
    mounts: (root: string) => mountsFor(root, runtime.path, binary, []),
  };
  const found = await firstWorking(candidates, { placing });
  const raised = await unmeasured(found.probes, workspace, candidates, scratch.path);
  if (raised.length > 0) {
    const listed = raised.map((p) => `${p.fence} (${p.tool}) ${p.kind}: ${p.reason}`).join("\n  ");
    throw new Error(`a probe at ${at} failed for a reason the host did not give:\n  ${listed}`);
  }

  if (found.working !== undefined) {
    return { placed: true, fence: found.working.name, tool: found.working.tool };
  }

  return { placed: false, probes: found.probes };
}
