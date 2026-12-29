// Serializes the in-memory document as ATIF v2.0 NDJSON: hydrated, each record's keys in the schema's order, the
// manifest rebuilt from the body, and the whole text read back through the reader before it is returned, so every
// line passed the record schema and every cross-line rule before any byte leaves. Same document, same bytes.
import { writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { JsonObject, JsonValue } from "../../shared/json.ts";
import { type Blobs, writeArchive, writeBlobDirectory } from "../document/blobs.ts";
import {
  AtifError,
  type AtifTrajectory,
  type ManifestTrajectory,
  type SessionRecord,
  type TrajectoryWithSteps,
} from "../document/records.ts";
import type { Mutable } from "../document/util.ts";
import { hydrate } from "./hydrate.ts";
import { parseAtifV2 } from "./read.ts";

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

/** A copy of `value` with the listed keys first, in that order, and no undefined values. */
function ordered(value: object, order: readonly string[]): JsonObject {
  const entries = new Map(Object.entries(value).filter(([, item]) => item !== undefined));
  const listed = order.filter((key) => entries.has(key)).map((key) => [key, entries.get(key)]);
  const rest = [...entries].filter(([key]) => !order.includes(key));

  return Object.fromEntries([...listed, ...rest]);
}

function sessionRecord(record: SessionRecord): JsonObject {
  return ordered({ ...record, session: ordered(record.session, SESSION_ORDER) }, ENVELOPE_ORDER);
}

function trajectoryRecord(entry: TrajectoryWithSteps): JsonObject {
  const stepCount = entry.steps.length;
  const trajectory = {
    ...entry.trajectory,
    step_count: stepCount,
    first_step_id: stepCount === 0 ? undefined : (entry.trajectory.first_step_id ?? 1),
  };

  return ordered(
    {
      type: "trajectory",
      session_id: entry.session_id,
      trajectory_id: entry.trajectory_id,
      trajectory: ordered(trajectory, TRAJECTORY_ORDER),
    },
    ENVELOPE_ORDER,
  );
}

function stepRecords(entry: TrajectoryWithSteps): JsonObject[] {
  const firstStepId = entry.trajectory.first_step_id ?? 1;

  return entry.steps.map((step, index) =>
    ordered(
      {
        type: "step",
        session_id: entry.session_id,
        trajectory_id: entry.trajectory_id,
        step: ordered({ ...step, step_id: firstStepId + index }, STEP_ORDER),
      },
      ENVELOPE_ORDER,
    ),
  );
}

// The preview the spec asks for on batch writes: lineage, agent name and model, status, counts, and times.
function manifestTrajectory(entry: TrajectoryWithSteps): JsonObject {
  const { trajectory } = entry;
  const stepCount = entry.steps.length;
  const agent: Mutable<ManifestTrajectory["agent"]> = { name: trajectory.agent.name };
  if (trajectory.agent.model?.name !== undefined)
    agent.model = { name: trajectory.agent.model.name };
  const preview: ManifestTrajectory = {
    parent_trajectory_id: trajectory.parent_trajectory_id,
    parent_reason: trajectory.parent_reason,
    parent_step_id: trajectory.parent_step_id,
    parent_steps_excluded: trajectory.parent_steps_excluded,
    status: trajectory.status,
    start_time: trajectory.start_time,
    end_time: trajectory.end_time,
    agent,
    step_count: stepCount,
    first_step_id: stepCount === 0 ? undefined : (trajectory.first_step_id ?? 1),
  };

  return ordered(
    {
      type: "trajectory",
      session_id: entry.session_id,
      trajectory_id: entry.trajectory_id,
      trajectory: ordered(preview, TRAJECTORY_ORDER),
    },
    ENVELOPE_ORDER,
  );
}

function metaRecord(document: AtifTrajectory): JsonObject {
  const manifest: Record<string, JsonValue> = {};
  if (document.sessions.length > 0) manifest.sessions = document.sessions.map(sessionRecord);
  if (document.trajectories.length > 0) {
    manifest.trajectories = document.trajectories.map(manifestTrajectory);
  }
  const meta = {
    ...document.meta,
    manifest: Object.keys(manifest).length === 0 ? undefined : manifest,
  };

  return { type: "meta", meta: ordered(meta, META_ORDER) };
}

function lines(document: AtifTrajectory): JsonObject[] {
  return [
    metaRecord(document),
    ...document.sessions.map(sessionRecord),
    ...document.trajectories.flatMap((entry) => [trajectoryRecord(entry), ...stepRecords(entry)]),
    ...document.extensions.map((record) => ordered(record, ENVELOPE_ORDER)),
  ];
}

// JSON.stringify spells an integer-valued float below 1e21 in digits (1e20 as 100000000000000000000), an integer
// literal the reader refuses as past 2^53 - 1; such a float goes out in exponent notation.
function stringifyRecord(record: JsonObject): string {
  return JSON.stringify(record, (_key, value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)
      ? JSON.rawJSON(value.toExponential())
      : value,
  );
}

/**
 * Serializes `document` as ATIF v2.0 NDJSON, one record per line and a trailing newline.
 *
 * @throws {AtifError} the document would not read back as valid ATIF; the rule and the offending line are named
 */
export function writeAtifV2(document: AtifTrajectory): string {
  const text = `${lines(hydrate(document)).map(stringifyRecord).join("\n")}\n`;

  try {
    parseAtifV2(text);
  } catch (error) {
    if (!(error instanceof AtifError)) throw error;
    throw new AtifError(
      error.rule,
      `refusing to write an invalid document: ${error.detail}`,
      error.line,
    );
  }

  return text;
}

/**
 * Writes `document` to `path`: a .atif.tar.zst archive holding the document and `blobs`, or a .atif.jsonl file
 * with the blobs stored in a blobs/ tree beside it. The document and every blob are checked before the first
 * byte is written, so a refusal leaves whatever was at `path` as it was.
 *
 * @throws {AtifError} the document would not read back as valid ATIF, or a blob does not hash to its digest
 */
export function writeAtifFile(
  path: string,
  document: AtifTrajectory,
  blobs: Blobs = new Map(),
): void {
  const text = writeAtifV2(document);

  if (path.endsWith(ARCHIVE_SUFFIX)) {
    writeFileSync(path, writeArchive(text, blobs));
    return;
  }

  if (blobs.size > 0) writeBlobDirectory(dirname(path), blobs);
  writeFileSync(path, text);
}
