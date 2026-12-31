// The thin reader: a user's settings files against the profile's measured surface. Every leaf the files set finds
// its entry or refuses by name; a quiet entry passes at its probed values, a finite domain's words, or an open
// map's unnamed key; a measured effect applies its
// case or its template with the user's value, at a turn and in a file the probes covered; what the probes did not
// reach, a value they did not probe, a pair of files setting one key, or two effects meeting at one leaf refuses
// and points at --live. Nothing here names a key or a value of any harness.

import { join } from "node:path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { identity, isEqual } from "es-toolkit";
import pointer from "json-pointer";
import {
  claimedPath,
  type Placement,
  type PlacementPath,
} from "../../../harnesses/contract/records/records.ts";
import { deepestError } from "../../../shared/ajv.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject, type JsonObject, type JsonValue, jsonFileOf } from "../../../shared/json.ts";
import { AnchorError, applyOpsTracked, itemIndex, type Replayed, resolvedAnchor } from "./apply.ts";
import {
  type EntryReading,
  type ItemAnchor,
  type ItemSite,
  isFiniteDomain,
  OPEN_TOKEN,
  type Pointer,
  SCHEMA_KEY,
  SCOPES,
  type Scope,
  type SettingEntry,
  type SettingsProfile,
  type Situation,
  type ValueCase,
  type WireOp,
} from "./records.ts";

// The keyword a published schema carries that ajv does not know; declared so a strict compile keeps it.
const SCHEMA_EXTRAS = ["allowTrailingCommas"];

// The validator the entries' sub-schemas compile under: draft-07, the dialect SchemaStore publishes in.
const ajv = new Ajv({ strict: true, allErrors: false });
addFormats(ajv);
ajv.addVocabulary(SCHEMA_EXTRAS);

// The words a refusal ends with.
const POINTS_AT_LIVE = "(GAPS settings-files); run with --live";

// The words a situation is named by in a refusal.
const SITUATION_WORDS: Readonly<Record<Situation, string>> = {
  opening: "an opening",
  continuing: "a continuing one",
  compaction: "a compaction",
};

// The words a scope's file is named by in a refusal.
const SCOPE_WORDS: Readonly<Record<Scope, string>> = {
  user: "the user file",
  project: "the project file",
  local: "the local file",
};

/** One settings file as read: its scope, its path (a refusal names it), and its parsed object. */
export interface ScopedFile {
  readonly scope: Scope;
  readonly file: string;
  readonly settings: JsonObject;
}

/** One measured effect to apply: the key, the file that set it, the ops, and the input the ops read. */
export interface Applied {
  readonly at: Pointer;
  readonly file: string;
  readonly ops: readonly [WireOp, ...WireOp[]];
  readonly input: JsonValue;
}

/** How a derive fills an effect's ops for its own request as a file applies them (`opsFill` under the placement's values); the reader applies them as stored by default. */
export type OpsFill = <T extends readonly WireOp[]>(ops: T) => T;

/** A leaf one file set: where, in which file, and what. */
interface Leaf {
  readonly at: Pointer;
  readonly scope: Scope;
  readonly file: string;
  readonly value: JsonValue;
}

/** A measured entry. */
type Measured = Extract<SettingEntry, { kind: "measured" }>;

/**
 * The user file's leaves as the profile's entries address them: a key, or the keys under it wherever the profile
 * measured children (an object held whole to its own entry's schema first, its required children and its key set),
 * down to the leaves; the key naming the file's schema is no setting.
 */
function leavesOf(file: ScopedFile, profile: SettingsProfile): Leaf[] {
  const leaves: Leaf[] = [];
  const walk = (at: Pointer, value: JsonValue): void => {
    const leaf: Leaf = { at, scope: file.scope, file: file.file, value };
    const descends =
      isJsonObject(value) &&
      Object.keys(profile.entries).some((entry) => entry.startsWith(`${at}/`));
    if (!descends) {
      leaves.push(leaf);
      return;
    }

    const own = profile.entries[at];
    const why = own === undefined || own.kind === "absent" ? undefined : fault(own.schema, value);
    if (why !== undefined) throw refusal(leaf, outside(at, why));
    for (const [child, held] of Object.entries(value))
      walk(`${at}/${pointer.escape(child)}` as Pointer, held);
  };
  for (const [key, value] of Object.entries(file.settings)) {
    if (key === SCHEMA_KEY) continue;

    walk(`/${pointer.escape(key)}` as Pointer, value);
  }

  return leaves;
}

