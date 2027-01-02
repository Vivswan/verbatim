// The launch's environment and binary lookup: the config file env() writes points every provider call at the
// recorder, pins the one model for the turn and the three side agents, keeps the context limit above the output
// limit so a reported usage can cross it, and the variables confine the harness to the temp home.
//
// The resume line is held through a stand-in binary, a shell script, since the unit tier runs no real harness: the
// headless flags, the id, a title on a home without the session, `--model` for a held session whose stored model
// is not the pin, none for one on it, and the text after `--`.
//
// The tokens the probe reports before a compaction stay between the answer measured not to compact and the window,
// so the harness compacts at the compact turn and not inside the one before; binary() reports the version from
// PATH or nothing.
//
// The fetch runs for real against a registry on loopback: `latest` is this platform package's tag, and its tarball
// at that version leaves the binary alone at the folder's top. The pipeline's own test holds the rest.
//
// A compaction goes over the server's HTTP API: the stand-in `serve` prints the address on one stream and the
// password on the other, as the launcher reads both, and records the SIGTERM that stops it; the routes are answered
// by a server the test runs, which records what the launcher sent.
//
// The continuous run drives one `serve` through the same routes as `run --auto` drives a server session: the stand-in
// API feeds the event stream from the prompts it receives, so the driver's replies and its reading of a turn's end
// are on record.
import { expect, setDefaultTimeout, test, vi } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { escapeRegExp } from "es-toolkit";
import { callerUser, hostPlatform } from "../../../../src/harnesses/contract/harness/launch.ts";
import { hostView } from "../../../../src/harnesses/contract/placement/view.ts";
import type { Binary } from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import {
  CONFIG_PATH,
  configurationOf,
  providerEntryOf,
} from "../../../../src/harnesses/opencode/harness/provider.ts";
import {
  CONTEXT_LIMIT,
  type MessageModel,
  OUTPUT_LIMIT,
  SESSION_TITLE,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import {
  launchVariables,
  runEnvironmentOf,
  startEnvironment,
} from "../../../../src/harnesses/opencode/launch/environment.ts";
import { continuous, launch } from "../../../../src/harnesses/opencode/launch/launch.ts";
import { processZone } from "../../../../src/profile/measure/slots.ts";
import {
  harnessEnvironment,
  RECORDER_KEY,
  recorderEndpoint,
} from "../../../../src/sandbox/process/environment.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { fenceStart } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath } from "../../../helpers/host/env.ts";
import { expectFetchedAtTop, platformPackage } from "../../../helpers/host/npm.ts";
import {
  REAL_ENDPOINT,
  recorderEndpointOf,
  X_API_KEY_ENDPOINT,
} from "../../../helpers/launch/endpoints.ts";
import {
  buildStore,
  fixture,
  type RowsFixture,
  type SchemaFixture,
  seedMessage,
} from "../harness/store.ts";

setDefaultTimeout(CHILD_CAP);

const RECORDER = recorderEndpointOf(harness, "probe-model");
const BINARY = "opencode";
const PLATFORM = hostPlatform();
const FETCHED = "9.9.9";
const LATEST_PATH = `/@opencode%2Fcli-${PLATFORM}/latest`;
const TARBALL_PATH = `/@opencode/cli-${PLATFORM}/-/cli-${PLATFORM}-${FETCHED}.tgz`;
// The input tokens an answer reported that the harness did not compact at the next turn (GAPS.md's compaction row).
const MEASURED_NOT_COMPACTED = 2000;
const SESSION = "ses_0123456789abcdefghijklmn";
const ROOT = "ses_example000000000000000000root";
// The root session's newest assistant message in the fixture, the one the harness takes a model from when the row names none.
const NEWEST_ASSISTANT = "msg_example0000000000000000a5";
const TEXT = "-c is text here";
const HEADLESS = ["run", "--standalone", "--format", "json", "--auto"];

// A stand-in opencode: records its arguments and its working directory beside itself, exits 0.
function fakeOpencode(dir: string): string {
  const path = join(dir, BINARY);
  writeFileSync(
    path,
    `#!/bin/sh\ndir=\${0%/*}\nprintf '%s\\n' "$@" > "$dir/args.txt"\npwd > "$dir/cwd.txt"\n`,
    { mode: 0o755 },
  );

  return path;
}

/** What one resume ran: the stand-in's arguments and working directory, and the model the written config pins. */
interface Resumed {
  readonly args: string[];
  readonly cwd: string;
  readonly pinned: string;
}

// The fixture store under the harness home, its root session's model column replaced, and the model of the root's
// newest assistant message where one is given.
function plantStore(
  home: string,
  rootModel: JsonObject | null,
  newestAssistantModel?: JsonObject,
): void {
  const rows = fixture<RowsFixture>("session.json");
  const seeded =
    newestAssistantModel === undefined
      ? rows
      : seedMessage(NEWEST_ASSISTANT, (data) => ({ ...data, model: newestAssistantModel }))(rows);
  buildStore(home, fixture<SchemaFixture>("schema.json"), {
    ...seeded,
    session_v2: (seeded.session_v2 ?? []).map((row) =>
      row.id === ROOT ? { ...row, model: rootModel } : row,
    ),
  });
}

// env() then resume() in a scratch placement, as the sandbox runs them; `plant` lays the store between the two,
// given the model the config pins.
async function resumed(
  sessionId: string,
  plant?: (home: string, pinned: string) => void,
  model = "probe-model",
): Promise<Resumed> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const userHome = join(dir, "user-home");
  const workspace = join(dir, "ws");
  mkdirSync(workspace);
  const binary = { path: fakeOpencode(dir), version: "9.9.9" };
  const env = await launch.env({
    home,
    userHome,
    workspace,
    endpoint: recorderEndpointOf(harness, model),
    window: launch.probeWindow,
    tempDir: join(dir, "tmp"),
    runtimeDir: "/tmp/vs-example",
    environment: fenceStart(userHome, join(dir, "tmp")),
    model,
    sessionId: SESSION,
  });
  const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as { model: string };
  plant?.(home, config.model);
  await launch.resume({ home, userHome, workspace, sessionId, text: TEXT, binary });

  return {
    args: readFileSync(join(dir, "args.txt"), "utf8").trimEnd().split("\n"),
    // The stand-in prints its physical working directory, so a scratch root behind a symlink is resolved too.
    cwd:
      readFileSync(join(dir, "cwd.txt"), "utf8").trimEnd() === realpathSync(workspace)
        ? "workspace"
        : "elsewhere",
    pinned: config.model,
  };
}

