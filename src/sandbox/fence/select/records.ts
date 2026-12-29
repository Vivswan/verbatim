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

/** A program to run inside a fence: a shipped script, its arguments, where it runs, and the mounts a backend that mounts asks for. */
export interface FencedProgram {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  mounts(): FenceMounts;
}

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

/** A backend that passed its control here. */
export interface WorkingFence {
  readonly fence: Fence;
  readonly tool: string;
  readonly works: true;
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

/** What a pick settled on: the backend to run through, and every probe that led there. */
export interface PickedFence {
  readonly backend: FenceBackend;
  readonly probes: readonly FenceProbe[];
}