function refusal(leaf: Leaf, what: string): Error {
  return new Error(`${leaf.file} sets ${leaf.at}${what} ${POINTS_AT_LIVE}`);
}

/** A leaf's entry: its own, or its parent's open-map entry, which `open` says. */
interface Found {
  readonly entry: SettingEntry;
  readonly open: boolean;
}

// The entry for a leaf: its own, else the open-map entry of its parent.
function entryFor(leaf: Leaf, profile: SettingsProfile): Found | undefined {
  const own = profile.entries[leaf.at];
  if (own !== undefined) return { entry: own, open: false };

  const parent = leaf.at.slice(0, leaf.at.lastIndexOf("/"));
  const entry = profile.entries[`${parent}/${OPEN_TOKEN}`];

  return entry === undefined ? undefined : { entry, open: true };
}

/** A value outside its schema, as ajv names it: where inside the value, and why. */
interface Fault {
  readonly at: string;
  readonly message: string;
}

/** Whether `schema` admits `value`, by the one ajv the settings read with. */
export function fits(schema: JsonObject, value: JsonValue): boolean {
  return fault(schema, value) === undefined;
}

/** Why `schema` does not compile under the reader's validator, or nothing where it does: the build asks before it keeps a candidate's schema, so no derive meets one the reader cannot read. */
export function compiles(schema: JsonObject): string | undefined {
  try {
    ajv.compile(schema);

    return undefined;
  } catch (error) {
    return messageOf(error);
  }
}

// `value` held to `schema`, or the fault ajv names.
function fault(schema: JsonObject, value: JsonValue): Fault | undefined {
  const validate = ajv.compile(schema);
  if (validate(value)) return undefined;

  const error = deepestError(validate.errors);
  // A key the object's schema does not admit sits in the fault's params, not its path.
  const extra = error?.params.additionalProperty;
  const under = typeof extra === "string" ? `/${pointer.escape(extra)}` : "";

  return { at: `${error?.instancePath ?? ""}${under}`, message: error?.message ?? "does not fit" };
}

// A refusal's words for a value outside its schema: the leaf inside the value the fault sits at, under the key,
// and ajv's reason; never the value itself, which may be a credential.
function outside(at: Pointer, why: Fault): string {
  return `, outside its schema${why.at === "" ? "" : ` at ${at}${why.at}`}: ${why.message}`;
}

// The case among `cases` whose value equals `value`.
function caseFor(cases: readonly ValueCase[], value: JsonValue): ValueCase | undefined {
  return cases.find((one) => isEqual(one.value, value));
}

// Whether a quiet reading speaks for `value`: a probed value; any value of a finite domain, every one probed; or any
// value under an open map's unnamed key, where the probe laid a name the harness does not know and the value was
// no part of what it read. A free value a quiet key was never probed at is unmeasured.
function quietCovers(entry: Measured, value: JsonValue, open: boolean): boolean {
  if (entry.reading.kind !== "quiet") return false;
  if (open || entry.reading.probed.some((probed) => isEqual(probed, value))) return true;
  const items = entry.schema.items;

  return isFiniteDomain(entry.unit === "element" && isJsonObject(items) ? items : entry.schema);
}

/**
 * Every case a reading holds, one traversal for whatever asks by value or over all values: a quiet reading's probed
 * values as quiet cases, a by-value reading's cases, and a template's verified values as effect cases of its ops
 * followed by its exceptions, which are cases too.
 */
function casesOf(reading: EntryReading): readonly ValueCase[] {
  switch (reading.kind) {
    case "quiet":
      return reading.probed.map((value) => ({ value, kind: "quiet" }));
    case "by_value":
      return reading.cases;
    case "parametric":
      return [
        ...reading.verified.map(
          (value): ValueCase => ({ value, kind: "effect", ops: reading.ops }),
        ),
        ...reading.except,
      ];
  }
}

