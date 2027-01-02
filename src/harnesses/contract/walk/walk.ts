// The walk every store's writer runs before it creates anything: the refusal helpers, the shared rules (the
// document's own records, the encoding, the derived fields, verbatim's namespace), the fold, and the fixed point
// (refusalOf) the writer's one refusal is. The field grammar is src/shared/json.ts and the document's paths are
// paths.ts; the plug-in contract is harness.ts, which imports this module and never the other way.

import { isDeepStrictEqual } from "node:util";
import { deleteInUnsafe, getInUnsafe } from "@thi.ng/paths";
import { fromUnixTime } from "date-fns";
import { difference, isEmptyObject, omit, pick, remove, uniq } from "es-toolkit";
import { type Visit, visit } from "neotraverse/safe";
import { rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import {
  type AtifTrajectory,
  type Extensible,
  type ExtensionRecord,
  type Session,
  type SessionRecord,
  type Step,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import {
  compareTimestamps,
  isTimestamp,
  parseTimestamp,
  shown,
} from "../../../atif/document/util.ts";
import type { SchemaKind } from "../../../atif/schema/position.ts";
import { hydrate } from "../../../atif/v2/hydrate.ts";
import { type FieldKey, fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import {
  AGENT,
  atOrUnder,
  documentKeys,
  EXTENSIONS,
  goneIds,
  HEADER,
  holds,
  META,
  pathOfKeys,
  pathUnder,
  removalOf,
  rootIndex,
  SESSION,
  SESSION_ID,
  SESSIONS,
  STEPS,
  schemaAt,
  strictlyUnder,
  stripFields,
  TRAJECTORIES,
  TRAJECTORY_ID,
  trajectoryKeys,
  valueAt,
  withoutFields,
} from "./paths.ts";

const MAX_PASSES = 100;

/** The reason every writer gives an extension under a namespace verbatim does not write. */
export const OTHER_NAMESPACE = "an extension under a namespace verbatim does not write";

const HEADER_EXTENSION = "no store writes an extension on the document header";

const DOCUMENT_RECORD = "an extension record the store does not read";

const OTHER_SESSION_RECORD =
  "a session record other than the root trajectory's; a store holds the root's session";

const OTHER_SESSION =
  "a session other than the root trajectory's; a store holds the root's session";

const SESSION_FIELD = "a session record's field the writer carries nowhere in the store";

const HARNESS_MARK = "harness";

const HARNESS_MARK_KEYS = ["name", "version"];

/**
 * The header fields the ATIF layer derives on every written file and every read root (the end from the steps,
 * the first step id, the lineage indices): every writer takes them as the store's own, neither refused nor read
 * back as given.
 */
export const OWN_HEADER = [
  "end_time",
  "first_step_id",
  "ancestor_trajectory_ids",
  "child_trajectory_ids",
  "trajectory_depth",
] as const;

/**
 * The header fields the ATIF layer fills from the steps on every file that declares none: a declared value equal
 * to what the next file would say passes, and one that differs is refused. For most stores that is the derivation,
 * since they keep no status or rollup of their own; a store whose kept record settles a status (an end event) gives
 * it to `refuseDerived` through its hook, and the declared value is held to that first.
 */
export const DERIVED_HEADER = ["status", "final_metrics"] as const;

/**
 * Every field of the session record, by what the file does with it: `file` for one the ATIF layer fills from the
 * trajectories that name the session on every file that declares none (their earliest start, their latest end,
 * the rollup of their native steps), held to that derivation as DERIVED_HEADER is, a time by its instant;
 * `store` for one no store has a place for unless its writer names it as carried. A field the Session interface
 * gains is classified here before anything compiles.
 */
const SESSION_FIELD_KINDS = {
  title: "store",
  principal: "store",
  start_time: "file",
  end_time: "file",
  final_metrics: "file",
  tags: "store",
  extensions: "store",
} as const satisfies Record<keyof Session, "file" | "store">;

/** The session record's fields the file derives, held to the derivation. */
export const SESSION_DERIVED = sessionFieldsOf("file");

/** The session record's fields a store carries only where its writer says so, refused by path otherwise. */
export const SESSION_STORE_FIELDS = sessionFieldsOf("store");

/** The key under verbatim's namespace a reader keeps its record at, where the record is not the whole payload (the record key rule). */
const RECORD_KEY = "record";

/** The keys from a holder to the record kept at the record key under verbatim's namespace. */
export const RECORD_KEYS: readonly FieldKey[] = [
  "extensions",
  VERBATIM_EXTENSION_NAMESPACE,
  RECORD_KEY,
];

const ENCODED_NUMBER =
  "a number no store's encoding gives back as given: not finite, a negative zero, or an integer past 2^53 - 1";

const NOTHING_LEFT = "none of it would stand, so it goes whole";

/** Why an empty payload under a namespace is refused: a namespace holds a record or nothing, never a map with no key. */
export const EMPTY_NAMESPACE =
  "an empty payload under the namespace, which no reader gives back: a namespace holds a record or nothing";

/** Why a payload under a namespace that is no record is refused: a namespace holds a record or nothing. */
export const NON_RECORD_NAMESPACE =
  "a payload under the namespace that is no record, which no reader gives back: a namespace holds a record or nothing";

/** Why verbatim's payload is refused at a holder the reader writes nothing under: it would be dropped in silence. */
export const UNWRITTEN_NAMESPACE =
  "a payload under verbatim's namespace on a record the reader writes nothing under, which no write would keep";

/** Why an empty extensions map at the document's own records is refused: no store carries one, no reader gives one back. */
export const EMPTY_EXTENSIONS =
  "an empty extensions map, which no store carries and no reader gives back; a map with no namespace is absence";

const ENCODED_TEXT =
  "a string that is not well formed (a lone surrogate), which no encoding gives back as given";

/**
 * Why a trajectory id holding a lone surrogate is refused by a store that hashes it (uuid v5 to a session or
 * thread id when it is no UUID), keys a session by it, or spells it into a file name: none gives such an id back.
 * A store that mints an id in its place never asks.
 */
export const UNSPELLED_ID =
  "the id is not well formed (a lone surrogate), and the store hashes it or spells it as a name, neither of which gives it back";

// The fraction digits a store's count of a time keeps.
const COUNT_DIGITS: Readonly<Record<TimeCount, number>> = { milliseconds: 3, nanoseconds: 9 };

// The last year an RFC 3339 text spells, so the last a count's reader gives back as text.
const LAST_SPELLED_YEAR = 9999;

// The session record's fields of one kind in SESSION_FIELD_KINDS, by name.
type SessionFieldOf<K> = {
  [P in keyof typeof SESSION_FIELD_KINDS]: (typeof SESSION_FIELD_KINDS)[P] extends K ? P : never;
}[keyof typeof SESSION_FIELD_KINDS];

/** One of the session record's fields a store may carry. */
export type SessionStoreField = (typeof SESSION_STORE_FIELDS)[number];

/** A plug-in's walk: every field of the document its store has no place for, each by its path. */
export type Walk = (document: AtifTrajectory) => UnsupportedField[];

/** What a store counts a time in, where it keeps one as an epoch count: an integer column, a protobuf timestamp. */
type TimeCount = "milliseconds" | "nanoseconds";

/**
 * What a store's encoding keeps of a string: JSON read back by a JavaScript parser keeps a lone surrogate as its
 * escape (`any`); a UTF-8 column, a protobuf string, or JSON read by another language does not (`wellFormed`).
 * And of a time: the RFC 3339 text as written (`text`), or an epoch count, which gives back no finer fraction, no
 * leap second, and no UTC year outside 0000 to 9999.
 */
export interface EncodingLimits {
  readonly strings: "any" | "wellFormed";
  readonly times: "text" | TimeCount;
}

/** How a leaf walk spells a field's keys as a path of the grammar. */
type Spell = (keys: readonly FieldKey[]) => string;

/** Whether a leaf walk leaves a field alone: its path, or an ancestor's, is already named. */
export type Skip = (keys: readonly FieldKey[]) => boolean;

/**
 * Where a leaf walk starts: at the document's own records (`document`), where an empty extensions map is a value
 * no store carries; or at a retained record or another payload (`payload`), the store's own replay data, where
 * every value is data and only the encoding is judged.
 */
type LeafRoot = "document" | "payload";

/** One leaf walk: what it passes over, how it spells a path, the store's encoding, and where it starts. */
export interface LeafWalk {
  readonly skip: Skip;
  readonly spell: Spell;
  readonly limits: EncodingLimits;
  readonly root: LeafRoot;
}

/**
 * A field the store has no place for: its path (paths.ts), why the store cannot carry it, and the word it would
 * read back as where a rule refused the value for reading back as another (ATIF's tools for a stop reason
 * stored as the row's word). A reader takes the word, never the sentence derived from it. One entry per path
 * keeps it where every given word agrees.
 */
export interface UnsupportedField {
  readonly path: string;
  readonly why: string;
  readonly readsBackAs?: string;
}

/** A mark the reader writes under verbatim's namespace with a value of its own: the harness mark (the plug-in's name and the rows' version), or one with a fixed value (a system text's injected kind). */
type Mark =
  | { readonly kind: "harness"; readonly name: string; readonly words: MarkWords }
  | {
      readonly kind: "own";
      readonly name: string;
      readonly value: JsonObject;
      readonly words: MarkWords;
    };

/** How a store reads a record it knows whole: the keys its kind spells, the objects under them, verbatim's namespace as written, and the marks the reader stamps; every key past the rule is named with the rule's words. */
export interface KnownRecordRule {
  /** The holder's keys the kind spells; one past them is named with `noField`. */
  readonly kept: readonly string[];

  /** The words for a key the kind does not spell, on the holder and under its nested objects. */
  readonly noField: string;

  /** The holder's own objects the kind spells, each with its kept keys: a key past them is named under the object with `noField`, after the holder's keys and before the namespaces. */
  readonly nested?: readonly NestedKeys[];

  /** Verbatim's namespace as the reader writes it: the payload keys written, and the words for a key past them. */
  readonly namespace?: { readonly written: readonly string[]; readonly words: NamespaceWords };

  /** The marks the reader stamps under verbatim's namespace, each checked after the namespace keys. */
  readonly marks?: readonly Mark[];
}

/** An object a holder carries under one of its keys, and the keys the kind spells on it. */
interface NestedKeys {
  readonly key: string;
  readonly kept: readonly string[];
}

/** What a store's one check makes of a record: the record as its type where it stands, or why it goes whole. */
export type HeldRecord<Record> =
  | { readonly kind: "record"; readonly record: Record }
  | { readonly kind: "fault"; readonly fault: string };

/** How a store reads the record its reader kept at the `record` key under verbatim's namespace. */
export interface RecordKeyRule<Record = unknown> {
  /** Where the record sits: at the record key. */
  readonly at: "record";

  /** When a record is there: `defined`, the key's value is not undefined; `own`, the key exists. */
  readonly present: "defined" | "own";

  /** What a faulty record leaves of the holder: `key`, the holder with the record key alone removed; `none`, the holder as given. */
  readonly strip: "key" | "none";

  /** The record held to the store's shape, given the record and the holder's keys: as its type where it stands, or why it goes whole. */
  readonly held: (record: unknown, at: readonly FieldKey[]) => HeldRecord<Record>;
}

/** How a store whose record is the whole payload under verbatim's namespace reads it at a holder: present by the namespace key's existence on the extensions map; a faulty one leaves the holder without the payload, and without the map that empties. */
export interface NamespaceRecordRule<Record = unknown> {
  /** Where the record sits: the whole payload under verbatim's namespace. */
  readonly at: "namespace";

  /** The strip is the payload's and the map's, never a choice: no namespace rule carries one. */
  readonly strip?: never;

  /** The payload held to the store's shape, given the payload and the holder's keys: as its type where it stands, or why it goes whole. */
  readonly held: (payload: unknown, at: readonly FieldKey[]) => HeldRecord<Record>;
}

/** How a store reads its retained record: at the record key, or as the namespace payload; `Record` is the type its `held` gives the standing record. */
export type RetainedRule<Record = unknown> = RecordKeyRule<Record> | NamespaceRecordRule<Record>;

/** A holder without its payload under verbatim's namespace: its own fields as they are, the extensions map without that key (a union member by member, the modifiers kept). */
export type Unrecorded<Holder extends NamespaceOwner> = {
  [Key in keyof Holder]: Key extends "extensions"
    ? Omit<NonNullable<Holder[Key]>, typeof VERBATIM_EXTENSION_NAMESPACE> | undefined
    : Holder[Key];
};

/**
 * A holder after its record key was stripped: as given where its type promises no record under verbatim's
 * namespace (every ATIF holder, whose extensions map is JSON), else with the record key gone from the payload's
 * type, so the holder promises nothing the strip took.
 */
type Stripped<Holder extends NamespaceOwner> = Holder extends {
  readonly extensions: infer Extensions extends {
    readonly [VERBATIM_EXTENSION_NAMESPACE]: { readonly [RECORD_KEY]: unknown };
  };
}
  ? Omit<Holder, "extensions"> & {
      readonly extensions: Omit<Extensions, typeof VERBATIM_EXTENSION_NAMESPACE> & {
        readonly [VERBATIM_EXTENSION_NAMESPACE]: Omit<
          Extensions[typeof VERBATIM_EXTENSION_NAMESPACE],
          typeof RECORD_KEY
        >;
      };
    }
  : Holder;

/**
 * The holder a refused record leaves under the rule: as given under the record key rule with strip `none` alone,
 * less the record key's promise under strip `key` or a strip the rule's type leaves open (`Stripped`), without the
 * payload under the namespace rule (`Unrecorded`).
 */
export type Left<Holder extends NamespaceOwner, Rule extends RetainedRule> = Rule extends {
  readonly at: "namespace";
}
  ? Unrecorded<Holder>
  : Rule extends { readonly at: "record"; readonly strip: "none" }
    ? Holder
    : Stripped<Holder>;

/** A retained record judged: absent or standing with the record as the rule's `held` typed it (`Record`), the holder as given; or refused with why, the holder as the rule's strip leaves it (`Refused`). */
export type JudgedRecord<Holder, Refused = Holder, Record = unknown> =
  | { readonly kind: "absent"; readonly holder: Holder }
  | { readonly kind: "standing"; readonly holder: Holder; readonly record: Record }
  | { readonly kind: "refused"; readonly holder: Refused; readonly fault: string };

/** The sweep half of a store's rule for verbatim's namespace: whether its reader writes a payload at a holder, given the holder's keys from `trajectories` down; the visit half is the namespace words a known record carries (KnownRecordRule). */
export type SweepNamespace = (holder: readonly FieldKey[]) => boolean;

// One reason of a fold: the keys under the folded field it was named at (none at the field itself), and why.
interface FoldReason {
  readonly at: readonly FieldKey[];
  readonly why: string;
  readonly readsBackAs?: string;
}

// A field as the fold carries it: its keys, whether a container took its children's place, the reasons named at
// the field itself, and the reasons folded in from beneath it, kept apart so its own come first.
interface Folding {
  readonly keys: readonly FieldKey[];
  readonly whole: boolean;
  readonly own: readonly FoldReason[];
  readonly under: readonly FoldReason[];
}

// The session record's fields SESSION_FIELD_KINDS puts under `kind`, in the table's order; a function declaration,
// so the two lists above read it before it is reached.
function sessionFieldsOf<K extends "file" | "store">(kind: K): readonly SessionFieldOf<K>[] {
  return Object.entries(SESSION_FIELD_KINDS).flatMap(([field, own]) =>
    own === kind ? [field as SessionFieldOf<K>] : [],
  );
}

// One entry per path: a path a writer names twice (two rules meeting at one part) carries both reasons, so a
// list that drops by path drops each once; the read-back word stays where every reason that gives one gives the
// same, and goes where two disagree, each sentence still naming its own.
function byPath(fields: readonly UnsupportedField[]): UnsupportedField[] {
  return [...Map.groupBy(fields, (field) => field.path)].map(([path, group]) => {
    const words = uniq(group.flatMap((field) => field.readsBackAs ?? []));

    return {
      path,
      why: uniq(group.map((field) => field.why)).join("; "),
      ...(words.length === 1 ? { readsBackAs: words[0] } : {}),
    };
  });
}

/**
 * The refusal every writer gives before it creates anything: the harness, and every such field at once, one entry
 * per path with every reason the writer gave it.
 */
export class UnsupportedFieldsError extends Error {
  readonly harness: string;
  readonly fields: readonly UnsupportedField[];
  readonly of: string;

  constructor(harness: string, fields: readonly UnsupportedField[], of = "the trajectory") {
    const unique = byPath(fields);
    const count = unique.length === 1 ? "one field" : `${unique.length} fields`;
    super(
      [
        `${harness} has no place for ${count} of ${of}:`,
        ...unique.map((field) => `  ${field.path}: ${field.why}`),
      ].join("\n"),
    );
    this.name = "UnsupportedFieldsError";
    this.harness = harness;
    this.fields = unique;
    this.of = of;
  }

  /** Every refused path, in the order the writer named them. */
  get paths(): string[] {
    return this.fields.map((field) => field.path);
  }
}

/** Name a field the store has no place for, at `keys`, with the reason. */
export function refuseField(out: UnsupportedField[], keys: readonly FieldKey[], why: string): void {
  out.push({ path: fieldPath(...keys), why });
}

/** Name a field whose value would read back as `readsBackAs`, by its grammar keys: the word rides the field typed, and `sentence` spells it into the reason, so the two never part. */
export function refuseReadBack(
  out: UnsupportedField[],
  keys: readonly FieldKey[],
  readsBackAs: string,
  sentence: (word: string) => string,
): void {
  out.push({ path: fieldPath(...keys), why: sentence(readsBackAs), readsBackAs });
}

/** Name every key of `record` outside `kept`, each under `at`, with the one reason. */
export function refuseKeys(
  out: UnsupportedField[],
  record: object,
  kept: readonly string[],
  at: readonly FieldKey[],
  why: string,
): void {
  for (const key of difference(Object.keys(record), kept)) refuseField(out, [...at, key], why);
}

/** A record that may carry an `extensions` map: every ATIF record, and a plug-in's own view of one. */
export interface NamespaceOwner {
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/**
 * A plug-in's words for verbatim's namespace on a record: why a key past what the reader wrote there goes, and,
 * where the plug-in names them, why the payload goes whole where the reader writes nothing there (`unwritten`)
 * and where it is no record (`shapeless`); a case without a word is another rule's.
 */
export interface NamespaceWords {
  readonly key: string;
  readonly unwritten?: string;
  readonly shapeless?: string;
}

/**
 * Verbatim's namespace on a record holds what the reader wrote there and nothing else, since the writer reads the
 * written keys alone and the rest would vanish without a word: a key past `written` goes by its path; where the
 * reader writes nothing there the payload goes whole, and so does a payload that is no record, each by the
 * plug-in's word for it where it gives one.
 */
export function refuseNamespaceKeys(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  written: readonly string[],
  words: NamespaceWords,
): void {
  const extensions = owner.extensions;
  if (!isJsonObject(extensions) || !Object.hasOwn(extensions, VERBATIM_EXTENSION_NAMESPACE)) return;

  const payload = extensions[VERBATIM_EXTENSION_NAMESPACE];
  const here = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE];
  if (words.unwritten !== undefined && written.length === 0) {
    refuseField(out, here, words.unwritten);
    return;
  }
  if (!isJsonObject(payload)) {
    if (words.shapeless !== undefined) refuseField(out, here, words.shapeless);
    return;
  }
  refuseKeys(out, payload, written, here, words.key);
}

/** A plug-in's words for a mark the reader writes with a value of its own: the mark off that value (`shape` for one that is no record, `value` otherwise) goes whole, a key past the value's by its path. */
interface MarkWords {
  readonly value: string;
  readonly shape?: string;
  readonly key: string;
}

/** A mark's value as a record, with its path; nothing where the owner carries no such mark, or where the value is no record, which is refused whole. */
interface MarkValue {
  readonly value: JsonObject;
  readonly here: readonly FieldKey[];
}

function markValue(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  words: MarkWords,
): MarkValue | undefined {
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (!isJsonObject(payload) || !Object.hasOwn(payload, name)) return undefined;

  const value = payload[name];
  const here = [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, name];
  if (!isJsonObject(value)) {
    refuseField(out, here, words.shape ?? words.value);
    return undefined;
  }

  return { value, here };
}

/**
 * A mark under verbatim's namespace that the reader writes with a value of its own (a header's harness, a block's
 * injected kind): the reader gives its own back either way, so a value naming the reader's keys with a key beside
 * goes by that key, and any other value whole.
 */
function checkMark(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  own: JsonObject,
  words: MarkWords,
): void {
  const mark = markValue(out, owner, at, name, words);
  if (mark === undefined) return;

  if (Object.keys(own).some((key) => !isDeepStrictEqual(mark.value[key], own[key]))) {
    refuseField(out, mark.here, words.value);
    return;
  }
  refuseKeys(out, mark.value, Object.keys(own), mark.here, words.key);
}

/**
 * The header's harness mark as a reader whose store stamps its rows writes it: the plug-in's name and the version
 * the rows say, any string. Another name, or no version string, is no reader's record and goes whole; a key beside
 * the two goes by its path.
 */
function checkHarnessMark(
  out: UnsupportedField[],
  owner: NamespaceOwner,
  at: readonly FieldKey[],
  name: string,
  words: MarkWords,
): void {
  const mark = markValue(out, owner, at, HARNESS_MARK, words);
  if (mark === undefined) return;

  if (mark.value.name !== name || typeof mark.value.version !== "string") {
    refuseField(out, mark.here, words.value);
    return;
  }
  refuseKeys(out, mark.value, HARNESS_MARK_KEYS, mark.here, words.key);
}

/**
 * A record the store knows whole, named where it strays from the rule: its keys past `kept` with `noField`, the
 * keys past each nested object's own, the namespaces beside verbatim's, verbatim's keys past `written` with the
 * rule's words, then each mark against what the reader stamps.
 */
export function knownRecord(
  out: UnsupportedField[],
  value: Extensible,
  at: readonly FieldKey[],
  rule: KnownRecordRule,
): void {
  refuseKeys(out, value, rule.kept, at, rule.noField);
  for (const { key, kept } of rule.nested ?? []) {
    const nested: unknown = (value as Readonly<Record<string, unknown>>)[key];
    if (isJsonObject(nested)) refuseKeys(out, nested, kept, [...at, key], rule.noField);
  }
  refuseNamespaces(out, value, at);
  if (rule.namespace !== undefined) {
    refuseNamespaceKeys(out, value, at, rule.namespace.written, rule.namespace.words);
  }
  for (const mark of rule.marks ?? []) {
    if (mark.kind === "harness") checkHarnessMark(out, value, at, mark.name, mark.words);
    else checkMark(out, value, at, mark.name, mark.value, mark.words);
  }
}

/**
 * The holder without the payload under verbatim's namespace, and without the extensions map where the payload
 * was all of it: what a store whose record is the whole payload reads once the record is refused. A copy; the
 * other namespaces stay.
 */
export function unrecorded<Holder extends NamespaceOwner>(holder: Holder): Unrecorded<Holder> {
  const rest = omit(holder.extensions ?? {}, [VERBATIM_EXTENSION_NAMESPACE]);

  return { ...holder, extensions: isEmptyObject(rest) ? undefined : rest } as Unrecorded<Holder>;
}

/**
 * The record under verbatim's namespace at `at`, read where and as the rule says and judged by `rule.held`, which
 * types it in the one check (`Record`): the holder comes back as the rule's strip leaves it, the owner itself
 * where nothing is stripped and a copy where something is, never a mutation; nothing is named here.
 */
export function judgedRecord<
  Holder extends NamespaceOwner,
  Record,
  Rule extends RetainedRule<Record>,
>(
  owner: Holder,
  at: readonly FieldKey[],
  rule: Rule & RetainedRule<Record>,
): JudgedRecord<Holder, Left<Holder, Rule>, Record> {
  const extensions = owner.extensions;
  if (rule.at === "namespace") {
    if (!isJsonObject(extensions) || !Object.hasOwn(extensions, VERBATIM_EXTENSION_NAMESPACE)) {
      return { kind: "absent", holder: owner };
    }
    const held = rule.held(extensions[VERBATIM_EXTENSION_NAMESPACE], at);
    if (held.kind === "record") return { kind: "standing", holder: owner, record: held.record };

    return {
      kind: "refused",
      holder: unrecorded(owner) as Left<Holder, Rule>,
      fault: held.fault,
    };
  }

  const payload = extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  const present =
    isJsonObject(payload) &&
    (rule.present === "own"
      ? Object.hasOwn(payload, RECORD_KEY)
      : payload[RECORD_KEY] !== undefined);
  if (!present) return { kind: "absent", holder: owner };

  const held = rule.held(payload[RECORD_KEY], at);
  if (held.kind === "record") return { kind: "standing", holder: owner, record: held.record };

  // The strip's branch is the type's: as given under none, the key removed under key (Stripped).
  const holder = (rule.strip === "none" ? owner : deleteInUnsafe(owner, RECORD_KEYS)) as Left<
    Holder,
    Rule
  >;

  return { kind: "refused", holder, fault: held.fault };
}

/** The refusal of a retained record, where the rule reads it: at the record key, or at the namespace payload. */
export function refuseRetained(
  out: UnsupportedField[],
  at: readonly FieldKey[],
  rule: Pick<RetainedRule, "at">,
  why: string,
): void {
  refuseField(
    out,
    rule.at === "record"
      ? [...at, ...RECORD_KEYS]
      : [...at, EXTENSIONS, VERBATIM_EXTENSION_NAMESPACE],
    why,
  );
}

/** judgedRecord with a refused record's fault named where the rule reads it. */
export function heldRecord<
  Holder extends NamespaceOwner,
  Record,
  Rule extends RetainedRule<Record>,
>(
  out: UnsupportedField[],
  owner: Holder,
  at: readonly FieldKey[],
  rule: Rule & RetainedRule<Record>,
): JudgedRecord<Holder, Left<Holder, Rule>, Record> {
  const judged = judgedRecord(owner, at, rule);
  if (judged.kind === "refused") refuseRetained(out, at, rule, judged.fault);

  return judged;
}

/**
 * Whether nothing of `record` would be carried, so the record goes whole: every key outside `kept`, and an
 * extensions map without verbatim's own namespace, which is the one a writer keeps; an empty record, which no
 * store writes and no reader gives back.
 */
export function allRefused(record: object, kept: readonly string[]): boolean {
  const ownNamespace = (record as Extensible).extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return Object.keys(record).every((key) =>
    key === "extensions" ? ownNamespace === undefined : !kept.includes(key),
  );
}

/** Name every extension of `owner` under a namespace but verbatim's own, each under `at`. */
function refuseNamespaces(
  out: UnsupportedField[],
  owner: Extensible,
  at: readonly FieldKey[],
): void {
  for (const namespace of Object.keys(owner.extensions ?? {})) {
    if (namespace !== VERBATIM_EXTENSION_NAMESPACE) {
      refuseField(out, [...at, "extensions", namespace], OTHER_NAMESPACE);
    }
  }
}

// The document as the ATIF layer derives it from the steps and the lineage alone: each header less the layer's own
// and derived fields (a declared start_time stays, as hydrate keeps one on every write and the rollup's duration
// counts from it), each session record less its derived fields, hydrated. Every record the store keeps comes back
// in the root's session, so each child is read in it here, whatever session it named.
function derivedDocument(document: AtifTrajectory): AtifTrajectory {
  const filled = [...OWN_HEADER, ...DERIVED_HEADER];
  const root = rootTrajectory(document);

  return hydrate({
    ...document,
    sessions: document.sessions.map((record) => ({
      ...record,
      session: omit(record.session, SESSION_DERIVED),
    })),
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      session_id: root.session_id,
      trajectory: omit(entry.trajectory, filled),
    })),
  });
}

