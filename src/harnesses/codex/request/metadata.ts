// The client metadata minted for a turn: the thread's keys, the turn's, the window and the installation, the
// originator the thread resumes under, the `x-codex-turn-metadata` string, the live one with the same keys
// replaced, a sampling request id minted where the live one carries one, and the settled effort set among its
// extras as Codex serializes them, and the request's head, where Codex repeats the thread's id and two of the
// metadata's values as headers.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { mapValues, omit, partition, sortBy } from "es-toolkit";
import type { Profile } from "../../../profile/store/records.ts";
import type { Head } from "../../../request/records.ts";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../../../shared/json.ts";
import type { TrajectoryExtension } from "../harness/records.ts";
import { exemplarOf } from "../store/items.ts";
import { fileText } from "./files.ts";

export const INSTALLATION_FILE = "installation_id";

/** The client metadata key whose string carries the turn's own ids, model, and start; the model slot's site inside it is declared by that key. */
export const TURN_METADATA = "x-codex-turn-metadata";

const ORIGINATOR_KEY = "originator";

const SESSION_META_EXEMPLAR = "session_meta";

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
  "sampling_request_id",
  "predecessor_response_ids",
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

// The headers Codex names the thread in (measured on 0.179.0), and the two its client metadata also carries as
// headers, spelled as the body spells them; the derive fills each where the probe's head carries it.
const THREAD_HEADERS = ["session-id", "thread-id", "x-client-request-id"];
const METADATA_HEADERS = [TURN_METADATA, WINDOW_KEY];

/** The ids the client metadata carries for this turn: the thread's, the turn's, the window count so far, and the context window's. */
export interface TurnIds {
  readonly threadId: string;
  readonly turnId: string;
  readonly windows: number;
  readonly contextWindow: string;
}

/**
 * What the turn's metadata is minted from: its ids, the originator the thread resumes under (none where no record
 * names one, so the live value stands), the home whose installation id it carries, the model, whether the request
 * is a compaction (no execution metadata), the settled effort (none where the live one stands), and the home's
 * extra entries.
 */
export interface TurnMetadata {
  readonly ids: TurnIds;
  readonly originator: string | undefined;
  readonly home: string;
  readonly model: string;
  readonly compaction: boolean;
  readonly effort: string | undefined;
  readonly extras: readonly (readonly [string, string])[];
}