// The ops one unit of a leaf applies, or none for a quiet reading; a refusal for everything else.
function opsFor(
  leaf: Leaf,
  entry: Measured,
  value: JsonValue,
  spelled: string,
  open: boolean,
): readonly [WireOp, ...WireOp[]] | undefined {
  const { reading } = entry;
  if (reading.kind === "quiet") {
    if (quietCovers(entry, value, open)) return undefined;

    throw refusal(
      leaf,
      `${spelled}, a value the build did not probe: the key read quiet at ${JSON.stringify(reading.probed)} alone`,
    );
  }

  const known = caseFor(casesOf(reading), value);
  if (known === undefined) {
    if (reading.kind === "parametric") return reading.ops;

    throw refusal(leaf, `${spelled}, a value the build did not probe`);
  }

  switch (known.kind) {
    case "quiet":
      return undefined;
    case "effect":
      return known.ops;
    case "unrenderable":
      throw refusal(
        leaf,
        `${spelled}, which moved the request where no op rebuilds it (${known.leaves.join(", ")})`,
      );
    case "unstable":
      throw refusal(
        leaf,
        `${spelled}, whose effect differed between the build's two runs (${known.leaves.join(", ")})`,
      );
    case "rejected":
    case "skipped":
      throw refusal(leaf, `${spelled}, which the binary refused: ${known.report}`);
  }
}

// The units a leaf is read in under its entry, each with the words a refusal places it by (its element's index,
// never a value): every element of the list where the probes took elements (the list held to the key's schema once,
// its items included, for its length and uniqueness rules), else the whole value.
function unitsOf(leaf: Leaf, entry: Measured): [JsonValue, string][] {
  if (entry.unit !== "element") return [[leaf.value, ""]];
  if (!Array.isArray(leaf.value)) {
    throw refusal(leaf, ", a value where the build probed a list of elements");
  }

  const whole = fault(entry.schema, leaf.value);
  if (whole !== undefined) throw refusal(leaf, outside(leaf.at, whole));

  return leaf.value.map((element, index) => [element, ` at element ${index}`]);
}

// What one leaf applies under its measured entry: each unit held to its schema (the items schema for an element),
// then its reading, at a turn among those the surface's probes covered.
function appliedOf(
  leaf: Leaf,
  entry: Measured,
  open: boolean,
  situation: Situation,
  covered: readonly Situation[],
  fill: OpsFill,
): Applied[] {
  if (!entry.scopes.includes(leaf.scope)) {
    const where = entry.scopes.map((scope) => SCOPE_WORDS[scope]).join(" and ");
    throw refusal(leaf, `, measured in ${where} alone`);
  }

  const applied: Applied[] = [];
  for (const [value, spelled] of unitsOf(leaf, entry)) {
    // A whole value is held to its schema here; an element was held with its list, items included.
    const why = entry.unit === "element" ? undefined : fault(entry.schema, value);
    if (why !== undefined) throw refusal(leaf, outside(leaf.at, why));

    const ops = opsFor(leaf, entry, value, spelled, open);
    if (ops === undefined) continue;
    if (!covered.includes(situation)) {
      const where = covered.map((one) => SITUATION_WORDS[one]).join(" and ");
      throw refusal(
        leaf,
        `, whose effect was measured at ${where} and this turn is ${SITUATION_WORDS[situation]}`,
      );
    }
    applied.push({ at: leaf.at, file: leaf.file, ops: fill(ops), input: value });
  }

  return applied;
}

// The mark that opens an item's anchor inside a place where the anchor resolves to no item of the control.
const ANCHORED = "#";

