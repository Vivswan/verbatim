// Serializes the in-memory document as ATIF v2.0 NDJSON: hydrated, each record's keys in the schema's order, the
// manifest rebuilt from the body, and every line read back through the reader before any byte leaves, so the whole
// text passed the record schema and every cross-line rule. The text is given line by line, spelled once to check it
// and again as it is written, so no string ever holds a document whole. Same document, same bytes.
import { Record } from "effect";
import { pick } from "es-toolkit";
import { isDirectory } from "../../shared/fs.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import { hasLastComponent } from "../../shared/paths.ts";
import { framed, writeStaged } from "../../text/lines.ts";
import { type Blobs, writeArchive, writeBlobDirectory } from "../document/blobs.ts";
import { type StepNumbering, stepIdAt } from "../document/model.ts";
import {
  AtifError,
  type AtifReadResult,
  type AtifText,
  type AtifTrajectory,
  type ExtensionRecord,
  MANIFEST_TRAJECTORY_FIELDS,
  type ManifestTrajectory,
  type SessionRecord,
  type SizedLines,
  type Step,
  type TrajectoryRecord,
  type TrajectoryWithSteps,
} from "../document/records.ts";
import type { Mutable } from "../document/util.ts";
import { hydrate } from "./hydrate.ts";
import { lineReader, validateLines, writeCheck } from "./read.ts";

const ARCHIVE_SUFFIX = ".atif.tar.zst";
// Key orders from the schema's property lists; a key outside its list follows in insertion order.
const ENVELOPE_ORDER = [
  "type",
  "session_id",
  "trajectory_id",
  "meta",
  "session",
  "trajectory",
  "step",
  "extension",
];
const META_ORDER = ["schema_version", "document_type", "create_time", "manifest", "extensions"];
const SESSION_ORDER = [
  "title",
  "principal",
  "start_time",
  "end_time",
  "final_metrics",
  "tags",
  "extensions",
];
const TRAJECTORY_ORDER = [
  "parent_trajectory_id",
  "parent_reason",
  "parent_event_id",
  "parent_action_id",
  "parent_step_id",
  "parent_steps_excluded",
  "ancestor_trajectory_ids",
  "child_trajectory_ids",
  "trajectory_depth",
  "version",
  "title",
  "principal",
  "status",
  "error",
  "start_time",
  "end_time",
  "agent",
  "environments",
  "step_count",
  "first_step_id",
  "final_metrics",
  "tags",
  "notes",
  "modified_fields",
  "extensions",
];
const STEP_ORDER = [
  "step_id",
  "event_ids",
  "original_trajectory_id",
  "original_trajectory_reason",
  "source",
  "agent_name",
  "start_time",
  "end_time",
  "model",
  "compaction",
  "content",
  "actions",
  "citations",
  "error",
  "stop_reason",
  "metrics",
  "modified_fields",
  "extensions",
];

/** A record of a document as spelled: an object, or a hole of a sparse list, which the reader refuses as an empty line. */
export type Spelled = JsonObject | undefined;

/** A copy of `value` with the listed keys first, in that order, and no undefined values. */
function ordered(value: Record<string, unknown>, order: readonly string[]): JsonObject {
  const defined = Record.filter(value, (item): item is JsonValue => item !== undefined);

  return { ...pick(defined, order), ...defined };
}

// Each item of `list` spelled, a hole of a sparse list (which Array.prototype.map would skip) as the hole it is.
function eachOf<T, R>(list: readonly T[], spell: (item: T, index: number) => R): (R | undefined)[] {
  return Array.from(list, (item, index) => (item === undefined ? undefined : spell(item, index)));
}

// `value` with the listed keys first when it is an object; anything else as given, so the reader names it.
function spelled(value: unknown, order: readonly string[]): JsonValue {
  return isJsonObject(value) ? ordered(value, order) : (value as JsonValue);
}

/** The ids a step record's envelope carries, and what numbers its steps. */
export interface StepEnvelope extends StepNumbering {
  readonly session_id?: string;
  readonly trajectory_id: string;
}

/** A session's record as a file spells it, its keys in the schema's order. */
export function sessionRecord(record: SessionRecord): JsonObject {
  return ordered({ ...record, session: spelled(record.session, SESSION_ORDER) }, ENVELOPE_ORDER);
}

/** The record of the step at `index` of `entry`, numbered by the document's rule, its keys in the schema's order. */
export function stepRecord(entry: StepEnvelope, step: Step, index: number): JsonObject {
  const numbered = isJsonObject(step) ? { ...step, step_id: stepIdAt(entry, index) } : step;

  return ordered(
    {
      type: "step",
      session_id: entry.session_id,
      trajectory_id: entry.trajectory_id,
      step: spelled(numbered, STEP_ORDER),
    },
    ENVELOPE_ORDER,
  );
}

