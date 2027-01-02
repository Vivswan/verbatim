// The recorder through a harness's own door, fetch on loopback, once per dialect: a call routed to the wrong
// voice, a stream framed so an SSE parser drops events, a queue that does not advance or advances on a side call,
// or a call missing from requests.jsonl would each let a probe run finish green with the wrong profile.
import { afterEach, expect, mock, setDefaultTimeout, test } from "bun:test";
import { once } from "node:events";
import * as fsPromises from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as consumersModule from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";
import { omit } from "es-toolkit";
import { createParser, type EventSourceMessage } from "eventsource-parser";
import { anthropicVoice } from "../../src/recorder/anthropic.ts";
import { openaiChatVoice } from "../../src/recorder/openai-chat.ts";
import { openaiResponsesVoice } from "../../src/recorder/openai-responses.ts";
import type { Recorded, ScriptedTurn, SseEvent, Stamp } from "../../src/recorder/records.ts";
import { DONE_TURN } from "../../src/recorder/script.ts";
import type { Recorder } from "../../src/recorder/server.ts";
import { anthropic } from "../../src/request/anthropic.ts";
import type { KeyHeader } from "../../src/request/records.ts";
import { isJsonObject, type JsonObject, losslessJson } from "../../src/shared/json.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";
import { fixtures, fixtureText, HARNESS, HEAD } from "../request/fixtures.ts";
import { toolTurn } from "./turns.ts";

setDefaultTimeout(CHILD_CAP);

// The overlap test watches bodies arrive and holds the recorder's first append back, so the two module mocks
// stand before the server loads. The held append waits for its release; an append that arrives while it waits
// lands first and then releases it, so a server that let the second call overtake the first shows the reversed
// order in the log.
interface Hold {
  taken: boolean;
  overtaken: boolean;
  readonly release: () => void;
  readonly promise: Promise<void>;
}

const consumers = { ...consumersModule };
const fs = { ...fsPromises };
let hold: Hold | undefined;
let failNextAppend: Error | undefined;
let appendHeld = (): void => {};
let bodyArrived = (): void => {};
let lineWritten = (_line: string): void => {};
mock.module("node:stream/consumers", () => ({
  ...consumers,
  text: async (stream: Parameters<typeof consumers.text>[0]): Promise<string> => {
    const body = await consumers.text(stream);
    bodyArrived();

    return body;
  },
}));
mock.module("node:fs/promises", () => ({
  ...fs,
  appendFile: async (...args: Parameters<typeof fs.appendFile>): Promise<void> => {
    const failing = failNextAppend;
    failNextAppend = undefined;
    if (failing !== undefined) throw failing;

    const current = hold;
    if (current === undefined) {
      await fs.appendFile(...args);
      lineWritten(String(args[1]));
      return;
    }

    if (!current.taken) {
      current.taken = true;
      appendHeld();
      await current.promise;
      hold = undefined;
      await fs.appendFile(...args);
      lineWritten(String(args[1]));
      return;
    }

    current.overtaken = true;
    await fs.appendFile(...args);
    lineWritten(String(args[1]));
    current.release();
  },
}));
const { startRecorder } = await import("../../src/recorder/server.ts");
// The server appends through the log module, so it loads the same way, under the mock.
const { readLog } = await import("../../src/recorder/log.ts");

afterEach(() => {
  hold = undefined;
  failNextAppend = undefined;
  appendHeld = () => {};
  bodyArrived = () => {};
  lineWritten = () => {};
});

// Each voice's fixture folder carries its name; plain-turn asks for a stream, tool-call does not.
const VOICES = [anthropicVoice, openaiResponsesVoice, openaiChatVoice].map(
  (voice) => [voice.dialect.name, voice] as const,
);
const ANTHROPIC = new Map(fixtures("anthropic"));
const STREAMING = ANTHROPIC.get("plain-turn") as JsonObject;
const BUFFERED = ANTHROPIC.get("tool-call") as JsonObject;
// What a harness sends above its body, the three bun's fetch would otherwise add on its own pinned (accept,
// accept-encoding, user-agent), so the kept set is the whole of what was sent less the credential; the trace header
// stands for a name no table lists.
const HEADERS = {
  "content-type": "application/json",
  "anthropic-version": "2023-06-01",
  "anthropic-beta": "example-beta-2026-01-01",
  "openai-beta": "responses=example",
  accept: "application/json",
  "accept-encoding": "gzip, deflate",
  "user-agent": "example-harness/1.0.0",
  "x-example-trace": "trace-1",
  "x-api-key": "example-key",
};
// What the sender's connection frames a message with, which bun's fetch sends and the log never keeps.
const CONNECTION_HEADERS = ["host", "content-length", "connection"];
// The head the log keeps of a call posted under HEADERS: every header but the credential, and no query.
const KEPT_HEADERS = omit(HEADERS, ["x-api-key"]);