// Whether a declared value is the derived one: a time by its instant (a respelled equal instant is no other
// value), anything else as given.
function derivedAlike(declared: unknown, derived: unknown): boolean {
  const times =
    typeof declared === "string" &&
    typeof derived === "string" &&
    isTimestamp(declared) &&
    isTimestamp(derived);

  return times ? compareTimestamps(declared, derived) === 0 : isDeepStrictEqual(declared, derived);
}

/** Name the field at `keys` whole for `why`, taking out of `out` whatever was named at or beneath it: one judgment per holder. */
export function refuseWhole(out: UnsupportedField[], keys: readonly FieldKey[], why: string): void {
  remove(out, (field) => pathUnder(field.path, keys));
  refuseField(out, keys, why);
}

/**
 * The record under verbatim's namespace refused whole at the holder with `why`, and the holder without it: what a
 * store reads once a rule of its own, past the record's shape, turns the record away.
 */
export function withoutRecord<Holder extends NamespaceOwner>(
  out: UnsupportedField[],
  holder: Holder,
  at: readonly FieldKey[],
  why: string,
): Unrecorded<Holder> {
  refuseWhole(out, [...at, EXTENSIONS, VERBATIM_EXTENSION_NAMESPACE], why);

  return unrecorded(holder);
}

// Name a field whole, by its grammar keys, and take out of `out` what the earlier rules named beneath it, so no
// path sits under another; both spellings are read through the document (documentKeys), so a path a writer spelled
// with the root's explicit `trajectories[k]` folds under the root's bare name all the same.
function refuseAbove(
  out: UnsupportedField[],
  document: AtifTrajectory,
  ancestor: readonly FieldKey[],
  why: string,
): void {
  const wanted = documentKeys(document, fieldPath(...ancestor));
  remove(out, (field) => strictlyUnder(documentKeys(document, field.path), wanted));
  refuseField(out, ancestor, why);
}

