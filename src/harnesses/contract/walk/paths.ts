// A path into the document, apart from the rules that name one (walk.ts): the grammar every writer spells a
// refusal in and `withoutFields` reads back, the keys a path names on the document, the prefix tests over named
// paths, and the drop that takes the named fields off.

import { attempt, isEmptyObject, uniqBy } from "es-toolkit";
import pointer from "json-pointer";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type { AtifTrajectory } from "../../../atif/document/records.ts";
import {
  DOCUMENT,
  type SchemaKind,
  TRAJECTORY_RECORD,
  typedAt,
} from "../../../atif/schema/position.ts";
import { isJsonObject } from "../../../shared/json.ts";

// A path into the document names a field from the root trajectory record down: a key per `.`, an index per `[n]`,
// a key no identifier spells (an extension namespace) per `["..."]` in JSON; another trajectory record whole, or a
// field of it, under `trajectories[k]`. Every writer spells a refusal in this one grammar and `withoutFields` reads it
// back, so what one names the other drops.
const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const INDEX = "0|[1-9]\\d*";
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';
// One token at the text's start: a bare name, a dotted name, an index, or a quoted key, the reader's step.
const PATH_TOKEN = new RegExp(
  `^(?:(?<first>${NAME})|\\.(?<key>${NAME})|\\[(?<index>${INDEX})\\]|\\[(?<quoted>${QUOTED})\\])`,
);
/** A path's shape in a text, the candidate a reader finds; `isFieldPath` decides it, the quoted keys read as JSON. */
export const PATH_PATTERN = new RegExp(
  `(?:${NAME}|\\[(?:${INDEX})\\]|\\[${QUOTED}\\])(?:\\.${NAME}|\\[(?:${INDEX})\\]|\\[${QUOTED}\\])*`,
);

// A key an identifier spells, which the grammar writes bare; any other is quoted.
const IDENTIFIER = new RegExp(`^${NAME}$`);

// The keywords whose fault names a property the instance path does not reach: one missing, one past the record, one
// whose name is out of shape.
const NAMED_KEYWORDS: Readonly<Record<string, string>> = {
  required: "missingProperty",
  additionalProperties: "additionalProperty",
  propertyNames: "propertyName",
};

/** The document's own key for its header record. */
export const META = "meta";
/** The document's own key for its session records. */
export const SESSIONS = "sessions";
/** A session record's key for its session fields. */
export const SESSION = "session";
/** The document's own key for its trajectory records. */
export const TRAJECTORIES = "trajectories";
/** A trajectory record's key for its header. */
export const HEADER = "trajectory";
/** A trajectory record's key for its steps. */
export const STEPS = "steps";
/** A trajectory record's key for its own id. */
export const TRAJECTORY_ID = "trajectory_id";
/** A trajectory record's key for the session it names. */
export const SESSION_ID = "session_id";
/** The key of an extensions map, and the document's own key for its extension records. */
export const EXTENSIONS = "extensions";

/** One key of a field path: a property name, or an index into a list. */
export type FieldKey = string | number;

/** The element each list lost in a strip: the list's keys, JSON-spelled, to the indices on the document given. */
export type Removed = ReadonlyMap<string, ReadonlySet<number>>;

/** A document less some fields, and what each of its lists lost, as `keysBefore` reads a path on it back. */
export interface Stripped {
  readonly document: AtifTrajectory;
  readonly removed: Removed;
}

/** Spell a path from its keys, the inverse of `fieldKeys`. */
export function fieldPath(...keys: readonly FieldKey[]): string {
  return keys
    .map((key, index) => {
      if (typeof key === "number") return `[${key}]`;
      if (!IDENTIFIER.test(key)) return `[${JSON.stringify(key)}]`;

      return index === 0 ? key : `.${key}`;
    })
    .join("");
}

