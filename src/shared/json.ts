// JSON as a type, the reads every module shares, three walks, two over a value and one over two, and the
// field-path grammar. The reads: the check that a value is a JSON object (every reader of a document or a wire body
// narrows through it, so a null, a list, or a kept number literal is refused in one place), the object a text
// encodes or nothing, the value a wire body encodes with each number spelled outside the safe range kept as its
// literal, and a record's own key, which the walks that compare two records read, so a key one side lacks is
// absent there and never the prototype's answer.
// The walks: the children a value holds, which every tree walk reads; the one over a value's string leaves, which
// the slot marker, the slot filler, and the probe's placement substitution map a wire body through; and the one over
// two values in step, which the profile's diff and a store's read-back check each put their own rules to.
// The order Go's encoding/json and serde_json write an object's keys in, UTF-8 byte order, is one comparator here.
// The field-path grammar: the keys from a value's root to a field spelled as one text (`steps[4].metrics`, a key no
// identifier spells quoted in brackets) and read back, which every writer spells a refusal in, the walk's drop reads,
// and a validator's fault is spelled in; its reader, compiled per grammar, serves the profile's leaf patterns too.
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { attempt, union, zipWith } from "es-toolkit";
import pointer from "json-pointer";
import { isInteger, isNumber, isSafeNumber } from "lossless-json";
import { transform, visit as visitNodes } from "neotraverse/safe";
import { visit } from "tree-visit";
import { messageOf } from "./error.ts";
import { errorCode, isMissing } from "./paths.ts";

// How deep a wire body may nest. A parse with a reviver meets an engine limit some thousands of levels in (V8
// recurses through its internalization and runs out about two thousand levels in, JavaScriptCore guards its
// source stack at 4500), so the limit sits well under both and holds on every engine alike.
const NESTING_LIMIT = 1000;

// A path into the document names a field from the root trajectory record down: a key per `.`, an index per `[n]`,
// a key no identifier spells (an extension namespace) per `["..."]` in JSON; another trajectory record whole, or a
// field of it, under `trajectories[k]`. Every writer spells a refusal in this one grammar and `withoutFields` reads it
// back, so what one names the other drops.

// The identifier a bare key spells.
const NAME = "[A-Za-z_][A-Za-z0-9_]*";

// An index in brackets, in every key-path grammar: digits with no sign and no leading zero.
const INDEX = "0|[1-9]\\d*";

// A key as a JSON string in brackets, where a grammar spells one.
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';

// A key an identifier spells, which the grammar writes bare; any other is quoted.
const IDENTIFIER = new RegExp(`^${NAME}$`);

// The keywords whose fault names a property the instance path does not reach: one missing, one past the record, one
// whose name is out of shape.
const NAMED_KEYWORDS: Readonly<Record<string, string>> = {
  required: "missingProperty",
  additionalProperties: "additionalProperty",
  propertyNames: "propertyName",
};

declare const JSON_NUMBER: unique symbol;

/** The text of a JSON number, as lossless-json's `isNumber` reads the grammar; `1e400` is one, whatever Number makes of it. */
export type JsonNumberText = string & { readonly [JSON_NUMBER]: true };

/**
 * A number kept as the text the wire spelled, where the spelling is unsafe as a double (an integer outside the safe
 * integers, 2^53 itself included, a fraction past the double's digits, a negative zero, a value no double holds):
 * the platform's raw JSON (`JSON.rawJSON`, which `JSON.stringify` writes back as its text) holding a JSON number.
 * It is a leaf: `isJsonObject` refuses it, and a typed number read refuses it by its text. The shape is spelled
 * here rather than extending the lib's `RawJSON`, which only the es2026 lib declares, so a consumer on an older lib
 * reads the declaration.
 */
export interface NumberLiteral {
  readonly rawJSON: JsonNumberText;
}

/** Any value JSON can carry. */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | JsonObject | NumberLiteral;

/** A JSON object: string keys, JSON values. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** One key of a field path: a property name, or an index into a list. */
export type FieldKey = string | number;

