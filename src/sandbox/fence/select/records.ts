// The fence's shapes: what `--isolate` accepts, what a backend is, the program it runs, and what the control
// inside it reports. The backend names are the profile's `Fence`, imported, since a profile records which one built it.

import type { Fence } from "../../../profile/store/records.ts";

/** What `--isolate` accepts: one backend by name, or the first that works here. */
export type FenceChoice = Fence | "auto";

/** The paths a program must see from inside a backend that mounts, directories or files: read-write, and read-only. */
export interface FenceMounts {
  readonly writable: readonly string[];
  readonly readOnly: readonly string[];
}

/** A tree bound back under the fresh entry: the real directory or file it is read from, and the path it stands at. */
export interface Rebind {
  readonly from: string;
  readonly at: string;
}

/**
 * How a fence shows the laid tree at the path a run claims, decided from paths alone and rendered by each backend:
 * the claim's top-level entry made fresh inside the fence, so no mount point is ever made on this host; the trees
 * the run needs under that entry bound back, in order, each at its own path (a PATH entry that is a link at the
 * link's path, from its target); the tree bound at the claim, which is the program's cwd; and a path under the temp
 * root a backend may stage a mount at.
 */
export interface RootPlan {
  readonly tree: string;
  readonly entry: string;
  readonly rebind: readonly Rebind[];
  readonly scratch: string;
}

/** A program to run inside a fence: a shipped script, its arguments, where it runs, the plan that shows the laid tree there when the run claims another path, and the mounts a backend that mounts asks for. */
export interface FencedProgram {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly plan?: RootPlan;
  mounts(): FenceMounts;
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

/** One backend: the tool it is made with, the reason it cannot be tried here, and the argv that runs a program inside it. */
export interface FenceBackend {
  readonly name: Fence;
  readonly tool: string;
  absent(): string | undefined;
  wrap(program: FencedProgram): readonly string[];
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

/** A backend that passed its network control here; `unplaced` is why its placement control did not pass, when a run asked for one. */
export interface WorkingFence {
  readonly fence: Fence;
  readonly tool: string;
  readonly works: true;
  readonly unplaced?: string;
}

/** A backend that is absent or failed its control here, and why. */
export interface FailedFence {
  readonly fence: Fence;
  readonly tool: string;
  readonly works: false;
  readonly reason: string;
}

/** How one backend's probe ended. */
export type FenceProbe = WorkingFence | FailedFence;

/** What a pick is asked to show at a path, when a run claims one: the path, and the mounts a run over a temp root needs. */
export interface Placing {
  readonly at: string;
  mounts(root: string): FenceMounts;
}

/** The fence shows the laid tree at the claim. */
export interface Placed {
  readonly at: string;
  readonly placed: true;
}

/** The fence cannot show the laid tree at the claim, and why; the run stays in the sandbox's own tree. */
export interface Unplaced {
  readonly at: string;
  readonly placed: false;
  readonly reason: string;
}

/** How the pick answered a run's claim. */
export type PlacingOutcome = Placed | Unplaced;

/** What a pick settled on: the backend to run through, every probe that led there, and its answer to the claim when a run made one. */
export interface PickedFence {
  readonly backend: FenceBackend;
  readonly probes: readonly FenceProbe[];
  readonly placing?: PlacingOutcome;
}