// The item a site names, as a place: the list's pointer and the index of the item the anchor resolves to in
// `control`, the request the ops were measured on, so two anchors naming one item by different fields meet; where
// the anchor names no item there (one the user's value names), the anchor itself with the value read in. Compared,
// never shown: a refusal spells the place through `spelledPlace`, which carries no value of the user's.
function itemPlace(site: ItemSite, input: JsonValue, control: JsonObject): string {
  const index = itemIndex(control, site, input);
  if (index !== undefined) return `${site.list}/${index}`;

  return `${site.list}/${ANCHORED}${JSON.stringify(resolvedAnchor(site.item, input))}`;
}

// How a refusal spells an item's anchor: the field or the text leaf it goes by, never its value.
function anchorWords(anchor: ItemAnchor): string {
  return anchor.kind === "field" ? `its ${anchor.key}` : `its text at ${anchor.leaf}`;
}

// The place an op writes, as a refusal spells it: a pointer, or a list's pointer with the item named by what its
// anchor goes by and the path inside it.
function spelledPlace(op: WireOp): string {
  switch (op.kind) {
    case "set":
    case "remove":
      return op.at;
    case "remove_item":
      return `${op.site.list} (an item by ${anchorWords(op.site.item)})`;
    case "patch_item":
      return `${op.site.list} (an item by ${anchorWords(op.site.item)})`;
    case "insert_item":
      return op.after === null
        ? `${op.list} (its first item)`
        : `${op.list} (an item after one by ${anchorWords(op.after)})`;
    case "edit_text":
      return op.site.kind === "fixed"
        ? op.site.at
        : `${op.site.site.list} (an item by ${anchorWords(op.site.site.item)})${op.site.leaf}`;
  }
}

// Where an op writes for `input`, one string per place: a fixed pointer; or a list's pointer, the item it resolves
// to in `control`, and the path inside the item, so a write at a leaf meets one at the leaf, above it, or below it
// whatever the op's kind and whatever each anchor goes by. An insertion takes the place after the item it follows.
function placesOf(op: WireOp, input: JsonValue, control: JsonObject): readonly string[] {
  switch (op.kind) {
    case "set":
    case "remove":
      return [op.at];
    case "remove_item":
      return [itemPlace(op.site, input, control)];
    case "patch_item":
      return op.ops.map((one) => `${itemPlace(op.site, input, control)}${one.at}`);
    case "insert_item": {
      if (op.after === null) return [`${op.list}/+0`];
      const index = itemIndex(control, { list: op.list, item: op.after }, input);
      if (index !== undefined) return [`${op.list}/+${index + 1}`];

      return [`${op.list}/${ANCHORED}${JSON.stringify(resolvedAnchor(op.after, input))}`];
    }
    case "edit_text":
      return [
        op.site.kind === "fixed"
          ? op.site.at
          : `${itemPlace(op.site.site, input, control)}${op.site.leaf}`,
      ];
  }
}

// Whether two places an op writes overlap: the same place, or one pointer above the other.
function meet(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.startsWith("/") || !b.startsWith("/")) return false;

  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** One place an applied setting writes: the place as compared, the place as a refusal spells it, and the setting. */
interface Written {
  readonly place: string;
  readonly spelled: string;
  readonly by: Applied;
}

// Every place the applied settings write, in order, resolved against `control`.
function writtenPlaces(applied: readonly Applied[], control: JsonObject): Written[] {
  return applied.flatMap((by) =>
    by.ops.flatMap((op) =>
      placesOf(op, by.input, control).map((place) => ({ place, spelled: spelledPlace(op), by })),
    ),
  );
}

// Two keys whose effects write one leaf, or a leaf above or below the other's, named by the later one, each file
// named where the two differ; the place is spelled without the user's value.
function refuseMeetingKeys(applied: readonly Applied[], control: JsonObject): void {
  const seen: Written[] = [];
  for (const one of writtenPlaces(applied, control)) {
    const other = seen.find((held) => held.by.at !== one.by.at && meet(held.place, one.place));
    if (other !== undefined) {
      const theirs = other.by.file === one.by.file ? "" : `${other.by.file} sets `;
      throw new Error(
        `${one.by.file} sets ${one.by.at} and ${theirs}${other.by.at}, whose effects meet at ${other.spelled}, a pair the build did not probe ${POINTS_AT_LIVE}`,
      );
    }
    seen.push(one);
  }
}