/**
 * What a store itself gives back of one trajectory's derived fields: `steps`, its steps as the written file reads
 * them back (a dropped stop reason filled with the store's own, its lines' times), which every derivation then
 * counts from; `header`, the fields its kept record settles or its writer chooses: a `start_time` the writer puts
 * on the file, which the derivation counts from, and a status from an end event, which a declared value is held
 * to before the derivation.
 */
interface StoreView {
  readonly steps?: readonly Step[];
  readonly header?: Partial<Pick<Trajectory, (typeof DERIVED_HEADER)[number] | "start_time">>;
}

/** A store's view of each trajectory the document keeps, read once per trajectory; the default views the document as given. */
export type StoreViewOf = (entry: TrajectoryWithSteps) => StoreView;

/**
 * Name each derived field a record declares with a value other than the file would derive once the fields `out`
 * already names are dropped: a trajectory header's status and rollup (DERIVED_HEADER), a session record's times
 * and rollup (SESSION_DERIVED, from the trajectories that name the session). A drop that takes a stop reason or a
 * step moves the derivation, so a writer calls this last and names the consequence in the same pass. A record
 * refused whole is not looked at. A field named whole takes with it what the earlier rules named beneath it (a
 * leaf of its extensions, say), so nothing in `out` sits under another path.
 */
