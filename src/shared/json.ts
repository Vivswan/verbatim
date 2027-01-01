// JSON as a type, the reads every module shares, and two walks over a value. The reads: the check that a value is a
// JSON object (every reader of a document or a wire body narrows through it, so a null, a list, or a kept number
// literal is refused in one place), the object a text encodes or nothing, the value a wire body encodes with each
// number spelled outside the safe range kept as its literal, and a record's own key, which the walks that compare
// two records read, so a key one side lacks is absent there and never the prototype's answer.
// The walks: the children a value holds, which every tree walk reads, and the one over a value's string leaves,
// which the slot marker, the slot filler, and the probe's placement substitution map a wire body through.
// The order Go's encoding/json and serde_json write an object's keys in, UTF-8 byte order, is one comparator here.
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { isInteger, isNumber, isSafeNumber } from "lossless-json";
import { transform, visit as visitNodes } from "neotraverse/safe";
import { visit } from "tree-visit";
import { messageOf } from "./error.ts";
import { errorCode, isMissing } from "./fs.ts";

// How deep a wire body may nest. A parse with a reviver meets an engine limit some thousands of levels in (V8
// recurses through its internalization and runs out about two thousand levels in, JavaScriptCore guards its
// source stack at 4500), so the limit sits well under both and holds on every engine alike.
const NESTING_LIMIT = 1000;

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

/** The keys from a value's root down to one of its leaves: an object's key, a list's index. */
export type JsonKeys = readonly (string | number)[];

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
