// The sandbox's shapes: what a run is opened with, where it lives, what one run inside it takes, and what it
// leaves behind. The inner program's input and result are here too, since both sides of that process boundary
// read the same two records.

import type { Binary, Harness, Placement, Turn } from "../harnesses/records.ts";
import type { ProbeFile } from "../profile/probe/records.ts";
import type { Fence } from "../profile/records.ts";
import type { ScriptedTurn } from "../recorder/records.ts";
import type { FenceChoice, NetworkCheck } from "./fence/records.ts";

/** What a sandbox is opened with. */
export interface SandboxOptions {
  /** The plug-in to run. */
  readonly harness: Harness;

  /** The binary the plug-in runs, whose version requests.jsonl attributes every call to. */
  readonly binary: Binary;

  /** The model id the plug-in's environment asks for. */
  readonly model: string;

  /** The files laid under the home and the workspace before the plug-in's seed, given the directories made. */
  files(placement: Placement): readonly ProbeFile[];

  /** Environment laid over the plug-in's own, for the switches a probe sets (a compaction limit, say). */
  readonly env: Readonly<Record<string, string>>;

  /** The fence to run through, or the first that works here. */
  readonly fence: FenceChoice;

  /** Where a notice goes: the fence picked when none was named, or the real network left reachable. */
  readonly notice: (line: string) => void;
}

/** The temp tree a sandbox owns: one root, removed whole when the sandbox is disposed. */
export interface SandboxPaths {
  readonly root: string;
  readonly home: string;
  readonly configDir: string;
  readonly workspace: string;
}

/** One run inside an open sandbox: the turn to take, the session it continues, and what the recorder answers. */
export interface RunInput {
  readonly turn: Turn;
  readonly sessionId: string;
  readonly turns: readonly ScriptedTurn[];
}

/** What one run left behind. */
export interface SandboxRun {
  /** The temp tree the run happened in. */
  readonly paths: SandboxPaths;

  /** The fence it ran through. */
  readonly fence: Fence;

  /** The operating system seen inside the fence, `platform release`. */
  readonly os: string;

  /** The recorder's origin inside the fence; the harness's calls went here. */
  readonly recorderUrl: string;

  /** The control the fence passed before the harness ran; absent under `none`, which makes no claim. */
  readonly check: NetworkCheck | undefined;

  /** The inner program's exit: 0 when the plug-in's resume or compact resolved. */
  readonly exitCode: number;

  /** What the inner program and the harness wrote to stdout. */
  readonly stdout: string;

  /** What they wrote to stderr; a failed plug-in's reason is here. */
  readonly stderr: string;

  /** The session file the harness resumed by, as the plug-in locates it after the run. */
  readonly sessionPath: string;

  /** requests.jsonl, every call raw and parsed. */
  readonly requestsLog: string;
}

/** What the outer process hands the inner one, as a JSON file. */
export interface InsideInput {
  readonly harness: string;
  readonly binary: Binary;
  readonly model: string;
  readonly fence: Fence;
  readonly paths: SandboxPaths;
  readonly logDirectory: string;
  readonly env: Readonly<Record<string, string>>;
  readonly run: RunInput;
}

/** The recorder as it ran inside: its origin, its log, and the control passed before it started. */
export interface InsideRecorder {
  readonly url: string;
  readonly log: string;
  readonly check: NetworkCheck | undefined;
}

/** The plug-in's turn resolved. */
export interface InsideRan {
  readonly outcome: "ran";
  readonly os: string;
  readonly recorder: InsideRecorder;
}

/** The plug-in threw after the recorder started; its log is readable, the reason is here. */
export interface InsideStopped {
  readonly outcome: "stopped";
  readonly os: string;
  readonly recorder: InsideRecorder;
  readonly failure: string;
}

/** Nothing started: the control failed, or the harness is unknown. */
export interface InsideRefused {
  readonly outcome: "refused";
  readonly os: string;
  readonly failure: string;
}

/** What the inner program writes back, as a JSON file, on every exit path of its own. */
export type InsideResult = InsideRan | InsideStopped | InsideRefused;
