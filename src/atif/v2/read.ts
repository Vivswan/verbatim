// Reads an ATIF v2.0 trajectories document line by line, enforcing the cross-line rules the record schema cannot
// say, and refuses on the first break, naming the rule. Line 1's manifest is held to the body records once they
// are all read, then dropped: the spec makes the body authoritative, and the writer rebuilds it. readAtifFile reads
// the file as a stream from its first byte, a pipe included, detects the format, and feeds a v2 document to the
// reader one line at a time, so a file past the runtime's string limit reads.
import { existsSync, readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { buffer } from "node:stream/consumers";
import { pick } from "es-toolkit";
import pointer from "json-pointer";
import { beside } from "../../shared/fs.ts";
import { isJsonObject, type JsonObject, ownValue } from "../../shared/json.ts";
import { lines, namedLines } from "../../shared/lines.ts";
import {
  ARCHIVE_MAGIC_BYTES,
  type BlobStore,
  isArchive,
  openBlobDirectory,
  readArchive,
} from "../document/blobs.ts";
import { type AtifFormat, detectAtifFormat } from "../document/detect.ts";
import {
  buildLineage,
  type EventLists,
  type Lineage,
  prefixEnd,
  type StepIndex,
  stepIndex,
} from "../document/lineage.ts";
import { stepIdAt } from "../document/model.ts";
import {
  type Action,
  type AgentMetadata,
  AtifError,
  type AtifReadResult,
  type AtifRecord,
  type AtifTrajectory,
  type DocumentManifest,
  type DocumentMeta,
  type ExtensionRecord,
  type Finding,
  MANIFEST_TRAJECTORY_FIELDS,
  type ManifestTrajectoryRecord,
  type MetaRecord,
  type SessionRecord,
  type Step,
  type StepRecord,
  type Timestamp,
  type TrajectoryRecord,
  type TrajectoryWithSteps,
} from "../document/records.ts";
import { compareTimestamps, floatLiteral, parseJson, shown, stripBom } from "../document/util.ts";
import { DOCUMENT, type Placed, TRAJECTORY_RECORD, typedAt } from "../schema/position.ts";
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
// The catalogs a manifest preview must leave to the body record (the spec's manifest preview rules).
const MANIFEST_CATALOGS: readonly (keyof AgentMetadata)[] = [
  "system_instructions",
  "tools",
  "skills",
  "mcp_servers",
  "subagents",
];
// The Timestamp fields a preview carries; a string elsewhere is text, whatever it spells.
const TIMESTAMP_KEYS = new Set(["start_time", "end_time"]);
// How far two floats may sit apart and agree: the conformance comparator's tolerances.
const RELATIVE_TOLERANCE = 1e-9;
const ABSOLUTE_TOLERANCE = 1e-12;
// What the rules over the whole document read of a step, its actions, and its compaction: the ids and event lists
// the step index is built from, and a compaction's range bounds. Of a trajectory record they read what the writer's
// manifest preview carries (MANIFEST_TRAJECTORY_FIELDS, the model by its name alone). A text, an argument, an
// output, a metric, or a payload is read by none of them.
const STEP_CHECKED = ["source", "event_ids"] as const;
const ACTION_CHECKED = ["action_id", "name", "parent_action_id", "event_ids"] as const;
const COMPACTION_CHECKED = [
  "event_id_start",
  "event_id_end",
  "step_id_start",
  "step_id_end",
] as const;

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
 * What the reader holds of each record past its own rules, for the rules it runs over the whole document: the
 * record as given, for the document the reader gives back, or what those rules alone read (stepChecked,
 * trajectoryChecked, no extension record), for the writer's check, which gives no document back and so holds no
 * second copy of the text.
 */
interface Held {
  readonly step: (step: Step) => Step;
  readonly trajectory: (record: TrajectoryRecord) => TrajectoryRecord;
  readonly extension: (record: ExtensionRecord) => ExtensionRecord | undefined;
}

/**
 * A trajectory as the reader gathers it; firstStepId is the declared first_step_id, 1 for a root without one,
 * and unknown for a Delta child until its first step; stepLines holds each step record's line, for the checks
 * that run once every record is read.
 */
interface TrajectoryState {
  readonly record: TrajectoryRecord;
  readonly line: number;
  firstStepId: number | undefined;
  readonly steps: Step[];
  readonly stepLines: number[];
  readonly actionIds: Set<string>;
  lastStepStart: Timestamp | undefined;
}

interface ReaderState {
  readonly held: Held;
  meta: DocumentMeta | undefined;
  manifest: DocumentManifest | undefined;
  readonly sessions: Map<string, SessionRecord>;
  readonly sessionsOnTrajectories: Set<string>;
  readonly trajectories: Map<string, TrajectoryState>;
  readonly extensions: ExtensionRecord[];
  readonly warnings: Finding[];
}

/** A populated manifest value the body record does not carry, at its JSON pointer on the record. */
interface Disagreement {
  readonly path: string;
  readonly preview: unknown;
  readonly body: unknown;
}

/** One bound of a compaction range: the step it names, and the event that named it, when one did. */
interface RangeBound {
  readonly step: number | undefined;
  readonly event: string | undefined;
}

/** Where a manifest preview's values sit in the schema: the body record's place, so a payload is told from a field. */
interface PreviewPlace {
  readonly root: Placed;
  readonly prefix: readonly (string | number)[];
}

/**
 * How a manifest value is held to the body's: `whole` compares an object's keys both ways (inside a list, or a
 * map of payloads); `opaque` drops the empty-list leniency and the instant reading (inside a free payload).
 */
interface Hold {
  readonly whole: boolean;
  readonly opaque: boolean;
}

/** The objects two compared values sit in, which keep the JSON spelling of their numbers. */
interface Holders {
  readonly preview: object;
  readonly body: object;
}

/** One descent of the manifest comparison: where the values sit in the schema, and how they are held. */
interface Walk {
  readonly place: PreviewPlace;
  readonly hold: Hold;
}

// A step as the whole-document rules read it: its ids and event lists, its compaction's range bounds.
function stepChecked(step: Step): Step {
  return {
    ...pick(step, STEP_CHECKED),
    ...(step.actions === undefined
      ? {}
      : { actions: step.actions.map((action) => pick(action, ACTION_CHECKED)) }),
    ...(step.compaction === undefined
      ? {}
      : { compaction: pick(step.compaction, COMPACTION_CHECKED) }),
  };
}

// A trajectory record as the whole-document rules and the writer's manifest preview read it.
function trajectoryChecked(record: TrajectoryRecord): TrajectoryRecord {
  const { name, model } = record.trajectory.agent;

  return {
    ...record,
    trajectory: {
      ...pick(record.trajectory, MANIFEST_TRAJECTORY_FIELDS),
      agent: { name, ...(model?.name === undefined ? {} : { model: { name: model.name } }) },
    },
  };
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();

  return lines;
}

// The first line's byte order mark comes off here, so a text's lines and a file's meet one rule.
function firstLine(raw: string, warnings: Finding[]): string {
  const body = stripBom(raw);
  if (body.stripped) {
    warnings.push({
      rule: "reader-stripped-bom",
      message: "stripped a UTF-8 byte order mark",
      line: 1,
    });
  }

  return body.text;
}

function parseLine(raw: string, line: number): JsonObject {
  if (raw.trim() === "") throw new AtifError("invalid-json", "the line is empty", line);

  const value = parseJson(raw, { line });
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

// An events document is refused by its kind, not at a line: a file's first line tells it before the reader runs,
// and a document in memory's meta tells it here, so the two name one refusal.
function eventsDocument(documentType: string): AtifError {
  return new AtifError(
    "invalid-record-type",
    `an ATIF events document (meta.document_type "${documentType}"); verbatim reads trajectories documents, so consolidate it first`,
  );
}

// The two events formats, refused by name from the first line.
function eventsRefusal(format: "v2-events" | "v2-events-headerless"): AtifError {
  if (format === "v2-events") return eventsDocument("events");

  return new AtifError(
    "invalid-meta-header",
    "line 1 is an event record, a headerless ATIF events stream; verbatim reads trajectories documents",
  );
}

function takeMeta(state: ReaderState, record: MetaRecord, line: number): void {
  if (line !== 1) throw new AtifError("invalid-meta-header", "a second meta record", line);

  if (record.meta.document_type !== "trajectories") {
    throw eventsDocument(record.meta.document_type);
  }

  const { manifest, ...meta } = record.meta;
  state.meta = meta;
  state.manifest = manifest;
}

function takeSession(state: ReaderState, record: SessionRecord, line: number): void {
  if (state.sessions.has(record.session_id)) {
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
  state.sessions.set(record.session_id, record);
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

  if (!delta && first_step_id !== undefined && first_step_id !== 1) {
    throw new AtifError(
      "non-contiguous-step-id",
      `trajectory "${id}" declares first_step_id ${first_step_id} but is not a Delta trajectory, so its steps start at 1`,
      line,
    );
  }

  if (record.session_id !== undefined) state.sessionsOnTrajectories.add(record.session_id);
  warnChronology(state, record.trajectory, `trajectory "${id}"`, line);
  state.trajectories.set(id, {
    record: state.held.trajectory(record),
    line,
    firstStepId: first_step_id ?? (delta ? undefined : 1),
    steps: [],
    stepLines: [],
    actionIds: new Set(),
    lastStepStart: undefined,
  });
}

/** Why `sessionId` on a record of `trajectory` is wrong, or undefined when it is the trajectory's own. */
function sessionMismatch(sessionId: string, trajectory: TrajectoryState): string | undefined {
  const own = trajectory.record.session_id;
  if (sessionId === own) return undefined;

  return own === undefined
    ? `session_id "${sessionId}" on a trajectory that has none`
    : `session_id "${sessionId}" differs from its trajectory's "${own}"`;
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

// What makes an action errored by the spec's words ("true on tool error or non-zero exit status"): its error,
// or a non-zero exit code on the canonical variants that carry one.
function failureOf(action: Action): string | undefined {
  if (action.error !== undefined) return "an error";

  const canonical = action.canonical;
  let exit: unknown;
  if (canonical?.type === "shell_command") exit = canonical.shell_command.exit_code;
  if (canonical?.type === "script_exec") exit = canonical.script_exec.exit_code;

  return typeof exit === "number" && exit !== 0 ? `exit code ${exit}` : undefined;
}

// An action's failure implies errored (the spec's sticky flag), so the document holds one error state: an absent
// flag beside a failure is filled here, and false beside one is refused.
function withErroredActions(step: Step, line: number): Step {
  if (step.actions === undefined) return step;

  const actions = step.actions.map((action) => {
    const failure = failureOf(action);
    if (failure === undefined || action.errored === true) return action;
    if (action.errored === false) {
      throw new AtifError(
        "schema-violation",
        `action "${action.action_id}" carries ${failure} but declares errored false`,
        line,
      );
    }

    return { ...action, errored: true };
  });

  return { ...step, actions };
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

  const mismatch =
    record.session_id === undefined ? undefined : sessionMismatch(record.session_id, trajectory);
  if (mismatch !== undefined) throw new AtifError("invalid-envelope-id", `step ${mismatch}`, line);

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

  const { step_id: _stepId, ...declared } = record.step;
  const step = withErroredActions(declared, line);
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

  trajectory.steps.push(state.held.step(step));
  trajectory.stepLines.push(line);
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
    case "extension": {
      const kept = state.held.extension(record);
      if (kept !== undefined) state.extensions.push(kept);
      return;
    }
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

/** The trajectories as the document carries them: the first step id hydrated where steps exist, step_count left off. */
function builtTrajectories(state: ReaderState): TrajectoryWithSteps[] {
  return [...state.trajectories.values()].map((entry) => {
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
}

// The cycle a cyclic id's parent chain runs into, in edge order, named at the record opening it.
function refuseCycle(state: ReaderState, lineage: Lineage): void {
  const [start] = lineage.cyclic;
  if (start === undefined) return;

  const path: string[] = [];
  let current: string | undefined = start;
  while (current !== undefined && !path.includes(current)) {
    path.push(current);
    current = lineage.byId.get(current)?.trajectory.parent_trajectory_id;
  }
  if (current === undefined) return;

  const cycle = [...path.slice(path.indexOf(current)), current];
  throw new AtifError(
    "lineage-cycle",
    `parent_trajectory_id cycles through ${cycle.join(" -> ")}`,
    state.trajectories.get(current)?.line,
  );
}

// A Delta child's omitted prefix, every step up to where its own begin (or to parent_step_id when it has none),
// is what its parent chain supplies.
function checkDeltaPrefix(entry: TrajectoryWithSteps, line: number, lineage: Lineage): void {
  const { parent_trajectory_id, parent_steps_excluded } = entry.trajectory;
  if (parent_steps_excluded !== true || parent_trajectory_id === undefined) return;

  const parent = lineage.byId.get(parent_trajectory_id);
  if (parent === undefined) return;

  const end = prefixEnd(entry);
  const supplied = stepIndex(lineage, parent).steps;
  for (let stepId = 1; stepId <= end; stepId += 1) {
    if (supplied.has(stepId)) continue;
    throw new AtifError(
      "non-contiguous-step-id",
      `Delta trajectory "${entry.trajectory_id}" omits steps 1 to ${end} but its parent chain supplies no step ${stepId}`,
      line,
    );
  }
}

// parent_action_id names an enclosing action of the same trajectory, one its steps or its inherited prefix
// declare, and the enclosing chain ends: an action under itself, or two under each other, encloses nothing.
// Each action is walked up once: a chain that reaches a settled action is settled with it.
function checkNestedActions(
  entry: TrajectoryWithSteps,
  held: TrajectoryState,
  index: StepIndex,
): void {
  const parents = new Map<string, string>();
  const lines = new Map<string, number>();
  entry.steps.forEach((step, position) => {
    for (const action of step.actions ?? []) {
      if (action.parent_action_id === undefined) continue;
      parents.set(action.action_id, action.parent_action_id);
      lines.set(action.action_id, held.stepLines[position] as number);
    }
  });

  const settled = new Set<string>();
  for (const start of parents.keys()) {
    const path: string[] = [];
    const placed = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !settled.has(current)) {
      const seen = placed.get(current);
      if (seen !== undefined) {
        throw new AtifError(
          "unresolved-parent-action",
          `actions enclose one another through parent_action_id: ${[...path.slice(seen), current].join(" -> ")}`,
          lines.get(current),
        );
      }

      placed.set(current, path.length);
      path.push(current);
      const parent: string | undefined = parents.get(current);
      if (parent !== undefined && !index.actions.has(parent)) {
        throw new AtifError(
          "unresolved-parent-action",
          `action "${current}" names parent_action_id "${parent}", which no action of trajectory "${entry.trajectory_id}" declares`,
          lines.get(current),
        );
      }
      current = parent;
    }

    for (const id of path) settled.add(id);
  }
}

// A range bound as hydrate fills it: the step the event id resolves to where the file resolves it, else the id
// declared.
function rangeBound(
  eventId: string | undefined,
  declared: number | undefined,
  index: StepIndex,
): RangeBound {
  const resolved = eventId === undefined ? undefined : index.events.get(eventId);

  return resolved === undefined
    ? { step: declared, event: undefined }
    : { step: resolved, event: eventId };
}

/** The events the step's lists put after `event`, one list at a time. */
function following(event: string, lists: EventLists): string[] {
  return lists.flatMap((list) => {
    const at = list.indexOf(event);

    return at === -1 ? [] : list.slice(at + 1);
  });
}

// Whether the step's lists put `first` before `second`: each list (the step's own event_ids, each action's) is in
// encounter order, and an event two lists share chains them, so a result follows the declaring event the step and
// its action both carry, while two parallel actions' results stay unordered.
function precedes(first: string, second: string, lists: EventLists): boolean {
  const seen = new Set([first]);
  const queue = [first];
  for (const event of queue) {
    for (const later of following(event, lists)) {
      if (later === second) return true;
      if (seen.has(later)) continue;
      seen.add(later);
      queue.push(later);
    }
  }

  return false;
}

// Two bounds in one step run backwards only where the step's lists put the end before the start; a range of one
// event is in order, though a list may repeat the id (the schema asks no uniqueness of event_ids).
function runsBackwards(start: RangeBound, end: RangeBound, index: StepIndex): boolean {
  if (start.step === undefined || end.step === undefined) return false;
  if (start.step !== end.step) return start.step > end.step;
  if (start.event === undefined || end.event === undefined || start.event === end.event)
    return false;

  return precedes(end.event, start.event, index.lists.get(start.step) ?? []);
}

// A compaction's range names steps at or before it, first bound first: a header event before step 1 resolves to
// step 1 itself.
function checkCompactionRanges(
  entry: TrajectoryWithSteps,
  held: TrajectoryState,
  index: StepIndex,
): void {
  entry.steps.forEach((step, position) => {
    const compaction = step.compaction;
    if (compaction === undefined) return;

    const line = held.stepLines[position];
    const start = rangeBound(compaction.event_id_start, compaction.step_id_start, index);
    const end = rangeBound(compaction.event_id_end, compaction.step_id_end, index);
    if (runsBackwards(start, end, index)) {
      const where =
        start.step === end.step
          ? `within step ${start.step}, from event "${compaction.event_id_start}" to event "${compaction.event_id_end}"`
          : `from step ${start.step} to step ${end.step}`;
      throw new AtifError("schema-violation", `compaction range runs backwards, ${where}`, line);
    }

    const own = stepIdAt(entry, position);
    const last = end.step ?? start.step;
    if (last !== undefined && last > own) {
      throw new AtifError(
        "schema-violation",
        `compaction range ends at step ${last}, past step ${own} of "${entry.trajectory_id}", the step compacting it`,
        line,
      );
    }
  });
}

// No mathjs here: its equal coerces strings and units and reads 1 and 1.0 as one value, where the comparator
// tells an integer literal from a float literal (scalarsAgree, below).
/** Whether two floats agree: within the comparator's relative tolerance, or its absolute one near zero. */
function floatsAgree(preview: number, body: number): boolean {
  const scale = Math.max(Math.abs(preview), Math.abs(body));

  return Math.abs(preview - body) <= Math.max(RELATIVE_TOLERANCE * scale, ABSOLUTE_TOLERANCE);
}

/**
 * Whether two scalars agree: a Timestamp field by its instant, two integer literals exactly, a float literal
 * within tolerance (the spelling, not the value, tells them apart: 1000000000.0 is a float), anything else as given.
 */
function scalarsAgree(
  preview: unknown,
  body: unknown,
  holders: Holders,
  key: string,
  hold: Hold,
): boolean {
  const instant = !hold.opaque && TIMESTAMP_KEYS.has(key);
  if (instant && typeof preview === "string" && typeof body === "string") {
    return compareTimestamps(preview, body) === 0;
  }

  if (typeof preview === "number" && typeof body === "number") {
    const integers =
      floatLiteral(holders.preview, key) === undefined &&
      floatLiteral(holders.body, key) === undefined;

    return integers ? preview === body : floatsAgree(preview, body);
  }

  return preview === body;
}

// The three walkers below recurse into one another, so the entry point cannot sit last.
function listDisagreement(
  preview: readonly unknown[],
  body: readonly unknown[],
  path: readonly (string | number)[],
  walk: Walk,
): Disagreement | undefined {
  if (preview.length !== body.length) return { path: pointerOf(path), preview, body };

  const holders = { preview, body };
  const inner = { ...walk, hold: { ...walk.hold, whole: true } };
  for (const [index, item] of preview.entries()) {
    const found = valueDisagreement(
      item,
      body[index],
      holders,
      String(index),
      [...path, index],
      inner,
    );
    if (found !== undefined) return found;
  }

  return undefined;
}

function objectDisagreement(
  preview: JsonObject,
  body: JsonObject,
  path: readonly (string | number)[],
  walk: Walk,
): Disagreement | undefined {
  // A body key the preview lacks fails a whole comparison, unless it holds an empty list outside a payload.
  const unmatched = (key: string): boolean => {
    if (Object.hasOwn(preview, key)) return false;
    const value = body[key];

    return walk.hold.opaque || !Array.isArray(value) || value.length > 0;
  };
  if (walk.hold.whole && Object.keys(body).some(unmatched)) {
    return { path: pointerOf(path), preview, body };
  }

  const holders = { preview, body };
  for (const key of Object.keys(preview)) {
    const found = valueDisagreement(
      preview[key],
      ownValue(body, key),
      holders,
      key,
      [...path, key],
      walk,
    );
    if (found !== undefined) return found;
  }

  return undefined;
}

/**
 * The first populated value of `preview` that `body` does not carry, judged as the conformance comparator judges
 * a manifest: a typed object by the keys the preview carries, a list and a map of payloads whole, a key the body
 * lacks a disagreement unless the preview's is an empty list outside a payload, scalars as scalarsAgree says.
 * isDeepStrictEqual cannot give the subset reading, the instants, or the tolerance, so the walk is written here.
 */
function valueDisagreement(
  preview: unknown,
  body: unknown,
  holders: Holders,
  key: string,
  path: readonly (string | number)[],
  walk: Walk,
): Disagreement | undefined {
  const kind = typedAt(walk.place.root, [...walk.place.prefix, ...path]);
  const opaque = walk.hold.opaque || kind === "free";
  const hold = { opaque, whole: walk.hold.whole || opaque || kind === "namespaces" };
  const inner = { ...walk, hold };
  if (Array.isArray(preview) && Array.isArray(body)) {
    return listDisagreement(preview, body, path, inner);
  }
  if (isJsonObject(preview) && isJsonObject(body)) {
    return objectDisagreement(preview, body, path, inner);
  }

  const emptyList = !opaque && Array.isArray(preview) && preview.length === 0;
  const agree = body === undefined ? emptyList : scalarsAgree(preview, body, holders, key, hold);

  return agree ? undefined : { path: pointerOf(path), preview, body };
}

/** The first populated value of the preview object that the body object does not carry. */
function manifestDisagreement(
  preview: unknown,
  body: unknown,
  place: PreviewPlace,
): Disagreement | undefined {
  if (!isJsonObject(preview) || !isJsonObject(body)) return undefined;

  return objectDisagreement(preview, body, [], { place, hold: { whole: false, opaque: false } });
}

// The record path a disagreement names, in the form the layer's other refusals take (Ajv's instancePath).
function pointerOf(path: readonly (string | number)[]): string {
  return pointer.compile(path.map(String));
}

function refuseManifest(what: string, found: Disagreement): never {
  throw new AtifError(
    "invalid-manifest",
    `manifest ${what} at ${found.path} is ${shown(found.preview)} but the record says ${shown(found.body)}`,
    1,
  );
}

function checkManifestSession(state: ReaderState, preview: SessionRecord): void {
  const body = state.sessions.get(preview.session_id);
  if (body === undefined) {
    throw new AtifError(
      "invalid-manifest",
      `manifest names session "${preview.session_id}", which has no session record`,
      1,
    );
  }

  const place: PreviewPlace = { root: DOCUMENT, prefix: ["sessions", 0, "session"] };
  const found = manifestDisagreement(preview.session, body.session, place);
  if (found !== undefined) refuseManifest(`session "${preview.session_id}"`, found);
}

// The body record is compared as written: its own step_count and first_step_id are already held to the step
// records, so a preview that agrees with the record agrees with the lines.
function checkManifestTrajectory(state: ReaderState, preview: ManifestTrajectoryRecord): void {
  const id = preview.trajectory_id;
  const entry = state.trajectories.get(id);
  if (entry === undefined) {
    throw new AtifError(
      "invalid-manifest",
      `manifest names trajectory "${id}", which has no trajectory record`,
      1,
    );
  }

  if (preview.session_id !== undefined && preview.session_id !== entry.record.session_id) {
    const body = entry.record.session_id;
    refuseManifest(`trajectory "${id}"`, {
      path: "/session_id",
      preview: preview.session_id,
      body,
    });
  }

  const catalog = MANIFEST_CATALOGS.find((key) => preview.trajectory.agent?.[key] !== undefined);
  if (catalog !== undefined) {
    throw new AtifError(
      "invalid-manifest",
      `manifest trajectory "${id}" inlines agent.${catalog}, which the manifest leaves to the body record`,
      1,
    );
  }

  const place: PreviewPlace = { root: TRAJECTORY_RECORD, prefix: ["trajectory"] };
  const found = manifestDisagreement(preview.trajectory, entry.record.trajectory, place);
  if (found !== undefined) refuseManifest(`trajectory "${id}"`, found);
}

// Every populated manifest field agrees with its body record, and a record previewed is previewed once: the
// spec's manifest preview rules.
function checkManifest(state: ReaderState): void {
  const seen = new Set<string>();
  for (const preview of state.manifest?.sessions ?? []) {
    if (seen.has(preview.session_id)) {
      throw new AtifError(
        "invalid-manifest",
        `manifest lists session "${preview.session_id}" twice`,
        1,
      );
    }
    seen.add(preview.session_id);
    checkManifestSession(state, preview);
  }

  seen.clear();
  for (const preview of state.manifest?.trajectories ?? []) {
    if (seen.has(preview.trajectory_id)) {
      throw new AtifError(
        "invalid-manifest",
        `manifest lists trajectory "${preview.trajectory_id}" twice`,
        1,
      );
    }
    seen.add(preview.trajectory_id);
    checkManifestTrajectory(state, preview);
  }
}

function finish(state: ReaderState): AtifTrajectory {
  if (state.meta === undefined) {
    throw new AtifError("invalid-meta-header", "line 1 is not a meta record", 1);
  }

  checkStepCounts(state);

  const trajectories = builtTrajectories(state);
  const lineage = buildLineage(trajectories);
  refuseCycle(state, lineage);
  for (const entry of trajectories) {
    const held = state.trajectories.get(entry.trajectory_id) as TrajectoryState;
    const index = stepIndex(lineage, entry);
    checkDeltaPrefix(entry, held.line, lineage);
    checkNestedActions(entry, held, index);
    checkCompactionRanges(entry, held, index);
  }
  checkManifest(state);

  return {
    meta: state.meta,
    sessions: [...state.sessions.values()],
    trajectories,
    extensions: state.extensions,
  };
}

// A line to its record: parsed, the meta header taken on line 1, and held to the record rules.
function recordOf(text: string, line: number, warnings: Finding[]): AtifRecord {
  const parsed = parseLine(text, line);
  const record = line === 1 ? metaHeader(parsed, warnings) : parsed;
  validateRecord(record, line);

  return record;
}

/**
 * Holds each line to what the reader asks of it alone: the first line's format, then every record's schema and
 * single-record rules. The rules over the whole document (the steps a Delta child inherits, a compaction's range)
 * read what hydration derives, so a document in memory is held to these as given, and to the rest once hydrated.
 *
 * @throws {AtifError} the first line's format, or the first rule a record breaks
 */
export function validateLines(lines: Iterable<string>): void {
  const warnings: Finding[] = [];
  let line = 0;
  for (const raw of lines) {
    line += 1;
    if (line === 1) {
      const format = detectAtifFormat(raw);
      if (format === "v2-events") throw eventsRefusal(format);
    }

    recordOf(raw, line, warnings);
  }
}

/** A reader fed one line at a time, in order; `finish` gives the document once the last line is in. */
export interface LineReader {
  /**
   * Takes the next line, without its newline; the first may carry the byte order mark.
   *
   * @throws {AtifError} the line breaks a record rule, or a rule against the lines before it
   */
  take(raw: string): void;

  /**
   * The document the lines made, with the warnings.
   *
   * @throws {AtifError} no line was taken, or a rule over the whole document breaks
   */
  finish(): AtifReadResult;
}

/**
 * The writer's check of the document it spells, fed its lines one at a time: every rule the reader holds a
 * document to, `finish` giving the warnings once the last line is in, and never a document. The records are held
 * as those rules and the writer's own manifest preview read them, so a manifest from elsewhere, naming a field the
 * check does not hold, is not what this checks.
 */
export interface WriteCheck {
  /**
   * Takes the next line, without its newline; the first may carry the byte order mark.
   *
   * @throws {AtifError} the line breaks a record rule, or a rule against the lines before it
   */
  take(raw: string): void;

  /**
   * The warnings the lines drew.
   *
   * @throws {AtifError} no line was taken, or a rule over the whole document breaks
   */
  finish(): readonly Finding[];
}

// The reader's state machine, holding of each record what `held` says.
function reader(held: Held): LineReader {
  const state: ReaderState = {
    held,
    meta: undefined,
    manifest: undefined,
    sessions: new Map(),
    sessionsOnTrajectories: new Set(),
    trajectories: new Map(),
    extensions: [],
    warnings: [],
  };
  let line = 0;
  // A first line that is the byte order mark alone is held back: an empty document when nothing follows, an empty
  // line 1 otherwise.
  let markAlone = false;

  return {
    take(raw) {
      if (markAlone) {
        markAlone = false;
        parseLine("", 1);
      }

      line += 1;
      const text = line === 1 ? firstLine(raw, state.warnings) : raw;
      if (line === 1 && text === "" && raw !== "") {
        markAlone = true;
        return;
      }

      route(state, recordOf(text, line, state.warnings), line);
    },
    finish() {
      if (line === 0 || markAlone) {
        throw new AtifError("invalid-document-framing", "the document is empty");
      }

      return { document: finish(state), warnings: state.warnings };
    },
  };
}

/** A reader of one ATIF v2.0 trajectories document, fed its lines one at a time; every record held as given. */
export function lineReader(): LineReader {
  return reader({
    step: (step) => step,
    trajectory: (record) => record,
    extension: (record) => record,
  });
}

/** The writer's check (WriteCheck) of the document it spells, holding of each record what the rules read and no extension record. */
export function writeCheck(): WriteCheck {
  const inner = reader({
    step: stepChecked,
    trajectory: trajectoryChecked,
    extension: () => undefined,
  });

  return {
    take: (raw) => inner.take(raw),
    finish: () => inner.finish().warnings,
  };
}

/**
 * Holds `text`, the line `line` of a file past its first, to the record rules a line meets when read: parsed as
 * the reader parses it (so a spelling the reader refuses, an integer past the safe range in exponent notation, is
 * refused here), the schema and the single-record rules, an action's failure against its errored flag. For a
 * writer checking a line it spelled before the line leaves.
 *
 * @throws {AtifError} the first rule the line breaks, with the line
 */
export function checkedLine(text: string, line: number): void {
  checkedRecord(parseLine(text, line), line);
}

/**
 * Holds `record`, the line `line` of a file past its first, to the record rules a line meets when read (the
 * schema and the single-record rules, an action's failure against its errored flag), for a writer that holds the
 * record and no line of it, since the line would pass the engine's string length.
 *
 * @throws {AtifError} the first rule the record breaks, with the line
 */
export function checkedRecord(record: JsonObject, line: number): void {
  validateRecord(record, line);
  if (record.type === "step") withErroredActions(record.step, line);
}

/**
 * Parses the text of an ATIF v2.0 trajectories document.
 *
 * @throws {AtifError} the first rule the document breaks, with its line
 */
export function parseAtifV2(text: string): AtifReadResult {
  const reader = lineReader();
  for (const raw of splitLines(text)) reader.take(raw);

  return reader.finish();
}

// A v1 file names its continuation and subagent files by path. They resolve beside it, and only beside it: a
// trajectory is untrusted input, so an absolute path, a parent segment, or a URL stays unresolved.
function siblingResolver(path: string): (ref: string) => string | undefined {
  return (ref) => {
    const outside =
      isAbsolute(ref) ||
      ref.split(/[\\/]/).includes("..") ||
      URI_SCHEME.test(ref) ||
      ref.length === 0;
    if (outside) return undefined;

    const file = beside(path, ref);
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };
}

function parseByFormat(format: AtifFormat, text: string, path: string): AtifReadResult {
  switch (format) {
    case "v2-trajectories":
      return parseAtifV2(text);
    case "v1-minified":
    case "v1-document":
      return parseAtifV1(text, { resolve: siblingResolver(path) });
    case "v2-events":
    case "v2-events-headerless":
      throw eventsRefusal(format);
  }
}

// The chunks holding the file's first ARCHIVE_MAGIC_BYTES, fewer only when the file ends before them. Not
// stream-head: its node branch crashes with an unhandled ENOENT on a missing file, and its web branch takes a
// web stream, so the file's would need wrapping first.
async function leadingChunks(chunks: AsyncIterableIterator<Buffer>): Promise<Buffer[]> {
  const head: Buffer[] = [];
  let size = 0;
  while (size < ARCHIVE_MAGIC_BYTES) {
    const next = await chunks.next();
    if (next.done) break;

    head.push(next.value);
    size += next.value.length;
  }

  return head;
}

// The file's chunks from its first: a pipe has no position to read back from, so the chunks the format was told
// from go ahead of the rest.
async function* fromStart(
  head: readonly Buffer[],
  rest: AsyncIterableIterator<Buffer>,
): AsyncGenerator<Buffer> {
  yield* head;
  for await (const chunk of rest) yield chunk;
}

// A v2 trajectories document goes through the reader line by line, so a file past the runtime's string limit
// reads; every other format is read whole, a v1 document being one JSON value and the two events formats refused
// by name.
async function parseLines(
  given: AsyncIterableIterator<string>,
  path: string,
): Promise<AtifReadResult & { readonly format: AtifFormat }> {
  // A line past what one string holds is a framing refusal at its line, from whichever draw meets it.
  const lines = namedLines(
    given,
    (error) => new AtifError("invalid-document-framing", `${path}: ${error.detail}`, error.line),
  );
  const first = await lines.next();
  const opening = first.done ? "" : first.value;
  const format = detectAtifFormat(opening);
  if (format !== "v2-trajectories") {
    const whole = first.done ? [] : [opening, ...(await Array.fromAsync(lines))];

    return { ...parseByFormat(format, whole.join("\n"), path), format };
  }

  const reader = lineReader();
  reader.take(opening);
  for await (const raw of lines) reader.take(raw);

  return { ...reader.finish(), format };
}

/**
 * Reads an ATIF file of any format verbatim accepts, a pipe included: a v2.0 trajectories document, line by line,
 * the same inside a .atif.tar.zst archive, read whole, or a v1.x document, with the blobs it references.
 *
 * @throws {AtifError} the first rule the file breaks, or the name of a format verbatim does not read
 */
export async function readAtifFile(path: string): Promise<AtifFile> {
  // The handle owns the descriptor, closed with this scope on every path: a refusal that ends the iteration early
  // destroys the stream, whose own close would carry that abort in place of the refusal.
  await using handle = await open(path);
  const stream = handle.createReadStream({ autoClose: false });
  const chunks: AsyncIterableIterator<Buffer> = stream[Symbol.asyncIterator]();
  const head = await leadingChunks(chunks);
  const bytes = fromStart(head, chunks);
  if (isArchive(Buffer.concat(head))) {
    const archive = readArchive(await buffer(bytes));
    const format = detectAtifFormat(archive.text);

    return { ...parseByFormat(format, archive.text, path), format, blobs: archive.blobs };
  }

  return { ...(await parseLines(lines(bytes), path)), blobs: openBlobDirectory(path) };
}
