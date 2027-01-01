// The recorder's records: a turn as the probe scripts it, a call as requests.jsonl keeps it, and the options a
// server starts with. A turn's usage rides in the neutral Metrics so each dialect's own renderUsage writes it in
// that provider's wire names, and the probe prescribes one set of numbers for every dialect.

import type {
  Dialect,
  DialectName,
  HarnessId,
  KeyHeader,
  Metrics,
  Request,
} from "../request/records.ts";
import type { JsonObject } from "../shared/json.ts";

/**
 * What the sender's connection frames each message with, which the log keeps from no request and the derive lays
 * on no head: RFC 9110 section 7.6.1's fields (Connection, the options it names, and the fields intermediaries
 * remove before forwarding), the host, and the body's length; lowercase, as Node spells them.
 */
export const CONNECTION_HEADER = "connection";
export const UPGRADE_HEADER = "upgrade";
export const CONNECTION_HEADERS: readonly string[] = [
  CONNECTION_HEADER,
  "content-length",
  "host",
  "keep-alive",
  "proxy-connection",
  "te",
  "transfer-encoding",
  UPGRADE_HEADER,
];

/** Why the model stopped, in neutral words; each voice spells them in its provider's own. */
export type StopReason = "end_turn" | "tool_use" | "max_tokens";

/** One tool call a scripted turn makes, under the id the harness answers to. */
interface ScriptedToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: JsonObject;
}

/** One model turn as the probe prescribes it: what the answer says, what it calls, why it stopped, and the usage it reports. */
export interface ScriptedTurn {
  readonly text: string;
  readonly tool_calls: readonly ScriptedToolCall[];
  readonly stop: StopReason;
  readonly usage: Metrics;
}

/** What every recorded call carries, whatever answered it. */
interface CallRecord {
  /** The call's position among every call the recorder numbered, which its answer id carries. */
  readonly serial: number;

  /** When the call arrived, ISO 8601. */
  readonly time: string;

  /** The HTTP method as sent. */
  readonly method: string;

  /** The request path with its query, as the harness sent it. */
  readonly path: string;

  /** The headers that matter, lowercase names, values as sent. */
  readonly headers: Readonly<Record<string, string>>;

  /** The credential headers that came with the call, by name alone in `KEY_HEADERS` order; a value is never kept. */
  readonly credentials: readonly KeyHeader[];

  /** The raw body, byte for byte as text. */
  readonly body: string;
}

/** A call a voice answered: a scripted turn, the done turn once the queue was empty, or a side route's answer. */
export interface Answered extends CallRecord {
  readonly answer: "scripted" | "done" | "side";
  readonly dialect: DialectName;
  readonly request: Request;
  readonly streamed: boolean;
}

/** A call at a voice's path whose body the dialect refused, answered 400. */
interface Rejected extends CallRecord {
  readonly answer: "rejected";
  readonly dialect: DialectName;
  readonly request: null;
  readonly streamed: false;
}

/** A call at a route asking to upgrade the connection, answered 426: the recorder speaks HTTP alone. */
interface UpgradeRefused extends CallRecord {
  readonly answer: "upgrade_refused";
  readonly dialect: DialectName;
  readonly request: null;
  readonly streamed: false;
}

/** A call at a path, or with a method, no route owns, answered 404. */
interface NotFound extends CallRecord {
  readonly answer: "not_found";
  readonly dialect: null;
  readonly request: null;
  readonly streamed: false;
}

/** A call whose body could not be read, the client having dropped it; answered 400 into what is left of the socket. */
interface Unreadable extends CallRecord {
  readonly answer: "unreadable";
  readonly dialect: null;
  readonly request: null;
  readonly streamed: false;
  readonly failure: string;
}

/** One call as requests.jsonl keeps it, raw and parsed; every kind but a scripted turn is a side call. */
export type Recorded = Answered | Rejected | UpgradeRefused | NotFound | Unreadable;

/** One server-sent event. Chat Completions names no event and ends on a bare `[DONE]` line, so both parts bend. */
export interface SseEvent {
  /** The `event:` line; absent where the grammar sends data lines alone. */
  readonly event?: string;

  /** The `data:` line: a JSON object, or a string written as the line is. */
  readonly data: JsonObject | string;
}

/** What an answer is numbered and dated by: the call's position in the run and when it arrived. */
export interface Stamp {
  readonly serial: number;
  readonly time: Date;
}

/** The answer side of one dialect: the recorder speaks in it for every call at the dialect's path. */
export interface Voice<N extends DialectName = DialectName> {
  /** The request side: the recorded name, the path the voice answers at, the parse, and the usage rendering. */
  readonly dialect: Dialect<N>;

  /** The one JSON object a non-streaming call gets. */
  message(turn: ScriptedTurn, request: Request, stamp: Stamp): JsonObject;

  /** The events a streaming call gets, in order. */
  events(turn: ScriptedTurn, request: Request, stamp: Stamp): readonly SseEvent[];

  /** The provider's error body for a call the dialect refused. */
  error(message: string, stamp: Stamp): JsonObject;
}

/** What a server starts with. */
export interface RecorderOptions {
  /** Where requests.jsonl goes; created when absent. */
  readonly directory: string;

  /** The harness every parsed request is attributed to. */
  readonly harness: HarnessId;

  /** The turns to answer with, in order. */
  readonly turns: readonly ScriptedTurn[];

  /** The calls numbered before this recorder: a later run of one sandbox continues past them, as a provider repeats no answer id. */
  readonly callsBefore: number;
}
