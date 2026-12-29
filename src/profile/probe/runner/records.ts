// The probe's step vocabulary: what the runner feeds a harness and what it scripts the recorder to answer. Every
// harness supplies its own suites, with its own tool names and files, so they are data and this file holds their
// shape, and the one conversion of a suite's file into what the sandbox lays.

import type { Placement, PlacementPath, Turn } from "../../../harnesses/contract/records.ts";
import type { LaidFile } from "../../../sandbox/process/records.ts";
import type { JsonObject } from "../../../shared/json.ts";

// The mode a suite's file is laid with: a plain file's.
const TEXT_MODE = 0o644;

/** What the harness must send back after running the scripted tool call; a mismatch fails the probe. */
export interface ToolCallExpectation {
  readonly result_contains: string;
}

/** One tool call the recorder scripts, with what the harness must send back after running it. */
export interface ToolCall {
  readonly name: string;
  readonly arguments: JsonObject;
  readonly expect: ToolCallExpectation;
}

/** The recorder's reply. Use empty text for calls alone and an empty call list for text alone. */
export interface ModelStep {
  readonly type: "model";
  readonly text: string;
  readonly tool_calls: readonly ToolCall[];
}

/**
 * One step of a probe: a turn the user takes, or the reply the model gives. Step text and tool call arguments may
 * carry `{workspace}` and `{home}`; the runner fills them from the sandbox's directories before scripting the
 * recorder, since a harness's file tools often take absolute paths only.
 */
export type ProbeStep = Turn | ModelStep;

/** A file a suite's steps read, placed under the named root of the placement before the harness starts. */
export interface ProbeFile extends PlacementPath {
  readonly text: string;
}

/**
 * One hand-authored trajectory of a harness's probe: the steps one session walks through and the files they read.
 * `files` is a function because a path under the home may derive from the workspace by the plug-in's own rule (a
 * memory file under a folder named for the workspace); the runner calls it with the sandbox's directories.
 */
export interface ProbeSuite {
  readonly name: string;
  readonly steps: readonly ProbeStep[];
  files(placement: Placement): readonly ProbeFile[];
}

/** A suite's file as the sandbox lays it: its text as UTF-8 bytes, with a plain file's mode. */
export function laidText(file: ProbeFile): LaidFile {
  return {
    kind: "file",
    root: file.root,
    path: file.path,
    bytes: Buffer.from(file.text),
    mode: TEXT_MODE,
  };
}
