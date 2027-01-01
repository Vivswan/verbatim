// The sandbox a check derives in, laid from a caller's placement as the opener lays one under bwrap: the launch's
// walk first, as captureLive runs it, so a workspace it refuses lays nothing; then the home's listed paths laid and
// what the opener decides once per sandbox (the fence's mounts, the caller's tree bound at the claimed workspace as
// the lower of the run's overlay, the roots the launch declared bound by the plan, the placement carrying that
// plan's view). The temp tree is owned by a stack until the result takes it, so a failure on the way leaves nothing
// behind.

import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { ancestorSkillRoots } from "../../../../src/harnesses/opencode/discovery/discovery.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import type { FenceBackend } from "../../../../src/sandbox/fence/select/records.ts";
import { makeHome, sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
import { layoutOf, placementLayout } from "../../../../src/sandbox/process/placement.ts";
import type { SandboxWorkspace } from "../../../../src/sandbox/process/records.ts";
import { openedOf } from "../../../../src/sandbox/process/run.ts";

/** A sandbox laid from a caller's placement: the placement a derive there reads, and the sandbox's root. */
export interface Laid extends AsyncDisposable {
  readonly placement: Placement;
  readonly root: string;
}

/**
 * The sandbox laid from `caller`, claiming the workspace (the caller's tree bound at it under the run's upper, the
 * plan showing it there) or not (the run in the sandbox's own empty tree, no plan), under `backend` (bwrap, the
 * fence binding over this host, unless one is named).
 *
 * @throws {Error} the launch's walk refuses the workspace, or the plan refuses the claim
 */
export async function laySandbox(
  caller: Placement,
  claimed = true,
  backend: FenceBackend = bwrap,
): Promise<Laid> {
  const declared = claimed ? ancestorSkillRoots(caller) : [];
  await using stack = new AsyncDisposableStack();
  const files = await placementLayout(harness, caller);
  const workspace: SandboxWorkspace = claimed
    ? { kind: "bound", tree: caller.tree, claim: caller.workspace, files }
    : { kind: "laid", files };
  const laid = stack.use(
    await makeHome(layoutOf(harness, caller), harness.launch.homeUnder, workspace),
  );
  const opened = openedOf(
    backend,
    laid.paths,
    { path: process.execPath, version: "0.0.0" },
    declared,
    workspace,
  );

  const kept = stack.move();

  return {
    placement: sandboxPlacement(opened.paths),
    root: laid.paths.root,
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}
