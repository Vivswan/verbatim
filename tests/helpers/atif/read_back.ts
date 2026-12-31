// What a store may change on the way through `to` and `from` is set aside before two readings are compared:
// verbatim's namespace, the session records, every minted id and link, every timestamp, the agent's name and
// version, and the rollup's duration, which counts from timestamps. The links are then compared by position
// instead (the parent trajectory by its index, the parent step and a compaction's bounds by the steps they name),
// so a child written as an orphan or under the wrong parent is a defect though every id was minted afresh.
//
// The status and the rollups the ATIF layer fills are derived on both sides and compared; a data URL image is
// compared in its digest spelling. What is left must come back whole: every field of the given present in the
// reading with its value, and a field the reading adds only where the harness's GAPS row names it as its own, by
// the field itself or by every field of a record added whole; a store naming the marker fields its own is compared
// against the given with every call marked, as its reader gives it back (withExpectedMarkers).
//
// The walk reads the schema by position (`schemaAt`): a payload the schema types as free JSON stays as it is, a
// record's extensions are a map by namespace, a map's keys are names and never fields, and every other record is
// visited field by field.
import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { isEmptyObject, omit, pick, without } from "es-toolkit";
import { documentBlobs } from "../../../src/api/session/atif.ts";
import { type Blobs, sha256Urn } from "../../../src/atif/document/blobs.ts";
import { dataUrlOf } from "../../../src/atif/document/data-url.ts";
import { markedStep, stepIdAt } from "../../../src/atif/document/model.ts";
import {
  type AtifTrajectory,
  type ExtensionRecord,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import type { SchemaKind } from "../../../src/atif/schema/position.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import type { SessionDocument } from "../../../src/harnesses/contract/records/records.ts";
import {
  type FieldKey,
  fieldPath,
  schemaAt,
  withoutFields,
} from "../../../src/harnesses/contract/walk/paths.ts";
import { verbatimHolders } from "../../../src/harnesses/contract/walk/walk.ts";
import { type DiffEntry, renderDiff, structuralDiff } from "../../../src/profile/measure/diff.ts";
import { compact } from "../../../src/request/util.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";
import { ownNameOf } from "../repo/gaps_rows.ts";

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
const DERIVED_ROLLUP: readonly string[] = [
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
];

// The envelope list of trajectory records, which names no record kind: a record's header sits under `trajectory`.
const ENVELOPE = "trajectories";

/** A field's keys on the document, from its root down. */
type Keys = readonly (string | number)[];

// The two fields of the marker a store appends for a call no part names, as the own bullets spell them.
const MARKER_FIELDS = [ownNameOf("step.content.type"), ownNameOf("step.content.action_id")];

// A record's extensions without verbatim's namespace, the other namespaces' payloads as they are; nothing when none
// is left.
function foreignExtensions(extensions: JsonObject): JsonObject | undefined {
  const others = omit(extensions, [VERBATIM_EXTENSION_NAMESPACE]);

  return isEmptyObject(others) ? undefined : others;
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

  const rest = omit(source, ["uri"]);
  const declared = compact(rest);

  return {
    digest: sha256Urn(url.bytes),
    media_type: url.media ?? ANY_IMAGE,
    size_bytes: url.bytes.byteLength,
    ...declared,
  };
}

// A value by what the schema types at its position: a free payload as it is, an extensions map without verbatim's
// namespace, a media source in its digest spelling, and every other record field by field, its identity off.
function clean(value: unknown, keys: Keys): unknown {
  if (Array.isArray(value)) return value.map((item, index) => clean(item, [...keys, index]));
  if (!isJsonObject(value)) return value;

  const kind = schemaAt(keys);
  if (kind === "free") return value;
  if (kind === "namespaces") return foreignExtensions(value);

  // A map's keys are names, never fields: a modification keyed like an identity field stays.
  const keyed = kind === "keyed";
  const record = keys.at(-1) === SOURCE_FIELD ? canonicalSource(value) : value;
  const entries: [string, unknown][] = [];
  for (const [key, inner] of Object.entries(record)) {
    if (!keyed && (IDENTITY_FIELDS.has(key) || DURATION_FIELDS.has(key))) continue;

    const agent = !keyed && key === AGENT_FIELD && isJsonObject(inner);
    const kept = clean(agent ? omit(inner, ["name", "version"]) : inner, [...keys, key]);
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

// An addition the diff reports at the topmost key the given lacks, named as the GAPS rows name it, in the field
// census's spelling (ownNameOf): the records down to it and the field (`step.model`, `trajectory.title`,
// `step.metrics.response_id`). None under the document's extension records, nor inside a free payload or a map (a
// record's extensions, its modified fields), which the store writes as given or not at all.
function ownNameAt(keys: Keys): string | undefined {
  const names = keys.filter((key): key is string => typeof key === "string");
  const inside = keys
    .slice(0, -1)
    .some((_key, index) => INSIDE.has(schemaAt(keys.slice(0, index + 1))));
  const records = keys[0] === EXTENSIONS_FIELD;
  if (records || names.length < 2 || typeof keys.at(-1) !== "string" || inside) return undefined;

  return ownNameOf(without(names, ENVELOPE).join("."));
}

// A value at `keys` is the store's own when the rows name it, or when it is a record with fields, each of them
// own by the same rule: a `model` record added whole passes where the rows name `step.model.name`.
function isOwnValue(
  keys: readonly (string | number)[],
  value: unknown,
  own: ReadonlySet<string>,
): boolean {
  const name = ownNameAt(keys);
  if (name !== undefined && own.has(name)) return true;
  if (!isJsonObject(value)) return false;

  const fields = Object.entries(value);

  return (
    fields.length > 0 && fields.every(([key, inner]) => isOwnValue([...keys, key], inner, own))
  );
}

// The given as a store whose rows name both marker fields gives it back: every step with its calls marked
// (markedStep), so the markers' identities, count and order are compared part by part like any other value, and
// the other fills (a blob's size beside one) are judged by the rules below; a store naming neither leaves it as given.
function withExpectedMarkers(document: AtifTrajectory, own: ReadonlySet<string>): AtifTrajectory {
  if (!MARKER_FIELDS.every((name) => own.has(name))) return document;

  return {
    ...document,
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      steps: entry.steps.map(markedStep),
    })),
  };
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
      const header = omit(entry.trajectory, ["final_metrics"]);

      return { ...entry, trajectory: header };
    }),
  };
}