/** A trajectory's own record as a file spells it, its steps apart, its keys in the schema's order. */
export function trajectoryRecord(entry: TrajectoryWithSteps): JsonObject {
  const { steps: _steps, ...record } = entry;

  return ordered(
    { ...record, trajectory: spelled(entry.trajectory, TRAJECTORY_ORDER) },
    ENVELOPE_ORDER,
  );
}

/** An extension record as a file spells it, its keys in the schema's order. */
export function extensionRecord(record: ExtensionRecord): JsonObject {
  return ordered({ ...record }, ENVELOPE_ORDER);
}

// A trajectory's record and its steps', each step numbered by the document's rule.
function trajectoryRecords(entry: TrajectoryWithSteps): Spelled[] {
  return [
    trajectoryRecord(entry),
    ...eachOf(entry.steps, (step, index) => stepRecord(entry, step, index)),
  ];
}

// The body as given, key for key: each session, each trajectory with its steps numbered, each extension record.
// Nothing is derived or healed, so a reader judges the document the caller holds; a hole in a sparse list is a
// record of its own, the empty line.
function bodyRecords(document: AtifTrajectory): Spelled[] {
  return [
    ...eachOf(document.sessions, sessionRecord),
    ...eachOf(document.trajectories, trajectoryRecords).flat(),
    ...eachOf(document.extensions, extensionRecord),
  ];
}

/** The document's records as given: the meta line as given, then the body. */
function givenRecords(document: AtifTrajectory): Spelled[] {
  return [{ type: "meta", meta: spelled(document.meta, META_ORDER) }, ...bodyRecords(document)];
}

// The preview the spec asks for on batch writes: lineage, agent name and model, status, counts, and times.
function manifestTrajectory(entry: TrajectoryWithSteps): JsonObject {
  const trajectory: TrajectoryRecord["trajectory"] = {
    ...entry.trajectory,
    step_count: entry.steps.length,
  };
  const agent: Mutable<ManifestTrajectory["agent"]> = { name: trajectory.agent.name };
  if (trajectory.agent.model?.name !== undefined)
    agent.model = { name: trajectory.agent.model.name };
  const preview: ManifestTrajectory = { ...pick(trajectory, MANIFEST_TRAJECTORY_FIELDS), agent };

  return ordered(
    {
      type: "trajectory",
      session_id: entry.session_id,
      trajectory_id: entry.trajectory_id,
      trajectory: ordered({ ...preview }, TRAJECTORY_ORDER),
    },
    ENVELOPE_ORDER,
  );
}

// The manifest the spec asks for on batch writes: every session, and a preview of every trajectory.
function manifestOf(document: AtifTrajectory): JsonObject | undefined {
  const manifest: Record<string, JsonValue> = {};
  if (document.sessions.length > 0) {
    manifest.sessions = document.sessions.map(sessionRecord);
  }
  if (document.trajectories.length > 0) {
    manifest.trajectories = document.trajectories.map(manifestTrajectory);
  }

  return Object.keys(manifest).length === 0 ? undefined : manifest;
}

// The trajectory as a file declares it: its step count, and its first step id where it has steps, none where not.
function counted(entry: TrajectoryWithSteps): TrajectoryWithSteps {
  const stepCount = entry.steps.length;
  const trajectory: Mutable<TrajectoryRecord["trajectory"]> = {
    ...entry.trajectory,
    step_count: stepCount,
  };
  if (stepCount === 0) delete trajectory.first_step_id;
  else trajectory.first_step_id = entry.trajectory.first_step_id ?? 1;

  return { ...entry, trajectory };
}

/** The document as a file declares it, and its meta line. */
export interface Declared {
  readonly meta: JsonObject;
  readonly declared: AtifTrajectory;
}

/**
 * The document as a file declares it: each trajectory with its counts (step_count, and first_step_id where it has
 * steps), and the meta record with the writer's own manifest of them, a given manifest replaced.
 */
export function declaredOf(document: AtifTrajectory): Declared {
  const declared = { ...document, trajectories: document.trajectories.map(counted) };
  const meta = ordered({ ...document.meta, manifest: manifestOf(declared) }, META_ORDER);

  return { meta: { type: "meta", meta }, declared };
}

// The records a file holds: the meta line with the writer's own manifest of the body, a given one replaced, then
// the body with its counts declared.
function recordsOf(document: AtifTrajectory): Spelled[] {
  const { meta, declared } = declaredOf(document);

  return [meta, ...bodyRecords(declared)];
}

/**
 * A record spelled as its line's text, without the newline; a hole of a sparse list is the empty line. JSON.stringify
 * spells an integer-valued float below 1e21 in digits (1e20 as 100000000000000000000), an integer literal the reader
 * refuses as past 2^53 - 1, so such a float goes out in exponent notation.
 */