test("resume on a home without the session runs the binary in the workspace, headless under the id, titled, on the config's default model, the text after the end of options", async () => {
  const run = await resumed(SESSION);

  expect(run.args).toEqual([
    ...HEADLESS,
    "--session",
    SESSION,
    "--title",
    SESSION_TITLE,
    "--",
    TEXT,
  ]);
  expect(run.cwd).toBe("workspace");
});

// A new session starts on the config's default model, which the harness resolves without the suffix
// (model-resolver.ts fallback; measured in the fence at 2.7.0: the first turn under `claude-opus-5#high` carried
// none of the variant's options and stamped none, every later turn did), so the launch names a pin with a variant
// on the command line too; one naming none or `default` keeps the default model's run.
test("resume on a home without the session names a pin carrying a variant with --model after the title, and one carrying none or default not at all", async () => {
  const high = await resumed(SESSION, undefined, "claude-opus-5#high");
  expect(high.args).toEqual([
    ...HEADLESS,
    "--session",
    SESSION,
    "--title",
    SESSION_TITLE,
    "--model",
    "anthropic/claude-opus-5#high",
    "--",
    TEXT,
  ]);
  const plain = [...HEADLESS, "--session", SESSION, "--title", SESSION_TITLE, "--", TEXT];
  expect((await resumed(SESSION, undefined, "claude-opus-5#default")).args).toEqual(plain);
  expect((await resumed(SESSION, undefined, "claude-opus-5")).args).toEqual(plain);
});

/** One held session: what its root row and newest assistant message name, and whether the pin is passed. */
interface HeldCase {
  readonly name: string;
  readonly rootModel: (pin: MessageModel) => JsonObject | null;
  readonly newestAssistantModel?: (pin: MessageModel) => JsonObject;
  readonly moved: boolean;
}

const HELD_CASES: readonly HeldCase[] = [
  {
    name: "whose row names another model is moved to the config's pin with --model",
    rootModel: () => ({ id: "probe-model", providerID: "elsewhere" }),
    moved: true,
  },
  {
    name: "on the pin's model under another variant is moved to the pin's with --model",
    rootModel: (pin) => ({ ...pin, variant: "high" }),
    moved: true,
  },
  {
    name: "on the pin's model under the variant default, which reads as none, stands",
    rootModel: (pin) => ({ ...pin, variant: "default" }),
    moved: false,
  },
  {
    name: "whose row names no model goes by its newest assistant message: another model moves it to the pin",
    rootModel: () => null,
    moved: true,
  },
  {
    name: "whose row names no model and whose newest assistant message is on the pin names none",
    rootModel: () => null,
    newestAssistantModel: (pin) => ({ ...pin }),
    moved: false,
  },
];

for (const held of HELD_CASES) {
  test(`resume on a session ${held.name}`, async () => {
    const run = await resumed(ROOT, (home, pinned) => {
      const at = pinned.indexOf("/");
      const pin = { id: pinned.slice(at + 1), providerID: pinned.slice(0, at) };
      plantStore(home, held.rootModel(pin), held.newestAssistantModel?.(pin));
    });

    expect(run.args).toEqual([
      ...HEADLESS,
      "--session",
      ROOT,
      ...(held.moved ? ["--model", run.pinned] : []),
      "--",
      TEXT,
    ]);
  });
}

const SERVER_PASSWORD = "pw-example";