// The ops a measured entry's reading holds, each with the input it reads: every effect case's ops with the case's
// own value, and a template with each unit of `value` besides (an element at a time where the build probed
// elements), since the template applies at a value no case names.
function opsOfEntry(entry: Measured, value: JsonValue): [readonly WireOp[], JsonValue][] {
  const { reading } = entry;
  const known = casesOf(reading).flatMap((one): [readonly WireOp[], JsonValue][] =>
    one.kind === "effect" ? [[one.ops, one.value]] : [],
  );
  if (reading.kind !== "parametric") return known;

  const units = entry.unit === "element" && Array.isArray(value) ? value : [value];

  return [...known, ...units.map((unit): [readonly WireOp[], JsonValue] => [reading.ops, unit])];
}

// The places an op writes, or none where its anchor reads a pointer `input` lacks: no item resolves, and the apply
// refuses the same op by name.
function placesOrNone(op: WireOp, input: JsonValue, control: JsonObject): readonly string[] {
  try {
    return placesOf(op, input, control);
  } catch (error) {
    if (error instanceof AnchorError) return [];

    throw error;
  }
}

/**
 * The leaves `files` set whose entry's measured effects write at `place`, above it, or below it at any of the
 * entry's values, the value set included or not: what a derive asks before it lets a file near a leaf the session
 * itself sets, since a value that read quiet under the probe's own state is unmeasured under another (a cap quiet at
 * the probe's effort, a session above it).
 */
export function leavesWriting(
  files: readonly ScopedFile[],
  profile: SettingsProfile,
  place: Pointer,
  control: JsonObject,
  fill: OpsFill = identity,
): Leaf[] {
  return files
    .flatMap((file) => leavesOf(file, profile))
    .filter((leaf) => {
      const found = entryFor(leaf, profile);
      if (found === undefined || found.entry.kind !== "measured") return false;

      return opsOfEntry(found.entry, leaf.value).some(([ops, input]) =>
        fill(ops).some((op) => placesOrNone(op, input, control).some((one) => meet(one, place))),
      );
    });
}

// Two elements of one key whose edits meet in one text, the text told by the place the edit resolves to in
// `control` (one element's edit may anchor the message by its role and another's name the text's pointer): the
// build laid one element at a time, and the second edit would stand beside the first's lines.
function refuseMeetingEdits(applied: readonly Applied[], control: JsonObject): void {
  const edited: { key: Pointer; place: string; by: Applied }[] = [];
  for (const one of applied) {
    for (const op of one.ops) {
      if (op.kind !== "edit_text") continue;

      for (const place of placesOrNone(op, one.input, control)) {
        const other = edited.find(
          (held) => held.key === one.at && held.by !== one && meet(held.place, place),
        );
        if (other !== undefined) {
          throw new Error(
            `${one.file} sets ${one.at} with two elements whose edits meet in one text, a pair the build did not probe ${POINTS_AT_LIVE}`,
          );
        }
        edited.push({ key: one.at, place, by: one });
      }
    }
  }
}

/**
 * The settings files `files` names, as `placement` holds them and in the order the harness merges them, each present
 * one with its object; the user file keeps its path and a workspace file is named under the claimed workspace, as
 * the harness names it.
 *
 * @throws {Error} a file cannot be read for any reason but absence, or is not a JSON object
 */
export function scopedFilesOf(
  files: Readonly<Record<Scope, PlacementPath>>,
  placement: Placement,
): ScopedFile[] {
  return SCOPES.flatMap((scope) => {
    const file = files[scope];
    const root = file.root === "workspace" ? placement.tree : placement[file.root];
    const named = claimedPath(placement, file);
    const settings = jsonFileOf(join(root, file.path), named);

    return settings === undefined ? [] : [{ scope, file: named, settings }];
  });
}

/**
 * What `files` apply under `surface` at `situation`, their anchors resolved in `control`: the measured effects where
 * the profile carries a surface; none where it carries none and no file sets anything.
 *
 * @throws {Error} what `readSettings` refuses; or a file that sets anything under a profile with no surface
 */
