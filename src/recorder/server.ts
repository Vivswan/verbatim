// The server that stands in for the model. ROUTES is the whole dialect table: a turn row answers from the queue in
// its voice, a side row answers from the queue's head without taking it, a row asked to upgrade the connection
// answers 426, and a path or method no row owns is 404.
// Calls settle one at a time in the order their bodies arrived, each written to requests.jsonl before its answer
// goes out, so the log's order, the serials, and the queue agree. A body that cannot be read is answered away and
// logged like any call; a log that cannot be written is reported when the server stops, never by a crash.
// Loopback only; the server opens no connection.
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { Schema } from "effect";
import { Sse } from "effect/encoding";
import { parseCount } from "../request/anthropic.ts";
import {
  type DialectName,
  type HarnessId,
  type Head,
  isKeyHeader,
  KEY_HEADERS,
  type Request,
} from "../request/records.ts";
import { messageOf } from "../shared/error.ts";
import { type JsonObject, losslessJson } from "../shared/json.ts";
import { anthropicVoice, countTokens } from "./anthropic.ts";
import { appendRecord, LOG_FILE } from "./log.ts";
import { openaiChatVoice } from "./openai-chat.ts";
import { openaiResponsesVoice } from "./openai-responses.ts";
import type { Recorded, RecorderOptions, ScriptedTurn, SseEvent, Stamp, Voice } from "./records.ts";
import { Script } from "./script.ts";

const HOST = "127.0.0.1";
// The log keeps every header but two kinds, neither the harness's own to send again: the credential, kept by its
// header's name alone so its value reaches no line, and what the sender's connection frames each message with: RFC 9110
// section 7.6.1's fields (Connection, the options it names, and the fields intermediaries remove before
// forwarding), the host, and the body's length.
const CONNECTION_HEADER = "connection";
const UPGRADE_HEADER = "upgrade";
const CONNECTION_HEADERS = [
  CONNECTION_HEADER,
  "content-length",
  "host",
  "keep-alive",
  "proxy-connection",
  "te",
  "transfer-encoding",
  UPGRADE_HEADER,
];
// How a Connection header lists its options, and a header's repeated values rejoin: one line, comma separated.
const LIST_SEPARATOR = /\s*,\s*/;
const JOINED = ", ";
const JSON_TYPE = "application/json";
const SSE_TYPE = "text/event-stream; charset=utf-8";

// RFC 9110 has a 426 name the protocol it takes (section 15.5.22) and carry the Upgrade connection option (7.8).
const UPGRADE_REFUSED_HEADERS = { Upgrade: "HTTP/1.1", Connection: "Upgrade" };

// An event as the encoder takes it, from its name and data alone: effect's own transformation tags it and fills
// the grammar's default name, `message`, the one name the encoder writes no `event:` line for.
const taggedEvent = Schema.encodeSync(
  Sse.Event.pipe(
    Schema.decodeTo(
      Schema.Struct({ event: Schema.optional(Schema.String), data: Schema.String }),
      Sse.transformEvent,
    ),
  ),
);
const VOICES: { readonly [N in DialectName]: Voice<N> } = {
  anthropic: anthropicVoice,
  "openai-responses": openaiResponsesVoice,
  "openai-chat": openaiChatVoice,
};
const ROUTES: readonly Route[] = [
  ...Object.values(VOICES).map(
    (voice): Route => ({
      path: voice.dialect.path,
      voice,
      parse: voice.dialect.parse,
      kind: "turn",
    }),
  ),
  {
    path: `${anthropicVoice.dialect.path}/count_tokens`,
    voice: anthropicVoice,
    parse: parseCount,
    kind: "side",
    answer: countTokens,
  },
];
const ROUTES_BY_PATH = new Map(ROUTES.map((route) => [route.path, route]));

interface RouteBase {
  readonly path: string;
  readonly voice: Voice;
  readonly parse: (wire: unknown, harness: HarnessId, head: Head) => Request;
}

type Route =
  | (RouteBase & { readonly kind: "turn" })
  | (RouteBase & { readonly kind: "side"; readonly answer: (next: ScriptedTurn) => JsonObject });

/** The head as node reads it: every header's values, one list per lowercase name, no value lost to a repeat. */
type DistinctHeaders = IncomingMessage["headersDistinct"];

interface IncomingHead {
  readonly method: string;
  readonly path: string;
  readonly headers: DistinctHeaders;
}

type BodyRead = IncomingHead & { readonly body: string };

type BodyLost = IncomingHead & { readonly body: null; readonly failure: string };