// A stand-in `opencode serve` at `origin`: a bun script, since the unit tier's PATH has bun and no sleep; alive
// until SIGTERM, which it records at `stopped` before ending as `end` says (an exit code, or its own SIGKILL);
// under `early` it records its pid at `stopped` instead and exits with the harness's 143 on its own.
function fakeServe(
  dir: string,
  origin: string,
  stopped: string,
  end: number | "SIGKILL" | "early" = 0,
): Binary {
  const path = join(dir, BINARY);
  const ending =
    end === "SIGKILL" ? '  process.kill(process.pid, "SIGKILL");' : `  process.exit(${end});`;
  const life =
    end === "early"
      ? [
          `require("node:fs").writeFileSync(${JSON.stringify(stopped)}, String(process.pid));`,
          "setTimeout(() => process.exit(143), 100);",
        ]
      : [
          'process.on("SIGTERM", () => {',
          `  require("node:fs").writeFileSync(${JSON.stringify(stopped)}, "stopped");`,
          ending,
          "});",
          "setInterval(() => {}, 1000);",
        ];
  writeFileSync(
    path,
    [
      "#!/usr/bin/env bun",
      'if (process.argv[2] !== "serve") process.exit(9);',
      `console.log("opencode server listening on ${origin}");`,
      `console.error("server password ${SERVER_PASSWORD}");`,
      ...life,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  return { path, version: FETCHED };
}

// The daemon appends `/opencode-pty-<effective uid>/<32 hex>.sock` to the directory and a Unix socket path holds 108
// bytes on Linux (104 on macOS), the NUL included, so a runtime directory past the room left is refused before the
// binary would bind nothing: by bytes, which a multibyte name crosses while its characters stay under the limit.
test("env refuses a runtime directory whose socket path would not fit a Unix socket, by its byte count, before it writes the config", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
  const userHome = join(scratch.path, "user-home");
  const runtimeDir = `/tmp/${"\u00e9".repeat(30)}`;
  const socket = join(runtimeDir, `opencode-pty-${process.geteuid?.() ?? 0}`, "x".repeat(37));
  // The control: under the character count the smaller limit holds, with a ten-digit uid included, so only the bytes
  // refuse.
  expect(socket.length).toBeLessThan(104);
  const limit = process.platform === "darwin" ? 103 : 107;

  await expect(
    launch.env({
      home: join(scratch.path, "home"),
      userHome,
      workspace: join(scratch.path, "ws"),
      endpoint: RECORDER,
      window: launch.probeWindow,
      tempDir: join(scratch.path, "tmp"),
      runtimeDir,
      environment: fenceStart(userHome, join(scratch.path, "tmp")),
      model: "probe-model",
      sessionId: SESSION,
    }),
  ).rejects.toThrow(
    `leaves the shell daemon's socket path ${Buffer.byteLength(socket)} bytes, past the ${limit} a Unix socket path holds`,
  );
  expect(existsSync(userHome)).toBe(false);
});

test(
  "env writes the config into the user home's config directory, points the harness at the recorder, names the key's variable in its authorization header and the runtime directory for the daemon's socket, " +
    "and confines it: the store under the harness home, the rest under the user home",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
    const root = scratch.path;
    const home = join(root, "home");
    const userHome = join(root, "user-home");
    const env = await launch.env({
      home,
      userHome,
      workspace: join(root, "ws"),
      endpoint: RECORDER,
      window: launch.probeWindow,
      tempDir: join(root, "tmp"),
      runtimeDir: "/tmp/vs-example",
      environment: fenceStart(userHome, join(root, "tmp")),
      model: "probe-model",
      sessionId: SESSION,
    });
    expect(env.XDG_DATA_HOME).toBe(join(home, ".local", "share"));
    for (const key of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG"]) {
      expect(env[key], key).toStartWith(`${userHome}/`);
    }

    expect(env.HOME).toBe(userHome);
    expect(env.OPENCODE_PTY_SOCKET_DIR).toBe("/tmp/vs-example");
    expect(env.VERBATIM_API_KEY).toBe(RECORDER.key);
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
      model: string;
      providers: Record<
        string,
        {
          settings: Record<string, unknown>;
          models: Record<
            string,
            { headers: Record<string, string>; limit: { context: number; output: number } }
          >;
        }
      >;
      agents: Record<string, { model: string }>;
      update: string;
      share: string;
    };
    const [provider] = Object.keys(config.providers);
    const settings = config.providers[provider ?? ""];
    expect(settings?.settings).toEqual({ baseURL: "http://127.0.0.1:4242/v1" });
    expect(settings).not.toHaveProperty("headers");
    expect(settings?.models["probe-model"]?.headers).toEqual({
      authorization: "Bearer {env:VERBATIM_API_KEY}",
    });
    expect(Object.keys(settings?.models ?? {})).toEqual(["probe-model"]);
    expect(config.model).toBe(`${provider}/probe-model`);
    for (const agent of ["title", "summary", "compaction"]) {
      expect(config.agents[agent]?.model, agent).toBe(`${provider}/probe-model`);
    }

    const limit = settings?.models["probe-model"]?.limit;
    expect((limit?.context ?? 0) > (limit?.output ?? 0)).toBe(true);
    expect(launch.tokensBeforeCompact).toBeGreaterThan(MEASURED_NOT_COMPACTED);
    expect(launch.tokensBeforeCompact).toBeLessThan(limit?.context ?? 0);
    expect([config.update, config.share]).toEqual(["disable", "disabled"]);
  },
);

test("binary reports nothing when PATH has no opencode, and the version line otherwise", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-launch-"));
  await onPath(dir.path, async () => {
    expect(await launch.binary()).toBeUndefined();

    writeFileSync(join(dir.path, BINARY), "#!/bin/sh\necho 'opencode v9.9.9'\n", { mode: 0o755 });
    expect(await launch.binary()).toEqual({ path: join(dir.path, BINARY), version: "9.9.9" });
  });
});

test("latest is npm's tag for this platform's package, whose tarball at that version fetch unpacks: the binary alone at the folder's top, verified, and found by binary with the folder on PATH", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-launch-"));
  const tarball = await platformPackage(dir.path, {
    at: join("bin", BINARY),
    script: `echo "opencode v${FETCHED}"`,
  });
  await expectFetchedAtTop(
    launch,
    {
      latestPath: LATEST_PATH,
      tarballPath: TARBALL_PATH,
      tarball,
      version: FETCHED,
      binary: BINARY,
    },
    join(dir.path, "into"),
  );
});

test("compact starts the server, posts the compaction and then the wait under its password, and stops it; a server that exits before its address and password is named with what it printed", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-serve-"));
  const workspace = join(dir.path, "ws");
  mkdirSync(workspace);
  const stopped = join(dir.path, "stopped");
  const input = { home: dir.path, userHome: dir.path, workspace, sessionId: SESSION };
  const requests: string[] = [];
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push(`${request.method} ${pathname} ${request.headers.get("authorization")}`);

      return new Response("{}");
    },
  });
  try {
    const binary = fakeServe(dir.path, api.url.origin, stopped);
    await launch.compact({ ...input, binary });

    const credentials = Buffer.from(`opencode:${SERVER_PASSWORD}`).toString("base64");
    expect(requests).toEqual([
      `POST /api/session/${SESSION}/compact Basic ${credentials}`,
      `POST /api/experimental/session/${SESSION}/wait Basic ${credentials}`,
    ]);
    expect(readFileSync(stopped, "utf8")).toBe("stopped");

    writeFileSync(
      binary.path,
      "#!/bin/sh\necho 'opencode server listening on http://127.0.0.1:1'\n",
    );
    await expect(launch.compact({ ...input, binary })).rejects.toThrow(
      /exited 0 before printing its address and password; it printed:\n {2}opencode server listening on http:\/\/127\.0\.0\.1:1$/,
    );
    expect(requests).toHaveLength(2);
  } finally {
    await api.stop(true);
  }
});

/** A stand-in API for the continuous run: every request on record with its body, and the event stream fed from the prompts it receives. */
interface FakeApi {
  readonly origin: string;
  readonly requests: string[];
  readonly bodies: JsonObject[];
  stop(): Promise<void>;
}

// The ask the first prompt raises on the session, answered on its reply route; another session's ask passes by.
const ASK_ID = "per_ask";
const OTHER_SESSION = "ses_other000000000000000000";