/** What a validator reports of one fault, as far as a field spelling reads it: the JSON pointer to the value, the keyword, and the keyword's parameters (Ajv's `ErrorObject` is one). */
export interface ReportedFault {
  readonly instancePath: string;
  readonly keyword: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** The keys from a value's root down to one of its leaves: an object's key, a list's index. */
export type JsonKeys = readonly FieldKey[];

/** Two values at one key path, a side with no value there undefined. */
export interface JsonPair {
  readonly keys: JsonKeys;
  readonly before: unknown;
  readonly after: unknown;
}

/** A walk's rules over the pairs `pairLeaves` meets, each asked before the walk's own rule. */
export interface PairWalk {
  /** The pair's own word: `skip` passes it by whole, `leaf` names it one leaf, nothing keeps the walk's rule. */
  readonly at: (pair: JsonPair) => "skip" | "leaf" | undefined;

  /** The order two records' keys are walked in, given as the walk found them; left out, that order stands. */
  readonly order?: (names: readonly string[]) => readonly string[];
}

/** How a key path is spelled; an index is `[n]` in every grammar. */
export interface PathGrammar<Any = never> {
  /** The bare key's grammar, a regex source with no capture group: what follows each dot, and opens a path. */
  readonly key: string;

  /** Whether a bracket token may open a path too, `[1].x` or `["a.b"].x`; otherwise only a bare key opens one. */
  readonly bracketOpening: boolean;

  /** Whether a key may be spelled as a JSON string in brackets, `["a.b"]`. */
  readonly quoted: boolean;

  /** What `[*]` reads as; left out, the grammar has no index wildcard. */
  readonly any?: Any;

  /** What a refusal calls a text outside the grammar: `malformed <called> "<text>"`. */
  readonly called: string;
}

/** A grammar compiled once: the shape a finder matches in a text, and the reader that decides a candidate. */
export interface PathReader<Any = never> {
  /** A path's shape in a text, unanchored, with no capture group; `keysOf` decides it, the quoted keys read as JSON. */
  readonly pattern: RegExp;

  /** The keys a text spells, a key a string and an index a number; throws on a text outside the grammar, by `called`. */
  readonly keysOf: (text: string) => (string | number | Any)[];
}

function isJsonNumberText(text: string): text is JsonNumberText {
  return isNumber(text);
}

/** Whether value is a kept number literal: raw JSON whose text is a JSON number. */
export function isNumberLiteral(value: unknown): value is NumberLiteral {
  return JSON.isRawJSON(value) && isJsonNumberText(value.rawJSON);
}

/** The whole number a string spells as a minus sign or none, then digits (lossless-json's integer grammar, which takes `01` and refuses `+1`), else nothing. */
export function integerOf(text: string): number | undefined {
  return isInteger(text) ? Number(text) : undefined;
}

/** Whether value is a JSON object: not null, not a list, not a kept number literal. */
export function isJsonObject(value: unknown): value is JsonObject {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !JSON.isRawJSON(value)
  );
}

/** The children a JSON value holds for a walk: a list's items, an object's values, none for a leaf, a kept literal among them. */
export function childrenOf(value: JsonValue): JsonValue[] {
  if (Array.isArray(value)) return [...value];

  return isJsonObject(value) ? Object.values(value) : [];
}

/** The JSON object a text encodes, or nothing when it encodes anything else; each caller picks its own fallback. */
export function parsedObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);

    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// Whether the spelling is unsafe as a double, so the literal is kept. lossless-json judges by the digits (`1.0` and
// `1e2` are safe, an integer outside the safe integers or a fraction past the double's digits is not); it reads a
// negative zero as safe, which the double sends as 0, so the sign is judged here, and so is a value no double holds.
function unsafeSpelling(literal: string, value: number): boolean {
  return !Number.isFinite(value) || Object.is(value, -0) || !isSafeNumber(literal);
}

// How deep a value nests: its containers, the deepest counted whether or not it holds anything. tree-visit walks
// from its own stack, so a value the plain parse read is measured whole.
function depthOf(value: JsonValue): number {
  let deepest = 0;
  visit<JsonValue>(value, {
    getChildren: childrenOf,
    reuseIndexPath: true,
    onEnter: (node, indexPath) => {
      if (Array.isArray(node) || isJsonObject(node)) {
        deepest = Math.max(deepest, indexPath.length + 1);
      }
    },
  });

  return deepest;
}

