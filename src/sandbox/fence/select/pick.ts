// Which fence a run goes through. A named backend is probed and refused when its network control fails; `auto`
// takes the first of bwrap, unshare, the container runtimes whose control passes, else none with a notice naming
// each failure. The controls are the shipped scripts run inside the backend, never the backend's own word. A run
// that claims a path asks a second control of each backend, that it shows a tree at that path: `auto` then prefers
// a backend passing both, else the first passing the network control alone, the run staying in the sandbox's own
// tree with a notice saying why; a named backend passing the network control alone is taken the same way.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { parsedObject } from "../../../shared/json.ts";
import { tempRoot } from "../../../shared/temp.ts";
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
import { parsePlacementReading, placementMismatch } from "../control/placement.ts";
import { onOneLine, planFor, treesFor } from "./plan.ts";
import {
  BINDINGS,
  type FenceBackend,
  type FenceChoice,
  type FenceProbe,
  type PickedFence,
  type Placing,
  type PlacingOutcome,
  type WorkingFence,
} from "./records.ts";

const AUTO_ORDER: readonly FenceBackend[] = [bwrap, unshare, ...containers];
const PLACEMENT_PREFIX = "verbatim-placement-";
const TREE_DIR = "tree";
const MARKER_FILE = "marker";
const MARKER_TEXT = "placed\n";

function failed(backend: FenceBackend, reason: string): FenceProbe {
  return { fence: backend.name, tool: backend.tool, works: false, reason };
}

function reasons(probes: readonly FenceProbe[]): string {
  return probes
    .flatMap((probe) => (probe.works ? [] : [`${probe.fence} (${probe.tool}): ${probe.reason}`]))
    .join("; ");
}

// Why a backend shows no tree at the claim, or nothing when its placement control passed. A fence that binds
// nothing is refused by that; one binding over the host's tree needs the claim's entry to stand there; the rest is
// the control's word, run over a scratch root laid like a run's, since the plan binds the root back under the entry
// and the run reads its input under it. A control that cannot start is a refusal with the reason, never a throw.
async function unplacedBy(backend: FenceBackend, placing: Placing): Promise<string | undefined> {
  const binding = BINDINGS[backend.name];
  if (binding === "none") return NONE_UNPLACED;

  using scratch = tempRoot(PLACEMENT_PREFIX);
  const tree = join(scratch.path, TREE_DIR);
  const marker = join(scratch.path, MARKER_FILE);
  mkdirSync(tree);
  writeFileSync(marker, MARKER_TEXT);
  const mounts = placing.mounts(scratch.path);
  const planned = planFor({
    at: placing.at,
    tree,
    root: scratch.path,
    ...treesFor(backend.name, mounts),
  });
  if ("refused" in planned) return planned.refused;
  if (binding === "host") {
    const entry = planned.entry;
    try {
      if (!isPresent(entry)) return `its top-level entry ${entry} does not exist on this host`;
    } catch (error) {
      return `its top-level entry ${entry} cannot be looked up on this host: ${messageOf(error)}`;
    }
  }

  const argv = backend.wrap({
    script: shippedScript(SANDBOX_SCRIPTS.place),
    args: [marker],
    cwd: placing.at,
    plan: planned,
    mounts: () => mounts,
  });
  let result: Awaited<ReturnType<typeof runCollected>>;
  try {
    result = await runCollected(argv, { cwd: tree, env: process.env });
  } catch (error) {
    const detail = firstLine(messageOf(error));
    return `the ${backend.name} fence could not start its placement control: ${detail}`;
  }
  if (result.code !== 0) {
    const detail = firstLine(result.stderr);
    return `the ${backend.name} fence could not show a tree at ${placing.at} (exit ${result.code}): ${detail}`;
  }

  const reading = parsePlacementReading(parsedObject(result.stdout));
  if (reading === undefined) {
    const detail = firstLine(result.stdout);
    return `the control under ${backend.tool} wrote no placement reading: ${detail}`;
  }

  const mismatch = placementMismatch(reading, { at: placing.at, tree, marker: MARKER_TEXT });

  return mismatch === undefined ? undefined : `under ${backend.tool}, ${mismatch}`;
}

