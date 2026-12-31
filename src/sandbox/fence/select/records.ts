// The fence's shapes: what `--fence` accepts, what a backend is, the program it runs, and what the control
// inside it reports. The backend names are the profile's `Fence`, imported, since a profile records which one built it.

import type { Fence } from "../../../profile/store/records.ts";

/** What `--fence` accepts: one backend by name, or the first that works here. */
export type FenceChoice = Fence | "auto";

/** A tree bound at a path inside a fence: the real directory or file it is read from, and the path it stands at. */
export interface Rebind {
  readonly from: string;
  readonly at: string;
}

/**
 * The paths a program must see from inside a backend that mounts: the trees read-write and read-only, directories
 * or files, each at its own path; the paths the launch's configuration names, each from its real place at its
 * configured spelling, bound read-only where the fence makes the spelling's entry fresh (the image's root, the
 * claim's entry, bwrap's /dev) and left to the host's own tree elsewhere, so the harness lists what the derive read
 * on this host; and the bundle, the package root verbatim runs from, which stands at a path of its own under the temp root and
 * is where the program is started from.
 */
export interface FenceMounts {
  readonly writable: readonly string[];
  readonly readOnly: readonly string[];
  readonly configured: readonly Rebind[];
  readonly bundle: Rebind;
}

/** One mount of a plan: a tree shown at a path, and whether the program may write through it. */
export interface PlanMount extends Rebind {
  readonly readOnly: boolean;
}

/**
 * How a fence shows the laid tree at the path a run claims, decided from the paths and the links on this host and
 * rendered by each backend: the claim's top-level entry made fresh inside the fence, so no mount point is ever made
 * on this host; the trees the run needs under that entry bound back, in mount order, each at its own path (a PATH
 * entry that is a link at the link's path, from its target, read-only; a configured path's source at its spelling,
 * read-only, or at its real place where a bound tree shows the spelling as a link); the tree bound at the claim,
 * which is the program's cwd; and a path under the temp root a backend may stage a mount at. The bundle is the
 * mounts', bound after the rebinds and before the tree.
 */
export interface RootPlan {
  readonly tree: string;
  readonly entry: string;
  readonly rebind: readonly PlanMount[];
  readonly scratch: string;
}

/** A program to run inside a fence: a shipped script by its path on this host, its arguments, where it runs, the plan that shows the laid tree there when the run claims another path, and the mounts a backend that mounts binds. */
export interface FencedProgram {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly plan?: RootPlan;
  readonly mounts: FenceMounts;
}

/**
 * What a fence binds with: `host`, over the host's tree, so a claim's entry must stand there; `image`, into a root
 * of its own, where it need not; `none`, nothing, so it shows no tree at another path. Each fence has one.
 */
export type Binding = "host" | "image" | "none";

/** The binding of each fence. */
export const BINDINGS: Readonly<Record<Fence, Binding>> = {
  bwrap: "host",
  unshare: "host",
  container: "image",
  none: "none",
};

/** The exit code a control's own step ends with (the prelude's, the script's), apart from a fence tool's own 1 and util-linux's 32, so the pick tells a broken control from a refused one. */
export const CONTROL_FAILED = 70;

/**
 * Why a backend failed its probe here: `absent`, nothing to run (its tool off PATH, its image not inspectable, a
 * program its wrapper could not find); `refused`, the kernel refused a control a namespace or a mount, by the fence
 * tool's own exit; `no-plan`, the claim has no plan under it on this host; `broken`, a control could not start,
 * failed a step of its own, wrote no reading, or stood elsewhere: a defect to investigate.
 */
export type FailureKind = "absent" | "refused" | "no-plan" | "broken";

/** One backend: the tool it is made with, the reason it cannot be tried here, the argv that runs a program inside it, and how a control's non-zero exit reads under it. */
export interface FenceBackend {
  readonly name: Fence;
  readonly tool: string;
  absent(): string | undefined;
  wrap(program: FencedProgram): readonly string[];
  exited(code: number): FailureKind;
}

/** What the outbound connection showed: no route, an answering host, or nothing conclusive. */
export type OutboundReading = "unreachable" | "reachable" | "undecided";

/** The outbound reading with what the socket said: an error code, `connected`, or `timeout`. */
export interface OutboundProbe {
  readonly reading: OutboundReading;
  readonly code: string;
}

/** The control a fence passes before it is trusted: loopback answers and the outbound connection has no route. */
export interface NetworkCheck {
  readonly loopback: boolean;
  readonly outbound: OutboundProbe;
}

/** A backend that passed every control asked of it here: the network control, and the placement control when a run claimed a path. */
export interface WorkingFence {
  readonly fence: Fence;
  readonly tool: string;
  readonly works: true;
}

/** A backend that is absent or failed a control here: why, in kind and in words. */
export interface FailedFence {
  readonly fence: Fence;
  readonly tool: string;
  readonly works: false;
  readonly kind: FailureKind;
  readonly reason: string;
}

/** How one backend's probe ended. */
export type FenceProbe = WorkingFence | FailedFence;

/** What a pick is asked to show at a path, when a run claims one: the path, and the mounts a run over a temp root needs. */
export interface Placing {
  readonly at: string;
  mounts(root: string): FenceMounts;
}

/**
 * What a pick is asked for a run: a claim with its placing, whose mounts carry the configured paths; or no claim,
 * with the mounts a run over a temp root needs, which the network control's program carries so a backend that
 * refuses them (a path under an entry it remakes) is passed over by `auto` rather than thrown at the run.
 */
export type Asking =
  | { readonly placing: Placing; readonly mounts?: undefined }
  | { readonly placing?: undefined; readonly mounts: (root: string) => FenceMounts };

/** What a pick settled on: the backend to run through, which shows the laid tree at the claim when a run made one, and every probe that led there. */
export interface PickedFence {
  readonly backend: FenceBackend;
  readonly probes: readonly FenceProbe[];
}

/** How a search of the backends ended: the first passing every control, with every probe on the way; or none, every probe failed. */
export type FirstWorking =
  | { readonly working: FenceBackend; readonly probes: readonly FenceProbe[] }
  | { readonly working: undefined; readonly probes: readonly FailedFence[] };

/** The refusal of a claim no fence shows a tree at: the claim, and every backend's probe behind the message, each failed. */
export class NoFenceError extends Error {
  readonly at: string;
  readonly probes: readonly FailedFence[];

  constructor(message: string, at: string, probes: readonly FailedFence[]) {
    super(message);
    this.name = "NoFenceError";
    this.at = at;
    this.probes = probes;
  }
}
