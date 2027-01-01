// Small helpers the ATIF stages share: BOM stripping, the text as bytes, exact JSON parsing, number predicates, the
// RFC 3339 clock, the text of a step's content joined, and the graph over ids the cycle and order searches run on.

// The module paths, not the package root: with the root index in the reader's import graph, the memory probe of
// tests/atif/v2/read.test.ts grew by the file's size; by path it stays at a few megabytes, as before these imports.
import * as Arr from "effect/Array";
import * as Graph from "effect/Graph";
import * as Option from "effect/Option";
import { memoize } from "es-toolkit";
import { isInteger } from "lossless-json";
import { messageOf } from "../../shared/error.ts";
import { AtifError, type ContentPart, type RuleSlug } from "./records.ts";

// RFC 3339 date-time: the spec's Timestamp. The regex is the whole grammar, so Date never guesses a format.
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const INT64_LIMIT = 2 ** 63;
const INT64_MAX_LITERAL = 2n ** 63n - 1n;
const INT64_MIN_LITERAL = -(2n ** 63n);
const MINUTE_MS = 60_000;
// A fraction difference is carried to this many decimal places of a millisecond (a picosecond) before it
// becomes a double, so a fraction of any width converts inside the safe-integer range.
const FRACTION_MS_DECIMALS = 9;
const SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
const BOM = "\uFEFF";
// The JSON spelling of every number with a fraction or an exponent, by the object or array holding it and the
// key. JSON.parse has already made 1.00000000000000001 into 1 by the time anything else sees it, so the
// spelling survives only here, for the schema walk to hold integer fields to.
const FLOAT_LITERALS = new WeakMap<object, Map<string, string>>();

/** `T` with every property writable, for building a readonly record field by field. */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * An RFC 3339 timestamp taken apart: whole seconds since the epoch in UTC, whether the second was written as
 * 60 (a leap second, which follows every fraction of second 59 and precedes the next whole second, so it
 * keeps the seconds of 59 and a flag), and the fraction digits as written.
 */
export interface ParsedTimestamp {
  readonly seconds: number;
  readonly leap: boolean;
  readonly fraction: string;
}

/** Where a parsed text came from, as a refusal names it: its NDJSON line, and the label a parent reads the document by. */
interface ParseOrigin {
  readonly line?: number;
  readonly label?: string;
}

/** A directed graph whose nodes are ids, for the cycle and order searches. */
export type IdGraph = Graph.DirectedGraph<string, undefined>;

/** A value as a refusal spells it: its JSON, or `absent` for undefined. */
export function shown(value: unknown): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

/** `text` without a leading UTF-8 byte order mark, and whether one was there. */
export function stripBom(text: string): { readonly text: string; readonly stripped: boolean } {
  const stripped = text.startsWith(BOM);

  return { text: stripped ? text.slice(BOM.length) : text, stripped };
}

/** The lines of `text` as UTF-8, one chunk each, for a destination that takes bytes. */
export async function* utf8Lines(
  text: Iterable<string> | AsyncIterable<string>,
): AsyncGenerator<Uint8Array> {
  for await (const line of text) yield Buffer.from(line);
}

/** True for an integer from 0 up to, not including, 2^63. */
export function isNonNegativeInt64(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < INT64_LIMIT;
}

/** True for a finite number of 0 or more. */
export function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function refuseNumber(
  key: string,
  rule: RuleSlug,
  detail: string,
  line: number | undefined,
): never {
  const where = key === "" ? "the value" : `"${key}"`;
  throw new AtifError(rule, `${where} ${detail}`, line);
}

function recordFloatLiteral(holder: object, key: string, source: string): void {
  const literals = FLOAT_LITERALS.get(holder) ?? new Map<string, string>();
  literals.set(key, source);
  FLOAT_LITERALS.set(holder, literals);
}

/**
 * The JSON spelling of the number at `key` of `holder` when it had a fraction or an exponent (`1.0`, `1e2`),
 * so a field the schema types as an integer can refuse it; undefined for an integer literal or a value that
 * did not come through parseJson.
 */
export function floatLiteral(holder: object, key: string): string | undefined {
  return FLOAT_LITERALS.get(holder)?.get(key);
}