/** What a validator reports of one fault, as far as a field spelling reads it: the JSON pointer to the value, the keyword, and the keyword's parameters (Ajv's `ErrorObject` is one). */
export interface ReportedFault {
  readonly instancePath: string;
  readonly keyword: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * The field a validator's `error` names on `value`, in the field grammar: `entries[0].row.uuid`, with the property
 * a keyword names appended. A segment of digits is an index only where the value holds an array there, so an object
 * key of digits keeps its quotes.
 */
export function spelledField(error: ReportedFault, value: unknown): string {
  const keys: FieldKey[] = [];
  let current: unknown = value;
  for (const segment of pointer.parse(error.instancePath)) {
    if (Array.isArray(current)) {
      keys.push(Number(segment));
      current = current[Number(segment)];
      continue;
    }

    keys.push(segment);
    current = isJsonObject(current) ? current[segment] : undefined;
  }
  const named = NAMED_KEYWORDS[error.keyword];
  const missing = named === undefined ? [] : [String(error.params[named])];

  return fieldPath(...keys, ...missing);
}

// The key one token of a path spells: a bare or dotted name, an index, or a JSON string in brackets; a quoted
// token the JSON grammar refuses (a bad escape, a raw control character) is no key.
function keyOfToken(groups: Record<string, string | undefined>): FieldKey | undefined {
  const name = groups.first ?? groups.key;
  if (name !== undefined) return name;
  if (groups.index !== undefined) return Number(groups.index);

  try {
    return JSON.parse(groups.quoted ?? '""') as string;
  } catch {
    return undefined;
  }
}

/**
 * The keys of a path in the grammar.
 *
 * @throws {Error} the text is not a path in the grammar
 */
export function fieldKeys(path: string): FieldKey[] {
  const keys: FieldKey[] = [];
  let rest = path;
  while (rest !== "") {
    const match = PATH_TOKEN.exec(rest);
    // A bare name opens a path and nowhere else; after the first token a name needs its dot.
    const opening = rest === path;
    const misplaced = opening
      ? match?.groups?.key !== undefined
      : match?.groups?.first !== undefined;
    const key = match?.groups === undefined || misplaced ? undefined : keyOfToken(match.groups);
    if (match === null || key === undefined) {
      throw new Error(`malformed field path ${JSON.stringify(path)}`);
    }

    keys.push(key);
    rest = rest.slice(match[0].length);
  }

  if (keys.length === 0) throw new Error("an empty field path");

  return keys;
}

/** Whether `text` is a path of the grammar, whole: what `fieldKeys` reads without refusing. */
export function isFieldPath(text: string): boolean {
  return attempt(() => fieldKeys(text))[0] === null;
}

/** The root trajectory's index (rootTrajectory), which the grammar leaves bare and every walk starts from. */
export function rootIndex(document: AtifTrajectory): number {
  return document.trajectories.indexOf(rootTrajectory(document));
}

/** The keys that put a path under trajectory record `index`: none for the root, which the grammar leaves bare. */
export function trajectoryKeys(document: AtifTrajectory, index: number): FieldKey[] {
  return index === rootIndex(document) ? [] : [TRAJECTORIES, index];
}

// Where a path's keys sit: on the document itself (`meta`, `sessions[i]`, `extensions[i]`), or in a trajectory
// record, `trajectories[k]` or the root's by default, with the keys inside it; there `steps` names the steps,
// `trajectory_id` and `session_id` the record's own ids, `trajectory` after an explicit `trajectories[k]` the header
// outright (the document's own keys), and any other first key a field of the header, as the grammar reads it.
function placeOf(
  keys: readonly FieldKey[],
): readonly [record: number | undefined, inside: readonly FieldKey[]] | undefined {
  const [first, second] = keys;
  const byIndex = typeof second === "number";
  if (first === META || ((first === SESSIONS || first === EXTENSIONS) && byIndex)) return undefined;

  const record = first === TRAJECTORIES && typeof second === "number" ? second : undefined;
  const inside = record === undefined ? keys : keys.slice(2);
  const [section] = inside;
  const named =
    section === STEPS ||
    section === TRAJECTORY_ID ||
    section === SESSION_ID ||
    (section === HEADER && record !== undefined);

  return [record, section === undefined || named ? inside : [HEADER, ...inside]];
}

/**
 * The keys a path names on the document: the header (`meta`), a session or extension record by its index, else a
 * trajectory record, bare for the root and under `trajectories[k]` otherwise; inside the record, `steps` names
 * its steps, `trajectory_id` and `session_id` its own ids, and every other key a field of its header
 * (`extensions["ns"]` the root's map, `extensions[i]` a document record).
 *
 * @throws {Error} the text is not a path in the grammar
 */
export function documentKeys(document: AtifTrajectory, path: string): FieldKey[] {
  const keys = fieldKeys(path);
  const place = placeOf(keys);
  if (place === undefined) return keys;

  const [record, inside] = place;

  return [TRAJECTORIES, record ?? rootIndex(document), ...inside];
}

/**
 * What the ATIF schema types at `keys`, read by position: the document's keys or the grammar's keys of a root
 * trajectory alike, since the grammar leaves `trajectories[k]` and the header's own key implicit and no header
 * field spells them.
 */
export function schemaAt(keys: readonly FieldKey[]): SchemaKind {
  const place = placeOf(keys);

  return place === undefined ? typedAt(DOCUMENT, keys) : typedAt(TRAJECTORY_RECORD, place[1]);
}

// A deeper path before its ancestor, and a later index before an earlier one, so no drop moves a path still to
// come; siblings of different names take any fixed order.
function laterFirst(a: readonly FieldKey[], b: readonly FieldKey[]): number {
  for (const [index, key] of a.entries()) {
    const other = b[index];
    if (other === undefined) return -1;
    if (key === other) continue;
    if (typeof key === "number" && typeof other === "number") return other - key;

    return String(other).localeCompare(String(key));
  }

  return b.length - a.length;
}

// The holder without `key`: a list without the element at that index, a record without that key.
function without(holder: unknown, key: FieldKey): unknown {
  if (Array.isArray(holder)) return holder.filter((_item, index) => index !== key);
  if (typeof holder !== "object" || holder === null) return holder;

  const { [key]: _gone, ...rest } = holder as Record<string, unknown>;

  return rest;
}

/**
 * Whether the document holds a field at `keys` in the shape the grammar means: an index into a list, a key an
 * object owns (one holding undefined included, which a walker would meet again); a string index into a list or a
 * list's own property names nothing, since `without` could not remove it.
 */
export function holds(document: AtifTrajectory, keys: readonly FieldKey[]): boolean {
  let value: unknown = document;
  for (const key of keys) {
    if (Array.isArray(value)) {
      if (typeof key !== "number" || key >= value.length) return false;
      value = value[key];
    } else if (isJsonObject(value) && typeof key === "string" && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      return false;
    }
  }

  return true;
}

// The record indices among `keyed` that name a trajectory record whole.
function wholeRecords(keyed: readonly (readonly FieldKey[])[]): Set<number> {
  return new Set(
    keyed.flatMap((keys) =>
      keys[0] === TRAJECTORIES && keys.length === 2 ? [keys[1] as number] : [],
    ),
  );
}

/**
 * The ids whose extension records go with the records `keyed` drops whole: an id a surviving record still
 * carries keeps them, since the link is by id.
 */
export function goneIds(
  document: AtifTrajectory,
  keyed: readonly (readonly FieldKey[])[],
): Set<string> {
  const whole = wholeRecords(keyed);
  const kept = new Set(
    document.trajectories.flatMap((entry, index) =>
      whole.has(index) ? [] : [entry.trajectory_id],
    ),
  );

  return new Set(
    document.trajectories.flatMap((entry, index) =>
      whole.has(index) && !kept.has(entry.trajectory_id) ? [entry.trajectory_id] : [],
    ),
  );
}

/** The value at `keys`, read over own properties alone, so a key the prototype would answer for names nothing. */
export function valueAt(document: unknown, keys: readonly FieldKey[]): unknown {
  let value = document;
  for (const key of keys) {
    if (Array.isArray(value) && typeof key === "number") value = value[key];
    else if (isJsonObject(value) && typeof key === "string" && Object.hasOwn(value, key)) {
      value = value[key];
    } else return undefined;
  }

  return value;
}

// The value with the holder at `keys` replaced by `update(holder)`: copied the way down over own properties (a
// computed key defines an own property, so `__proto__` and its kin are data like any other), the rest shared.
function updated(
  value: unknown,
  keys: readonly FieldKey[],
  update: (holder: unknown) => unknown,
): unknown {
  const [key, ...rest] = keys;
  if (key === undefined) return update(value);
  if (Array.isArray(value) && typeof key === "number") {
    return value.map((item, index) => (index === key ? updated(item, rest, update) : item));
  }
  if (isJsonObject(value) && typeof key === "string") {
    return { ...value, [key]: updated(value[key], rest, update) };
  }

  return value;
}

// The document without the field at `keys`, copied the way down and the rest shared; a path that names nothing
// drops nothing, and an extensions map (the schema's, by position) the drop emptied goes with it, since no reader
// writes an empty one.
function dropped(document: AtifTrajectory, keys: readonly FieldKey[]): AtifTrajectory {
  const key = keys.at(-1);
  if (key === undefined || !holds(document, keys)) return document;

  const parent = keys.slice(0, -1);
  const out = updated(document, parent, (holder) => without(holder, key)) as AtifTrajectory;
  const emptied = schemaAt(parent) === "namespaces" && isEmptyObject(valueAt(out, parent));

  return emptied ? dropped(out, parent) : out;
}

// Each path's keys, one entry per field however the path spells it (bare or under the root's `trajectories[k]`).
function keysOfPaths(document: AtifTrajectory, paths: readonly string[]): FieldKey[][] {
  return uniqBy(
    paths.map((path) => documentKeys(document, path)),
    (keys) => JSON.stringify(keys),
  );
}

/**
 * The document without the fields at `paths`, each spelled as a writer's refusal spells it, and the element each
 * list lost by its index on `document`: an element named outright, a trajectory record whole, and the extension
 * records of a record gone, judged on the stripped list (a record whose link went in the same pass stays). A field
 * named twice drops once, a path that names nothing drops nothing, and an `extensions` map left empty goes.
 *
 * @throws {Error} a path is not in the grammar
 */
export function stripFields(document: AtifTrajectory, paths: readonly string[]): Stripped {
  const keyed = keysOfPaths(document, paths);
  const removed = new Map<string, Set<number>>();
  const remove = (list: readonly FieldKey[], index: number) => {
    const key = JSON.stringify(list);
    removed.set(key, (removed.get(key) ?? new Set()).add(index));
  };
  for (const keys of keyed) {
    const index = keys.at(-1);
    if (typeof index === "number" && holds(document, keys)) remove(keys.slice(0, -1), index);
  }
  const reduced = keyed.toSorted(laterFirst).reduce(dropped, document);
  const gone = goneIds(document, keyed);
  const explicit = removed.get(JSON.stringify([EXTENSIONS])) ?? new Set<number>();
  const given = document.extensions.flatMap((_record, index) =>
    explicit.has(index) ? [] : [index],
  );
  const extensions = reduced.extensions.filter((record, index) => {
    const kept = record.trajectory_id === undefined || !gone.has(record.trajectory_id);
    if (!kept) remove([EXTENSIONS], given[index] as number);

    return kept;
  });

  return { document: { ...reduced, extensions }, removed };
}

/**
 * The document `stripFields` leaves, the one given when `paths` is empty.
 *
 * @throws {Error} a path is not in the grammar
 */
export function withoutFields(document: AtifTrajectory, paths: readonly string[]): AtifTrajectory {
  return paths.length === 0 ? document : stripFields(document, paths).document;
}

/** Whether `keys` sit strictly under `ancestor`. */
export function strictlyUnder(keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean {
  return ancestor.length < keys.length && ancestor.every((key, index) => key === keys[index]);
}

/** Whether `keys` are `ancestor` or sit under it: the one prefix test every rule over named paths uses. */
export function atOrUnder(keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean {
  return ancestor.length <= keys.length && ancestor.every((key, index) => key === keys[index]);
}

/** Whether a path of the grammar names `ancestor` (keys, or a path) or a field under it. */
export function pathUnder(path: string, ancestor: string | readonly FieldKey[]): boolean {
  return atOrUnder(fieldKeys(path), typeof ancestor === "string" ? fieldKeys(ancestor) : ancestor);
}

/**
 * The grammar's spelling of a path's keys, the inverse of `documentKeys` on the same document: the header's own key
 * stays implicit; the steps and the record's ids keep theirs.
 */
export function pathOfKeys(document: AtifTrajectory, keys: readonly FieldKey[]): string {
  const [first, index, section, ...rest] = keys;
  if (first !== TRAJECTORIES || typeof index !== "number" || section === undefined) {
    return fieldPath(...keys);
  }

  const at = trajectoryKeys(document, index);

  return section === HEADER ? fieldPath(...at, ...rest) : fieldPath(...at, section, ...rest);
}

/**
 * The keys on the document before `removed` left it of a path on the document after, as a function prepared once
 * for every path read through one removal: each index counts the elements the list kept before it, so every
 * element removed at or before its place moves it one on. `removed` maps a list's keys, JSON-spelled, to the
 * indices dropped from it.
 */
export function keysBeforeRemoval(removed: Removed): (keys: readonly FieldKey[]) => FieldKey[] {
  const indexBefore = indexBeforeRemoval(removed);

  return (keys) => {
    const before: FieldKey[] = [];
    for (const key of keys) {
      before.push(typeof key === "number" ? indexBefore(before, key) : key);
    }

    return before;
  };
}

/**
 * The index on a list before `removed` left it of the element at `index` after, as a function prepared once for
 * every index read through one removal: `list` is the list's keys on the document given (JSON-spelled in
 * `removed`), and every element removed at or before the place moves it one on.
 */
export function indexBeforeRemoval(
  removed: Removed,
): (list: readonly FieldKey[], index: number) => number {
  const ascending = new Map(
    [...removed].map(([list, lost]) => [list, [...lost].toSorted((a, b) => a - b)]),
  );

  return (list, index) => {
    let before = index;
    for (const gone of ascending.get(JSON.stringify(list)) ?? []) {
      if (gone > before) break;
      before += 1;
    }

    return before;
  };
}

/** `keysBeforeRemoval` for one path. */
export function keysBefore(removed: Removed, keys: readonly FieldKey[]): FieldKey[] {
  return keysBeforeRemoval(removed)(keys);
}

/**
 * The spelling on the document before `removed` left it, `given`, of a path on the document `written` after it: the
 * keys the path names on `written`, read back through the removals, spelled on `given`. Prepared once for every
 * path read through one removal.
 *
 * @throws {Error} the path is not in the grammar
 */
export function pathBeforeRemoval(
  given: AtifTrajectory,
  written: AtifTrajectory,
  removed: Removed,
): (path: string) => string {
  const before = keysBeforeRemoval(removed);

  return (path) => pathOfKeys(given, before(documentKeys(written, path)));
}
