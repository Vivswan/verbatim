// What the fence tests over this host share: a claim beside the temp directory and whether the planner holds it at
// all, the mounts a run over a scratch root asks for, a probe's refusal spelled, and one overlay mount made the way
// each backend makes its own, apart from any probe, so a probe that fails where the kernel and the tool mount an
// overlay is a finding and one that fails where they do not is the host's reading.

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rebind } from "../../../../src/harnesses/contract/records/records.ts";
import { TREE_FILES } from "../../../../src/sandbox/fence/control/placement.ts";
import { type PlannedWorkspace, planFor } from "../../../../src/sandbox/fence/select/plan.ts";
import type {
  FailedFence,
  FenceBackend,
  FenceMounts,
  FenceProbe,
} from "../../../../src/sandbox/fence/select/records.ts";
import { packageRoot, runCollected } from "../../../../src/sandbox/process/util.ts";

/** Where the bundle stands under a root, the pick's scratch and a test's alike. */
export const BUNDLE_DIR = "package";

/** The temp directory read canonical (a TMPDIR behind a link, /var/tmp, /private), whose top-level entry a claim beside it makes fresh. */
export const TEMP = realpathSync(tmpdir());

/** A claim under the temp directory's entry, named for the test that stands it there. */
export function claimUnderTemp(name: string): string {
  return join(TEMP, name, "project");
}

/**
 * Whether the planner holds a claim at `at` showing `workspace` at all: a temp directory under an entry the host's
 * root provides (/dev/shm, /run) leaves such a claim nothing to show, and the tests that need one skip by name.
 */
export function claimable(at: string, workspace: PlannedWorkspace): boolean {
  const plan = planFor({
    at,
    workspace,
    root: join(TEMP, "verbatim-fence-test-root"),
    needed: [],
    readOnly: [],
    searched: [],
    configured: [],
    fresh: [],
  });

  return !("refused" in plan);
}

/** The mounts a run over `root` needs, as the sandbox asks for them: the root writable, the configured binds given, the bundle at its own path under the root. */
export function mountsOf(root: string, configured: readonly Rebind[] = []): FenceMounts {
  return {
    writable: [root],
    readOnly: [],
    configured,
    bundle: { from: packageRoot(), at: join(root, BUNDLE_DIR) },
  };
}

/** A probe's refusal as one line, kind and reason; nothing for one that works. */
export function refusalOf(probe: FenceProbe): string {
  return probe.works ? "" : `${probe.kind}: ${probe.reason}`;
}

// One overlay mount under each fence over the host's tree, in the backend's own namespace shape and form (bwrap's
// `--tmp-overlay` over a lower; the prelude's overlay with `userxattr` from a tmpfs it enters, the host lower
// rebound read-only inside it), with nothing else of a plan, and one file of the lower removed through it: a
// kernel that takes the mount and refuses the first whiteout (an upper without the xattr the whiteout needs) would
// read as the host's yes from the mount alone, so the remover reports its refusal apart from the mount's. A
// container's runtime mounts its overlay as the daemon, which the probe alone measures.
const REMOVED_FILE = "removed";
const REMOVAL_REFUSED = "removal refused ";
const OVERLAY_MOUNT: Readonly<
  Partial<Record<FenceBackend["name"], (lower: string, stage: string) => readonly string[]>>
> = {
  bwrap: (lower, stage) => [
    "bwrap",
    "--unshare-net",
    "--die-with-parent",
    "--cap-drop",
    "ALL",
    "--bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--overlay-src",
    lower,
    "--tmp-overlay",
    stage,
    "--",
    ...removing(join(stage, REMOVED_FILE)),
  ],
  unshare: (lower, stage) => [
    "unshare",
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "--mount",
    "--propagation",
    "unchanged",
    "sh",
    "-c",
    'mount -t tmpfs tmpfs "$2" && mkdir "$2/l" "$2/u" "$2/w" "$2/m" && mount --rbind -o ro "$1" "$2/l" && cd "$2" && mount -t overlay overlay -o lowerdir=l,upperdir=u,workdir=w,userxattr m && exec "$3" "$4" "$5"',
    "sh",
    lower,
    stage,
    ...removing(join("m", REMOVED_FILE)),
  ],
};

// The program that removes the file at `path`, run by the bun under test: silent when it does, else the error
// code it met, marked, on stdout and a failing exit.
function removing(path: string): readonly string[] {
  const unlink = `require("node:fs").unlinkSync(${JSON.stringify(path)})`;
  const report = `process.stdout.write(${JSON.stringify(REMOVAL_REFUSED)} + error.code); process.exitCode = 1`;

  return [process.execPath, "-e", `try { ${unlink} } catch (error) { ${report} }`];
}

/**
 * What one overlay mount under a backend's own form read on this host: `mounted`, the mount and a lower file's
 * removal through it both taken; `unremovable`, the mount taken and the removal refused, by the error code the
 * remover met; `unmounted`, the mount refused.
 */
export type OverlayReading =
  | { readonly kind: "mounted" }
  | { readonly kind: "unremovable"; readonly code: string }
  | { readonly kind: "unmounted" };

/**
 * Whether a failed layered probe is this host's refusal of the overlay's whiteout as `overlay` read it apart: the
 * placement control broke at its own removal of the planted file, by the code the remover met (the control's
 * message names the code, the unlink and the file), never another broken control or another step's error.
 */
export function refusedRemoval(probe: FailedFence, overlay: OverlayReading): boolean {
  if (overlay.kind !== "unremovable" || probe.kind !== "broken") return false;

  const { reason } = probe;

  return (
    reason.includes(`${overlay.code}:`) &&
    reason.includes("unlink") &&
    reason.includes(`${TREE_FILES.removed}'`)
  );
}

/**
 * What this host lets `backend` do with one overlay, measured by its own form over two scratch directories made
 * under `scratch`: a layered probe the backend then refuses where the mount and the removal both passed is a
 * finding; one refused where the mount failed is the host's reading, and one failing its own removal step where
 * the remover was refused is the host's too. A container's overlay is its daemon's, so the probe is the
 * measurement and this reads `mounted`.
 */
export async function overlayReading(
  backend: FenceBackend,
  scratch: string,
): Promise<OverlayReading> {
  const form = OVERLAY_MOUNT[backend.name];
  if (form === undefined) return { kind: "mounted" };

  const lower = join(scratch, "overlay-lower");
  const stage = join(scratch, "overlay-stage");
  mkdirSync(lower);
  mkdirSync(stage);
  writeFileSync(join(lower, REMOVED_FILE), "");
  const result = await runCollected(form(lower, stage), {
    cwd: scratch,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.code === 0) return { kind: "mounted" };

  const refused = result.stdout.trim();

  return refused.startsWith(REMOVAL_REFUSED)
    ? { kind: "unremovable", code: refused.slice(REMOVAL_REFUSED.length) }
    : { kind: "unmounted" };
}