// A WebSocket handshake's headers (RFC 6455 section 4.1): the nonce is 16 bytes, base64.
const HANDSHAKE_HEADERS = {
  connection: "Upgrade",
  upgrade: "websocket",
  "sec-websocket-key": "ZXhhbXBsZS1ub25jZS0xNg==",
  "sec-websocket-version": "13",
};

const KEPT_HEAD = { query: "", headers: KEPT_HEADERS };
const USAGE = {
  input_tokens: 120_000,
  output_tokens: 40,
  cache_read_tokens: 100_000,
  cache_write_tokens: 2_000,
  reasoning_tokens: 0,
};
const FIRST = toolTurn(USAGE);
const COUNT_BODY: JsonObject = {
  model: "example-model",
  messages: [{ role: "user", content: "Hello" }],
};
const CREDENTIALS: readonly [header: KeyHeader, value: string][] = [
  ["x-api-key", "example-key"],
  ["authorization", "Bearer example-token"],
];
const TRUNCATED_REQUEST = [
  "POST /v1/messages HTTP/1.1",
  "Host: 127.0.0.1",
  "Content-Type: application/json",
  "Content-Length: 100",
  "",
  '{"model":',
].join("\r\n");
const SECOND: ScriptedTurn = {
  text: "Milk and eggs.",
  tool_calls: [],
  stop: "end_turn",
  usage: USAGE,
};
const SIDE_CALLS: readonly [
  name: string,
  path: string,
  init: RequestInit,
  status: number,
  answer: Recorded["answer"],
  errorType: string,
][] = [
  [
    "a path no dialect owns",
    "/v1/embeddings",
    { method: "POST", body: "{}" },
    404,
    "not_found",
    "not_found_error",
  ],
  [
    "a method the path does not take",
    "/v1/messages",
    { method: "GET" },
    404,
    "not_found",
    "not_found_error",
  ],
  [
    "a body the anthropic dialect refuses",
    "/v1/messages",
    { method: "POST", body: "{}" },
    400,
    "rejected",
    "invalid_request_error",
  ],
  [
    "a body the responses dialect refuses",
    "/v1/responses",
    { method: "POST", body: "{}" },
    400,
    "rejected",
    "invalid_request_error",
  ],
  [
    "a body the chat dialect refuses",
    "/v1/chat/completions",
    { method: "POST", body: "{}" },
    400,
    "rejected",
    "invalid_request_error",
  ],
];

async function withRecorder<T>(
  turns: readonly ScriptedTurn[],
  run: (recorder: Recorder) => Promise<T>,
): Promise<T> {
  await using directory = await fs.mkdtempDisposable(join(tmpdir(), "verbatim-recorder-"));

  await using recorder = await startRecorder({
    directory: directory.path,
    harness: HARNESS,
    turns,
    callsBefore: 0,
  });

  return await run(recorder);
}

