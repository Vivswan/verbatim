// What a store may change on the way through `to` and `from` is set aside before two readings are compared:
// verbatim's namespace, the session records, every minted id and link, every timestamp, the agent's name and
// version, and the rollup's duration, which counts from timestamps.
//
// The status and the rollups the ATIF layer fills are derived on both sides and compared; a data URL image is
// compared in its digest spelling. What is left must come back whole: every field of the given present in the
// reading with its value, and a field the reading adds only where the harness's GAPS row names it as its own, by
// the field itself or by every field of a record added whole.
//
// The walk reads the schema by position (`schemaAt`): a payload the schema types as free JSON stays as it is, a
// record's extensions are a map by namespace, a map's keys are names and never fields, and every other record is
// visited field by field.
import { isDeepStrictEqual } from "node:util";
import { setInUnsafe } from "@thi.ng/paths";
import { sha256Urn } from "../../../src/atif/document/blobs.ts";
import { dataUrlOf } from "../../../src/atif/document/data-url.ts";
import {
  type AtifTrajectory,
  type ExtensionRecord,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import type { SchemaKind } from "../../../src/atif/schema/position.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { schemaAt } from "../../../src/harnesses/contract/records.ts";
import { type DiffEntry, structuralDiff } from "../../../src/profile/measure/diff.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";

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

/** The rollup field that counts from timestamps, which are identity, so it is set aside with them. */
export const DURATION_FIELDS: ReadonlySet<string> = new Set(["total_duration_ms"]);

// The trajectory's agent record, whose name and version are the harness's own on read back.
const AGENT_FIELD = "agent";

// A media part's source: a base64 data URL is compared as the blob it is read into.
const SOURCE_FIELD = "source";
const ANY_IMAGE = "image/*";

// The document's list of extension records, by its key at the document's root; a record's map by namespace the
// schema names by position.
const EXTENSIONS_FIELD = "extensions";

// The document's header, by its key at the document's root.
const META_FIELD = "meta";

// What a reading may add nothing under: a free payload, a map by namespace, a map by field name.
const INSIDE: ReadonlySet<SchemaKind> = new Set(["free", "namespaces", "keyed"]);

// The rollup keys the ATIF layer derives from the steps (src/atif/v2/hydrate.ts); the duration counts from timestamps,
// which are identity, so it is no part of any comparison here.
const DERIVED_ROLLUP: ReadonlySet<string> = new Set([
  "total_steps",
  "total_llm_calls",
  "total_input_tokens",
  "total_output_tokens",
  "total_cache_read_tokens",
  "total_cache_write_tokens",
  "total_reasoning_tokens",
  "total_cost_usd",
  "cost_source",
  "granular",
]);

// The record kinds the GAPS rows name, by the list that holds them; a record held by a key is named by the key.
const KIND_OF_LIST: Readonly<Record<string, string>> = {
  steps: "step",
  actions: "action",
  content: "part",
  output: "part",
  environments: "environment",
};
// The envelope list of trajectory records, which names no record kind: a record's header sits under `trajectory`.
const ENVELOPE = "trajectories";

/** A field's keys on the document, from its root down. */
type Keys = readonly (string | number)[];

// A record's extensions without verbatim's namespace, the other namespaces' payloads as they are; nothing when none
// is left.
function ownExtensions(extensions: JsonObject): JsonObject | undefined {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _own, ...others } = extensions;

  return Object.keys(others).length === 0 ? undefined : others;
}

function isOwnRecord(record: ExtensionRecord): boolean {
  return record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE;
}

// The document's extension records without the store's own, each cleaned as the record it is.
function cleanRecords(records: readonly ExtensionRecord[]): unknown[] {
  return records
    .filter((record) => !isOwnRecord(record))
    .map((record, index) => clean(record, [EXTENSIONS_FIELD, index]));
}