// An event in the vendor's envelope: the connected one carries its id, type and data alone (the stream's own
// struct), an ephemeral one the time too, a durable one its aggregate as well.
function envelope(type: string, data: JsonObject, durable: boolean, serial: number): JsonObject {
  return {
    id: `evt_${serial}`,
    ...(type === "server.connected" ? {} : { created: serial }),
    type,
    data,
    ...(durable
      ? { durable: { aggregateID: String(data.sessionID), seq: serial, version: 1 } }
      : {}),
  };
}

// The events one prompt draws, by its text: an ask on the first turn, then the execution's end as the text names it.
function promptEvents(
  sessionId: string,
  text: string,
  turn: number,
): [string, JsonObject, boolean][] {
  const asks: [string, JsonObject, boolean][] =
    turn === 1
      ? [
          [
            "permission.asked",
            { id: "per_other", sessionID: OTHER_SESSION, action: "shell", resources: ["ls"] },
            false,
          ],
          [
            "permission.asked",
            { id: ASK_ID, sessionID: sessionId, action: "shell", resources: ["printf x"] },
            false,
          ],
        ]
      : [];
  const ends: Record<string, [string, JsonObject, boolean]> = {
    fail: [
      "session.execution.failed",
      { sessionID: sessionId, error: { type: "ProviderError", message: "gateway down" } },
      true,
    ],
    interrupt: ["session.execution.interrupted", { sessionID: sessionId, reason: "user" }, true],
    require: [
      "permission.asked",
      {
        id: "per_required",
        sessionID: sessionId,
        action: "shell",
        resources: ["rm x"],
        metadata: { required: true },
      },
      false,
    ],
  };

  return [...asks, ends[text] ?? ["session.execution.succeeded", { sessionID: sessionId }, true]];
}

function fakeApi(sessionId: string): FakeApi {
  const requests: string[] = [];
  const bodies: JsonObject[] = [];
  const encoder = new TextEncoder();
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
  let turns = 0;
  let serial = 0;
  const emit = (type: string, data: JsonObject, durable: boolean): void => {
    serial += 1;
    feed?.enqueue(
      encoder.encode(`data: ${JSON.stringify(envelope(type, data, durable, serial))}\n\n`),
    );
  };
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      const query = pathname === "/api/event" ? `?${searchParams}` : "";
      requests.push(
        `${request.method} ${pathname}${query} ${request.headers.get("authorization")}`,
      );
      if (request.method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            feed = controller;
            emit("server.connected", { stream: "one" }, false);
          },
        });

        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }

      const body = JSON.parse(await request.text()) as JsonObject;
      bodies.push(body);
      if (pathname === `/api/session/${sessionId}/prompt`) {
        turns += 1;
        for (const [type, data, durable] of promptEvents(sessionId, String(body.text), turns)) {
          emit(type, data, durable);
        }

        return Response.json({ data: { id: `msg_${turns}` } });
      }
      if (pathname === "/api/session") return Response.json({ data: { id: sessionId } });

      return new Response(null, { status: 204 });
    },
  });

  return { origin: api.url.origin, requests, bodies, stop: () => api.stop(true) };
}

// The continuous run is one `serve` on the session (measured on 2.7.0 in the fence): the session created under the
// id and the launch's title, the pin as its model where the pin names a variant, then the event stream read from
// its connected event before the first prompt.
//
// Each turn is posted to the prompt route and answered when the stream carries the execution's end in the vendor's
// envelope, the session's ask answered `once` on the way and another session's passed by, then the wait.
//
// Close stops the server and rejects where the server ended with a failure of its own or had gone before the
// stop; a failed execution, an interrupted one and a required ask end the turn by name.
test("continuous drives one serve through its routes, reads the stream to each execution end, stops the server on close, and names a failed or interrupted execution, a required ask and a server that exited on its own", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-serve-"));
  const workspace = join(dir.path, "ws");
  mkdirSync(workspace);
  const stopped = join(dir.path, "stopped");
  const config = join(dir.path, CONFIG_PATH);
  const pin = (model: string): void => {
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, JSON.stringify({ model }));
  };
  pin("anthropic/probe-model");
  const input = { home: dir.path, userHome: dir.path, workspace, sessionId: SESSION };
  const api = fakeApi(SESSION);
  try {
    const binary = fakeServe(dir.path, api.origin, stopped);
    const driven = await continuous({ ...input, binary });
    try {
      await driven.turn("Hello.");
      await driven.turn("Again.");
      await driven.close();
      expect(readFileSync(stopped, "utf8")).toBe("stopped");
    } finally {
      await driven.kill();
    }

    const credentials = `Basic ${Buffer.from(`opencode:${SERVER_PASSWORD}`).toString("base64")}`;
    const types = [
      "permission.asked",
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ]
      .map((type) => `types=${type}`)
      .join("&");
    expect(api.requests).toEqual([
      `POST /api/session ${credentials}`,
      `GET /api/event?${types} ${credentials}`,
      `POST /api/session/${SESSION}/prompt ${credentials}`,
      `POST /api/session/${SESSION}/permission/${ASK_ID}/reply ${credentials}`,
      `POST /api/experimental/session/${SESSION}/wait ${credentials}`,
      `POST /api/session/${SESSION}/prompt ${credentials}`,
      `POST /api/experimental/session/${SESSION}/wait ${credentials}`,
    ]);
    expect(api.bodies).toEqual([
      { id: SESSION, title: SESSION_TITLE },
      { text: "Hello." },
      { decision: "once" },
      {},
      { text: "Again." },
      {},
    ]);

    // A pin naming a variant is the new session's model, as a resume passes it with --model; `default` names none.
    for (const [model, expected] of [
      [
        "anthropic/probe-model#high",
        { providerID: "anthropic", id: "probe-model", variant: "high" },
      ],
      ["anthropic/probe-model#default", undefined],
    ] as const) {
      pin(model);
      const variant = await continuous({ ...input, binary });
      await variant.kill();
      expect(api.bodies.at(-1), model).toEqual({
        id: SESSION,
        title: SESSION_TITLE,
        ...(expected === undefined ? {} : { model: expected }),
      });
    }

    for (const [text, ending] of [
      ["fail", `opencode serve failed a turn of session ${SESSION}: gateway down`],
      ["interrupt", `opencode serve interrupted a turn of session ${SESSION}: user`],
      [
        "require",
        `opencode serve asked a required permission for shell on rm x in session ${SESSION}, which one process cannot approve`,
      ],
    ] as const) {
      const failing = await continuous({ ...input, binary });
      try {
        await expect(failing.turn(text), text).rejects.toThrow(
          new RegExp(`^${escapeRegExp(ending)}$`),
        );
      } finally {
        await failing.kill();
      }
    }

    // The harness answers the stop's SIGTERM with the signal's shell code, a clean end (measured in the fence); a
    // server that answers with a code of its own, dies by another signal, or had gone on its own before the stop is
    // named by close; kill never rejects.
    const signalled = await continuous({
      ...input,
      binary: fakeServe(dir.path, api.origin, stopped, 143),
    });
    await signalled.close();
    const failingServer = await continuous({
      ...input,
      binary: fakeServe(dir.path, api.origin, stopped, 9),
    });
    await expect(failingServer.close()).rejects.toThrow(
      /^opencode serve ended with exit 9, neither a clean exit nor the stop's signal$/,
    );
    await failingServer.kill();
    const killed = await continuous({
      ...input,
      binary: fakeServe(dir.path, api.origin, stopped, "SIGKILL"),
    });
    await expect(killed.close()).rejects.toThrow(
      /^opencode serve ended with SIGKILL, neither a clean exit nor the stop's signal$/,
    );
    await killed.kill();
    const pidFile = join(dir.path, "early-pid");
    const gone = await continuous({
      ...input,
      binary: fakeServe(dir.path, api.origin, pidFile, "early"),
    });
    // The stand-in's own exit, waited on through its pid: gone once this process has reaped it (signal 0 answers
    // ESRCH from then on), which is when a stop's signal reaches nothing.
    const pid = Number(
      await vi.waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, "utf8"), {
        interval: 20,
        timeout: CHILD_CAP,
      }),
    );
    await vi.waitFor(
      () => expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" })),
      { interval: 20, timeout: CHILD_CAP },
    );
    await expect(gone.close()).rejects.toThrow(
      /^opencode serve had ended with exit 143 on its own before it was stopped$/,
    );
    await gone.kill();
  } finally {
    await api.stop();
  }
});