function post(
  recorder: Recorder,
  path: string,
  body: JsonObject,
  headers: Record<string, string> = HEADERS,
): Promise<Response> {
  return fetch(`${recorder.url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

// A post over node's http client, which sends a header's several values as separate lines and the Connection
// header as given, where fetch joins the one and owns the other.
function rawPost(
  recorder: Recorder,
  path: string,
  body: JsonObject,
  headers: Readonly<Record<string, string | string[]>>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(`${recorder.url}${path}`, { method: "POST", headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    sent.on("error", reject);
    sent.end(JSON.stringify(body));
  });
}

// Every call that got no scripted turn, as the log keeps them, which is where the probe reads them from.
async function sideCalls(recorder: Recorder): Promise<Recorded[]> {
  return (await readLog(recorder.log)).filter((call) => call.answer !== "scripted");
}

// The server stamps each call with its serial and arrival time, so the expected answer is built from the recorded line.
async function stamps(recorder: Recorder): Promise<Stamp[]> {
  const lines = await readLog(recorder.log);

  return lines.map((line) => ({ serial: line.serial, time: new Date(line.time) }));
}

// The parser dispatches an event only on its blank line, so a stream missing its last one comes back short. A
// data line that is not JSON (the [DONE] sentinel) stays a string.
function frameOf({ event, data }: EventSourceMessage): SseEvent {
  const payload = data.startsWith("{") ? JSON.parse(data) : data;
  if (event === undefined) return { data: payload };

  return { event, data: payload };
}

function parseSse(text: string): readonly SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createParser({ onEvent: (message) => events.push(frameOf(message)) });
  parser.feed(text);

  return events;
}

test.each(VOICES)(
  "a buffered %s call gets the voice's message, stamped with the recorded time, and the next call gets the next turn",
  async (name, voice) => {
    const wire = new Map(fixtures(name)).get("tool-call") as JsonObject;
    const request = voice.dialect.parse(wire, HARNESS, HEAD);

    await withRecorder([FIRST, SECOND], async (recorder) => {
      const first = await post(recorder, voice.dialect.path, wire);
      const second = await post(recorder, voice.dialect.path, wire);
      const [one, two] = await stamps(recorder);

      expect([first.status, first.headers.get("content-type")]).toEqual([200, "application/json"]);
      expect(await first.json()).toStrictEqual(voice.message(FIRST, request, one as Stamp));
      expect(await second.json()).toStrictEqual(voice.message(SECOND, request, two as Stamp));
      expect(await sideCalls(recorder)).toEqual([]);
    });
  },
);

test.each(VOICES)(
  "a streaming %s call gets the voice's events framed as SSE, which parse back one for one",
  async (name, voice) => {
    const wire = new Map(fixtures(name)).get("plain-turn") as JsonObject;
    const request = voice.dialect.parse(wire, HARNESS, HEAD);

    await withRecorder([FIRST], async (recorder) => {
      const response = await post(recorder, voice.dialect.path, wire);
      const [stamp] = await stamps(recorder);

      expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
      expect(parseSse(await response.text())).toStrictEqual(
        voice.events(FIRST, request, stamp as Stamp),
      );
    });
  },
);

test("an empty queue answers the done turn and lists the call as a side call", async () => {
  await withRecorder([], async (recorder) => {
    const response = await post(recorder, "/v1/messages", BUFFERED);
    const [stamp] = await stamps(recorder);

    expect(await response.json()).toStrictEqual(
      anthropicVoice.message(DONE_TURN, anthropic.parse(BUFFERED, HARNESS, HEAD), stamp as Stamp),
    );
    expect((await sideCalls(recorder)).map((call) => call.answer)).toEqual(["done"]);
  });
});

test("count_tokens reports the next turn's prescribed input count and leaves it queued", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const count = await post(recorder, "/v1/messages/count_tokens", COUNT_BODY);
    const turn = await post(recorder, "/v1/messages", BUFFERED);

    expect([count.status, await count.json()]).toStrictEqual([200, { input_tokens: 120_000 }]);
    expect(((await turn.json()) as JsonObject).stop_reason).toBe("tool_use");
    expect((await sideCalls(recorder)).map((call) => [call.path, call.answer])).toEqual([
      ["/v1/messages/count_tokens", "side"],
    ]);
  });
});

test("count_tokens refuses a generation body, whose max_tokens has no place in a count, and leaves the turn queued", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const count = await post(recorder, "/v1/messages/count_tokens", BUFFERED);
    const turn = await post(recorder, "/v1/messages", BUFFERED);

    expect(count.status).toBe(400);
    expect(JSON.stringify(await count.json())).toContain("max_tokens");
    expect(((await turn.json()) as JsonObject).stop_reason).toBe("tool_use");
    expect((await sideCalls(recorder)).map((call) => [call.path, call.answer])).toEqual([
      ["/v1/messages/count_tokens", "rejected"],
    ]);
  });
});

test("count_tokens records the count body parsed as sent, with no budget the wire lacked", async () => {
  await withRecorder([FIRST], async (recorder) => {
    await post(recorder, "/v1/messages/count_tokens", COUNT_BODY);
    const [line] = await readLog(recorder.log);

    expect(line?.request).toStrictEqual({
      harness: HARNESS,
      dialect: "anthropic",
      ...KEPT_HEAD,
      model: "example-model",
      messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }],
      params: {},
    });
  });
});

test.each(CREDENTIALS)(
  "a %s credential is recorded by its name alone, and its value never reaches the log",
  async (header, value) => {
    await withRecorder([FIRST], async (recorder) => {
      const headers = { "content-type": "application/json", [header]: value };
      await post(recorder, "/v1/messages", BUFFERED, headers);
      const [line] = await readLog(recorder.log);
      const log = await fs.readFile(recorder.log, "utf8");

      expect(line?.credentials).toEqual([header]);
      expect(line?.headers).not.toHaveProperty(header);
      expect(log).not.toContain(value);
    });
  },
);

// A harness sending both forms at once would be a finding in the fence, so both names are kept, in one order.
test("a call carrying both credential headers records both names, neither value", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const headers = { "content-type": "application/json", ...Object.fromEntries(CREDENTIALS) };
    await post(recorder, "/v1/messages", BUFFERED, headers);
    const [line] = await readLog(recorder.log);
    const log = await fs.readFile(recorder.log, "utf8");

    expect(line?.credentials).toEqual(["x-api-key", "authorization"]);
    for (const [, value] of CREDENTIALS) expect(log).not.toContain(value);
  });
});

// The client promises a hundred body bytes, sends nine, and drops the socket; the next call is posted once the
// unreadable call's line has reached the log, so the two never race.
test("a client that drops its socket mid-body is recorded as unreadable, and the next call is served", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const unreadableLogged = Promise.withResolvers<void>();
    lineWritten = (line) => {
      if (line.includes('"answer":"unreadable"')) unreadableLogged.resolve();
    };
    const socket = connect(Number(new URL(recorder.url).port), "127.0.0.1");
    await once(socket, "connect");
    await new Promise<void>((resolve) => socket.write(TRUNCATED_REQUEST, () => resolve()));
    await setImmediate();
    socket.destroy();
    await unreadableLogged.promise;
    const next = await post(recorder, "/v1/messages", BUFFERED);
    const lines = await readLog(recorder.log);
    const [, second] = await stamps(recorder);

    expect(lines.map((line) => [line.answer, line.path])).toEqual([
      ["unreadable", "/v1/messages"],
      ["scripted", "/v1/messages"],
    ]);
    expect(lines[0]).toMatchObject({ request: null, body: "", failure: expect.any(String) });
    expect(await next.json()).toStrictEqual(
      anthropicVoice.message(FIRST, anthropic.parse(BUFFERED, HARNESS, HEAD), second as Stamp),
    );
  });
});

// Built without withRecorder, whose dispose would meet the same rejection; the stop in finally meets it too,
// swallowed there so an assertion failure above it still surfaces.
test("a write to requests.jsonl that fails still lets the call be answered, and stop rejects with that error", async () => {
  await using directory = await fs.mkdtempDisposable(join(tmpdir(), "verbatim-recorder-"));
  const failure = new Error("the disk is full");

  const recorder = await startRecorder({
    directory: directory.path,
    harness: HARNESS,
    turns: [FIRST],
    callsBefore: 0,
  });
  try {
    failNextAppend = failure;
    const response = await post(recorder, "/v1/messages", BUFFERED);

    expect(response.status).toBe(200);
    await expect(recorder.stop()).rejects.toBe(failure);
  } finally {
    await recorder.stop().catch(() => undefined);
  }
});

test.each(SIDE_CALLS)(
  "%s is refused with its status and error type, recorded as a side call, and takes nothing off the queue",
  async (_name, path, init, status, answer, errorType) => {
    await withRecorder([FIRST], async (recorder) => {
      const refused = await fetch(`${recorder.url}${path}`, { ...init, headers: HEADERS });
      const turn = await post(recorder, "/v1/messages", BUFFERED);

      expect(refused.status).toBe(status);
      expect(((await refused.json()) as JsonObject).error).toMatchObject({ type: errorType });
      expect(((await turn.json()) as JsonObject).stop_reason).toBe("tool_use");
      expect((await sideCalls(recorder)).map((call) => [call.answer, call.request])).toEqual([
        [answer, null],
      ]);
    });
  },
);

// Codex's WebSocket handshake at the Responses path (gaps/codex.md, `openai-websocket`): a 426 carrying the Upgrade
// connection option, no turn taken; a POST carrying an Upgrade header is served as a POST. The handshake's own
// headers reach the log; the Upgrade field goes with the connection's.
test.each(VOICES)(
  "a call asking to upgrade the connection at the %s path is answered 426 at once, recorded as the upgrade refused under its dialect, and takes nothing off the queue",
  async (name, voice) => {
    const wire = new Map(fixtures(name)).get("tool-call") as JsonObject;
    const request = voice.dialect.parse(wire, HARNESS, HEAD);

    await withRecorder([FIRST], async (recorder) => {
      const refused = await fetch(`${recorder.url}${voice.dialect.path}`, {
        method: "GET",
        headers: { ...HEADERS, ...HANDSHAKE_HEADERS },
      });
      const turn = await post(recorder, voice.dialect.path, wire, {
        ...HEADERS,
        ...HANDSHAKE_HEADERS,
      });
      const [upgrade, posted] = await readLog(recorder.log);
      const [, stamp] = await stamps(recorder);

      expect([
        refused.status,
        refused.headers.get("upgrade"),
        refused.headers.get("connection"),
      ]).toEqual([426, "HTTP/1.1", "Upgrade"]);
      expect((((await refused.json()) as JsonObject).error as JsonObject).type).toBe(
        "upgrade_refused_error",
      );
      const keptHandshake = {
        ...KEPT_HEADERS,
        "sec-websocket-key": HANDSHAKE_HEADERS["sec-websocket-key"],
        "sec-websocket-version": HANDSHAKE_HEADERS["sec-websocket-version"],
      };

      expect([upgrade?.headers, posted?.headers]).toEqual([keptHandshake, keptHandshake]);
      expect(omit(upgrade as Recorded, ["serial", "time", "headers"])).toEqual({
        method: "GET",
        path: voice.dialect.path,
        credentials: ["x-api-key"],
        body: "",
        dialect: name,
        request: null,
        answer: "upgrade_refused",
        streamed: false,
      });
      expect([turn.status, posted?.answer]).toEqual([200, "scripted"]);
      expect(await turn.json()).toStrictEqual(voice.message(FIRST, request, stamp as Stamp));
    });
  },
);

// The kept headers are every header the harness sent but the credential and the connection's own (host,
// content-length, connection), which bun's fetch sends on every post here: a name no table lists is kept, so a
// harness's own header reaches the profile. The parsed request carries that head with the query after the path.
// A header sent on two lines keeps both values on one line (node's `headersDistinct`; its `headers` drops a
// repeated user-agent), a field the request's own Connection header names goes with the fixed list (RFC 9110
// section 7.6.1), and a field neither names is kept.
test("a header sent twice keeps both values joined, a field the Connection header names is dropped, and a field neither list names is kept", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const { "user-agent": agent, ...rest } = HEADERS;
    const status = await rawPost(recorder, "/v1/messages", BUFFERED, {
      ...rest,
      "user-agent": [agent, "example-plugin/2.0.0"],
      connection: "X-Local",
      "x-local": "1",
      "x-retained": "yes",
    });
    const [line] = await readLog(recorder.log);

    expect(status).toBe(200);
    expect(line?.headers).toEqual({
      ...KEPT_HEADERS,
      "user-agent": `${agent}, example-plugin/2.0.0`,
      "x-retained": "yes",
    });
  });
});

test("requests.jsonl keeps every call: raw body, every header but the credential and the connection's own, the credential header's name, the parsed Request under its head, and how it was answered", async () => {
  await withRecorder([FIRST, SECOND], async (recorder) => {
    await post(recorder, "/v1/messages?beta=true", STREAMING);
    await post(recorder, "/v1/messages", BUFFERED, KEPT_HEADERS);
    const lines = await readLog(recorder.log);

    expect((await fs.readFile(recorder.log, "utf8")).trimEnd().split("\n")).toHaveLength(2);
    for (const line of lines) expect(new Date(line.time).toISOString()).toBe(line.time);
    for (const name of CONNECTION_HEADERS) expect(lines[0]?.headers).not.toHaveProperty(name);
    expect(lines.map((line) => omit(line, ["time"]))).toStrictEqual([
      {
        serial: 1,
        method: "POST",
        path: "/v1/messages?beta=true",
        dialect: "anthropic",
        headers: KEPT_HEADERS,
        credentials: ["x-api-key"],
        body: JSON.stringify(STREAMING),
        request: anthropic.parse(STREAMING, HARNESS, { query: "beta=true", headers: KEPT_HEADERS }),
        answer: "scripted",
        streamed: true,
      },
      {
        serial: 2,
        method: "POST",
        path: "/v1/messages",
        dialect: "anthropic",
        headers: KEPT_HEADERS,
        credentials: [],
        body: JSON.stringify(BUFFERED),
        request: anthropic.parse(BUFFERED, HARNESS, KEPT_HEAD),
        answer: "scripted",
        streamed: false,
      },
    ]);
  });
});

// The log line is read back with the lossless reader, since JSON.parse would round the very literal it checks.
test("a body's number literal the double would round is parsed as sent, so the logged request spells it as the body does", async () => {
  await withRecorder([FIRST], async (recorder) => {
    const text = fixtureText("anthropic", "number-literals");
    const response = await fetch(`${recorder.url}/v1/messages`, {
      method: "POST",
      headers: HEADERS,
      body: text,
    });
    const [line = ""] = (await fs.readFile(recorder.log, "utf8")).trimEnd().split("\n");
    const recorded = losslessJson(line);
    if (!isJsonObject(recorded)) throw new Error("the log line is an object");

    expect(response.status).toBe(200);
    expect(recorded.body).toBe(text);
    expect(JSON.stringify(recorded.request)).toContain(
      '"offset":9007199254740993,"ratio":0.1234567890123456789',
    );
  });
});

// The first append entering its hold and the second body's arrival are both observed; one macrotask after the
// arrival every microtask of the second call's settle has run, so a server that let it overtake has already
// released the hold itself, and the test releases only when nothing overtook.
test("overlapping calls settle in the order their bodies arrived, so the log order, the serials, and the queue agree", async () => {
  await withRecorder([FIRST, SECOND], async (recorder) => {
    const first = { ...BUFFERED, model: "first-model" };
    const second = { ...BUFFERED, model: "second-model" };
    const { promise, resolve: release } = Promise.withResolvers<void>();
    const current: Hold = { taken: false, overtaken: false, release, promise };
    hold = current;
    const held = Promise.withResolvers<void>();
    appendHeld = held.resolve;
    const firstCall = post(recorder, "/v1/messages", first);
    await held.promise;
    const arrived = Promise.withResolvers<void>();
    bodyArrived = arrived.resolve;
    const secondCall = post(recorder, "/v1/messages", second);
    await arrived.promise;
    await setImmediate();
    if (!current.overtaken) release();
    const [one, two] = await Promise.all([firstCall, secondCall]);
    const lines = await readLog(recorder.log);
    const [stampOne, stampTwo] = await stamps(recorder);

    expect(current.overtaken).toBe(false);
    expect(lines.map((line) => [line.serial, line.request?.model])).toEqual([
      [1, "first-model"],
      [2, "second-model"],
    ]);
    expect(await one.json()).toStrictEqual(
      anthropicVoice.message(FIRST, anthropic.parse(first, HARNESS, HEAD), stampOne as Stamp),
    );
    expect(await two.json()).toStrictEqual(
      anthropicVoice.message(SECOND, anthropic.parse(second, HARNESS, HEAD), stampTwo as Stamp),
    );
  });
});

test("a recorder started past earlier calls numbers from the next, so a later run of one session repeats no answer id", async () => {
  await using directory = await fs.mkdtempDisposable(join(tmpdir(), "verbatim-recorder-"));

  await using recorder = await startRecorder({
    directory: directory.path,
    harness: HARNESS,
    turns: [FIRST],
    callsBefore: 3,
  });
  const response = await post(recorder, "/v1/messages", BUFFERED);

  expect(((await response.json()) as { id: string }).id).toBe("msg_000004");
  expect((await readLog(recorder.log)).map((line) => line.serial)).toEqual([4]);
});

test("stopping a recorder twice resolves both times, so an explicit stop beside dispose cannot hang", async () => {
  await using directory = await fs.mkdtempDisposable(join(tmpdir(), "verbatim-recorder-"));

  const recorder = await startRecorder({
    directory: directory.path,
    harness: HARNESS,
    turns: [],
    callsBefore: 0,
  });
  await recorder.stop();

  await expect(recorder.stop()).resolves.toBeUndefined();
});
