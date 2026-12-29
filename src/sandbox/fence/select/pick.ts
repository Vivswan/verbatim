// Which fence a run goes through. A named backend is probed and refused when its control fails; `auto` takes the
// first of bwrap, unshare, the container runtimes whose control passes, else none with a notice naming each
// failure. The control is the shipped check script run inside the backend, never the backend's own word.

import {
  firstLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "../../process/util.ts";
import { bwrap } from "../backends/bwrap.ts";
import { containers } from "../backends/container.ts";
import { NONE_NOTICE, none } from "../backends/none.ts";
import { unshare } from "../backends/unshare.ts";
import { describeCheck, fenceHolds, parseNetworkCheck } from "../control/network.ts";
import type {
  FenceBackend,
  FenceChoice,
  FenceProbe,
  NetworkCheck,
  PickedFence,
} from "./records.ts";

const AUTO_ORDER: readonly FenceBackend[] = [bwrap, unshare, ...containers];

function failed(backend: FenceBackend, reason: string): FenceProbe {
  return { fence: backend.name, tool: backend.tool, works: false, reason };
}

function parseCheck(stdout: string): NetworkCheck | undefined {
  try {
    return parseNetworkCheck(JSON.parse(stdout.trim()));
  } catch {
    return undefined;
  }
}

function reasons(probes: readonly FenceProbe[]): string {
  return probes
    .flatMap((probe) => (probe.works ? [] : [`${probe.fence} (${probe.tool}): ${probe.reason}`]))
    .join("; ");
}

/** Run the control inside one backend; the result says whether the backend can be trusted here. */
export async function probeFence(backend: FenceBackend): Promise<FenceProbe> {
  const absent = backend.absent();
  if (absent !== undefined) return failed(backend, absent);

  const root = packageRoot();
  const argv = backend.wrap({
    script: shippedScript(SANDBOX_SCRIPTS.check),
    args: [],
    cwd: root,
    mounts: () => ({ writable: [], readOnly: [root] }),
  });
  const result = await runCollected(argv, { cwd: root, env: process.env });
  if (result.code !== 0) {
    const detail = firstLine(result.stderr);
    return failed(backend, `the control under ${backend.tool} exited ${result.code}: ${detail}`);
  }

  const check = parseCheck(result.stdout);
  if (check === undefined) {
    const detail = firstLine(result.stdout);
    return failed(backend, `the control under ${backend.tool} wrote no reading: ${detail}`);
  }

  if (!fenceHolds(check)) return failed(backend, `under ${backend.tool}, ${describeCheck(check)}`);

  return { fence: backend.name, tool: backend.tool, works: true };
}

async function firstWorking(
  candidates: readonly FenceBackend[],
): Promise<{ readonly backend: FenceBackend | undefined; readonly probes: readonly FenceProbe[] }> {
  const probes: FenceProbe[] = [];
  for (const backend of candidates) {
    const probe = await probeFence(backend);
    probes.push(probe);
    if (probe.works) return { backend, probes };
  }

  return { backend: undefined, probes };
}

/**
 * Settle the fence a run goes through.
 *
 * @throws {Error} a backend named outright is absent or failed its control here
 */
export async function pickFence(
  choice: FenceChoice,
  notice: (line: string) => void,
): Promise<PickedFence> {
  if (choice === "none") {
    notice(NONE_NOTICE);
    return { backend: none, probes: [] };
  }

  const candidates = choice === "auto" ? AUTO_ORDER : AUTO_ORDER.filter((b) => b.name === choice);
  const { backend, probes } = await firstWorking(candidates);
  if (backend !== undefined) {
    notice(`isolate: ${backend.name} (${backend.tool})`);
    return { backend, probes };
  }

  if (choice !== "auto") throw new Error(`--isolate ${choice}: ${reasons(probes)}`);

  notice(`${NONE_NOTICE} (${reasons(probes)})`);

  return { backend: none, probes };
}