// Codex serializes the turn metadata with every non-ASCII character as its UTF-16 code units escaped
// (`to_ascii_json_string`, `utils/string/src/json.rs`), so the string stays ASCII on the wire.
function asciiJson(value: JsonObject): string {
  return JSON.stringify(value).replaceAll(
    /[\u0080-\uffff]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// The object with each key it has that `values` names set to that value; a key it lacks is not added, and a key
// named with no value keeps the object's own. Own keys alone: a configured key named like a prototype member
// (`constructor`) is its own.
function replacing(
  object: JsonObject,
  values: Readonly<Record<string, JsonValue | undefined>>,
): JsonObject {
  return mapValues(object, (value, key) =>
    Object.hasOwn(values, key) ? (values[key] ?? value) : value,
  );
}

// The turn metadata string with `key` set among its extras: Codex serializes the payload's own fields in their
// order and its `extra` map after them in key order (`CodexTurnMetadataPayload` with a flattened BTreeMap,
// `responses_metadata.rs`), so an inserted key lands in the sorted run, a replaced one keeps its place.
function withExtra(object: JsonObject, key: string, value: JsonValue): JsonObject {
  if (Object.hasOwn(object, key)) return { ...object, [key]: value };

  const [own, extras] = partition(Object.entries(object), ([name]) =>
    TURN_METADATA_FIELDS.has(name),
  );

  return Object.fromEntries([...own, ...sortBy([...extras, [key, value]], [([name]) => name])]);
}

/**
 * The originator Codex posts for the thread: the session_meta's where it names one, none otherwise.
 *
 * @param kept - the rollout the document kept, whose session_meta the writer keeps; a fresh thread's is the
 * exemplar's, as the writer lays it
 */
// Codex resumes a thread under the originator its session_meta names (`effective_originator` in
// `thread_manager.rs`; `get_session_originator` reads an empty one as none), else the process default, which the
// profile's live metadata carries (`codex exec` sets `codex_exec`, `exec/src/lib.rs`). The app-server's service
// name map, which comes before the session_meta in the source, and the environment override, which comes after
// it, are not modelled (GAPS `originator`). Measured: a rollout naming another originator, resumed under
// `codex exec`, posted the rollout's.
export function threadOriginator(
  kept: TrajectoryExtension | undefined,
  profile: Profile,
): string | undefined {
  const named = (originator: unknown): string | undefined =>
    typeof originator === "string" && originator !== "" ? originator : undefined;
  if (kept !== undefined) return named(kept.rollout.meta.payload.originator);

  const exemplar = exemplarOf(profile, SESSION_META_EXEMPLAR).payload;

  return named(isJsonObject(exemplar) ? exemplar[ORIGINATOR_KEY] : undefined);
}

// The thread's own keys follow the thread, the window key the compactions so far, the installation key the id
// Codex wrote into the home (a fresh one where it has not run yet), the originator the thread's (`threadOriginator`);
// the turn's own ids are minted here as Codex mints them there, and the turn metadata string is the live one with
// the same keys replaced. The home's
// `responses_api_metadata` entries go among the extras first (`set_responses_api_metadata`), then an ordinary
// turn's execution metadata over them (`ExecutionMetadata::apply_to` in `responses_metadata`, `session.rs`): the
// model as run, and the effort in effect (the settled one, else the live one), or none, which removes the key; a
// compaction's string takes no execution metadata (`compaction_responses_metadata_for_window`; measured: the
// recorded compaction request's string ends at `analytics_enabled` and `compaction`, the user turn's at `model` and
// `reasoning_effort`), so a configured `model` or `reasoning_effort` entry stands there as given.
export function clientMetadata(live: JsonObject, turn: TurnMetadata): JsonObject {
  const { originator, home, model, compaction, effort, extras } = turn;
  const { threadId, turnId, windows, contextWindow } = turn.ids;
  const installation = fileText(join(home, INSTALLATION_FILE))?.trim() || randomUUID();
  const window = `${threadId}:${windows}`;
  const derived: Record<string, JsonValue | undefined> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    [WINDOW_KEY]: window,
    [INSTALLATION_KEY]: installation,
    [ORIGINATOR_KEY]: originator,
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
    sampling_request_id: randomUUID(),
    model,
  };
  const configured = extras.reduce(
    (object, [key, value]) => withExtra(object, key, value),
    turnMetadata,
  );
  // The model is execution metadata too, so a compaction keeps a configured `model` entry as given.
  const replaced = replacing(configured, compaction ? omit(inner, ["model"]) : inner);
  const written = compaction ? replaced : executed(replaced, turnMetadata, effort);

  return { ...metadata, [TURN_METADATA]: asciiJson(written) };
}

// An ordinary turn's execution metadata over the configured extras (`ExecutionMetadata::apply_to`): the effort in
// effect, the settled one else the live string's own, set among the extras, or the key removed where neither names
// one.
function executed(object: JsonObject, live: JsonObject, effort: string | undefined): JsonObject {
  const own = live[REASONING_EFFORT_KEY];
  const effective = effort ?? (typeof own === "string" ? own : undefined);

  return effective === undefined
    ? omit(object, [REASONING_EFFORT_KEY])
    : withExtra(object, REASONING_EFFORT_KEY, effective);
}

/**
 * The probe's head with the thread's id where Codex names the thread, and the client metadata's own values where a
 * header repeats one of its keys; a header the probe's head lacks is never added.
 */
export function headOf(live: Head, metadata: JsonValue | undefined, threadId: string): Head {
  const headers = mapValues(live.headers, (value, name) => {
    if (THREAD_HEADERS.includes(name)) return threadId;
    const own = isJsonObject(metadata) ? metadata[name] : undefined;

    return METADATA_HEADERS.includes(name) && typeof own === "string" ? own : value;
  });

  return { query: live.query, headers };
}
