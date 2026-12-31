// The probe's step vocabulary: what the runner feeds a harness and what it scripts the recorder to answer. Every
// harness supplies its own suites, with its own tool names and files, so they are data and this file holds their
// shape.

import type {
  Placement,
  PlacementPath,
  Turn,
} from "../../../harnesses/contract/records/records.ts";
import type { Metrics } from "../../../request/records.ts";
import type { JsonObject } from "../../../shared/json.ts";

/** What the harness must send back after running the scripted tool call; a mismatch fails the probe. */
interface ToolCallExpectation {
  readonly result_contains: string;
}

/** One tool call the recorder scripts, with what the harness must send back after running it. */
export interface ToolCall {
  readonly name: string;
  readonly arguments: JsonObject;
  readonly expect: ToolCallExpectation;
}

/** The recorder's reply. Use empty text for calls alone and an empty call list for text alone; `usage` is the token counts the reply reports, the runner's base counts when absent. */
export interface ModelStep {
  readonly type: "model";
  readonly text: string;
  readonly tool_calls: readonly ToolCall[];
  readonly usage?: Metrics;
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

/** One commit of a suite's repository: its subject, and the files it writes, each path under the workspace with its text as committed. */
interface ProbeCommit {
  readonly subject: string;
  readonly files: Readonly<Record<string, string>>;
}

/**
 * The repository a suite's workspace is, made from hand-written files before the harness starts (repository.ts):
 * the branch HEAD names (the suite's `.git/HEAD` names it too), the commits in order, the paths staged after the
 * last one, and the branch the remote's HEAD names, its ref at the tip; none leaves the remote unnamed.
 */
export interface ProbeRepository {
  readonly branch: string;
  readonly commits: readonly ProbeCommit[];
  readonly staged: readonly string[];
  readonly remoteHead?: string;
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

  /** The repository the workspace is made into once its files are laid; absent, the files stand as laid. */
  readonly repository?: ProbeRepository;
  /** Why the suite cannot be measured in `placement`, or nothing: the runner refuses the probe with it before the harness starts (a host condition the probe's listing would carry into the profile). */
  refusal?(placement: Placement): string | undefined;
}