// A source given by a base64 data URL, in the spelling the reader gives back: the URL as the bytes' digest, the
// media type and size as the document declares them (the URL's type and the byte count only where it declares
// none), so a declared size the reading changed is a change.
function canonicalSource(source: JsonObject): JsonObject {
  const url = typeof source.uri === "string" ? dataUrlOf(source.uri) : undefined;
  if (url?.bytes === undefined) return source;

  const { uri: _url, ...rest } = source;
  const declared = Object.fromEntries(
    Object.entries(rest).filter(([, value]) => value !== undefined),
  );

  return {
    digest: sha256Urn(url.bytes),
    media_type: url.media ?? ANY_IMAGE,
    size_bytes: url.bytes.byteLength,
    ...declared,
  };
}

// The agent record without the harness's own name and version.
function withoutHarnessIdentity(agent: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(agent).filter(([own]) => own !== "name" && own !== "version"),
  );
}

// A value by what the schema types at its position: a free payload as it is, an extensions map without verbatim's
// namespace, a media source in its digest spelling, and every other record field by field, its identity off.
function clean(value: unknown, keys: Keys): unknown {
  if (Array.isArray(value)) return value.map((item, index) => clean(item, [...keys, index]));
  if (!isJsonObject(value)) return value;

  const kind = schemaAt(keys);
  if (kind === "free") return value;
  if (kind === "namespaces") return ownExtensions(value);

  // A map's keys are names, never fields: a modification keyed like an identity field stays.
  const keyed = kind === "keyed";
  const record = keys.at(-1) === SOURCE_FIELD ? canonicalSource(value) : value;
  const entries: [string, unknown][] = [];
  for (const [key, inner] of Object.entries(record)) {
    if (!keyed && (IDENTITY_FIELDS.has(key) || DURATION_FIELDS.has(key))) continue;

    const agent = !keyed && key === AGENT_FIELD && isJsonObject(inner);
    const kept = clean(agent ? withoutHarnessIdentity(inner) : inner, [...keys, key]);
    if (kept !== undefined) entries.push([key, kept]);
  }

  // Built from entries, so a key named `__proto__` is an own key and never the record's prototype.
  return Object.fromEntries(entries);
}

/** The document's content alone: no namespace, no session record, no minted id or link, no timestamp. */
export function withoutIdentity(document: AtifTrajectory): object {
  return {
    [META_FIELD]: clean(document.meta, [META_FIELD]),
    [ENVELOPE]: clean(document.trajectories, [ENVELOPE]),
    [EXTENSIONS_FIELD]: cleanRecords(document.extensions),
  };
}

/** The leaves where two documents' content differs, identity aside on both: a field added, dropped, or changed. */
export function contentDiff(given: AtifTrajectory, back: AtifTrajectory): DiffEntry[] {
  return structuralDiff(withoutIdentity(given), withoutIdentity(back));
}

// An addition the diff reports at the topmost key the given lacks, named as the GAPS rows name it: the records
// down to it and the field (`step.model`, `trajectory.title`, `step.metrics.response_id`). None under the
// document's extension records, nor inside a free payload or a map (a record's extensions, its modified fields),
// which the store writes as given or not at all.
function ownNameOf(keys: Keys): string | undefined {
  const names = keys.filter((key): key is string => typeof key === "string");
  const inside = keys
    .slice(0, -1)
    .some((_key, index) => INSIDE.has(schemaAt(keys.slice(0, index + 1))));
  const records = keys[0] === EXTENSIONS_FIELD;
  if (records || names.length < 2 || typeof keys.at(-1) !== "string" || inside) return undefined;

  const holders = names.slice(0, -1).filter((key) => key !== ENVELOPE);

  return [...holders.map((key) => KIND_OF_LIST[key] ?? key), names.at(-1)].join(".");
}

