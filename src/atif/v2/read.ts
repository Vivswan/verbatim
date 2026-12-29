// Reads an ATIF v2.0 trajectories document line by line, enforcing the cross-line rules the record schema cannot
// say, and refuses on the first break, naming the rule. Line 1's manifest is validated and then dropped: the spec
// makes the body records authoritative, and the writer rebuilds it. readAtifFile detects the format first.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";
import { type BlobStore, isArchive, openBlobDirectory, readArchive } from "../document/blobs.ts";
import { type AtifFormat, detectAtifFormat } from "../document/detect.ts";
import {
  AtifError,
  type AtifReadResult,
  type AtifRecord,
  type AtifTrajectory,
  type DocumentMeta,
  type ExtensionRecord,
  type Finding,
  type MetaRecord,
  type SessionRecord,
  type Step,
  type StepRecord,
  type Timestamp,
  type TrajectoryRecord,
  type TrajectoryWithSteps,
} from "../document/records.ts";
import { compareTimestamps, parseJson, stripBom } from "../document/util.ts";
import { validateRecord } from "../schema/validate.ts";
import { parseAtifV1 } from "../v1/read.ts";

const META_FIELDS = new Set([
  "schema_version",
  "document_type",
  "create_time",
  "manifest",
  "extensions",
]);
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * A file as read: the document and warnings, the format it was detected as, and the media it references by
 * digest (the blobs/ tree beside the file, or the archive's entries).
 */
export interface AtifFile extends AtifReadResult {
  readonly format: AtifFormat;
  readonly blobs: BlobStore;
}

interface Timed {
  readonly start_time?: Timestamp;
  readonly end_time?: Timestamp;
}

/**
 * A trajectory as the reader gathers it; firstStepId is the declared first_step_id, 1 for a root without one,
 * and unknown for a Delta child until its first step.
 */
interface TrajectoryState {
  readonly record: TrajectoryRecord;
  readonly line: number;
  firstStepId: number | undefined;
  readonly steps: Step[];
  readonly actionIds: Set<string>;
  lastStepStart: Timestamp | undefined;
}

interface ReaderState {
  meta: DocumentMeta | undefined;
  readonly sessions: SessionRecord[];
  readonly sessionsOnTrajectories: Set<string>;
  readonly trajectories: Map<string, TrajectoryState>;
  readonly extensions: ExtensionRecord[];
  readonly warnings: Finding[];
}

function splitLines(text: string, warnings: Finding[]): string[] {
  const body = stripBom(text);
  if (body.stripped) {
    warnings.push({
      rule: "reader-stripped-bom",
      message: "stripped a UTF-8 byte order mark",
      line: 1,
    });
  }

  const lines = body.text.split("\n");
  if (lines.at(-1) === "") lines.pop();

  return lines;
}

function parseLine(raw: string, line: number): JsonObject {
  if (raw.trim() === "") throw new AtifError("invalid-json", "the line is empty", line);

  let value: unknown;
  try {
    value = parseJson(raw, line);
  } catch (error) {
    if (error instanceof AtifError) throw error;
    const reason = messageOf(error);
    throw new AtifError("invalid-json", reason, line);
  }

  if (!isJsonObject(value)) {
    throw new AtifError("invalid-document-framing", "the line is not a JSON object", line);
  }

  return value;
}

// The line-1 record: a meta record, with the meta fields the reader does not know left off a copy and named in
// the warnings.
function metaHeader(record: JsonObject, warnings: Finding[]): JsonObject {
  if (record.type !== "meta") {
    throw new AtifError("invalid-meta-header", "line 1 is not a meta record", 1);
  }

  const meta = record.meta;
  if (!isJsonObject(meta)) return record;

  const unknown = Object.keys(meta).filter((field) => !META_FIELDS.has(field));
  if (unknown.length === 0) return record;

  for (const field of unknown) {
    warnings.push({
      rule: "unknown-field",
      message: `ignored unknown meta field "${field}"`,
      line: 1,
    });
  }

  const known = Object.entries(meta).filter(([field]) => META_FIELDS.has(field));

  return { ...record, meta: Object.fromEntries(known) };
}

function later(a: Timestamp | undefined, b: Timestamp | undefined): boolean {
  if (a === undefined || b === undefined) return false;

  return (compareTimestamps(a, b) ?? 0) > 0;
}

function warnChronology(state: ReaderState, owner: Timed, what: string, line: number): void {
  if (!later(owner.start_time, owner.end_time)) return;

  state.warnings.push({
    rule: "chronology-inversion",
    message: `${what} starts after it ends (${owner.start_time} > ${owner.end_time})`,
    line,
  });
}

function takeMeta(state: ReaderState, record: MetaRecord, line: number): void {
  if (line !== 1) throw new AtifError("invalid-meta-header", "a second meta record", line);

  if (record.meta.document_type !== "trajectories") {
    throw new AtifError(
      "invalid-record-type",
      `an ATIF events document (meta.document_type "${record.meta.document_type}"); verbatim reads trajectories documents, so consolidate it first`,
      line,
    );
  }

  const { manifest: _manifest, ...meta } = record.meta;
  state.meta = meta;
}

function takeSession(state: ReaderState, record: SessionRecord, line: number): void {
  if (state.sessions.some((session) => session.session_id === record.session_id)) {
    throw new AtifError("duplicate-record-id", `session "${record.session_id}" repeats`, line);
  }

  if (state.sessionsOnTrajectories.has(record.session_id)) {
    throw new AtifError(
      "session-after-trajectory",
      `session "${record.session_id}" comes after a trajectory that names it`,
      line,
    );
  }

  warnChronology(state, record.session, `session "${record.session_id}"`, line);
  state.sessions.push(record);
}

function takeTrajectory(state: ReaderState, record: TrajectoryRecord, line: number): void {
  const id = record.trajectory_id;
  if (state.trajectories.has(id)) {
    throw new AtifError("duplicate-record-id", `trajectory "${id}" repeats`, line);
  }

  const { parent_trajectory_id, parent_steps_excluded, first_step_id } = record.trajectory;
  const delta = parent_steps_excluded === true;
  if (
    delta &&
    (parent_trajectory_id === undefined || !state.trajectories.has(parent_trajectory_id))
  ) {
    throw new AtifError(
      "missing-delta-parent",
      `Delta trajectory "${id}" excludes its parent's steps but "${parent_trajectory_id}" is not an earlier trajectory record`,
      line,
    );
  }

  if (record.session_id !== undefined) state.sessionsOnTrajectories.add(record.session_id);
  warnChronology(state, record.trajectory, `trajectory "${id}"`, line);
  state.trajectories.set(id, {
    record,
    line,
    firstStepId: first_step_id ?? (delta ? undefined : 1),
    steps: [],
    actionIds: new Set(),
    lastStepStart: undefined,
  });
}

function takeActions(
  state: ReaderState,
  trajectory: TrajectoryState,
  step: Step,
  line: number,
): void {
  const declared = new Set<string>();

  for (const action of step.actions ?? []) {
    if (trajectory.actionIds.has(action.action_id)) {
      throw new AtifError(
        "duplicate-action-id",
        `action "${action.action_id}" repeats within trajectory "${trajectory.record.trajectory_id}"`,
        line,
      );
    }

    trajectory.actionIds.add(action.action_id);
    declared.add(action.action_id);
    warnChronology(state, action, `action "${action.action_id}"`, line);
  }

  for (const part of step.content ?? []) {
    if (part.type !== "action" || declared.has(part.action_id)) continue;
    throw new AtifError(
      "unresolved-action-ref",
      `content names action "${part.action_id}", which this step's actions do not declare`,
      line,
    );
  }
}

function takeStep(state: ReaderState, record: StepRecord, line: number): void {
  const trajectory = state.trajectories.get(record.trajectory_id);
  if (trajectory === undefined) {
    throw new AtifError(
      "step-before-trajectory",
      `a step of trajectory "${record.trajectory_id}" comes before its trajectory record`,
      line,
    );
  }

  if (record.session_id !== undefined && record.session_id !== trajectory.record.session_id) {
    throw new AtifError(
      "invalid-envelope-id",
      trajectory.record.session_id === undefined
        ? `step session_id "${record.session_id}" on a trajectory that has none`
        : `step session_id "${record.session_id}" differs from its trajectory's "${trajectory.record.session_id}"`,
      line,
    );
  }

  // A Delta child without a declared first_step_id starts where its first step record says.
  trajectory.firstStepId ??= record.step.step_id;
  const expected = trajectory.firstStepId + trajectory.steps.length;
  if (record.step.step_id !== expected) {
    throw new AtifError(
      "non-contiguous-step-id",
      `step_id ${record.step.step_id} where ${expected} was due in trajectory "${record.trajectory_id}"`,
      line,
    );
  }

  const { step_id: _stepId, ...step } = record.step;
  takeActions(state, trajectory, step, line);
  warnChronology(state, step, `step ${record.step.step_id} of "${record.trajectory_id}"`, line);

  const start = step.start_time;
  if (later(trajectory.lastStepStart, start)) {
    state.warnings.push({
      rule: "chronology-inversion",
      message: `step ${record.step.step_id} of "${record.trajectory_id}" starts before the step before it`,
      line,
    });
  }
  if (start !== undefined) trajectory.lastStepStart = start;

  trajectory.steps.push(step);
}

function route(state: ReaderState, record: AtifRecord, line: number): void {
  switch (record.type) {
    case "meta":
      takeMeta(state, record, line);
      return;
    case "session":
      takeSession(state, record, line);
      return;
    case "trajectory":
      takeTrajectory(state, record, line);
      return;
    case "step":
      takeStep(state, record, line);
      return;
    case "extension":
      state.extensions.push(record);
      return;
  }
}

function checkStepCounts(state: ReaderState): void {
  for (const trajectory of state.trajectories.values()) {
    const { step_count, first_step_id } = trajectory.record.trajectory;
    const id = trajectory.record.trajectory_id;

    if (step_count !== undefined && step_count !== trajectory.steps.length) {
      throw new AtifError(
        "step-count-mismatch",
        `trajectory "${id}" declares step_count ${step_count} but has ${trajectory.steps.length} step records`,
        trajectory.line,
      );
    }

    if (first_step_id !== undefined && trajectory.steps.length === 0) {
      throw new AtifError(
        "step-count-mismatch",
        `trajectory "${id}" declares first_step_id with no step records`,
        trajectory.line,
      );
    }
  }
}

/** The step ids a trajectory supplies to a Delta child: its own, plus what its own parent chain supplies to it. */
function suppliedStepIds(state: ReaderState, id: string, visited: Set<string>): Set<number> {
  const trajectory = state.trajectories.get(id);
  const supplied = new Set<number>();
  if (trajectory === undefined || visited.has(id)) return supplied;
  visited.add(id);

  const first = trajectory.firstStepId ?? 1;
  for (let index = 0; index < trajectory.steps.length; index += 1) supplied.add(first + index);

  // The prefix ends where hydrate's prefixEnd says: before the own steps, or at parent_step_id for a Delta
  // child with no steps and no first_step_id of its own.
  const { parent_trajectory_id, parent_steps_excluded, parent_step_id } =
    trajectory.record.trajectory;
  if (parent_steps_excluded === true && parent_trajectory_id !== undefined) {
    const own = trajectory.firstStepId !== undefined || trajectory.steps.length > 0;
    const end = own ? first - 1 : (parent_step_id ?? 0);
    for (const stepId of suppliedStepIds(state, parent_trajectory_id, visited)) {
      if (stepId <= end) supplied.add(stepId);
    }
  }

  return supplied;
}

function checkDeltaPrefixes(state: ReaderState): void {
  for (const trajectory of state.trajectories.values()) {
    const { parent_trajectory_id, parent_steps_excluded } = trajectory.record.trajectory;
    if (parent_steps_excluded !== true || parent_trajectory_id === undefined) continue;

    const first = trajectory.firstStepId ?? 1;
    const inherited = suppliedStepIds(state, parent_trajectory_id, new Set());
    for (let stepId = 1; stepId < first; stepId += 1) {
      if (inherited.has(stepId)) continue;
      throw new AtifError(
        "non-contiguous-step-id",
        `Delta trajectory "${trajectory.record.trajectory_id}" starts at step ${first} but its parent chain supplies no step ${stepId}`,
        trajectory.line,
      );
    }
  }
}

function checkLineage(state: ReaderState): void {
  const settled = new Set<string>();

  for (const start of state.trajectories.keys()) {
    const path: string[] = [];
    let current: string | undefined = start;

    while (current !== undefined && !settled.has(current)) {
      if (path.includes(current)) {
        throw new AtifError(
          "lineage-cycle",
          `parent_trajectory_id cycles through ${[...path.slice(path.indexOf(current)), current].join(" -> ")}`,
          state.trajectories.get(current)?.line,
        );
      }

      path.push(current);
      const parent: string | undefined =
        state.trajectories.get(current)?.record.trajectory.parent_trajectory_id;
      current = parent !== undefined && state.trajectories.has(parent) ? parent : undefined;
    }

    for (const id of path) settled.add(id);
  }
}

function finish(state: ReaderState): AtifTrajectory {
  if (state.meta === undefined) {
    throw new AtifError("invalid-meta-header", "line 1 is not a meta record", 1);
  }

  checkStepCounts(state);
  checkDeltaPrefixes(state);
  checkLineage(state);

  const trajectories: TrajectoryWithSteps[] = [...state.trajectories.values()].map((entry) => {
    const { step_count: _count, ...trajectory } = entry.record.trajectory;
    const firstStepId = entry.steps.length === 0 ? undefined : entry.firstStepId;
    const hydrated =
      firstStepId === undefined ? trajectory : { ...trajectory, first_step_id: firstStepId };
    return {
      type: "trajectory",
      session_id: entry.record.session_id,
      trajectory_id: entry.record.trajectory_id,
      trajectory: hydrated,
      steps: entry.steps,
    };
  });

  return {
    meta: state.meta,
    sessions: state.sessions,
    trajectories,
    extensions: state.extensions,
  };
}

/**
 * Parses the text of an ATIF v2.0 trajectories document.
 *
 * @throws {AtifError} the first rule the document breaks, with its line
 */
export function parseAtifV2(text: string): AtifReadResult {
  const state: ReaderState = {
    meta: undefined,
    sessions: [],
    sessionsOnTrajectories: new Set(),
    trajectories: new Map(),
    extensions: [],
    warnings: [],
  };
  const lines = splitLines(text, state.warnings);
  if (lines.length === 0) throw new AtifError("invalid-document-framing", "the document is empty");

  lines.forEach((raw, index) => {
    const line = index + 1;
    const parsed = parseLine(raw, line);
    const record = line === 1 ? metaHeader(parsed, state.warnings) : parsed;

    validateRecord(record, line);
    route(state, record, line);
  });

  return { document: finish(state), warnings: state.warnings };
}

// A v1 file names its continuation and subagent files by path. They resolve beside it, and only beside it: a
// trajectory is untrusted input, so an absolute path, a parent segment, or a URL stays unresolved.
function siblingResolver(directory: string): (ref: string) => string | undefined {
  return (ref) => {
    const outside =
      isAbsolute(ref) ||
      ref.split(/[\\/]/).includes("..") ||
      URI_SCHEME.test(ref) ||
      ref.length === 0;
    if (outside) return undefined;

    const file = resolve(directory, ref);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };
}

function parseByFormat(format: AtifFormat, text: string, path: string): AtifReadResult {
  switch (format) {
    case "v2-trajectories":
      return parseAtifV2(text);
    case "v1-minified":
    case "v1-document":
      return parseAtifV1(text, { resolve: siblingResolver(dirname(path)) });
    case "v2-events":
      throw new AtifError(
        "invalid-record-type",
        'an ATIF events document (meta.document_type "events"); verbatim reads trajectories documents, so consolidate it first',
      );
    case "v2-events-headerless":
      throw new AtifError(
        "invalid-meta-header",
        "line 1 is an event record, a headerless ATIF events stream; verbatim reads trajectories documents",
      );
  }
}

/**
 * Reads an ATIF file of any format verbatim accepts: a v2.0 trajectories document, the same inside a
 * .atif.tar.zst archive, or a v1.x document, with the blobs it references.
 *
 * @throws {AtifError} the first rule the file breaks, or the name of a format verbatim does not read
 */
export function readAtifFile(path: string): AtifFile {
  const bytes = readFileSync(path);
  const source = isArchive(bytes)
    ? readArchive(bytes)
    : { text: bytes.toString("utf8"), blobs: openBlobDirectory(dirname(path)) };
  const format = detectAtifFormat(source.text);

  return { ...parseByFormat(format, source.text, path), format, blobs: source.blobs };
}