// A shadowed duplicate key can hide the deep subtree from the plain parse after the engine refused the body, so a
// depth inside the limit names the engine's refusal, never a depth the limit allows.
function tooDeep(depth: number): Error {
  const seen = depth > NESTING_LIMIT ? `${depth} levels deep` : "deeper than the engine reads";

  return new Error(`the body nests ${seen}, past the ${NESTING_LIMIT} levels the reader follows`);
}

// The one place a literal is minted: the source text of a number value is a JSON number, which the guard pins.
function keepLiteral(_key: string, value: unknown, context: { source?: string }): unknown {
  if (typeof value !== "number" || context.source === undefined) return value;
  if (!unsafeSpelling(context.source, value)) return value;

  const literal = JSON.rawJSON(context.source);
  if (!isNumberLiteral(literal)) throw new Error(`${context.source} is not a JSON number`);

  return literal;
}

// A body past the engine's reviver limit is measured by the plain parse, which the pinned runtimes read ten million
// levels deep; that value is never read as the body.
function revived(text: string): JsonValue {
  try {
    return JSON.parse(text, keepLiteral);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    throw tooDeep(depthOf(JSON.parse(text)));
  }
}

/**
 * The value a wire body's text encodes, each number spelled outside the safe range kept as its literal, which renders
 * back byte for byte where `JSON.parse` alone had rounded it; a safe spelling (`1.0`) renders as the double spells it.
 *
 * JSON.parse with `context.source` is the platform's own lossless read.
 * lossless-json's parse reaches the same values through its options (by default a LosslessNumber leaf, a throw on `{"a":1,"a":2}`).
 *
 * @throws {SyntaxError} the text is not JSON
 * @throws {Error} the body nests past `NESTING_LIMIT` levels, the depth and the limit named
 */
export function losslessJson(text: string): JsonValue {
  const value = revived(text);
  const depth = depthOf(value);
  if (depth > NESTING_LIMIT) throw tooDeep(depth);

  return value;
}

/** A record's own value at `key`: a key the record lacks is absent, whatever its prototype answers (`__proto__`). */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * UTF-8 byte order of two strings, as Go's encoding/json and serde_json write an object's keys and Rust's BTreeMap
 * orders strings. JS's own order is by UTF-16 code unit, which puts an astral character before U+E000 and above.
 */
export function byUtf8Bytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * `value` with every string leaf replaced by `map` of it and its keys from the root (an index as a number, a key as
 * a string), `under` the keys the caller's root sits at; a list, an object and its key order (an own key named
 * `__proto__` included) are kept, every other leaf as it is, a kept number literal by reference.
 */
// neotraverse's safe transform hands the visitor the original node and copies on a replace alone, so a kept
// literal is skipped by reference; its map copies every object before its callback sees it.
export function mapStrings(
  value: JsonValue,
  map: (text: string, keys: JsonKeys) => string,
  under: JsonKeys = [],
): JsonValue {
  return transform(value, (node, edit) => {
    if (isNumberLiteral(node.value)) return edit.skip();
    if (typeof node.value === "string") {
      return edit.replace(map(node.value, [...under, ...(node.path as JsonKeys)]));
    }

    return undefined;
  });
}

/** Every string leaf of `value` in walk order, a kept number literal's text never among them. */
export function stringLeaves(value: JsonValue): string[] {
  const leaves: string[] = [];
  for (const node of visitNodes(value)) {
    if (isNumberLiteral(node.value)) node.skip();
    else if (typeof node.value === "string") leaves.push(node.value);
  }

  return leaves;
}