/** Run the controls inside one backend; the result says whether the backend can be trusted here, and with a claim, whether it shows a tree there. */
export async function probeFence(backend: FenceBackend, placing?: Placing): Promise<FenceProbe> {
  const absent = backend.absent();
  if (absent !== undefined) return failed(backend, absent);

  const root = packageRoot();
  const argv = backend.wrap({
    script: shippedScript(SANDBOX_SCRIPTS.check),
    args: [],
    cwd: root,
    mounts: () => ({ writable: [], readOnly: [root] }),
  });
  let result: Awaited<ReturnType<typeof runCollected>>;
  try {
    result = await runCollected(argv, { cwd: root, env: process.env });
  } catch (error) {
    return failed(
      backend,
      `the control under ${backend.tool} could not start: ${firstLine(messageOf(error))}`,
    );
  }
  if (result.code !== 0) {
    const detail = firstLine(result.stderr);
    return failed(backend, `the control under ${backend.tool} exited ${result.code}: ${detail}`);
  }

  const check = parseNetworkCheck(parsedObject(result.stdout));
  if (check === undefined) {
    const detail = firstLine(result.stdout);
    return failed(backend, `the control under ${backend.tool} wrote no reading: ${detail}`);
  }

  if (!fenceHolds(check)) return failed(backend, `under ${backend.tool}, ${describeCheck(check)}`);

  const unplaced = placing === undefined ? undefined : await unplacedBy(backend, placing);

  return {
    fence: backend.name,
    tool: backend.tool,
    works: true,
    ...(unplaced === undefined ? {} : { unplaced }),
  };
}

interface Working {
  readonly backend: FenceBackend;
  readonly probe: WorkingFence;
}

/** The first backend passing every control asked, else the first passing the network control, else none; every probe on the way. */
export async function firstWorking(
  candidates: readonly FenceBackend[],
  placing: Placing | undefined,
): Promise<{ readonly working: Working | undefined; readonly probes: readonly FenceProbe[] }> {
  const probes: FenceProbe[] = [];
  let fallback: Working | undefined;
  for (const backend of candidates) {
    const probe = await probeFence(backend, placing);
    probes.push(probe);
    if (!probe.works) continue;
    if (probe.unplaced === undefined) return { working: { backend, probe }, probes };

    fallback ??= { backend, probe };
  }

  return { working: fallback, probes };
}

function outcomeOf(at: string, unplaced: string | undefined): PlacingOutcome {
  return unplaced === undefined ? { at, placed: true } : { at, placed: false, reason: unplaced };
}

// What the notice says of a run's claim: where the workspace is, or why it stays in the sandbox's own tree.
function placingNote(outcome: PlacingOutcome | undefined): string {
  if (outcome === undefined) return "";

  return outcome.placed
    ? `, the workspace at ${outcome.at}`
    : `; the workspace stays in the sandbox's own tree, not at ${outcome.at}: ${outcome.reason}`;
}

/**
 * Settle the fence a run goes through, and with a claim, whether it shows the laid tree there.
 *
 * @throws {Error} a backend named outright is absent or failed its network control here
 */
export async function pickFence(
  choice: FenceChoice,
  notice: (line: string) => void,
  placing?: Placing,
): Promise<PickedFence> {
  const unplaced =
    placing === undefined
      ? undefined
      : { at: placing.at, placed: false as const, reason: NONE_UNPLACED };
  if (choice === "none") {
    notice(onOneLine(`${NONE_NOTICE}${placingNote(unplaced)}`));
    return { backend: none, probes: [], ...(unplaced === undefined ? {} : { placing: unplaced }) };
  }

  const candidates = choice === "auto" ? AUTO_ORDER : AUTO_ORDER.filter((b) => b.name === choice);
  const { working, probes } = await firstWorking(candidates, placing);
  if (working !== undefined) {
    const { backend, probe } = working;
    const outcome = placing === undefined ? undefined : outcomeOf(placing.at, probe.unplaced);
    notice(onOneLine(`isolate: ${backend.name} (${backend.tool})${placingNote(outcome)}`));
    return { backend, probes, ...(outcome === undefined ? {} : { placing: outcome }) };
  }

  if (choice !== "auto") throw new Error(`--isolate ${choice}: ${reasons(probes)}`);

  notice(onOneLine(`${NONE_NOTICE} (${reasons(probes)})${placingNote(unplaced)}`));

  return { backend: none, probes, ...(unplaced === undefined ? {} : { placing: unplaced }) };
}
