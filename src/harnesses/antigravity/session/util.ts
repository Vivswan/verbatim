// What the store's codecs and the request share: the protobuf timestamp against the RFC 3339 text ATIF carries,
// kept to the nanosecond so a step read and written back has the same instant, the blob columns as base64, the
// text of an ATIF step's content, and which actions left a result or a trace.

import type { Action, ContentPart } from "../../../atif/document/records.ts";
import { compareTimestamps, elapsedMs, type Mutable } from "../../../atif/document/util.ts";
import type { ProtoTimestamp } from "../harness/records.ts";

const EPOCH = "1970-01-01T00:00:00Z";
const FRACTION = /(?<=[Tt ]\d{2}:\d{2}:\d{2})\.(?<digits>\d+)/;
// The seconds RFC 3339 can spell: years 0000 through 9999.
const MIN_SECONDS = -62167219200;
const MAX_SECONDS = 253402300799;
const NANOS_PER_SECOND = 1_000_000_000;

/**
 * The RFC 3339 UTC text of a protobuf timestamp, with nine fraction digits.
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

  const whole = new Date(seconds * 1000).toISOString().slice(0, 19);

  return `${whole}.${String(nanos).padStart(9, "0")}Z`;
}

/**
 * The milliseconds since the epoch of an RFC 3339 text, any offset or separator, through the ATIF module's
 * parser; undefined when the text is not one.
 */
export function instantOf(text: string): number | undefined {
  const order = compareTimestamps(text, EPOCH);
  if (order === undefined) return undefined;

  const distance = order < 0 ? elapsedMs(text, EPOCH) : elapsedMs(EPOCH, text);
  if (distance === undefined) return undefined;

  return order < 0 ? -distance : distance;
}

/**
 * The protobuf timestamp of an RFC 3339 text, any offset or separator: the whole seconds come from the ATIF
 * module's parser over the text without its fraction, signed around the epoch, and the nanoseconds from the
 * fraction digits as written.
 *
 * @throws {Error} the text is not an RFC 3339 date-time
 */
export function isoToTimestamp(text: string): ProtoTimestamp {
  const ms = instantOf(text.replace(FRACTION, ""));
  if (ms === undefined)
    throw new Error(`timestamp ${JSON.stringify(text)} is not an RFC 3339 date-time`);

  const digits = FRACTION.exec(text)?.groups?.digits ?? "";
  const nanos = Number(digits.padEnd(9, "0").slice(0, 9));
  const timestamp: Mutable<ProtoTimestamp> = { seconds: String(Math.floor(ms / 1000)) };
  if (nanos !== 0) timestamp.nanos = nanos;

  return timestamp;
}

/** A blob column as text for a JSON record. */
export function blobToBase64(blob: Uint8Array): string {
  return Buffer.from(blob).toString("base64");
}

/** The blob a JSON record's text stands for. */
export function base64ToBlob(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

/** The text parts of a step's content, joined. */
export function textOf(content: readonly ContentPart[] | undefined): string {
  return (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/** The reasoning parts' texts, in order, one text joined by newlines; undefined when there is none. */
export function reasoningOf(content: readonly ContentPart[] | undefined): string | undefined {
  const texts = (content ?? [])
    .filter((part) => part.type === "reasoning")
    .map((part) => part.reasoning.text ?? "");

  return texts.length === 0 ? undefined : texts.join("\n");
}

/** True when the action has a result to send back: an output, or a failure; one still running has neither. */
export function answered(action: Action): boolean {
  return action.output !== undefined || action.errored === true;
}

/** True when the action left any trace agy keeps as a tool step: a result, or the times it ran at. */
export function ran(action: Action): boolean {
  return answered(action) || action.start_time !== undefined || action.end_time !== undefined;
}