// A value at `keys` is the store's own when the rows name it, or when it is a record with fields, each of them
// own by the same rule: a `model` record added whole passes where the rows name `step.model.name`.
function isOwnValue(
  keys: readonly (string | number)[],
  value: unknown,
  own: ReadonlySet<string>,
): boolean {
  const name = ownNameOf(keys);
  if (name !== undefined && own.has(name)) return true;
  if (!isJsonObject(value)) return false;

  const fields = Object.entries(value);

  return (
    fields.length > 0 && fields.every(([key, inner]) => isOwnValue([...keys, key], inner, own))
  );
}

function isOwnAddition(entry: DiffEntry, own: ReadonlySet<string>): boolean {
  return (
    entry.before === undefined &&
    entry.after !== undefined &&
    isOwnValue(entry.keys, entry.after, own)
  );
}

// The document with every record's rollup taken off, so hydrate fills it afresh from the steps as they stand now.
function underived(document: AtifTrajectory): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((entry) => {
      const { final_metrics: _rollup, ...header } = entry.trajectory;

      return { ...entry, trajectory: header };
    }),
  };
}

function derivedTotals(rollup: JsonObject | undefined): JsonObject {
  return Object.fromEntries(
    Object.entries(rollup ?? {}).filter(([key]) => DERIVED_ROLLUP.has(key)),
  );
}

// A declared rollup as the reading must contain it once the own additions moved the derivation. A rollup the
// given's steps never derived (no metered step) is the producer's and stands whole, as does one whose totals
// differed from the derivation; one whose totals equalled it takes every derived key the fresh derivation has,
// drops the derived keys it no longer has, and keeps every other key.
function followedRollup(
  declared: JsonObject,
  before: JsonObject | undefined,
  fresh: JsonObject,
): JsonObject {
  if (before === undefined || !isDeepStrictEqual(derivedTotals(declared), derivedTotals(before))) {
    return declared;
  }

  return {
    ...Object.fromEntries(Object.entries(declared).filter(([key]) => !DERIVED_ROLLUP.has(key))),
    ...derivedTotals(fresh),
  };
}

// The given with the own additions, as the reading must contain it: derived by the layer, a declared rollup
// following those additions by the rule above; a declared status stands, since no own addition moves one.
function expectedOf(given: AtifTrajectory, withOwn: AtifTrajectory): AtifTrajectory {
  const expected = hydrate(withOwn);
  const before = hydrate(underived(given)).trajectories;
  const after = hydrate(underived(withOwn)).trajectories;

  return {
    ...expected,
    trajectories: expected.trajectories.map((entry, index) => {
      const declared = given.trajectories[index]?.trajectory.final_metrics;
      const fresh = after[index]?.trajectory.final_metrics;
      if (declared === undefined || fresh === undefined) return entry;

      const rollup = followedRollup(
        declared as unknown as JsonObject,
        before[index]?.trajectory.final_metrics as unknown as JsonObject | undefined,
        fresh as unknown as JsonObject,
      );

      return {
        ...entry,
        trajectory: {
          ...entry.trajectory,
          final_metrics: rollup as typeof entry.trajectory.final_metrics,
        },
      };
    }),
  };
}

/**
 * The leaves where a reading fails to contain the given document: a field of the given dropped or changed on the
 * way, or a field the reading added that `own` does not name by its records and field (the store's own on read
 * back, as the harness's GAPS row lists them). The own additions are taken into the given before it is derived,
 * and a declared rollup follows them only in the totals that equalled its derivation; the reading's headers are
 * compared as it declares them.
 */
export function readBackDefects(
  given: AtifTrajectory,
  back: AtifTrajectory,
  own: ReadonlySet<string>,
): DiffEntry[] {
  const additions = contentDiff(given, back).filter((entry) => isOwnAddition(entry, own));
  const withOwn = additions.reduce(
    (document, entry) => setInUnsafe(document, entry.keys, entry.after) as AtifTrajectory,
    given,
  );

  return contentDiff(expectedOf(given, withOwn), hydrate(back));
}