export function appliedUnder(
  files: readonly ScopedFile[],
  surface: SettingsProfile | null,
  situation: Situation,
  control: JsonObject,
  fill: OpsFill = identity,
): readonly Applied[] {
  if (surface !== null) return readSettings(files, surface, situation, control, fill);

  const setting = files.find((file) => Object.keys(file.settings).length > 0);
  if (setting === undefined) return [];

  throw new Error(
    `${setting.file} sets settings, and the profile carries no measured settings surface to read them against (GAPS settings-files); rebuild the profile, or run with --live`,
  );
}

/**
 * The environment block the files set under `envKey` (the key the harness keeps its variables under), a later
 * file's value over an earlier one's, string values alone (the schema holds the rest); empty where no file sets one.
 */
export function environmentOf(
  files: readonly ScopedFile[],
  envKey: string,
): Readonly<Record<string, string>> {
  const pairs = files.flatMap((file) => {
    const block = file.settings[envKey];

    return isJsonObject(block)
      ? Object.entries(block).flatMap(([name, value]) =>
          typeof value === "string" ? [[name, value] as [string, string]] : [],
        )
      : [];
  });

  return Object.fromEntries(pairs);
}

/**
 * What `files` set that the request follows under `profile` at `situation`: the measured effects to apply, each
 * with its input, in the files' order. `control` is the request the effects are applied to, head and body as the
 * probe sent it: two keys' writes are told to meet by the items their anchors resolve to in it. `fill` fills each
 * effect's ops for this request as they apply, the ops as stored by default.
 *
 * @throws {Error} a leaf the surface does not cover, a key the binary lacks or the build could not probe, a value
 *   outside its schema or unprobed or one the binary refused, an element where a whole value was probed or the
 *   reverse, a file the key was not measured in, a turn the effect was not measured at, one key in two files, two
 *   keys whose effects meet at one leaf, or two elements of one key whose edits meet in one text
 */
export function readSettings(
  files: readonly ScopedFile[],
  profile: SettingsProfile,
  situation: Situation,
  control: JsonObject,
  fill: OpsFill = identity,
): readonly Applied[] {
  const leaves = files.flatMap((file) => leavesOf(file, profile));
  const applied: Applied[] = [];
  const seen = new Map<string, Leaf>();
  for (const leaf of leaves) {
    const other = seen.get(leaf.at);
    if (other !== undefined) {
      throw refusal(leaf, ` beside ${other.file}, a pair the build did not probe`);
    }
    seen.set(leaf.at, leaf);

    const found = entryFor(leaf, profile);
    if (found === undefined) {
      throw refusal(leaf, ", which the profile's settings surface does not cover");
    }
    const { entry, open } = found;
    if (entry.kind === "absent") {
      throw refusal(leaf, ", a key the pinned binary's bytes do not carry");
    }
    if (entry.kind === "unsampled") {
      throw refusal(leaf, `, which the build could not probe: ${entry.why}`);
    }
    applied.push(...appliedOf(leaf, entry, open, situation, profile.coverage.situations, fill));
  }
  refuseMeetingKeys(applied, control);
  refuseMeetingEdits(applied, control);

  return applied;
}

/**
 * `request` (the wire's head and body as one object) with every applied effect replayed in order for its input, and
 * the list items the replay removed or inserted, which a derive's origins follow.
 *
 * @throws {Error} an effect's op finds no place, or several, in this request, named by the file and the key
 */
export function applyApplied(request: JsonObject, applied: readonly Applied[]): Replayed {
  let current = request;
  const edits: Replayed["edits"][number][] = [];
  for (const one of applied) {
    try {
      const replayed = applyOpsTracked(current, one.ops, one.input);
      current = replayed.request;
      edits.push(...replayed.edits);
    } catch (error) {
      if (!(error instanceof AnchorError)) throw error;

      throw new Error(
        `${one.file} sets ${one.at}, whose measured effect finds no place in this request (${error.message}) ${POINTS_AT_LIVE}`,
      );
    }
  }

  return { request: current, edits };
}
