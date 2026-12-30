// The client metadata minted for a turn: the thread's keys, the turn's, the window and the installation, and the
// `x-codex-turn-metadata` string, the live one with the same keys replaced and the settled effort set among its
// extras as Codex serializes them.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mapValues, partition, sortBy } from "es-toolkit";
import { type JsonObject, type JsonValue, parsedObject } from "../../../shared/json.ts";
import { fileText } from "./files.ts";

export const INSTALLATION_FILE = "installation_id";

const TURN_METADATA = "x-codex-turn-metadata";

const REASONING_EFFORT_KEY = "reasoning_effort";

// The turn metadata payload's own fields, in the order Codex serializes them (`CodexTurnMetadataPayload`,
// `responses_metadata.rs`); every other key is one of its `extra` map, sorted after them.
const TURN_METADATA_FIELDS = new Set([
  "guardian_recorded_items",
  "installation_id",
  "session_id",
  "thread_id",
  "agent_name",
  "turn_id",
  "window_id",
  "window_number",
  "context_window_id",
  "request_kind",
  "history_initialization",
  "forked_from_thread_id",
  "forked_from_ordinal_exclusive",
  "parent_thread_id",
  "parent_turn_id",
  "root_turn_id",
  "subagent_kind",
  "thread_source",
  "turn_trigger",
  "sandbox",
  "sandbox_mode",
  "auto_review_enabled",
  "node_repl_auto_review_required",
  "node_repl_disabled",
  "workspaces",
  "tool_namespaces_info",
  "turn_started_at_unix_ms",
  "history_ingest_requested",
  "analytics_enabled",
  "compaction",
]);

const WINDOW_KEY = "x-codex-window-id";

const INSTALLATION_KEY = "x-codex-installation-id";

const THREAD_KEYS = ["thread_id", "session_id"];

const TURN_KEYS = ["turn_id", "root_turn_id"];

/** The ids the client metadata carries for this turn: the thread's, the turn's, the window count so far, and the context window's. */
export interface TurnIds {
  readonly threadId: string;
  readonly turnId: string;
  readonly windows: number;
  readonly contextWindow: string;
}

// The object with each key it has that `values` names set to that value; a key it lacks is not added.
function replacing(object: JsonObject, values: Readonly<Record<string, JsonValue>>): JsonObject {
  return mapValues(object, (value, key) => (key in values ? (values[key] ?? value) : value));
}

// The turn metadata string with `key` set among its extras: Codex serializes the payload's own fields in their
// order and its `extra` map after them in key order (`CodexTurnMetadataPayload` with a flattened BTreeMap,
// `responses_metadata.rs`), so an inserted key lands in the sorted run, a replaced one keeps its place.
function withExtra(object: JsonObject, key: string, value: JsonValue): JsonObject {
  if (key in object) return { ...object, [key]: value };

  const [own, extras] = partition(Object.entries(object), ([name]) =>
    TURN_METADATA_FIELDS.has(name),
  );

  return Object.fromEntries([...own, ...sortBy([...extras, [key, value]], [([name]) => name])]);
}

// The thread's own keys follow the thread, the window key the compactions so far, the installation key the id
// Codex wrote into the home (a fresh one where it has not run yet); the turn's own ids are minted here as Codex
// mints them there, and the turn metadata string is the live one with the same keys replaced. The effort is an
// ordinary turn's, which Codex writes among the extras (`ExecutionMetadata::apply_to` in `responses_metadata`,
// `session.rs`); a compaction's string carries none, `compaction_responses_metadata_for_window` applying no
// execution metadata (measured: the recorded compaction request's string ends at `analytics_enabled` and
// `compaction`, the user turn's at `model` and `reasoning_effort`).
export function clientMetadata(
  live: JsonObject,
  ids: TurnIds,
  home: string,
  model: string,
  effort: string | undefined,
): JsonObject {
  const { threadId, turnId, windows, contextWindow } = ids;
  const installation = fileText(join(home, INSTALLATION_FILE))?.trim() || randomUUID();
  const window = `${threadId}:${windows}`;
  const derived: Record<string, JsonValue> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    [WINDOW_KEY]: window,
    [INSTALLATION_KEY]: installation,
  };
  const metadata = replacing(live, derived);
  const turnMetadata =
    typeof live[TURN_METADATA] === "string" ? parsedObject(live[TURN_METADATA]) : undefined;
  if (turnMetadata === undefined) return metadata;

  const inner: Record<string, JsonValue> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    installation_id: installation,
    window_id: window,
    window_number: windows,
    context_window_id: contextWindow,
    turn_started_at_unix_ms: Date.now(),
    model,
  };
  const replaced = replacing(turnMetadata, inner);
  const written =
    effort === undefined ? replaced : withExtra(replaced, REASONING_EFFORT_KEY, effort);

  return { ...metadata, [TURN_METADATA]: JSON.stringify(written) };
}