export function refuseDerived(
  out: UnsupportedField[],
  document: AtifTrajectory,
  viewOf: StoreViewOf = () => ({}),
): void {
  const { document: kept, removed } = stripFields(
    document,
    out.map((field) => field.path),
  );
  // Each kept record's place on the document as given, the records dropped whole counted back in.
  const before = removalOf(removed).keysBefore;
  // The document as the file gives it back: each trajectory's steps and start as the store views them, so the
  // session's start and every rollup count from what the file will hold.
  const views = kept.trajectories.map((entry) => viewOf(entry));
  const readBack = {
    ...kept,
    trajectories: kept.trajectories.map((entry, index) => ({
      ...entry,
      trajectory: { ...entry.trajectory, ...pick(views[index]?.header ?? {}, ["start_time"]) },
      steps: views[index]?.steps ?? entry.steps,
    })),
  };
  const derived = derivedDocument(readBack);
  for (const [index, entry] of kept.trajectories.entries()) {
    const [, given] = before([TRAJECTORIES, index]);
    const header = views[index]?.header ?? {};
    refuseDerivedFields(out, document, trajectoryKeys(document, given as number), {
      declared: entry.trajectory,
      expected: { ...derived.trajectories[index]?.trajectory, ...header },
      settled: Object.keys(header),
      keys: DERIVED_HEADER,
      from: "the steps",
      hydrated: {
        status: "the last step's stop reason",
        final_metrics: "the metrics the steps and their actions carry",
      },
    });
  }
  for (const [index, record] of kept.sessions.entries()) {
    refuseDerivedFields(out, document, [...before([SESSIONS, index]), SESSION], {
      declared: record.session,
      expected: derived.sessions[index]?.session ?? {},
      settled: [],
      keys: SESSION_DERIVED,
      from: "the trajectories that name the session",
      hydrated: {
        start_time: "a trajectory's declared start_time",
        end_time: "a trajectory's declared end_time",
        final_metrics: "the metrics the session's native steps and their actions carry",
      },
    });
  }
}