// The run's entry is pinned by name with the selection and the recorder's base alone, nothing the launch computed
// from the catalog on the user's behalf (the header's rule): the launcher's own, the catalog's `anthropic` row,
// where the run names none; a catalog row under its id; the fenced harness resolves the package as the user's own
// would (under github-copilot its plug-in's route), the one the derive compiles through (providerEntryOf). Every
// entry's base is the recorder's origin with /v1, where its SDK appends /messages, /responses or /chat/completions.
test.each([
  [undefined, "claude-opus-5", "anthropic"],
  [undefined, "gpt-6.3-astra", "anthropic"],
  ["openai", "example-responses-model", "openai"],
  ["github-copilot", "gemini-4-neon", "github-copilot"],
  ["github-copilot", "grok-4.7", "github-copilot"],
  ["github-copilot", "example-unlisted-model", "github-copilot"],
])(
  "env under the provider %s pins %s under the %s entry by name, the recorder's origin taking /v1 and nothing computed from the catalog",
  async (provider, model, entry) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
    const root = scratch.path;
    const env = await launch.env({
      home: join(root, "home"),
      userHome: join(root, "user-home"),
      workspace: join(root, "ws"),
      endpoint: recorderEndpointOf(harness, model, provider),
      window: launch.probeWindow,
      tempDir: join(root, "tmp"),
      runtimeDir: "/tmp/vs-example",
      environment: fenceStart(join(root, "user-home"), join(root, "tmp")),
      model,
      ...(provider === undefined ? {} : { provider }),
      sessionId: SESSION,
    });
    const recorded = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
      model: string;
      providers: Record<
        string,
        { settings: { baseURL: string }; models: Record<string, JsonObject> }
      >;
    };

    expect(Object.keys(recorded.providers)).toEqual([entry]);
    expect(recorded.model).toBe(`${entry}/${model}`);
    expect(recorded.providers[entry]).not.toHaveProperty("package");
    expect(recorded.providers[entry]?.models[model]).toEqual({
      headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
      limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
      disabled: false,
    });
    expect(recorded.providers[entry]?.settings.baseURL).toBe("http://127.0.0.1:4242/v1");
    expect(providerEntryOf(entry, model).id).toBe(entry);
  },
);

