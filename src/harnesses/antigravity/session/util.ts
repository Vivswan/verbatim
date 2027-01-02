// What the store's codecs and the request share: the protobuf timestamp against the RFC 3339 text ATIF carries,
// kept to the nanosecond so a step read and written back has the same instant, the blob columns as base64, the
// text of an ATIF step's content, which actions left a result or a trace, the counts agy stores for a step's
// metrics, and a JSON object as agy's Go marshals it, the spelling of a stored call's arguments and of the wire.

import { fromUnixTime } from "date-fns";
import { Record } from "effect";
import { attempt } from "es-toolkit";
import stableStringify from "json-stable-stringify";
import { transform } from "neotraverse/safe";
import { base64 } from "rfc4648";
import type { Action, ContentPart, StepMetrics } from "../../../atif/document/records.ts";
import { type Mutable, parseTimestamp } from "../../../atif/document/util.ts";
import { byUtf8Bytes, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { ProtoTimestamp, UsageCounts } from "../harness/records.ts";

// The seconds RFC 3339 can spell, years 0000 through 9999, and the nanos in one of them.
const MIN_SECONDS = -62167219200;
const MAX_SECONDS = 253402300799;
const NANOS_PER_SECOND = 1_000_000_000;

// What Go's encoding/json escapes beyond JSON's own set: the HTML characters, and the two line separators.
const GO_ESCAPED = /[<>&\u2028\u2029]/g;

/**
 * The RFC 3339 UTC text of a protobuf timestamp, with nine fraction digits.
 *
 * The JSON of `@bufbuild/protobuf` spells 0, 3, 6 or 9 fraction digits as the nanos need, where a step's text keeps
 * nine whatever the nanos.
 * date-fns's formatters stop at the millisecond.
 *
 * @throws {Error} the seconds fall outside the years RFC 3339 spells, or the nanos outside one second
 */
export function timestampToIso(timestamp: ProtoTimestamp): string {
  const seconds = Number(timestamp.seconds ?? "0");
  const nanos = timestamp.nanos ?? 0;
  if (!Number.isInteger(seconds) || seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    throw new Error(
      `timestamp seconds ${JSON.stringify(timestamp.seconds)} are outside the years 0000 to 9999`,
    );
  }
  if (!Number.isInteger(nanos) || nanos < 0 || nanos >= NANOS_PER_SECOND) {
    throw new Error(`timestamp nanos ${JSON.stringify(timestamp.nanos)} are outside one second`);
  }

  const whole = fromUnixTime(seconds).toISOString().slice(0, 19);

  return `${whole}.${String(nanos).padStart(9, "0")}Z`;
}

/**
 * The protobuf timestamp of an RFC 3339 text, any offset or separator, through the ATIF module's parser: its UTC
 * seconds (a leap second landing on the next second, as `elapsedMs` counts it) and its fraction digits as written,
 * to the nanosecond.
 *
 * @throws {Error} the text is not an RFC 3339 date-time
 */
export function isoToTimestamp(text: string): ProtoTimestamp {
  const parsed = parseTimestamp(text);
  if (parsed === undefined)
    throw new Error(`timestamp ${JSON.stringify(text)} is not an RFC 3339 date-time`);

  const seconds = parsed.seconds + (parsed.leap ? 1 : 0);
  const nanos = Number(parsed.fraction.padEnd(9, "0").slice(0, 9));
  const timestamp: Mutable<ProtoTimestamp> = { seconds: String(seconds) };
  if (nanos !== 0) timestamp.nanos = nanos;

  return timestamp;
}

/** A blob column as text for a JSON record: canonical base64, the one spelling the platform's encoder writes. */
export function blobToBase64(blob: Uint8Array): string {
  return Buffer.from(blob).toString("base64");
}

/**
 * Whether `text` is canonical base64, the one spelling a blob column has as a record's text, by rfc4648's strict
 * parse: the platform's decoder skips a line break and takes the URL-safe alphabet, so a text no column spells
 * would decode to some blob.
 */
export function isCanonicalBase64(text: string): boolean {
  return attempt(() => base64.parse(text))[0] === null;
}

/** The reasoning parts' texts, in order, one text joined by newlines; undefined when there is none. */
export function reasoningOf(content: readonly ContentPart[] | undefined): string | undefined {
  const texts = (content ?? [])
    .filter((part) => part.type === "reasoning")
    .map((part) => part.reasoning.text ?? "");

  return texts.length === 0 ? undefined : texts.join("\n");
}

// An action with a result: an output, or a failure; one still running has neither.
function answered(action: Action): boolean {
  return action.output !== undefined || action.errored === true;
}

/** True when the action left any trace agy keeps as a tool step: a result, or the times it ran at. */
export function ran(action: Action): boolean {
  return answered(action) || action.start_time !== undefined || action.end_time !== undefined;
}

/**
 * A step's metrics as agy stores its counts, the inverse of the reader's `metricsOf`: ATIF's input covers the cache
 * reads and writes, so agy's input is what remains after them (a zero its wire drops); ATIF's output covers the
 * reasoning as agy's covers its thinking, so both pass as they are (GAPS `token-counts`).
 */
export function tokensOf(metrics: StepMetrics | undefined): UsageCounts<number> {
  const counts: Mutable<UsageCounts<number>> = {};
  if (metrics === undefined) return counts;

  const read = metrics.cache_read_tokens ?? 0;
  const write = metrics.cache_write_tokens ?? 0;
  if (metrics.input_tokens !== undefined) counts.input_tokens = metrics.input_tokens - read - write;
  if (metrics.output_tokens !== undefined) counts.output_tokens = metrics.output_tokens;
  if (metrics.cache_read_tokens !== undefined) counts.cache_read_tokens = metrics.cache_read_tokens;
  if (metrics.cache_write_tokens !== undefined) {
    counts.cache_write_tokens = metrics.cache_write_tokens;
  }
  if (metrics.reasoning_tokens !== undefined) {
    counts.thinking_output_tokens = metrics.reasoning_tokens;
  }

  return counts;
}

/**
 * `value` as Go's decoder reads its JSON text: a lone surrogate, in a key as in a value, as U+FFFD; everything else
 * as it is.
 */
// Go's Unmarshal reads an escaped lone surrogate as U+FFFD, in a key as in a value, and Marshal writes that rune
// raw, as the stringify writes the literal toWellFormed gives. Marshal's own spelling of an invalid UTF-8 byte,
// the six characters `\ufffd`, has no input here: a call's arguments travel as escaped JSON text, and a result
// text the wire's UTF-8 cannot carry is refused before the derive (walk/walk.ts).
export function toWellFormedJson(value: JsonObject): JsonObject {
  return transform(value, (node, edit) => {
    if (typeof node.value === "string") return edit.replace(node.value.toWellFormed());
    if (!isJsonObject(node.value)) return undefined;

    // A key is its parent's to rewrite, so the object is replaced whole, the later of two keys meeting on one
    // spelling winning as it does in Go.
    const renamed = Record.mapKeys(node.value, (key) => key.toWellFormed());

    return edit.replace(renamed, { descend: true });
  });
}

/**
 * `value` as agy's Go marshals a JSON object: keys in UTF-8 byte order at every level, compact, `&`, `<`, `>`,
 * U+2028 and U+2029 as `\u` escapes; a lone surrogate travels as JSON's own escape, which Go's decoder reads as
 * U+FFFD (`toWellFormedJson`, the wire's reading of a stored text).
 */
// Measured on 1.6.5 on a call's arguments against a store agy wrote and a hand-authored text, on 1.6.7 on a written
// text agy replayed, and on 1.6.5 and 1.6.6 on a tool message's body. The order and the escapes are Go's alone, so
// the comparator and the escape ride on json-stable-stringify. A JSON.rawJSON literal it would spell as the object
// `{"rawJSON":"..."}`; the values arrive through JSON.parse and the store alone, so none reaches it.
export function goMarshaled(value: JsonObject): string {
  const text = stableStringify(value, { cmp: (a, b) => byUtf8Bytes(a.key, b.key) }) ?? "{}";

  // htmlescape's five replacements are bound to its own JSON.stringify, insertion order, and @tanstack/router-core's
  // escapeHtml is a router's helper for embedding JSON in its own HTML, a contract that follows its rendering. This
  // pass follows Go's encode.go. The guard is the fence's live-versus-derived comparison in the profile build,
  // repeated by the nightly at `latest` before each pin bump:
  //   escapes     the probe's `run_command` summary carries the five characters, so every build reads them all
  //   key order   the writer's suite authors `edit_file` keys unsorted, so a dropped sort shows
  //   comparator  past ASCII it is the derive test's (U+FF5E before U+1F600)
  return text.replace(
    GO_ESCAPED,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
