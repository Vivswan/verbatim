// What a store may change on the way through `to` and `from`, set aside before two readings are compared: verbatim's
// own namespace wherever a record carries extensions, the session records, every id a store mints with the links
// between them, and every timestamp. What is left is the trajectory's content, which must come back whole. The walk
// visits every typed record by key and stops at the fields the ATIF types declare opaque JSON (a tool's arguments, a
// data part's payload, a canonical action's payload, a schema), so a new record type needs no branch here, and a new
// opaque field fails the test beside this module until it is named below.
import { type AtifTrajectory, VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/records.ts";
import { isJsonObject, type JsonObject } from "../../../src/json.ts";
import { type DiffEntry, structuralDiff } from "../../../src/profile/diff.ts";

/** The fields src/atif/records.ts types as JsonObject: payloads the walk keeps as they are. */
export const OPAQUE_FIELDS: ReadonlySet<string> = new Set([
  "arguments",
  "data",
  "parameters",
  "input_schema",
  "output_schema",
  "annotations",
  "record",
  "message_send",
  "message_read",
  "elicitation",
  "timer",
  "synthetic_context",
  "task_status",
  "task_list",
  "task_stop",
  "shell_command",
  "shell_send_input",
  "script_exec",
  "file_read",
  "file_write",
  "file_search",
  "file_list",
  "file_move",
  "file_delete",
  "search",
  "web_fetch",
  "skill_activate",
  "skill_reference",
  "skill_script",
  "generate_media",
  "extension",
  "resource_discovery",
]);

/** The session records, the ids a store mints with the links between them, and every timestamp. */
export const IDENTITY_FIELDS: ReadonlySet<string> = new Set([
  "sessions",
  "session_id",
  "trajectory_id",
  "parent_trajectory_id",
  "parent_event_id",
  "ancestor_trajectory_ids",
  "child_trajectory_ids",
  "original_trajectory_id",
  "compaction_trajectory_id",
  "parent_step_id",
  "first_step_id",
  "step_id_start",
  "step_id_end",
  "event_ids",
  "event_id_start",
  "event_id_end",
  "start_time",
  "end_time",
  "create_time",
  "decision_time",
]);

// The map by namespace a record's extensions are, or the list of records a document's are.
const EXTENSIONS_FIELD = "extensions";

// The map from a field's name to its modification record; its keys are names, never fields of the walk's own.
const MODIFIED_FIELDS = "modified_fields";

// A record's extensions without verbatim's namespace, the other namespaces' payloads as they are; nothing when none
// is left.
function ownExtensions(extensions: JsonObject): JsonObject | undefined {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _own, ...others } = extensions;

  return Object.keys(others).length === 0 ? undefined : others;
}

function isOwnRecord(record: unknown): boolean {
  return (
    isJsonObject(record) &&
    isJsonObject(record.extension) &&
    record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE
  );
}

// The document's extensions are a list of records; one under verbatim's namespace is the store's. A record's own
// extensions are a map by namespace.
function cleanExtensions(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((record) => !isOwnRecord(record)).map(clean);

  return isJsonObject(value) ? ownExtensions(value) : value;
}

function cleanModifications(value: unknown): unknown {
  if (!isJsonObject(value)) return value;

  return Object.fromEntries(Object.entries(value).map(([field, record]) => [field, clean(record)]));
}

function cleanField(key: string, value: unknown): unknown {
  if (key === EXTENSIONS_FIELD) return cleanExtensions(value);
  if (key === MODIFIED_FIELDS) return cleanModifications(value);
  if (OPAQUE_FIELDS.has(key)) return value;

  return clean(value);
}

function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (!isJsonObject(value)) return value;

  const content: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (IDENTITY_FIELDS.has(key)) continue;

    const kept = cleanField(key, inner);
    if (kept !== undefined) content[key] = kept;
  }

  return content;
}

/** The document's content alone: no namespace, no session record, no minted id or link, no timestamp. */
export function withoutIdentity(document: AtifTrajectory): object {
  return clean(document) as object;
}

/** The leaves where two documents' content differs, identity aside on both: a field added, dropped, or changed. */
export function contentDiff(given: AtifTrajectory, back: AtifTrajectory): DiffEntry[] {
  return structuralDiff(withoutIdentity(given), withoutIdentity(back));
}