/** One record's derived fields as the walk judges them. */
interface DerivedRecord<K extends string> {
  /** The record as the document declares it. */
  readonly declared: Partial<Record<K, unknown>>;

  /** The record as the written session gives it back: derived over the store's view, under what its kept end state settles. */
  readonly expected: Partial<Record<K, unknown>>;

  /** The keys the store's kept end state settled. */
  readonly settled: readonly string[];

  /** The derived fields judged. */
  readonly keys: readonly K[];

  /** What the file derives the fields from, in the refusal's words. */
  readonly from: string;

  /** What hydration fills each field from on the document as given, in the refusal's words. */
  readonly hydrated: Readonly<Record<K, string>>;
}

// The difference a refusal names: both values where they are words (a status, a time), else that they differ.
function derivedDifference<K extends string>(record: DerivedRecord<K>, key: K): string {
  const declared = shown(record.declared[key]);
  const derived = shown(record.expected[key]);
  if (record.settled.includes(key)) {
    return `${declared} where the store's kept end state says ${derived}`;
  }
  if (typeof record.declared[key] === "string" && typeof record.expected[key] === "string") {
    return `${declared} where the file derives ${derived} from ${record.from}`;
  }

  return `the file derives it from ${record.from}, and this value differs`;
}

// What a retry with the field at `at` left out would carry there: a document read in memory is hydrated before the
// store sees it, and the fill comes from the document's own steps and declared times, not from the store's view.
function hydrationFill(document: AtifTrajectory, at: readonly FieldKey[]): unknown {
  const path = fieldPath(...at);
  const { document: without } = stripFields(document, [path]);

  return getInUnsafe(hydrate(without), documentKeys(document, path));
}

// A writer working from the spec alone declares what the file derives, so the refusal names the difference and the
// way out, computed as the retry would go: omission where the fill passes, the value shown where one is given
// back, and where neither holds the fill and what hydration fills it from (a declared time the store replaces, a
// step's metrics the store refused), since the retry carries the fill again.
function derivedWhy<K extends string>(record: DerivedRecord<K>, key: K, fill: unknown): string {
  const derived = record.expected[key];
  const omittable = derivedAlike(fill, derived);
  if (derived === undefined && omittable)
    return `the file derives none from ${record.from}; omit ${key}`;
  if (derived === undefined) {
    return `the file derives none from ${record.from}, while hydration fills ${shown(fill)} from ${record.hydrated[key]}`;
  }

  const value = typeof derived === "string" ? shown(derived) : "the derived value";
  const omission = omittable ? `omit ${key} or ` : "";

  return `${derivedDifference(record, key)}; ${omission}write ${value}`;
}

/** One record's derived fields: each `keys` member `declared` carries with another value than `expected` holds, named whole under `at`. */
function refuseDerivedFields<K extends string>(
  out: UnsupportedField[],
  document: AtifTrajectory,
  at: readonly FieldKey[],
  record: DerivedRecord<K>,
): void {
  for (const key of record.keys) {
    const declared = record.declared[key];
    if (declared === undefined || derivedAlike(declared, record.expected[key])) continue;

    const fill = hydrationFill(document, [...at, key]);
    refuseAbove(out, document, [...at, key], derivedWhy(record, key, fill));
  }
}

/**
 * What a plug-in's reader gives back of the document's own records: the extension records it keeps (none by
 * default), and the session record's fields its store has a column for (none by default).
 */
export interface DocumentRecordsKept {
  readonly extension?: (record: ExtensionRecord) => boolean;
  readonly session?: readonly SessionStoreField[];
}

/**
 * The session record a store holds: the first naming the root trajectory's session, wherever it sits.
 *
 * @returns the record, or undefined when the root names no session or no record names the root's
 */
export function storeSession(document: AtifTrajectory): SessionRecord | undefined {
  const root = rootTrajectory(document).session_id;
  if (root === undefined) return undefined;

  return document.sessions.find((record) => record.session_id === root);
}

// The session records: on the store's each of SESSION_STORE_FIELDS the store has no column for goes by path, an
// empty extensions map by the shared rule; every other record goes whole.
function refuseSessionRecords(
  out: UnsupportedField[],
  document: AtifTrajectory,
  carried: readonly SessionStoreField[],
): void {
  const kept = storeSession(document);
  for (const [index, record] of document.sessions.entries()) {
    if (record !== kept) {
      refuseField(out, [SESSIONS, index], OTHER_SESSION_RECORD);
      continue;
    }
    for (const key of SESSION_STORE_FIELDS) {
      const value = record.session[key];
      if (value === undefined || carried.includes(key)) continue;
      const empty = key === EXTENSIONS && isEmptyObject(value);
      refuseField(out, [SESSIONS, index, SESSION, key], empty ? EMPTY_EXTENSIONS : SESSION_FIELD);
    }
  }
}

// A trajectory record naming a session other than the root's: the id goes by its path, unless the record is
// already named whole (the one-pass law); a record the store keeps comes back in the root's session.
function refuseOtherSessions(out: UnsupportedField[], document: AtifTrajectory): void {
  const root = rootTrajectory(document);
  const skip = skipNamed(out, document);
  for (const [index, entry] of document.trajectories.entries()) {
    const other =
      entry !== root && entry.session_id !== undefined && entry.session_id !== root.session_id;
    if (other && !skip([TRAJECTORIES, index, SESSION_ID])) {
      refuseField(out, [TRAJECTORIES, index, SESSION_ID], OTHER_SESSION);
    }
  }
}