// The entry is read from the configuration the placement laid, as the derive reads it after the run (builtEntry):
// a laid package other than the catalog's is refused by name before anything runs, since no profile stands under it;
// a laid model row is copied into the pin as written, and the launch's own file then replaces the laid one.
test("env refuses a laid package other than the catalog's before the run, copies a laid model row into the pin as written, and writes the launch's own file in the laid one's place", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
  const root = scratch.path;
  const userHome = join(root, "user-home");
  const laid = join(userHome, CONFIG_PATH);
  mkdirSync(dirname(laid), { recursive: true });
  const input = (model: string) => ({
    home: join(root, "home"),
    userHome,
    workspace: join(root, "ws"),
    endpoint: recorderEndpointOf(harness, model, "openai"),
    window: launch.probeWindow,
    tempDir: join(root, "tmp"),
    runtimeDir: "/tmp/vs-example",
    environment: fenceStart(userHome, join(root, "tmp")),
    model,
    provider: "openai",
    sessionId: SESSION,
  });

  writeFileSync(
    laid,
    JSON.stringify({
      providers: { openai: { package: "@opencode/ai/providers/openai-compatible" } },
    }),
  );
  await expect(launch.env(input("example-responses-model"))).rejects.toThrow(
    `${laid} gives the openai entry the package @opencode/ai/providers/openai-compatible for example-responses-model, while the profile was built under @opencode/ai/providers/openai/responses`,
  );

  // A laid key the derive does not read is refused by name before the run, as the derive refuses it after.
  writeFileSync(laid, JSON.stringify({ instructions: ["laid.md"] }));
  await expect(launch.env(input("example-responses-model"))).rejects.toThrow(
    `${laid} sets instructions, which the derive does not read`,
  );

  writeFileSync(
    laid,
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      providers: {
        openai: { models: { "example-responses-model": { capabilities: { input: ["text"] } } } },
      },
    }),
  );
  const env = await launch.env(input("example-responses-model"));
  const recorded = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as JsonObject;
  // The launch's own file is the pin on the next turn: env runs again over it and writes the same file, and the
  // derive's configuration read after the run gives the pinned selection (the file's keys beyond the read ones are the
  // launch's own, recognized whole).
  const again = await launch.env(input("example-responses-model"));
  expect(JSON.parse(readFileSync(again.OPENCODE_CONFIG ?? "", "utf8"))).toEqual(recorded);
  const environment = runEnvironmentOf(
    input("example-responses-model"),
    join(root, "tmp"),
    "/tmp/vs-example",
  );
  expect(configurationOf(userHome, environment, hostView())?.model).toEqual({
    providerID: "openai",
    id: "example-responses-model",
  });

  expect(env.OPENCODE_CONFIG).toBe(laid);
  expect(recorded.providers).toEqual({
    openai: {
      settings: { baseURL: "http://127.0.0.1:4242/v1" },
      models: {
        "example-responses-model": {
          capabilities: { input: ["text"] },
          headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
          limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
          disabled: false,
        },
      },
    },
  });
  expect(recorded).not.toHaveProperty("$schema");
  expect(recorded.instructions).toBeUndefined();
});

// A run under an entry the caller configured: the pin names the entry with the package of the catalog row serving
// it, its headers as the configuration lays them on the entry and the row (the credential among them dropped) under
// the recorder's credential, the recorder's base in place of the entry's own, neither its key nor its base, and the
// model's limit the probe's window; a run pinning no window carries the row's own window, merged over the listing's.
test("env under a configured entry pins it with the serving row's package, its headers under the recorder's credential, the recorder's base, and the probe's window, else the row's own", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
  const root = scratch.path;
  const userHome = join(root, "user-home");
  const laid = join(userHome, CONFIG_PATH);
  mkdirSync(dirname(laid), { recursive: true });
  const configuration = {
    providers: {
      "example-shared": {
        package: "@ai-sdk/anthropic",
        settings: { apiKey: "shared-key" },
        headers: { "x-api-key": "shared-key", "X-Tenant": "example" },
      },
      "my-gateway": {
        package: "@ai-sdk/anthropic",
        settings: { baseURL: "https://gateway.example.com/v1", apiKey: "example-key" },
        headers: { "X-Example-Gateway": "1", authorization: "Bearer example-token" },
        models: {
          "claude-opus-5": {
            headers: { "x-example-model": "1", "x-test": "user" },
            limit: { context: 150_000, output: 8_000 },
            settings: { baseURL: "https://gateway.example.com/models/v1" },
          },
        },
      },
    },
  };
  const input = (window: typeof launch.probeWindow) => ({
    home: join(root, "home"),
    userHome,
    workspace: join(root, "ws"),
    endpoint: RECORDER,
    window,
    tempDir: join(root, "tmp"),
    runtimeDir: "/tmp/vs-example",
    environment: fenceStart(userHome, join(root, "tmp")),
    model: "claude-opus-5",
    provider: "my-gateway",
    sessionId: SESSION,
  });
  const environment = runEnvironmentOf(input(undefined), join(root, "tmp"), "/tmp/vs-example");
  const pinned = async (window: typeof launch.probeWindow): Promise<JsonObject> => {
    writeFileSync(laid, JSON.stringify(configuration));
    const env = await launch.env(input(window));

    return JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as JsonObject;
  };

  const windowed = await pinned(launch.probeWindow);
  expect(windowed.model).toBe("my-gateway/claude-opus-5");
  // Every entry as written less its credentials (a source's would reach the alias through the fold), the run's
  // entry with the recorder's base, its row with the credential over its own lines and the probe's window.
  expect(windowed.providers).toEqual({
    "example-shared": {
      package: "@ai-sdk/anthropic",
      settings: {},
      headers: { "X-Tenant": "example" },
    },
    "my-gateway": {
      package: "@ai-sdk/anthropic",
      settings: { baseURL: "http://127.0.0.1:4242/v1" },
      headers: { "X-Example-Gateway": "1" },
      models: {
        "claude-opus-5": {
          headers: {
            "x-example-model": "1",
            "x-test": "user",
            authorization: "Bearer {env:VERBATIM_API_KEY}",
          },
          limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
          settings: {},
          disabled: false,
        },
      },
    },
  });
  expect(JSON.stringify(windowed)).not.toContain("example-key");
  expect(JSON.stringify(windowed)).not.toContain("shared-key");
  expect(JSON.stringify(windowed)).not.toContain("gateway.example.com");
  // An endpoint's header line lands on the row, where it wins over the row's own on both sides.
  writeFileSync(laid, JSON.stringify(configuration));
  const lined = await launch.env({ ...input(launch.probeWindow), endpoint: REAL_ENDPOINT });
  const linedPin = JSON.parse(readFileSync(lined.OPENCODE_CONFIG ?? "", "utf8")) as {
    providers: Record<string, { models: Record<string, { headers: Record<string, string> }> }>;
  };
  expect(linedPin.providers["my-gateway"]?.models["claude-opus-5"]?.headers).toEqual({
    "x-example-model": "1",
    "x-test": "1",
    "anthropic-beta": "feature-one, feature-two",
    authorization: "Bearer {env:VERBATIM_API_KEY}",
  });
  // The pin is the configuration the derive reads after the run: its entry resolves as the laid one did.
  expect(
    providerEntryOf(
      "my-gateway",
      "claude-opus-5",
      configurationOf(userHome, environment, hostView()),
    ),
  ).toMatchObject({
    package: "@opencode/ai/providers/anthropic",
    headers: { "X-Example-Gateway": "1", "x-example-model": "1" },
  });

  const field = await pinned(undefined);
  const model = (field.providers as Record<string, { models: Record<string, JsonObject> }>)[
    "my-gateway"
  ]?.models["claude-opus-5"];
  expect(model?.limit).toEqual({ context: 150_000, output: 8_000 });
  // The field pin is the file on the next turn: env reads it as its own and writes the same file again.
  const again = await launch.env(input(undefined));
  expect(JSON.parse(readFileSync(again.OPENCODE_CONFIG ?? "", "utf8"))).toEqual(field);

  // An alias speaking as a catalog row carries its canonical into the pin: the protocols read the row off the built
  // model (the beta query under anthropic alone), so the run sends what the derive compiled under. On a speed alias
  // the pin names no wire id, since a `modelID` on the row would start the inherited model from the plain listing
  // (config/plugin/provider.ts `source.models.get(config.modelID ?? id)`): the pin read back lands on the fast
  // listing, its wire id, its body and its own beta, as the derive from the laid file did.
  writeFileSync(
    laid,
    JSON.stringify({
      providers: { "my-alias": { canonical: "anthropic", models: { "claude-opus-5-fast": {} } } },
    }),
  );
  const aliased = await launch.env({
    ...input(launch.probeWindow),
    model: "claude-opus-5-fast",
    provider: "my-alias",
  });
  const pin = JSON.parse(readFileSync(aliased.OPENCODE_CONFIG ?? "", "utf8")) as {
    providers: Record<string, { models: Record<string, JsonObject> }>;
  };
  expect(pin.providers["my-alias"]).toMatchObject({ canonical: "anthropic" });
  expect(pin.providers["my-alias"]).not.toHaveProperty("package");
  expect(pin.providers["my-alias"]?.models["claude-opus-5-fast"]).toEqual({
    headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
    limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
    disabled: false,
  });
  expect(pin.providers["my-alias"]).not.toHaveProperty("headers.x-example-model");
  const readBack = providerEntryOf(
    "my-alias",
    "claude-opus-5-fast",
    configurationOf(userHome, environment, hostView()),
  );
  expect(readBack).toMatchObject({
    modelID: "claude-opus-5",
    body: { speed: "fast" },
    model: { modelID: "claude-opus-5", headers: { "anthropic-beta": "fast-mode-2026-02-01" } },
  });
  expect(readBack).not.toHaveProperty("headers");

  // The same row naming the wire id itself seeds the model from the plain listing (the fold takes the source's
  // listing under the configured `modelID`, the key's presence steering it), so the pin carries the key as configured
  // and the pin read back lands where the laid file did: the plain listing's name and no beta of its own.
  writeFileSync(
    laid,
    JSON.stringify({
      providers: {
        "my-alias": {
          canonical: "anthropic",
          models: {
            "claude-opus-5-fast": { modelID: "claude-opus-5", body: { speed: "fast" } },
          },
        },
      },
    }),
  );
  const explicit = await launch.env({
    ...input(launch.probeWindow),
    model: "claude-opus-5-fast",
    provider: "my-alias",
  });
  const explicitPin = JSON.parse(readFileSync(explicit.OPENCODE_CONFIG ?? "", "utf8")) as {
    providers: Record<string, { models: Record<string, JsonObject> }>;
  };
  expect(explicitPin.providers["my-alias"]?.models["claude-opus-5-fast"]).toMatchObject({
    modelID: "claude-opus-5",
    body: { speed: "fast" },
  });
  const explicitBack = providerEntryOf(
    "my-alias",
    "claude-opus-5-fast",
    configurationOf(userHome, environment, hostView()),
  );
  expect(explicitBack).toMatchObject({
    modelID: "claude-opus-5",
    body: { speed: "fast" },
    model: { id: "claude-opus-5-fast", modelID: "claude-opus-5", name: "Claude Opus 5" },
  });
  expect(explicitBack.model.headers?.["anthropic-beta"]).toBeUndefined();
});

