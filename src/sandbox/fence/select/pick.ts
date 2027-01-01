// Which fence a run goes through. A named backend is probed and refused when its network control fails; `auto`
// takes the first of bwrap, unshare, the container runtimes whose control passes, else none with a notice naming
// each failure. The controls are the shipped scripts run inside the backend, never the backend's own word. A run
// that claims a path asks a second control of each backend, that it shows a tree at that path as the plan says,
// and a backend failing it fails its probe: `auto` takes the first passing both, and with none left the run is
// refused naming every backend's reason, never run in another tree; none shows no tree at a claim, so a claim
// under it is refused.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { parsedObject } from "../../../shared/json.ts";
import { rootRelease, tempRoot } from "../../../shared/temp.ts";
import {
  firstLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "../../process/util.ts";
import { bwrap } from "../backends/bwrap.ts";
import { containers } from "../backends/container.ts";
import { NONE_NOTICE, NONE_UNPLACED, none } from "../backends/none.ts";
import { unshare } from "../backends/unshare.ts";
import { describeCheck, fenceHolds, parseNetworkCheck } from "../control/network.ts";
import {
  parsePlacementReading,
  placementMismatch,
  REMOVED_TEXT,
  SHOWN_TEXT,
  TREE_FILES,
  treeMismatch,
} from "../control/placement.ts";
import { onOneLine, planFor, shownAs, treesFor } from "./plan.ts";
import {
  type Asking,
  BINDINGS,
  type FailedFence,
  type FailureKind,
  type FenceBackend,
  type FenceChoice,
  type FenceMounts,
  type FenceProbe,
  type FirstWorking,
  NoFenceError,
  type PickedFence,
  type Placing,
  type RootPlan,
} from "./records.ts";

/** The backends `auto` tries, in order: bwrap, unshare, then the container runtimes. */
export const AUTO_ORDER: readonly FenceBackend[] = [bwrap, unshare, ...containers];
const PLACEMENT_PREFIX = "verbatim-placement-";
const TREE_DIR = "tree";
const MARKER_FILE = "marker";
const MARKER_TEXT = "placed\n";

interface Failure {
  readonly kind: FailureKind;
  readonly reason: string;
}

function failed(backend: FenceBackend, kind: FailureKind, reason: string): FailedFence {
  return { fence: backend.name, tool: backend.tool, works: false, kind, reason };
}

function reasons(probes: readonly FailedFence[]): string {
  return probes.map((probe) => `${probe.fence} (${probe.tool}): ${probe.reason}`).join("; ");
}

// A control's diagnostic comes back in the refusal, and GAPS names util-linux's `bind / failed`, so the controls
// run in the C locale on every host; a run through the fence keeps the caller's environment.
function controlEnv(): Readonly<Record<string, string | undefined>> {
  return { ...process.env, LC_ALL: "C" };
}

// The control run inside the backend under the plan, and what it says: the reading's mismatch, the host tree's
// after it, or nothing when both hold. A control that cannot start, its command included, is a failure with the
// reason, never a throw.
async function controlled(
  backend: FenceBackend,
  placing: Placing,
  planned: RootPlan,
  tree: string,
  marker: string,
  mounts: FenceMounts,
): Promise<Failure | undefined> {
  let argv: readonly string[];
  try {
    argv = backend.wrap({
      script: shippedScript(SANDBOX_SCRIPTS.place),
      args: [marker],
      cwd: placing.at,
      plan: planned,
      mounts,
    });
  } catch (error) {
    return { kind: "no-plan", reason: messageOf(error) };
  }
  let result: Awaited<ReturnType<typeof runCollected>>;
  try {
    result = await runCollected(argv, { cwd: tree, env: controlEnv() });
  } catch (error) {
    const detail = firstLine(messageOf(error));
    return {
      kind: "broken",
      reason: `the ${backend.name} fence could not start its placement control: ${detail}`,
    };
  }
  if (result.code !== 0) {
    const detail = firstLine(result.stderr);
    return {
      kind: backend.exited(result.code),
      reason: `the ${backend.name} fence could not show a tree at ${placing.at} (exit ${result.code}): ${detail}`,
    };
  }

  const reading = parsePlacementReading(parsedObject(result.stdout));
  if (reading === undefined) {
    const detail = firstLine(result.stdout);
    return {
      kind: "broken",
      reason: `the control under ${backend.tool} wrote no placement reading: ${detail}`,
    };
  }

  const mismatch =
    placementMismatch(reading, { at: placing.at, marker: MARKER_TEXT }) ??
    treeMismatch(tree, placing.workspace.kind);

  return mismatch === undefined
    ? undefined
    : { kind: "broken", reason: `under ${backend.tool}, ${mismatch}` };
}

// The plan for `input`, or its refusal; a plan that could not read this host (its view's walk refused) is a
// refusal by that reason, never a throw out of the pick.
function plannedOrRefused(input: Parameters<typeof planFor>[0]): ReturnType<typeof planFor> {
  try {
    return planFor(input);
  } catch (error) {
    return { refused: `the plan could not read this host: ${messageOf(error)}` };
  }
}

// What disposing `held` throws, in one line, or nothing.
function disposalFailure(held: Disposable): string | undefined {
  try {
    held[Symbol.dispose]();

    return undefined;
  } catch (error) {
    return firstLine(messageOf(error));
  }
}

// Why a backend shows no tree at the claim, in kind and in words, or nothing when its placement control passed. A
// fence that binds nothing has no plan; one binding over the host's tree needs the claim's entry to stand there; the
// rest is the control's word, run over a scratch root laid like a run's, since the plan binds the root back under
// the entry and the run reads its input under it, the bundle's mount point made where the run makes its own, the
// two planted files in the tree the control reads and writes. What the backend leaves under the plan's upper is
// released before the scratch goes, on a signal too, a failure there the probe's beside the control's own.
async function unplacedBy(backend: FenceBackend, placing: Placing): Promise<Failure | undefined> {
  const binding = BINDINGS[backend.name];
  if (binding === "none") return { kind: "no-plan", reason: NONE_UNPLACED };

  // The scratch root and, later, the release in one stack: disposed once on the control's path, inside its
  // diagnostic, and at the scope's end on every other path; a stack already disposed does nothing the second time,
  // whatever its first disposal threw (a work directory the release left root's), so nothing throws twice.
  using scratch = new DisposableStack();
  const root = scratch.use(tempRoot(PLACEMENT_PREFIX)).path;
  const tree = join(root, TREE_DIR);
  const marker = join(root, MARKER_FILE);
  mkdirSync(tree);
  writeFileSync(join(tree, TREE_FILES.shown), SHOWN_TEXT);
  writeFileSync(join(tree, TREE_FILES.removed), REMOVED_TEXT);
  writeFileSync(marker, MARKER_TEXT);
  const mounts = placing.mounts(root);
  mkdirSync(mounts.bundle.at, { recursive: true });
  const trees = treesFor(backend.name, mounts);
  // The control writes into its scratch tree, but the run shows the caller's own directory, or a tree laid under
  // its temp root, and mounts its own plan: that plan is judged first, configured paths included, and a plan that
  // refuses it refuses here, so the pick moves on, never the run. The control reads the tree and the marker alone,
  // and a configured path inside the caller's directory is carried by that directory's read-only bind, which the
  // scratch tree has no counterpart of, so a layered scratch plan is made with no configured path at all.
  const layered = placing.workspace.kind === "overlay";
  if (layered) {
    const own = plannedOrRefused({ at: placing.at, workspace: placing.workspace, root, ...trees });
    if ("refused" in own) return { kind: "no-plan", reason: own.refused };
  }
  const planned = plannedOrRefused({
    at: placing.at,
    workspace: shownAs(placing.workspace.kind, tree),
    root,
    ...(layered ? { ...trees, configured: [] } : trees),
  });
  if ("refused" in planned) return { kind: "no-plan", reason: planned.refused };
  if (binding === "host") {
    const entry = planned.entry;
    try {
      if (!isPresent(entry)) {
        return {
          kind: "no-plan",
          reason: `its top-level entry ${entry} does not exist on this host`,
        };
      }
    } catch (error) {
      const detail = messageOf(error);
      return {
        kind: "broken",
        reason: `its top-level entry ${entry} cannot be looked up on this host: ${detail}`,
      };
    }
  }

  try {
    backend.prepare(planned);
  } catch (error) {
    return { kind: "broken", reason: `under ${backend.tool}, ${firstLine(messageOf(error))}` };
  }
  const released = scratch.use(rootRelease(() => backend.release(planned)));
  const failure = await controlled(backend, placing, planned, tree, marker, mounts);
  // The release, then the scratch: a failure of either is the probe's, named after the control's own, since a
  // scratch the release left root's would throw out of its disposal and take the diagnostic with it.
  const after = [disposalFailure(released), disposalFailure(scratch)]
    .filter((reason) => reason !== undefined)
    .map((reason) => `under ${backend.tool}, ${reason}`);
  if (after.length === 0) return failure;

  return { kind: "broken", reason: [failure?.reason, ...after].filter(Boolean).join("; ") };
}

/** Run the controls inside one backend; the result says whether the backend can be trusted here, and with a claim, whether it shows a tree there. */
export async function probeFence(backend: FenceBackend, asking?: Asking): Promise<FenceProbe> {
  const absent = backend.absent();
  if (absent !== undefined) return failed(backend, "absent", absent);

  // The network control claims nothing; a run with no claim has its configured paths bound by the backend alone,
  // so the control's program carries the run's mounts over a scratch root laid like the run's, and a backend that
  // refuses them is passed over here, not thrown at the run; the program starts in the bundle's mount point, which
  // both bindings carry (a runtime refuses a workdir nothing stands at). A probe asked with nothing runs bare. The
  // scratch root's tree is not laid: a configured path whose lookup reaches a link inside the laid tree is planned
  // here as reaching nothing there, where the run's own plan reads the tree it lays.
  const root = packageRoot();
  using scratch = asking?.mounts === undefined ? undefined : tempRoot(PLACEMENT_PREFIX);
  const mounts =
    asking?.mounts === undefined || scratch === undefined
      ? { writable: [], readOnly: [], configured: [], bundle: { from: root, at: root } }
      : asking.mounts(scratch.path);
  mkdirSync(mounts.bundle.at, { recursive: true });
  let argv: readonly string[];
  try {
    argv = backend.wrap({
      script: shippedScript(SANDBOX_SCRIPTS.check),
      args: [],
      cwd: mounts.bundle.at,
      mounts,
    });
  } catch (error) {
    return failed(backend, "no-plan", messageOf(error));
  }
  let result: Awaited<ReturnType<typeof runCollected>>;
  try {
    result = await runCollected(argv, { cwd: root, env: controlEnv() });
  } catch (error) {
    const detail = firstLine(messageOf(error));
    return failed(
      backend,
      "broken",
      `the control under ${backend.tool} could not start: ${detail}`,
    );
  }
  if (result.code !== 0) {
    const detail = firstLine(result.stderr);
    const reason = `the control under ${backend.tool} exited ${result.code}: ${detail}`;
    return failed(backend, backend.exited(result.code), reason);
  }

  const check = parseNetworkCheck(parsedObject(result.stdout));
  if (check === undefined) {
    const detail = firstLine(result.stdout);
    return failed(
      backend,
      "broken",
      `the control under ${backend.tool} wrote no reading: ${detail}`,
    );
  }

  if (!fenceHolds(check)) {
    return failed(backend, "broken", `under ${backend.tool}, ${describeCheck(check)}`);
  }

  const unplaced =
    asking?.placing === undefined ? undefined : await unplacedBy(backend, asking.placing);
  if (unplaced !== undefined) return failed(backend, unplaced.kind, unplaced.reason);

  return { fence: backend.name, tool: backend.tool, works: true };
}

/** The first backend passing every control asked, with every probe on the way; else none, every probe failed. */
export async function firstWorking(
  candidates: readonly FenceBackend[],
  asking?: Asking,
): Promise<FirstWorking> {
  const failed: FailedFence[] = [];
  for (const backend of candidates) {
    const probe = await probeFence(backend, asking);
    if (probe.works) return { working: backend, probes: [...failed, probe] };

    failed.push(probe);
  }

  return { working: undefined, probes: failed };
}

/**
 * Settle the fence a run goes through, one that shows the workspace at the claim when the run made one.
 *
 * @throws {Error} a backend named outright is absent or failed a control here, or none shows a tree at a claim
 * @throws {NoFenceError} no backend `auto` tries shows a tree at the claim; it carries every probe
 */
export async function pickFence(
  choice: FenceChoice,
  notice: (line: string) => void,
  asking?: Asking,
): Promise<PickedFence> {
  const placing = asking?.placing;
  if (choice === "none") {
    if (placing !== undefined) {
      throw new Error(
        onOneLine(`--fence none: ${NONE_UNPLACED}, so it shows no tree at ${placing.at}`),
      );
    }

    notice(NONE_NOTICE);
    return { backend: none, probes: [] };
  }

  const candidates = choice === "auto" ? AUTO_ORDER : AUTO_ORDER.filter((b) => b.name === choice);
  const found = await firstWorking(candidates, asking);
  if (found.working !== undefined) {
    const { working, probes } = found;
    const at = placing === undefined ? "" : `, the workspace at ${placing.at}`;
    notice(onOneLine(`fence: ${working.name} (${working.tool})${at}`));
    return { backend: working, probes };
  }

  const { probes } = found;
  if (choice !== "auto") throw new Error(onOneLine(`--fence ${choice}: ${reasons(probes)}`));
  if (placing !== undefined) {
    const message = onOneLine(`no fence shows the workspace at ${placing.at}: ${reasons(probes)}`);
    throw new NoFenceError(message, placing.at, probes);
  }

  notice(onOneLine(`${NONE_NOTICE} (${reasons(probes)})`));

  return { backend: none, probes };
}