/**
 * Name the document's own records no store carries: every extension on the header; every session record but the
 * root trajectory's, whole (a store holds the root's session), and on the root's each of SESSION_STORE_FIELDS the
 * store has no column for (an empty extensions map by the shared rule); a trajectory record's session other than
 * the root's, by its id; and each extension record but the ones `kept.extension` names.
 */
export function refuseDocumentRecords(
  out: UnsupportedField[],
  document: AtifTrajectory,
  kept: DocumentRecordsKept = {},
): void {
  if (isEmptyObject(document.meta.extensions))
    refuseField(out, [META, EXTENSIONS], EMPTY_EXTENSIONS);
  for (const namespace of Object.keys(document.meta.extensions ?? {})) {
    refuseField(out, [META, EXTENSIONS, namespace], HEADER_EXTENSION);
  }
  refuseSessionRecords(out, document, kept.session ?? []);
  refuseOtherSessions(out, document);
  const keeps = kept.extension ?? (() => false);
  for (const [index, record] of document.extensions.entries()) {
    if (!keeps(record)) refuseField(out, [EXTENSIONS, index], DOCUMENT_RECORD);
  }
}

/**
 * Whether a number comes back from JSON and from an integer column as given: finite, no negative zero, and an
 * integer within the range both keep exactly (a fraction is kept as JSON spells it). The one exact-number rule.
 */
export function encodable(value: number): boolean {
  if (!Number.isFinite(value) || Object.is(value, -0)) return false;

  return !Number.isInteger(value) || Number.isSafeInteger(value);
}

// The RFC 3339 grammar is the read boundary's (checkTimestamp in src/atif/schema/validate.ts, ajv-formats then the
// stricter regex); this judges only what the count cannot give back, by the digits as written, which a Date
// library parses to the millisecond and so cannot judge finer. The one exact-time rule, beside `encodable`.
function counted(text: string, count: TimeCount): boolean {
  const parsed = parseTimestamp(text);
  if (parsed === undefined || parsed.leap) return false;
  if (/[1-9]/.test(parsed.fraction.slice(COUNT_DIGITS[count]))) return false;

  const year = fromUnixTime(parsed.seconds).getUTCFullYear();

  return year >= 0 && year <= LAST_SPELLED_YEAR;
}

function encodedTime(count: TimeCount): string {
  return `a time the store's count of ${count} does not give back as given: a finer fraction, a leap second, a UTC year outside 0000 to 9999, or no RFC 3339 date-time`;
}

function refuseLeaf(
  out: UnsupportedField[],
  value: unknown,
  keys: readonly FieldKey[],
  walk: LeafWalk,
  timed: boolean,
): void {
  const { spell, limits } = walk;
  if (typeof value === "number" && !encodable(value)) {
    out.push({ path: spell(keys), why: ENCODED_NUMBER });
  } else if (
    typeof value === "string" &&
    limits.strings === "wellFormed" &&
    !value.isWellFormed()
  ) {
    out.push({ path: spell(keys), why: ENCODED_TEXT });
  } else if (
    typeof value === "string" &&
    timed &&
    limits.times !== "text" &&
    !counted(value, limits.times)
  ) {
    out.push({ path: spell(keys), why: encodedTime(limits.times) });
  }
}

// What the schema types at `keys` under a document root, by position; nothing under a payload root, whose keys
// are the store's own.
function kindAt(keys: readonly FieldKey[], root: LeafRoot): SchemaKind | undefined {
  return root === "document" ? schemaAt(keys) : undefined;
}

// Whether `keys` name a header field the ATIF layer derives on every read (OWN_HEADER), which no store encodes.
function ownHeaderAt(keys: readonly FieldKey[]): boolean {
  const [first, index, section, key, ...rest] = keys;

  return (
    first === TRAJECTORIES &&
    typeof index === "number" &&
    section === HEADER &&
    typeof key === "string" &&
    rest.length === 0 &&
    (OWN_HEADER as readonly string[]).includes(key)
  );
}

// A payload under a namespace of such a map that is no record, or an empty one, named by the namespace's path
// unless already named; undefined where the payload is a record with a key, which the walk goes on into. Every
// namespace is judged, not verbatim's alone: no reader gives such a payload back under any namespace at the
// document's own records (foreign namespaces a writer does not carry are named whole before this walk runs).
function namespaceFault(payload: unknown): string | undefined {
  if (!isJsonObject(payload)) return NON_RECORD_NAMESPACE;

  return isEmptyObject(payload) ? EMPTY_NAMESPACE : undefined;
}

// Whether a value's own key would be given back as given: an index, or a key the store's strings can spell.
function spelledKey(key: FieldKey | undefined, limits: EncodingLimits): boolean {
  return typeof key !== "string" || limits.strings !== "wellFormed" || key.isWellFormed();
}

// Why a value is named whole at `at`, before any leaf of it: a payload under an extensions map of the document's
// own records that is no record with a key, a key the store's strings cannot spell, or the empty extensions map,
// which no reader gives back; `under` is the kind of the container it sits in, none at the root, the caller's.
function faultAt(
  value: unknown,
  at: readonly FieldKey[],
  kind: SchemaKind | undefined,
  under: SchemaKind | undefined,
  limits: EncodingLimits,
): string | undefined {
  const fault = under === "namespaces" ? namespaceFault(value) : undefined;
  if (fault !== undefined) return fault;
  if (!spelledKey(at.at(-1), limits)) return ENCODED_TEXT;

  return kind === "namespaces" && isEmptyObject(value) ? EMPTY_EXTENSIONS : undefined;
}

/**
 * Name every leaf under `value` the store's encoding would not give back as given (the rule of `refuseEncoding`),
 * at `keys` spelled and passed over as `walk` says, the empty extensions map named under a document root alone; a
 * plug-in walks a retained payload with it under the payload root.
 */
export function refuseLeaves(
  out: UnsupportedField[],
  value: unknown,
  keys: readonly FieldKey[],
  walk: LeafWalk,
): void {
  const { skip, spell, limits, root } = walk;
  // Each container's schema kind, read back at its entries.
  const kinds = new Map<Visit, SchemaKind | undefined>();
  for (const node of visit(value)) {
    const at = [...keys, ...(node.path as FieldKey[])];
    if (skip(at)) {
      node.skip();
      continue;
    }

    // A time field is one the store encodes, the header's own fields aside, which every writer derives on read.
    const kind = kindAt(at, root);
    const under = node.parent === undefined ? undefined : kinds.get(node.parent);
    const why = faultAt(node.value, at, kind, under, limits);
    if (why !== undefined) {
      node.skip();
      out.push({ path: spell(at), why });
    } else if (Array.isArray(node.value) || isJsonObject(node.value)) {
      kinds.set(node, kind);
    } else {
      // A leaf to the rule, a kept number literal among them, which is an object to the library.
      node.skip();
      refuseLeaf(out, node.value, at, walk, kind === "timestamp" && !ownHeaderAt(at));
    }
  }
}

/**
 * Every holder of the document's own records under `value` that carries verbatim's namespace, by the holder's keys
 * from the document's root (`keys` being `value`'s own): a record the schema gives an extensions map; a payload the
 * schema types as free JSON is the store's own data, with no holder in it.
 */