type Arrival = BodyRead | BodyLost;

// The head the server resolved once, on arrival, for the log line and the parse alike.
interface Resolved {
  readonly head: Head;
}

type Call = Arrival & Stamp & Resolved;

interface Reply {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

interface Outcome {
  readonly recorded: Recorded;
  readonly reply: Reply;
}

/** A started server. */
export interface Recorder extends AsyncDisposable {
  /** The origin the harness is pointed at. */
  readonly url: string;

  /** The path of requests.jsonl. */
  readonly log: string;

  /** When the first call a scripted turn answered arrived; none until one has. */
  readonly firstScripted: Date | undefined;

  /** Closes the server; rejects with the first write to requests.jsonl that failed, if any did. */
  stop(): Promise<void>;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// A client that drops the connection mid-body leaves nothing to parse; the call is still one of the log's lines.
async function readArrival(request: IncomingMessage): Promise<Arrival> {
  const head = {
    method: request.method ?? "",
    path: request.url ?? "/",
    headers: request.headersDistinct,
  };
  try {
    return { ...head, body: await text(request) };
  } catch (error) {
    return { ...head, body: null, failure: messageOf(error) };
  }
}

// The options a Connection header names, lowercase: fields of this connection alone, which go with it.
function connectionOptions(headers: DistinctHeaders): string[] {
  return (headers[CONNECTION_HEADER] ?? [])
    .flatMap((line) => line.split(LIST_SEPARATOR))
    .map((option) => option.trim().toLowerCase())
    .filter((option) => option !== "");
}

// Node lowercases every name; a repeated header's values rejoin as one comma-separated line, every value kept.
function keptHeaders(headers: DistinctHeaders): Record<string, string> {
  const connection = connectionOptions(headers);
  const kept = Object.entries(headers).flatMap(([name, values]) => {
    if (values === undefined || isKeyHeader(name)) return [];
    if (CONNECTION_HEADERS.includes(name) || connection.includes(name)) return [];

    return [[name, values.join(JOINED)] as const];
  });

  return Object.fromEntries(kept);
}

// The head a call was sent with, as the parsed request carries it: the query after the path, the kept headers.
// new URL() re-spells a target it parses: a dot segment collapsed, a space in the query as `%20`.
// The record keeps the target as the harness sent it.
function headOf(call: IncomingHead): Head {
  const at = call.path.indexOf("?");

  return { query: at === -1 ? "" : call.path.slice(at + 1), headers: keptHeaders(call.headers) };
}

function json(status: number, body: JsonObject, contentType = JSON_TYPE): Reply {
  return { status, contentType, body: JSON.stringify(body) };
}

// A payload with line breaks goes out as one `data:` line per line, which a consumer joins back with newlines.
function frame({ event, data }: SseEvent): string {
  const payload = typeof data === "string" ? data : JSON.stringify(data);

  return Sse.encoder.write(taggedEvent({ event, data: payload }));
}

function sse(events: readonly SseEvent[]): Reply {
  return { status: 200, contentType: SSE_TYPE, body: events.map(frame).join("") };
}

function parse(call: BodyRead & Resolved, route: Route, harness: HarnessId): Request | Error {
  try {
    return route.parse(losslessJson(call.body), harness, call.head);
  } catch (error) {
    return asError(error);
  }
}

function recordedBase(call: Call): Omit<Recorded, "dialect" | "request" | "answer" | "streamed"> {
  return {
    serial: call.serial,
    time: call.time.toISOString(),
    method: call.method,
    path: call.path,
    headers: call.head.headers,
    credentials: KEY_HEADERS.filter((name) => call.headers[name] !== undefined),
    body: call.body ?? "",
  };
}

function unreadable(call: BodyLost & Stamp & Resolved): Outcome {
  const message = `the request body could not be read: ${call.failure}`;

  return {
    recorded: {
      ...recordedBase(call),
      dialect: null,
      request: null,
      answer: "unreadable",
      streamed: false,
      failure: call.failure,
    },
    reply: json(400, { error: { type: "invalid_request_error", message } }),
  };
}

function notFound(call: Call): Outcome {
  const message = `no route for ${call.method} ${call.path}`;

  return {
    recorded: {
      ...recordedBase(call),
      dialect: null,
      request: null,
      answer: "not_found",
      streamed: false,
    },
    reply: json(404, { error: { type: "not_found_error", message } }),
  };
}

// One harness opens a turn by asking to upgrade the Responses path to a WebSocket, and reads a 426 as the upgrade
// refused for its session (`websocket_connection` in its core/src/client.rs at rust-v0.180.0), where a 404 costs it
// a run of retries first (its gaps page, the `openai-websocket` row). The request reaches this handler since the
// server listens for no upgrade; a POST carrying an Upgrade header is served as a POST, the field ignored (RFC 9110
// section 7.8).
function upgradeRefused(call: Call, voice: Voice): Outcome {
  const message = `no protocol upgrade at ${call.path}: the recorder answers over HTTP alone`;

  return {
    recorded: {
      ...recordedBase(call),
      dialect: voice.dialect.name,
      request: null,
      answer: "upgrade_refused",
      streamed: false,
    },
    reply: {
      ...json(426, { error: { type: "upgrade_refused_error", message } }),
      headers: UPGRADE_REFUSED_HEADERS,
    },
  };
}

function rejected(call: Call, voice: Voice, error: Error): Outcome {
  return {
    recorded: {
      ...recordedBase(call),
      dialect: voice.dialect.name,
      request: null,
      answer: "rejected",
      streamed: false,
    },
    reply: json(400, voice.error(error.message, call), voice.dialect.contentType),
  };
}

function answered(call: Call, route: Route, request: Request, script: Script): Outcome {
  const base = { ...recordedBase(call), dialect: route.voice.dialect.name, request };
  const { voice } = route;

  if (route.kind === "side") {
    return {
      recorded: { ...base, answer: "side", streamed: false },
      reply: json(200, route.answer(script.peek()), voice.dialect.contentType),
    };
  }

  const { turn, scripted } = script.next();
  const answer = scripted ? "scripted" : "done";

  if (request.params.stream === true) {
    return {
      recorded: { ...base, answer, streamed: true },
      reply: sse(voice.events(turn, request, call)),
    };
  }

  return {
    recorded: { ...base, answer, streamed: false },
    reply: json(200, voice.message(turn, request, call), voice.dialect.contentType),
  };
}

function outcome(call: Call, script: Script, harness: HarnessId): Outcome {
  if (call.body === null) return unreadable(call);

  const [pathname = ""] = call.path.split("?");
  const route = ROUTES_BY_PATH.get(pathname);
  if (route === undefined) return notFound(call);
  if (call.method !== "POST") {
    return call.headers[UPGRADE_HEADER] === undefined
      ? notFound(call)
      : upgradeRefused(call, route.voice);
  }

  const request = parse(call, route, harness);
  if (request instanceof Error) return rejected(call, route.voice, request);

  return answered(call, route, request, script);
}

// Node asks for close before closeAllConnections, so no connection can slip in between the two.
async function closeServer(server: Server): Promise<void> {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}

/**
 * Start the recorder on a free loopback port.
 *
 * @returns the running server; dispose it or call `stop` to close every connection and release the port
 * @throws {Error} the log directory cannot be created or the port cannot be bound
 */
export async function startRecorder(options: RecorderOptions): Promise<Recorder> {
  await mkdir(options.directory, { recursive: true });
  const log = join(options.directory, LOG_FILE);
  const script = new Script(options.turns);
  let serial = options.callsBefore;
  let settling: Promise<unknown> = Promise.resolve();
  let failure: Error | undefined;
  let firstScripted: Date | undefined;

  const settle = async (arrival: Arrival, time: Date): Promise<Reply> => {
    serial += 1;
    const call = { ...arrival, serial, time, head: headOf(arrival) };
    const { recorded, reply } = outcome(call, script, options.harness);
    if (recorded.answer === "scripted") firstScripted ??= time;

    try {
      await appendRecord(log, recorded);
    } catch (error) {
      failure ??= asError(error);
    }

    return reply;
  };

  const handle = async (incoming: IncomingMessage, response: ServerResponse): Promise<void> => {
    const arrival = await readArrival(incoming);
    const time = new Date();
    const settled = settling.then(() => settle(arrival, time));
    settling = settled.catch(() => undefined);
    const reply = await settled;
    if (response.destroyed) return;

    response.writeHead(reply.status, { "content-type": reply.contentType, ...reply.headers });
    response.end(reply.body);
  };

  const server = createServer((incoming, response) => {
    handle(incoming, response).catch((error: unknown) => {
      failure ??= asError(error);
      response.destroy();
    });
  });

  server.listen(0, HOST);
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("recorder: the server has no TCP address after listening");
  }

  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopped ??= closeServer(server).then(() => {
      if (failure !== undefined) throw failure;
    });

    return stopped;
  };

  return {
    url: `http://${HOST}:${address.port}`,
    log,
    get firstScripted() {
      return firstScripted;
    },
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