/**
 * JSON.parse under two number policies, told apart by each literal's source text, which the reviver reads.
 * An integer literal (digits only) is never changed: past 2^53 - 1 it is refused, named as inside or outside
 * int64. A float literal (a fraction or an exponent) rounds as floats do and is accepted at any finite
 * magnitude; its spelling is kept for floatLiteral, so an integer-typed field can refuse it. A non-finite
 * result is refused.
 *
 * @param origin - where the text came from, named in a refusal: its NDJSON line, and the label a parent reads the document by
 * @throws {AtifError} `invalid-json` for malformed JSON, a non-finite number, or an integer literal a JSON
 *   number cannot hold exactly; `integer-out-of-range` for an integer literal outside int64
 */
export function parseJson(text: string, origin: ParseOrigin = {}): unknown {
  const { line, label } = origin;
  try {
    return JSON.parse(text, function reviver(this: object, key, value, context) {
      if (typeof value !== "number") return value;

      const source = context.source ?? String(value);
      if (!Number.isFinite(value)) {
        refuseNumber(key, "invalid-json", `is not a finite number (${source})`, line);
      }
      if (!isInteger(source)) {
        recordFloatLiteral(this, key, source);
        return value;
      }
      if (Number.isSafeInteger(value)) return value;

      const literal = BigInt(source);
      if (literal > INT64_MAX_LITERAL || literal < INT64_MIN_LITERAL) {
        refuseNumber(key, "integer-out-of-range", `${source} is outside int64`, line);
      }
      refuseNumber(
        key,
        "invalid-json",
        `${source} exceeds 2^53 - 1, the largest integer a JSON number holds exactly; inside int64, refused rather than changed`,
        line,
      );
    });
  } catch (error) {
    if (error instanceof AtifError) throw error;

    const reason = messageOf(error);
    throw new AtifError("invalid-json", label === undefined ? reason : `${label}: ${reason}`, line);
  }
}

/**
 * The epoch milliseconds of a UTC calendar time. The year is set after construction because Date.UTC reads
 * 0 to 99 as 1900 to 1999.
 */
export function utcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);

  return date.getTime();
}

/**
 * An RFC 3339 date-time taken apart: its UTC instant in seconds (the offset taken off; a leap second counted as
 * the 59th), whether it names a leap second, and its fraction as spelled; nothing for a text that is no date-time.
 */
export function parseTimestamp(value: string): ParsedTimestamp | undefined {
  const match = RFC3339.exec(value);
  if (match === null) return undefined;

  const [, year, month, day, hour, minute, second, fraction, sign, offsetHours, offsetMinutes] =
    match;
  const [y, mo, d, h, mi, s] = [year, month, day, hour, minute, second].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const leap = s === 60;
  const utc = utcMs(y, mo, d, h, mi, leap ? 59 : s);
  const date = new Date(utc);
  const sameFields =
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    date.getUTCHours() === h &&
    date.getUTCMinutes() === mi;
  if (!sameFields) return undefined;

  const offsetH = Number(offsetHours ?? 0);
  const offsetM = Number(offsetMinutes ?? 0);
  if (offsetH > 23 || offsetM > 59) return undefined;

  const offsetMs = (sign === "-" ? -1 : 1) * (offsetH * 60 + offsetM) * MINUTE_MS;
  return { seconds: (utc - offsetMs) / 1000, leap, fraction: fraction ?? "" };
}

/** True when `value` is an RFC 3339 date-time naming a real date with a possible offset. */
export function isTimestamp(value: string): boolean {
  return parseTimestamp(value) !== undefined;
}

function compareParsed(first: ParsedTimestamp, second: ParsedTimestamp): number {
  if (first.seconds !== second.seconds) return first.seconds - second.seconds;
  if (first.leap !== second.leap) return first.leap ? 1 : -1;

  const width = Math.max(first.fraction.length, second.fraction.length);
  const left = first.fraction.padEnd(width, "0");
  const right = second.fraction.padEnd(width, "0");
  if (left === right) return 0;

  return left < right ? -1 : 1;
}

/**
 * The order of two RFC 3339 timestamps, exact to every fraction digit written: whole seconds first, a leap
 * second after every fraction of the second before it, then the fractions compared digit by digit, so a
 * difference past the millisecond still counts.
 *
 * @returns a negative number, zero, or a positive number as `a` is before, at, or after `b`; undefined when
 *   either is not an RFC 3339 date-time
 */