function derivedTotals(rollup: JsonObject | undefined): JsonObject {
  return pick(rollup ?? {}, DERIVED_ROLLUP);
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
    ...omit(declared, DERIVED_ROLLUP),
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
 * The links are then compared by position against the same given, so a link the store fills where the document
 * names none passes under its own name and a link moved or lost is a defect.
 */
export function readBackDefects(
  given: AtifTrajectory,
  back: AtifTrajectory,
  own: ReadonlySet<string>,
): DiffEntry[] {
  const marked = withExpectedMarkers(given, own);
  const additions = contentDiff(marked, back).filter((entry) => isOwnAddition(entry, own));
  const withOwn = additions.reduce(
    (document, entry) => setInUnsafe(document, entry.keys, entry.after) as AtifTrajectory,
    marked,
  );

  return [
    ...contentDiff(expectedOf(marked, withOwn), hydrate(back)),
    ...lineageDefects(given, back, own),
  ];
}

/** Where a trajectory's links point, by position: a parent in the document by its index, a step by its place. */
interface Lineage {
  readonly parent?: number | "outside";
  readonly parent_step?: number | "none";
  readonly compactions: readonly {
    readonly step: number;
    readonly start?: number | "none";
    readonly end?: number | "none";
  }[];
}

// The place of the step `id` names in the record, `none` when no step has it; nothing when no id or no record is
// given.
function stepPlace(
  entry: TrajectoryWithSteps | undefined,
  id: number | undefined,
): number | "none" | undefined {
  if (id === undefined || entry === undefined) return undefined;

  const at = entry.steps.findIndex((_step, index) => stepIdAt(entry, index) === id);

  return at === -1 ? "none" : at;
}

// The index of the trajectory `id` names in the document, `outside` for one it lacks; nothing when no id is given.
function parentPlace(
  document: AtifTrajectory,
  id: string | undefined,
): number | "outside" | undefined {
  if (id === undefined) return undefined;

  const at = document.trajectories.findIndex((other) => other.trajectory_id === id);

  return at === -1 ? "outside" : at;
}

// Each trajectory's lineage: its parent by index, its parent step by place in that parent (`none` where the parent
// is not in the document or has no such step), and each compaction step's bounds by place in its own record.
function lineageOf(document: AtifTrajectory): Lineage[] {
  return document.trajectories.map((entry) => {
    const { parent_trajectory_id, parent_step_id } = entry.trajectory;
    const parent = parentPlace(document, parent_trajectory_id);
    const parentEntry = typeof parent === "number" ? document.trajectories[parent] : undefined;
    let parentStep = stepPlace(parentEntry, parent_step_id);
    if (parentEntry === undefined && parent_step_id !== undefined) parentStep = "none";
    const compactions = entry.steps.flatMap((step, index) =>
      step.compaction === undefined
        ? []
        : [
            compact({
              step: index,
              start: stepPlace(entry, step.compaction.step_id_start),
              end: stepPlace(entry, step.compaction.step_id_end),
            }),
          ],
    );

    return compact({ parent, parent_step: parentStep, compactions });
  });
}

// The own name of each link a lineage entry holds, the name GAPS gives the field a store fills where the document
// names none: a link the given lacks passes under it.
const LINK_FIELDS: Readonly<Record<string, string>> = {
  parent: "trajectory.parent_trajectory_id",
  parent_step: "trajectory.parent_step_id",
  start: "step.compaction.step_id_start",
  end: "step.compaction.step_id_end",
};

/**
 * The links a reading moved, compared by position since every id is identity: a trajectory's parent by its index in
 * the document, its parent step by its place in that parent, and each compaction's bounds by the steps they name
 * in its own record. A link the given holds and the reading lacks is a defect, as is one that points elsewhere; a
 * link the given lacks is the store's to fill where `own` names its field and the fill names a standing step or
 * trajectory, and a defect otherwise.
 */
export function lineageDefects(
  given: AtifTrajectory,
  back: AtifTrajectory,
  own: ReadonlySet<string> = new Set(),
): DiffEntry[] {
  return structuralDiff(
    { trajectories: lineageOf(given) },
    { trajectories: lineageOf(back) },
  ).filter((entry) => {
    const field = LINK_FIELDS[String(entry.keys.at(-1))];

    const filled = entry.before === undefined && typeof entry.after === "number";

    return !(filled && field !== undefined && own.has(field));
  });
}

// The document's own list of session records, by its key at the document's root.
const SESSIONS_FIELD = "sessions";

// Every holder of verbatim's namespace in the document's typed records, by its document keys: the header, the
// session records, and the trajectory records, as the contract's own walk finds them (a free payload is never
// entered, a keyed map is).
function ownHolders(document: AtifTrajectory): (readonly FieldKey[])[] {
  return [
    ...verbatimHolders(document.meta, [META_FIELD]),
    ...verbatimHolders(document.sessions, [SESSIONS_FIELD]),
    ...verbatimHolders(document.trajectories, [ENVELOPE]),
  ];
}

/**
 * The payloads under verbatim's namespace the given holds that the reading does not give back as they were, each
 * at the keys of the map holding it, and each of the given's own extension records the reading holds nowhere. The
 * content comparison sets the namespace aside on both sides, since a store's own payloads carry minted ids; here
 * the given is a session less what the receiving writer named, so a payload left in it is one that writer took as
 * its own, and another store's payload it swallowed would come back as the receiving store's record instead.
 * The reading's own payloads where the given has none are not looked at.
 */
export function foreignPayloadDefects(given: AtifTrajectory, back: AtifTrajectory): DiffEntry[] {
  const out: DiffEntry[] = [];
  for (const holder of ownHolders(given)) {
    const keys = [...holder, EXTENSIONS_FIELD, VERBATIM_EXTENSION_NAMESPACE];
    const before: unknown = getInUnsafe(given, keys);
    const after: unknown = getInUnsafe(back, keys);
    if (!isDeepStrictEqual(before, after)) {
      out.push({ keys, path: fieldPath(...keys), before, after });
    }
  }
  for (const [index, record] of given.extensions.entries()) {
    if (!isOwnRecord(record) || back.extensions.some((other) => isDeepStrictEqual(record, other))) {
      continue;
    }
    out.push({
      keys: [EXTENSIONS_FIELD, index],
      path: fieldPath(EXTENSIONS_FIELD, index),
      before: record,
      after: undefined,
    });
  }

  return out;
}

/**
 * The bytes a reading fails to carry: a digest its document names (a media source, a skill, a VCS diff, a truncation)
 * with no bytes under it, and a digest whose bytes differ from the given's for the same digest, one line each. The
 * content comparison reads a source by its digest alone, so this is where the bytes themselves are held.
 */
export function blobDefects(given: Blobs, back: SessionDocument): string[] {
  const out: string[] = [];
  for (const digest of documentBlobs(back.trajectory)) {
    if (!back.blobs.has(digest))
      out.push(`${digest}: the reading names it and carries no bytes for it`);
  }
  for (const [digest, bytes] of back.blobs) {
    const before = given.get(digest);
    if (before !== undefined && Buffer.compare(before, bytes) !== 0) {
      out.push(`${digest}: the reading's bytes differ from the given's`);
    }
  }

  return out;
}

/** What the two sides of a read-back report are called. */
export const READ_BACK_LABELS = { labels: { before: "given", after: "read back" } } as const;

/**
 * The one law a session converted into a store is held to, rendered: the reading contains the given less the paths
 * the writer named, with only the store's own additions and its links in place (readBackDefects); gives back every
 * payload of the given's namespace (foreignPayloadDefects); and carries byte-equal blobs (blobDefects). Nothing when
 * it holds.
 */
export function conversionDefects(
  given: SessionDocument,
  dropped: readonly string[],
  back: SessionDocument,
  own: ReadonlySet<string>,
): string | undefined {
  const reduced = withoutFields(given.trajectory, dropped);
  const defects = [
    ...readBackDefects(reduced, back.trajectory, own),
    ...foreignPayloadDefects(reduced, back.trajectory),
  ];
  const blobs = blobDefects(given.blobs, back);
  if (defects.length === 0 && blobs.length === 0) return undefined;

  return [...(defects.length === 0 ? [] : [renderDiff(defects, READ_BACK_LABELS)]), ...blobs].join(
    "\n",
  );
}