// The environment a derive substitutes a project file's tokens under is the fenced run's own: what env() returns
// over the fence's base, composed by the two builders the fence's program composes, equal for the same roots and
// runtime directory; a fenced run allocates its runtime directory per run under the parent the derive defaults to,
// so the two differ in OPENCODE_PTY_SOCKET_DIR alone there, which no ordinary project file names.
test("runEnvironmentOf equals the environment the fence composes from env() for the same roots, env() itself equal to launchVariables", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-launch-"));
  const roots = {
    home: join(dir.path, "home"),
    userHome: join(dir.path, "user-home"),
    workspace: join(dir.path, "ws"),
  };
  mkdirSync(join(roots.userHome, ".config", "opencode"), { recursive: true });
  const input = {
    ...roots,
    endpoint: recorderEndpoint("http://127.0.0.1:1", "anthropic"),
    window: launch.probeWindow,
    tempDir: join(dir.path, "tmp"),
    runtimeDir: "/tmp/vs-example",
    environment: fenceStart(join(dir.path, "user-home"), join(dir.path, "tmp")),
    model: "example-model",
    sessionId: SESSION,
  };
  const env = await launch.env(input);
  expect(env).toEqual(launchVariables({ ...input, key: RECORDER_KEY }));
  const paths = {
    userHome: roots.userHome,
    configDir: join(roots.userHome, ".config"),
    tempDir: input.tempDir,
  };
  expect(harnessEnvironment(process.env, paths, env, processZone(), callerUser())).toEqual(
    runEnvironmentOf(roots, input.tempDir, input.runtimeDir),
  );

  // Inside the fence the launcher reads the configuration under the start the fence hands it, the account and zone
  // the run was given among it, never under a reading of this process's own: under a start naming another account,
  // the dialect finds an entry named by `{env:USER}` under that account, read before env() rewrites the file as the
  // fence orders the two (inside.ts), and a run under that entry pins the model under it, the entry's header spelled
  // by the token under the same account and its row carrying the credential; this process's account differs (the
  // control), so a read of its own would name no such entry.
  const start = {
    ...roots,
    tempDir: input.tempDir,
    runtimeDir: input.runtimeDir,
    environment: harnessEnvironment(process.env, paths, {}, "Etc/UTC", "example-user"),
  };
  expect(startEnvironment(start, env)).toEqual(
    harnessEnvironment(process.env, paths, env, "Etc/UTC", "example-user"),
  );
  expect(callerUser()).not.toBe("example-user");
  writeFileSync(
    join(roots.userHome, CONFIG_PATH),
    JSON.stringify({
      providers: {
        "gateway-{env:USER}": { package: "@ai-sdk/anthropic", headers: { "X-User": "{env:USER}" } },
      },
    }),
  );
  expect(harness.dialect("example-model", "gateway-example-user", start)).toBe("anthropic");
  const gateway = await launch.env({
    ...input,
    environment: start.environment,
    provider: "gateway-example-user",
  });
  const pinned = JSON.parse(readFileSync(gateway.OPENCODE_CONFIG ?? "", "utf8")) as {
    model: string;
    providers: Record<string, JsonObject>;
  };
  expect(pinned.model).toBe("gateway-example-user/example-model");
  expect(pinned.providers["gateway-example-user"]).toEqual({
    package: "@ai-sdk/anthropic",
    headers: { "X-User": "example-user" },
    settings: { baseURL: "http://127.0.0.1:1/v1" },
    models: {
      "example-model": {
        headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
        limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
        disabled: false,
      },
    },
  });
  expect(pinned.providers).not.toHaveProperty(`gateway-${callerUser()}`);
});