export function verbatimHolders(
  value: unknown,
  keys: readonly FieldKey[],
): (readonly FieldKey[])[] {
  const holders: (readonly FieldKey[])[] = [];
  for (const node of visit(value)) {
    const at = [...keys, ...(node.path as FieldKey[])];
    const kind = schemaAt(at);
    // A record's own extensions map holds payloads, no holder among them.
    if (kind === "free" || (kind === "namespaces" && node.key === EXTENSIONS)) {
      node.skip();
      continue;
    }
    if (!isJsonObject(node.value)) {
      // A list is walked into; a leaf is not, a kept number literal (an object to the library) among them.
      if (!Array.isArray(node.value)) node.skip();
      continue;
    }

    const map = node.value[EXTENSIONS];
    const namespaces = schemaAt([...at, EXTENSIONS]) === "namespaces";
    const marked = isJsonObject(map) && Object.hasOwn(map, VERBATIM_EXTENSION_NAMESPACE);
    if (namespaces && marked) holders.push(at);
  }

  return holders;
}

/**
 * Name, at the namespace's path, verbatim's own payload on every holder of the document's own records where
 * `written` says the plug-in's reader writes nothing under the namespace (given the holder's keys, from
 * `trajectories` down), since a write would drop it in silence; where the reader writes a record, the plug-in's
 * record check holds the payload instead. Nothing is named under a path `out` already names.
 */
export function refuseUnwrittenNamespace(
  out: UnsupportedField[],
  document: AtifTrajectory,
  written: SweepNamespace,
): void {
  const skip = skipNamed(out, document);
  for (const [index, entry] of document.trajectories.entries()) {
    const holders = [
      ...verbatimHolders(entry.trajectory, [TRAJECTORIES, index, HEADER]),
      ...verbatimHolders(entry.steps, [TRAJECTORIES, index, STEPS]),
    ];
    for (const holder of holders) {
      const at = [...holder, EXTENSIONS, VERBATIM_EXTENSION_NAMESPACE];
      if (!written(holder) && !skip(at)) {
        out.push({ path: pathOfKeys(document, at), why: UNWRITTEN_NAMESPACE });
      }
    }
  }
}

/** Whether keys (the document's own, `trajectories[k]` first) are at or under a path `out` already names, so a later rule names nothing twice or beneath. */
export function skipNamed(out: readonly UnsupportedField[], document: AtifTrajectory): Skip {
  const named = out.map((field) => documentKeys(document, field.path));

  return (keys) => named.some((prefix) => atOrUnder(keys, prefix));
}

/**
 * Name, by path, every leaf of the trajectory and extension records, and of a session record's fields, whose value
 * the store's encoding would not give back as given: a number that is not finite, a negative zero, or an integer
 * past 2^53 - 1; where the store keeps strings well formed alone, a string or key with a lone surrogate; and where
 * it counts a time, a time field the count would not give back as given (the header's own fields aside, which
 * every reader derives). Nothing is named under a path `out` already names, so a writer calls this after its own
 * rules (a retained record's own validation first) and the one-pass law holds; the document header and a session
 * record's own id are identity and not walked.
 */
export function refuseEncoding(
  out: UnsupportedField[],
  document: AtifTrajectory,
  limits: EncodingLimits,
): void {
  const skip = skipNamed(out, document);
  const spell = (keys: readonly FieldKey[]) => pathOfKeys(document, keys);
  const walk: LeafWalk = { skip, spell, limits, root: "document" };
  for (const [index, entry] of document.trajectories.entries()) {
    refuseLeaves(out, entry.trajectory, [TRAJECTORIES, index, HEADER], walk);
    refuseLeaves(out, entry.steps, [TRAJECTORIES, index, STEPS], walk);
  }
  for (const [index, record] of document.sessions.entries()) {
    refuseLeaves(out, record.session, [SESSIONS, index, SESSION], walk);
  }
  for (const [index, record] of document.extensions.entries()) {
    refuseLeaves(out, record, [EXTENSIONS, index], walk);
  }
}

/**
 * The positions among `carried` whose trajectory id is not well-formed UTF-16 (`String.prototype.isWellFormed`),
 * for a store that keys a child by its id to refuse whole with `UNSPELLED_ID` where its order meets them (a store
 * judging a child at the name it mints passes none); the root's such id, which no drop removes, is the writer's
 * own error at its path.
 *
 * @throws {UnwritableDocumentError} the root trajectory's id is not well formed, or the document holds no trajectory
 */
export function unspelledIds(
  document: AtifTrajectory,
  harness: string,
  carried: Iterable<number> = [],
): ReadonlySet<number> {
  const root = rootIndex(document);
  const unspelled = (index: number): boolean =>
    document.trajectories[index]?.trajectory_id.isWellFormed() === false;
  if (unspelled(root)) {
    throw new UnwritableDocumentError(UNSPELLED_ID, {
      harness,
      path: pathOfKeys(document, [TRAJECTORIES, root, TRAJECTORY_ID]),
    });
  }

  return new Set([...carried].filter(unspelled));
}

// Whether `keys` sit inside a namespace's payload: under a key of an extensions map the schema types as
// namespaces, read by position (a `modified_fields` entry named `extensions` is a record, not such a map).
function insidePayload(keys: readonly FieldKey[]): boolean {
  return keys.some(
    (key, index) =>
      key === EXTENSIONS &&
      index + 2 < keys.length &&
      schemaAt(keys.slice(0, index + 1)) === "namespaces",
  );
}

// A container the pass's drops would leave empty: a list or record under a step or a header (never the step, the
// header, or a record list itself) whose every element or own key the pass names.
//
// Two records are never such a container. One inside a namespace payload: the payload is its reader's own data,
// and that reader's rule says what an emptied list or record there means. The header's agent record: the schema
// requires it of every header, every field of it refused or not, so the record stands, emptied, for the next pass.
function emptiedBy(
  document: AtifTrajectory,
  parent: readonly FieldKey[],
  named: ReadonlySet<string>,
): boolean {
  const record = parent[2] === STEPS ? 4 : 3;
  if (parent[0] !== TRAJECTORIES || parent.length <= record || insidePayload(parent)) return false;
  if (parent.length === 4 && parent[2] === HEADER && parent[3] === AGENT) return false;

  const holder = valueAt(document, parent);
  const children: FieldKey[] = [];
  if (Array.isArray(holder)) children.push(...holder.keys());
  else if (isJsonObject(holder)) children.push(...Object.keys(holder));

  return (
    children.length > 0 && children.every((child) => named.has(JSON.stringify([...parent, child])))
  );
}

// The fields with each container `named` would leave empty taking its children's place, once: the children's
// reasons move under the container by their keys, a container named on its own keeps its own reasons first, and
// one entry stands per container however many children fold into it or how deep the fold goes.
function foldedOnce(document: AtifTrajectory, fields: readonly Folding[]): Folding[] {
  const named = new Set(fields.map((field) => JSON.stringify(field.keys)));
  const merged = new Map<string, Folding>();
  const put = (entry: Folding) => {
    const key = JSON.stringify(entry.keys);
    const had = merged.get(key);
    merged.set(
      key,
      had === undefined
        ? entry
        : {
            keys: had.keys,
            whole: had.whole || entry.whole,
            own: [...had.own, ...entry.own],
            under: [...had.under, ...entry.under],
          },
    );
  };
  let folded = false;
  for (const field of fields) {
    const parent = field.keys.slice(0, -1);
    if (!emptiedBy(document, parent, named)) {
      put(field);
      continue;
    }

    folded = true;
    const last = field.keys.at(-1) as FieldKey;
    const beneath = (reason: FoldReason): FoldReason => ({
      at: [last, ...reason.at],
      why: reason.why,
    });
    put({
      keys: parent,
      whole: !named.has(JSON.stringify(parent)),
      own: [],
      under: [...field.own.map(beneath), ...field.under.map(beneath)],
    });
  }

  const out = [...merged.values()];

  return folded ? foldedOnce(document, out) : out;
}

// The read-back word of a field or a reason, as a spread: present where it was given, absent otherwise.
function readBackOf(given: { readonly readsBackAs?: string }): { readonly readsBackAs?: string } {
  return given.readsBackAs === undefined ? {} : { readsBackAs: given.readsBackAs };
}