// The paired children two containers hold: two lists index by index to the longer's end (zipWith pads the shorter
// with undefined), two records by both sides' own keys in the walk's order, each record's keys read as its own, so
// a parsed `__proto__` entry is one key the other side has not; nothing for any other pair.
function pairedChildren({ keys, before, after }: JsonPair, walk: PairWalk): JsonPair[] | undefined {
  if (Array.isArray(before) && Array.isArray(after)) {
    return zipWith(before, after, (item, other, index) => ({
      keys: [...keys, index],
      before: item,
      after: other,
    }));
  }
  if (isJsonObject(before) && isJsonObject(after)) {
    const names = union(Object.keys(before), Object.keys(after));

    return (walk.order?.(names) ?? names).map((name) => ({
      keys: [...keys, name],
      before: ownValue(before, name),
      after: ownValue(after, name),
    }));
  }

  return undefined;
}

/**
 * The leaves a walk over `before` and `after` in step names under `root`, in walk order: every pair `walk.at`
 * calls a leaf, and every pair the walk's own rule does. The rule: two lists index by index to the longer's end, a
 * side with no value there undefined; two records by both sides' own keys, the before side's first or as
 * `walk.order` puts them; any other pair a leaf, unless `isDeepStrictEqual` holds (a kept number literal by its
 * text).
 */
// Driven by tree-visit's visit, from its own stack, over pairs; not neotraverse's safe diff and visit, just-diff or
// microdiff: visit walks one value, and the three diffs report two index by index (neotraverse as RFC 6902 ops,
// the other two as entries with key-list paths) with no rule by pair, so `{t:[1]}` against `{t:[1,2]}` is an add
// at `t[1]` where the profile reads `t` as one leaf with both lists, and two spellings of one instant at an ATIF
// time field, or a record of another type named whole, are beyond them.
export function pairLeaves(
  before: unknown,
  after: unknown,
  root: JsonKeys,
  walk: PairWalk,
): JsonPair[] {
  const leaves: JsonPair[] = [];
  // visit asks getChildren of every pair it enters, one its onEnter skipped included, so the walk's word is applied
  // here, once per pair in walk order, and a pair passed by or named a leaf expands to nothing.
  visit<JsonPair>(
    { keys: root, before, after },
    {
      getChildren: (pair) => {
        const word = walk.at(pair);
        if (word === "skip") return [];
        const children = word === undefined ? pairedChildren(pair, walk) : undefined;
        if (children !== undefined) return children;
        if (word === "leaf" || !isDeepStrictEqual(pair.before, pair.after)) leaves.push(pair);

        return [];
      },
      reuseIndexPath: true,
    },
  );

  return leaves;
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

// The bracket forms a grammar has, as regex alternatives: named where the reader tells them apart, bare for the
// finder's pattern, which a caller may place inside a pattern of its own.
function bracketForms(grammar: PathGrammar<unknown>, named: boolean): string {
  const form = (name: string, body: string) => `\\[(${named ? `?<${name}>` : "?:"}${body})\\]`;
  const forms = [form("index", INDEX)];
  if (grammar.quoted) forms.push(form("quoted", QUOTED));
  if (grammar.any !== undefined) forms.push(form("any", "\\*"));

  return forms.join("|");
}

// The key one token spells. A bare key opens a path and nowhere else, after the first token a key needs its dot,
// and a bracket opens a path only where the grammar says so; a quoted token the JSON grammar refuses (a bad
// escape, a raw control character) is no key.
function keyOfToken<Any>(
  groups: Record<string, string | undefined>,
  opening: boolean,
  grammar: PathGrammar<Any>,
): string | number | Any | undefined {
  if (groups.first !== undefined) return opening ? groups.first : undefined;
  if (groups.key !== undefined) return opening ? undefined : groups.key;
  if (opening && !grammar.bracketOpening) return undefined;
  if (groups.index !== undefined) return Number(groups.index);
  if (groups.any !== undefined) return grammar.any;
  if (groups.quoted === undefined) return undefined;

  try {
    return JSON.parse(groups.quoted) as string;
  } catch {
    return undefined;
  }
}

/** The grammar compiled once: its shape for a finder, and the reader of a text's keys. */
// Hand-written over es-toolkit's compat toPath: it never refuses (`tools[` reads as `["tools"]`), spells every
// index as a string (`m[0]` and `m["0"]` both read `["m", "0"]`), reads `[*]` as a key named `*`, and drops the
// backslash of a JSON escape (`["a\u0001b"]` reads `au0001b`); neotraverse's parseDotPath and @thi.ng/paths split
// on dots alone, a bracket index left inside its key.
export function pathReader<Any = never>(grammar: PathGrammar<Any>): PathReader<Any> {
  const forms = bracketForms(grammar, false);
  const opening = grammar.bracketOpening ? `(?:${grammar.key}|${forms})` : `(?:${grammar.key})`;
  const pattern = new RegExp(`${opening}(?:\\.(?:${grammar.key})|${forms})*`);
  const token = new RegExp(
    `(?<first>${grammar.key})|\\.(?<key>${grammar.key})|${bracketForms(grammar, true)}`,
    "y",
  );
  const malformed = (text: string) =>
    new Error(`malformed ${grammar.called} ${JSON.stringify(text)}`);
  const keysOf = (text: string): (string | number | Any)[] => {
    if (text === "") throw malformed(text);

    const keys: (string | number | Any)[] = [];
    token.lastIndex = 0;
    while (token.lastIndex < text.length) {
      const opening = token.lastIndex === 0;
      const groups = token.exec(text)?.groups;
      const key = groups === undefined ? undefined : keyOfToken(groups, opening, grammar);
      if (key === undefined) throw malformed(text);

      keys.push(key);
    }

    return keys;
  };

  return { pattern, keysOf };
}

// The field-path grammar compiled once: the reader every refusal's path goes through, and the shape a finder matches.
const FIELD_PATH = pathReader({
  key: NAME,
  bracketOpening: true,
  quoted: true,
  called: "field path",
});

/** A path's shape in a text, the candidate a reader finds; `isFieldPath` decides it, the quoted keys read as JSON. */
export const PATH_PATTERN = FIELD_PATH.pattern;

/**
 * The keys of a path in the grammar.
 *
 * @throws {Error} the text is not a path in the grammar
 */
export const fieldKeys: (path: string) => FieldKey[] = FIELD_PATH.keysOf;

/** Whether `text` is a path of the grammar, whole: what `fieldKeys` reads without refusing. */
export function isFieldPath(text: string): boolean {
  return attempt(() => fieldKeys(text))[0] === null;
}

// A failed call's errno code, or its message where it has none.
function codeOf(error: unknown): string {
  return errorCode(error) ?? messageOf(error);
}

/**
 * The text the file at `path` holds as UTF-8, or nothing where `absent` takes the read's failure as no file (a
 * missing one, unless the caller says what else counts); any other failure refuses by `named`, the path the harness
 * names it by, with the errno or the message, the cause kept.
 */
export function textFileOf(
  path: string,
  named = path,
  absent: (error: unknown) => boolean = isMissing,
): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (absent(error)) return undefined;

    throw new Error(`${named} cannot be read (${codeOf(error)})`, { cause: error });
  }
}