// A model string with a `#variant` suffix pins the selection with the suffix and its row under the bare id, the key
// the harness reads for it (model-resolver.ts withVariant applies the variant from that row's `variants`); the
// derive's pin recognition reads the selection the same way (Ref.parse), so the written file reads back as the
// launch's own pin on the next read, its keys beyond the read ones taken as the launch's. The entry resolves under
// the bare id too, so a row the configuration disables refuses before any pin is written, as under the bare id;
// before this the suffixed run pinned that row disabled and the harness refused it.
test("a variant-suffixed model pins its row under the bare id, the selection keeping the suffix, the file reads back as the launch's pin, and a disabled row refuses before the pin", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
  const root = scratch.path;
  const userHome = join(root, "user-home");
  mkdirSync(join(userHome, ".config", "opencode"), { recursive: true });
  const input = {
    home: join(root, "home"),
    userHome,
    workspace: join(root, "ws"),
    endpoint: recorderEndpointOf(harness, "gpt-6.3-astra#high", "openai"),
    window: launch.probeWindow,
    tempDir: join(root, "tmp"),
    runtimeDir: "/tmp/vs-example",
    environment: fenceStart(userHome, join(root, "tmp")),
    model: "gpt-6.3-astra#high",
    provider: "openai",
    sessionId: SESSION,
  };
  const env = await launch.env(input);
  const pin = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
    model: string;
    providers: Record<string, { models: Record<string, unknown> }>;
  };

  expect(pin.model).toBe("openai/gpt-6.3-astra#high");
  expect(Object.keys(pin.providers.openai?.models ?? {})).toEqual(["gpt-6.3-astra"]);
  expect(
    configurationOf(userHome, runEnvironmentOf(input, input.tempDir, input.runtimeDir), hostView())
      ?.model,
  ).toEqual({ providerID: "openai", id: "gpt-6.3-astra", variant: "high" });

  const file = join(userHome, CONFIG_PATH);
  const own = { providers: { openai: { models: { "gpt-6.3-astra": { disabled: true } } } } };
  writeFileSync(file, JSON.stringify(own));
  await expect(launch.env(input)).rejects.toThrow("openai/gpt-6.3-astra is disabled there");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(own);
});

// A real provider's endpoint under each key form: the SDK appends /messages alone to baseURL, so the Anthropic base
// takes /v1. The key stays out of the whole file behind the variable the one credential line names, authorization
// as Bearer or x-api-key bare by the form. That line is written last, after the given headers (the names lowercase
// in Headers' order, a repeated name's values joined). The one provider's one row is pinned enabled beside those
// lines and carries no limit, so the harness keeps its own window.
test.each([
  ["authorization", REAL_ENDPOINT, { authorization: "Bearer {env:VERBATIM_API_KEY}" }],
  ["x-api-key", X_API_KEY_ENDPOINT, { "x-api-key": "{env:VERBATIM_API_KEY}" }],
] as const)(
  "env spells a real endpoint under the %s form: baseURL is the URL with /v1 appended, the one credential line names the key's variable after the given headers, and the one model row is enabled with no limit",
  async (_form, endpoint, credential) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
    const root = scratch.path;
    const home = join(root, "home");
    const userHome = join(root, "user-home");

    const env = await launch.env({
      home,
      userHome,
      workspace: join(root, "ws"),
      endpoint,
      window: undefined,
      tempDir: join(root, "tmp"),
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart(userHome, join(root, "tmp")),
      model: "claude-opus-5",
      sessionId: SESSION,
    });
    const text = readFileSync(env.OPENCODE_CONFIG ?? "", "utf8");
    const config = JSON.parse(text) as {
      providers: {
        anthropic?: {
          settings: { baseURL: string };
          models: Record<string, { disabled: boolean; headers: Record<string, string> }>;
        };
      };
    };
    const lines: [string, string][] = [
      ["anthropic-beta", "feature-one, feature-two"],
      ["x-test", "1"],
      ...Object.entries(credential),
    ];

    expect(env.VERBATIM_API_KEY).toBe(endpoint.key);
    expect(text).not.toContain(endpoint.key);
    expect(config.providers).toEqual({
      anthropic: {
        settings: { baseURL: "https://gateway.example.com/llm/v1" },
        models: { "claude-opus-5": { disabled: false, headers: Object.fromEntries(lines) } },
      },
    });
    expect(
      Object.entries(config.providers.anthropic?.models["claude-opus-5"]?.headers ?? {}),
    ).toEqual(lines);
  },
);
