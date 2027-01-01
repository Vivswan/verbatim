// What the store's codecs and the request share: the protobuf timestamp against the RFC 3339 text ATIF carries,
// kept to the nanosecond so a step read and written back has the same instant, the blob columns as base64, the
// text of an ATIF step's content, which actions left a result or a trace, and the counts agy stores for a step's
// metrics.

import { fromUnixTime } from "date-fns";
import { attempt } from "es-toolkit";
import { base64 } from "rfc4648";
import type { Action, ContentPart, StepMetrics } from "../../../atif/document/records.ts";
import { type Mutable, parseTimestamp } from "../../../atif/document/util.ts";
import type { ProtoTimestamp, UsageCounts } from "../harness/records.ts";

// The seconds RFC 3339 can spell: years 0000 through 9999.
const MIN_SECONDS = -62167219200;
const MAX_SECONDS = 253402300799;
const NANOS_PER_SECOND = 1_000_000_000;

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