/**
 * The JSON object the file at `path` holds, or nothing where the harness loads nothing from it: a read `absent` takes
 * as no file (a missing one, unless the caller says what else counts), or a text that is empty or no JSON object;
 * any other read failure refuses by `named` (`textFileOf`). The reader for a file the harness skips when it cannot
 * load it, where `jsonFileOf` is the one for a file it refuses.
 */
export function loadedJson(
  path: string,
  named = path,
  absent: (error: unknown) => boolean = isMissing,
): JsonObject | undefined {
  const text = textFileOf(path, named, absent);

  return text === undefined ? undefined : parsedObject(text);
}

/**
 * The JSON object the file at `path` holds, or nothing for a file that is not there, as a harness reads one of its
 * settings or configuration files; a refusal names the file `named`, the path the harness names it by (a laid
 * tree's file under the claimed workspace), the read path when none is given.
 *
 * @throws {Error} the read fails for any reason but absence (by its code, the cause kept), or the text is not a
 *   JSON object, by `named`
 */
export function jsonFileOf(path: string, named = path): JsonObject | undefined {
  const text = textFileOf(path, named);
  if (text === undefined) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${named} is not JSON: ${messageOf(error)}`);
  }
  if (!isJsonObject(parsed)) throw new Error(`${named} is not a JSON object`);

  return parsed;
}