/**
 * The fields with every container the drops would leave empty named in its children's place: the only part of a
 * content, the last call of a list, the one key of an arguments record go as the container whole, with each
 * child's reason folded in by its place under it, once, since no reader gives an empty container back; inside a
 * namespace payload the children go by their paths and the container stays, its reader judging what is left
 * (emptiedBy). One rule for every walk, applied to each pass of `refusalOf` and to the one-pass assertion of
 * the differentials.
 */
export function foldEmptied(
  document: AtifTrajectory,
  fields: readonly UnsupportedField[],
): UnsupportedField[] {
  const folded = foldedOnce(
    document,
    fields.map((field) => ({
      keys: documentKeys(document, field.path),
      whole: false,
      own: [{ at: [], why: field.why, ...readBackOf(field) }],
      under: [],
    })),
  );

  return folded.flatMap((field) => {
    const path = pathOfKeys(document, field.keys);
    // Own reasons first, then the folded ones nearest first, siblings as the pass named them.
    const reasons = [
      ...field.own.map((reason) => ({ path, why: reason.why, ...readBackOf(reason) })),
      ...field.under
        .toSorted((a, b) => a.at.length - b.at.length)
        .map((reason) => ({ path, why: `${fieldPath(...reason.at)}: ${reason.why}` })),
    ];

    return field.whole ? [{ path, why: NOTHING_LEFT }, ...reasons] : reasons;
  });
}

/** The document as a pass's drops leave it: the fields folded (foldEmptied), then taken out by their paths. */
export function withoutFolded(
  document: AtifTrajectory,
  fields: readonly UnsupportedField[],
): AtifTrajectory {
  return withoutFields(
    document,
    foldEmptied(document, fields).map((field) => field.path),
  );
}

/** What one pass of a store's walk returns: the fields it named, and what the writer builds from, settled only when no pass named a field. */
export interface WalkResult<Settled> {
  readonly fields: UnsupportedField[];
  readonly settle: () => Settled;
}

/**
 * The writer's fixed point over a store's pass: refusalOf over the pass's fields, the refusal thrown, else the one
 * pass's value settled and returned. A pass that names nothing after a refusal settles nothing: what the writer's
 * own rules throw on the reduced document (a model the rows cannot spell) never stands in the refusal's place.
 *
 * @throws {UnsupportedFieldsError} a pass named a field, after the fixed point ran on the reduced document
 */
export function admit<Settled>(
  harness: string,
  trajectory: AtifTrajectory,
  pass: (reduced: AtifTrajectory) => WalkResult<Settled>,
): Settled {
  let last: WalkResult<Settled> | undefined;
  const refusal = refusalOf(harness, trajectory, (reduced) => {
    last = pass(reduced);

    return last.fields;
  });
  if (refusal !== undefined) throw refusal;
  if (last === undefined)
    throw new Error(`the ${harness} walk ran no pass, which refusalOf never does`);

  return last.settle();
}

/**
 * The fields with none under another: a field under a record refused whole goes with the record, and says so in
 * the record's reason; an extension record of a trajectory refused whole goes with the trajectory, since the drop
 * takes it, unless a surviving record carries the same id.
 */
export function withoutDescendants(
  document: AtifTrajectory,
  fields: readonly UnsupportedField[],
): UnsupportedField[] {
  const keyed = fields.map((field) => ({ field, keys: documentKeys(document, field.path) }));
  const gone = goneIds(
    document,
    keyed.map((entry) => entry.keys),
  );
  // A record whose link the union names apart stays when its trajectory goes, so it is no descendant.
  const unlinked = new Set(
    keyed.flatMap(({ keys }) =>
      keys[0] === EXTENSIONS && keys.length === 3 && keys[2] === "trajectory_id" ? [keys[1]] : [],
    ),
  );
  const under = (keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean => {
    if (strictlyUnder(keys, ancestor)) return true;
    if (ancestor.length !== 2 || ancestor[0] !== TRAJECTORIES || keys[0] !== EXTENSIONS)
      return false;

    const index = keys[1] as number;
    const id = document.extensions[index]?.trajectory_id;

    return (
      id !== undefined &&
      gone.has(id) &&
      !unlinked.has(index) &&
      document.trajectories[ancestor[1] as number]?.trajectory_id === id
    );
  };
  const top = keyed
    .filter(({ keys }) => !keyed.some((other) => under(keys, other.keys)))
    .map(({ field, keys }) => {
      const below = keyed.filter((other) => under(other.keys, keys));
      const first = Math.min(
        ...[field, ...below.map((other) => other.field)].map((one) => fields.indexOf(one)),
      );

      return { field, keys, below, first };
    })
    .toSorted((a, b) => a.first - b.first);

  return top.flatMap(({ field, keys, below }) => [
    field,
    ...below.map((other) => {
      // A header field under a record refused whole is spelled as the grammar does, without the record's key; an
      // extension record under its trajectory keeps its own path.
      const relative = strictlyUnder(other.keys, keys) ? other.keys.slice(keys.length) : other.keys;
      const header = keys.length === 2 && keys[0] === TRAJECTORIES && relative[0] === HEADER;

      return {
        path: field.path,
        why: `${fieldPath(...(header ? relative.slice(1) : relative))}: ${other.field.why}`,
      };
    }),
  ]);
}

/**
 * The refusal a writer gives, or nothing when the store carries the whole document: `walk` run on the document,
 * then on the document less what it named, until a walk names nothing, so one refusal names every field the
 * drops would meet. Every path is spelled on the document as given, and none under a record refused whole. A
 * walk that names a field the document does not hold is a defect of that walk, and a plain error here.
 */
export function refusalOf(
  harness: string,
  document: AtifTrajectory,
  walk: Walk,
): UnsupportedFieldsError | undefined {
  const named: UnsupportedField[] = [];
  let current = document;
  let before = (keys: readonly FieldKey[]): FieldKey[] => [...keys];
  let passes = 0;
  // A refusal a later pass throws by path (a provider the pass resolves and cannot) is spelled on the document as
  // given too, through what the earlier passes dropped.
  const walked = (): UnsupportedField[] => {
    try {
      return walk(current);
    } catch (error) {
      if (!(error instanceof UnwritableDocumentError) || error.path === undefined || passes === 0) {
        throw error;
      }
      throw new UnwritableDocumentError(error.why, {
        harness: error.harness,
        path: pathOfKeys(document, before(documentKeys(current, error.path))),
      });
    }
  };
  for (let found = walked(); found.length > 0; found = walked()) {
    const keyed = found.map((field) => documentKeys(current, field.path));
    const missing = found.find((_field, index) => !holds(current, keyed[index] as FieldKey[]));
    if (missing !== undefined) {
      throw new Error(
        `the ${harness} writer named ${missing.path}, which the document does not hold: ${missing.why}`,
      );
    }
    // Every pass drops a field the document holds, so the walk settles; a bound stands against a drop that did not.
    passes += 1;
    if (passes > MAX_PASSES) {
      throw new Error(`the ${harness} writer's walk did not settle in ${MAX_PASSES} passes`);
    }

    found = foldEmptied(current, found);
    const onDocument = found.map((field) => before(documentKeys(current, field.path)));
    named.push(
      ...found.map((field, index) => ({
        ...field,
        path: pathOfKeys(document, onDocument[index] as FieldKey[]),
      })),
    );
    const next = stripFields(
      current,
      found.map((field) => field.path),
    );
    const earlier = before;
    const translate = removalOf(next.removed).keysBefore;
    before = (keys) => earlier(translate(keys));
    current = next.document;
  }

  return named.length === 0
    ? undefined
    : new UnsupportedFieldsError(harness, withoutDescendants(document, named));
}