export function compareTimestamps(a: string, b: string): number | undefined {
  const first = parseTimestamp(a);
  const second = parseTimestamp(b);
  if (first === undefined || second === undefined) return undefined;

  return compareParsed(first, second);
}

/**
 * The milliseconds from fraction `a` to fraction `b`, subtracted as aligned integers so no digit rounds away,
 * to FRACTION_MS_DECIMALS places; the whole conversion stays in BigInt until the result is a bounded integer.
 */
function fractionDifferenceMs(a: string, b: string): number {
  const width = Math.max(a.length, b.length, 3);
  const difference = BigInt(b.padEnd(width, "0")) - BigInt(a.padEnd(width, "0"));
  const scaled = (difference * 1000n * 10n ** BigInt(FRACTION_MS_DECIMALS)) / 10n ** BigInt(width);
  if (scaled > SAFE_INTEGER || scaled < -SAFE_INTEGER) {
    throw new Error(`a fraction difference of ${scaled} is outside the safe-integer range`);
  }

  return Number(scaled) / 10 ** FRACTION_MS_DECIMALS;
}

/**
 * The milliseconds from `start` to `end`, exact to the fraction digits written. A leap second counts as the
 * second it is: from 23:59:60.5 to the next midnight is 500 ms, so an end past a start inside the leap
 * second is moved one second later than its epoch count says.
 *
 * @returns the milliseconds, or undefined when either is not an RFC 3339 date-time or `end` precedes `start`
 */
export function elapsedMs(start: string, end: string): number | undefined {
  const first = parseTimestamp(start);
  const second = parseTimestamp(end);
  if (first === undefined || second === undefined || compareParsed(first, second) > 0)
    return undefined;

  const leapFold = first.leap && !second.leap ? 1 : 0;
  const firstSeconds = first.seconds + (first.leap ? 1 : 0);
  const secondSeconds = second.seconds + (second.leap ? 1 : 0) + leapFold;

  return (
    (secondSeconds - firstSeconds) * 1000 + fractionDifferenceMs(first.fraction, second.fraction)
  );
}

/**
 * The milliseconds since the epoch of an RFC 3339 text, any offset or separator, to the millisecond its digits
 * name: a finer fraction is cut, never rounded (a binary sum of `.999999999` would land on the next second), and a
 * leap second counts as the next second, as `elapsedMs` counts it; undefined when the text is not one.
 */
export function instantOf(text: string): number | undefined {
  const parsed = parseTimestamp(text);
  if (parsed === undefined) return undefined;

  const seconds = parsed.seconds + (parsed.leap ? 1 : 0);

  return seconds * 1000 + Number(parsed.fraction.padEnd(3, "0").slice(0, 3));
}

/** The text parts of a step's content or an action's output, joined; empty where there is none. */
export function textOf(content: readonly ContentPart[] | undefined): string {
  return (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/**
 * A directed graph with a node per distinct id and an edge per pair: `ids` in their order, then each edge end not
 * among them as met, so a search over it starts from the ids in the order given.
 */
export function idGraph(
  ids: Iterable<string>,
  edges: Iterable<readonly [string, string]>,
): IdGraph {
  return Graph.directed<string, undefined>((mutable) => {
    const nodeOf = memoize((id: string) => Graph.addNode(mutable, id));
    for (const id of ids) nodeOf(id);
    for (const [from, to] of edges) Graph.addEdge(mutable, nodeOf(from), nodeOf(to), undefined);
  });
}

/** One cycle of the graph as the ids of its closed path, the first repeated at the end; none when it has no cycle. */
export function cyclePath(graph: IdGraph): Arr.NonEmptyReadonlyArray<string> | undefined {
  const cycle = Option.getOrUndefined(Graph.findCycle(graph));
  if (cycle === undefined) return undefined;

  // The path repeats its first node at the end, so it is never empty.
  const path = cycle.path as Arr.NonEmptyArray<Graph.NodeIndex>;

  return Arr.map(path, (index) => Option.getOrThrow(Graph.getNode(graph, index)));
}