export function stringifyRecord(record: Spelled): string {
  if (record === undefined) return "";

  return JSON.stringify(record, (_key, value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)
      ? JSON.rawJSON(value.toExponential())
      : value,
  );
}

// Every line through `take`, the read-back a file gets, before any byte leaves; the byte count given sizes tar's
// document entry, so the writer's second pass runs the same framing over the same records.
function taken(records: readonly Spelled[], take: (line: string) => void): number {
  let byteLength = 0;

  for (const line of framed(records, stringifyRecord)) {
    byteLength += Buffer.byteLength(line);
    take(line.slice(0, -1));
  }

  return byteLength;
}

/**
 * The document as a file written from it reads back: hydrated, spelled record by record, and every line read
 * through the reader, so a document in memory meets the record schema and every cross-line rule a file meets. The
 * records are spelled as given, so a field the writer would leave off a file is judged, not healed.
 *
 * @throws {AtifError} the first rule the document breaks, at the line of its spelling where one record is at fault
 */
export function readBack(document: AtifTrajectory): AtifReadResult {
  // The records as given are held to the record rules first, so the reader names a fault at its own record as it
  // does in a file: the derivation reads into the records (a step's lists, an agent's name) and would fail on a
  // malformed one before the reader saw it. The rules over the whole document wait for the derived lineage.
  validateLines(givenRecords(document).values().map(stringifyRecord));
  const reader = lineReader();
  taken(givenRecords(hydrate(document)), (line) => reader.take(line));

  return reader.finish();
}

/** The check's refusal in the writer's words, the document not written; any other error as it came. */
export function refusedForWrite(error: unknown): never {
  if (!(error instanceof AtifError)) throw error;
  throw new AtifError(
    error.rule,
    `refusing to write an invalid document: ${error.detail}`,
    error.line,
  );
}

function checkedForWrite(records: readonly Spelled[]): number {
  try {
    const check = writeCheck();
    const byteLength = taken(records, (line) => check.take(line));
    check.finish();

    return byteLength;
  } catch (error) {
    return refusedForWrite(error);
  }
}

/**
 * `path` names a file to write: not empty, not ending in a separator, `.`, or `..`, and not a directory.
 *
 * @throws {Error} it does not, before any read of what is to be written
 */
export async function namedFile(path: string): Promise<void> {
  if (!hasLastComponent(path)) {
    throw new Error(
      `${JSON.stringify(path)} names no file to write: it is empty, or ends in a separator, \`.\`, or \`..\``,
    );
  }
  if (await isDirectory(path)) {
    throw new Error(`${JSON.stringify(path)} is a directory, not a file to write`);
  }
}

/**
 * Writes a checked document's `text` to `path` with its `blobs`: a .atif.tar.zst archive holding both, or a
 * .atif.jsonl file with the blobs in a blobs/ tree beside it, each through writeStaged (a regular file replaced
 * through a sibling renamed into place, a link or a FIFO written through).
 *
 * @throws {AtifError} a blob does not hash to its digest
 */
export async function writeOut(path: string, text: SizedLines, blobs: Blobs): Promise<void> {
  if (path.endsWith(ARCHIVE_SUFFIX)) {
    await writeStaged(path, writeArchive(text, blobs));
    return;
  }

  if (blobs.size > 0) writeBlobDirectory(path, blobs);
  await writeStaged(path, text);
}

/**
 * Spells `document` as ATIF v2.0 NDJSON, one record per line with its newline, every line checked through the
 * reader before the first is given; the lines are spelled again on each iteration, so the text is never one string,
 * and the document's records are read on each, so they stay as given until the last iteration.
 *
 * @throws {AtifError} the document would not read back as valid ATIF; the rule and the offending line are named
 */
export function writeAtifV2(document: AtifTrajectory): AtifText {
  const records = recordsOf(hydrate(document));
  const byteLength = checkedForWrite(records);

  return {
    byteLength,
    [Symbol.iterator]() {
      return framed(records, stringifyRecord);
    },
  };
}

/**
 * Writes `document` to `path` line by line: a .atif.tar.zst archive holding the document and `blobs`, or a
 * .atif.jsonl file with the blobs stored in a blobs/ tree beside it. The document and every blob are checked before
 * the first byte is written. A regular file at `path`, or none yet, is replaced through a sibling renamed into place,
 * so a refusal, a failure mid-stream, or a signal leaves whatever was at `path` as it was. A link or a FIFO there is
 * written through directly. A regular file reached through a link is truncated first; a FIFO is not.
 *
 * @throws {Error} `path` names no file (empty, ending in a separator, `.`, or `..`, or a directory), before any write
 * @throws {AtifError} the document would not read back as valid ATIF, or a blob does not hash to its digest
 */
export async function writeAtifFile(
  path: string,
  document: AtifTrajectory,
  blobs: Blobs = new Map(),
): Promise<void> {
  await namedFile(path);
  await writeOut(path, writeAtifV2(document), blobs);
}
