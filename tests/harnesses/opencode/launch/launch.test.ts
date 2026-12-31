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
import { expect, setDefaultTimeout, test } from "bun:test";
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
import { hostPlatform } from "../../../../src/harnesses/contract/harness/launch.ts";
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
import { launch } from "../../../../src/harnesses/opencode/launch/launch.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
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
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: join(dir, "tmp"),
    runtimeDir: "/tmp/vs-example",
    model: "probe-model",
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
    name: "already on the pin names no model, so its row stands, variant included",
    rootModel: (pin) => ({ ...pin, variant: "high" }),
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
// until SIGTERM, which it records at `stopped` before exiting.
function fakeServe(dir: string, origin: string, stopped: string): Binary {
  const path = join(dir, BINARY);
  writeFileSync(
    path,
    [
      "#!/usr/bin/env bun",
      'if (process.argv[2] !== "serve") process.exit(9);',
      `console.log("opencode server listening on ${origin}");`,
      `console.error("server password ${SERVER_PASSWORD}");`,
      'process.on("SIGTERM", () => {',
      `  require("node:fs").writeFileSync(${JSON.stringify(stopped)}, "stopped");`,
      "  process.exit(0);",
      "});",
      "setInterval(() => {}, 1000);",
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
          headers: Record<string, string>;
          models: Record<string, { limit: { context: number; output: number } }>;
        }
      >;
      agents: Record<string, { model: string }>;
      update: string;
      share: string;
    };
    const [provider] = Object.keys(config.providers);
    const settings = config.providers[provider ?? ""];
    expect(settings?.settings).toEqual({ baseURL: "http://127.0.0.1:4242/v1" });
    expect(settings?.headers).toEqual({ authorization: "Bearer {env:VERBATIM_API_KEY}" });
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

// A real provider's endpoint: the SDK appends /messages alone to baseURL, so the Anthropic base takes /v1; the key
// stays out of the file behind the variable the authorization header names, which follows the given headers (a
// repeated name's values joined); and the model carries no limit, so the harness keeps its own window.
test("env spells a real endpoint: baseURL is the URL with /v1 appended, the authorization header names the key's variable after the given headers, and the model carries no limit", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-env-"));
  const root = scratch.path;
  const home = join(root, "home");
  const userHome = join(root, "os-home");

  const env = await launch.env({
    home,
    userHome,
    workspace: join(root, "ws"),
    endpoint: REAL_ENDPOINT,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/vs-example",
    model: "probe-model",
    sessionId: SESSION,
  });
  const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as JsonObject;

  expect(env.VERBATIM_API_KEY).toBe(REAL_ENDPOINT.key);
  expect(config.providers).toEqual({
    anthropic: {
      package: "@opencode/ai/providers/anthropic",
      settings: { baseURL: "https://gateway.example.com/llm/v1" },
      headers: {
        "anthropic-beta": "feature-one, feature-two",
        "x-test": "1",
        authorization: "Bearer {env:VERBATIM_API_KEY}",
      },
      models: {
        "probe-model": {
          name: "probe-model",
          package: "@opencode/ai/providers/anthropic",
          capabilities: { input: ["text", "image"] },
          disabled: false,
        },
      },
    },
  });
});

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

// The run's provider entry is pinned with the package it resolves to (providerEntryOf): the launcher's own, the
// catalog's `anthropic` row, where the run names none; a catalog row's package under its id; under github-copilot
// the route its plug-in gives each listed model and the row's own package for one it does not list. The package and the input modalities are written on the
// model too, since a listed model's own package outlives the entry's (config/plugin/provider.ts). Every entry's base
// is the recorder's origin with /v1, where its SDK appends /messages, /responses or /chat/completions. Measured by
// one fenced build under the probe name.
test.each([
  [undefined, "claude-opus-5", "anthropic", "@opencode/ai/providers/anthropic"],
  [undefined, "gpt-6.3-astra", "anthropic", "@opencode/ai/providers/anthropic"],
  ["openai", "example-responses-model", "openai", "@opencode/ai/providers/openai/responses"],
  ["github-copilot", "gemini-4-neon", "github-copilot", "@opencode/ai/providers/openai-compatible"],
  [
    "github-copilot",
    "grok-4.7",
    "github-copilot",
    "@opencode/ai/providers/openai-compatible/responses",
  ],
  [
    "github-copilot",
    "example-unlisted-model",
    "github-copilot",
    "@opencode/ai/providers/openai/responses",
  ],
])(
  "env under the provider %s pins %s under the %s entry with its package, the recorder's origin taking /v1",
  async (provider, model, entry, named) => {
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
      model,
      ...(provider === undefined ? {} : { provider }),
      sessionId: SESSION,
    });
    const recorded = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
      model: string;
      providers: Record<
        string,
        {
          package?: string;
          settings: { baseURL: string };
          models: Record<string, { package?: string; capabilities?: { input?: string[] } }>;
        }
      >;
    };
    const pinned = recorded.providers[entry]?.models[model];

    expect(Object.keys(recorded.providers)).toEqual([entry]);
    expect(recorded.model).toBe(`${entry}/${model}`);
    expect(recorded.providers[entry]?.package).toBe(named);
    expect(pinned?.package).toBe(named);
    expect(pinned?.capabilities?.input).toEqual([...providerEntryOf(entry, model).input]);
    expect(recorded.providers[entry]?.settings.baseURL).toBe("http://127.0.0.1:4242/v1");
  },
);

// The entry is read from the configuration the placement laid, as the derive reads it after the run (builtEntry):
// a laid package other than the catalog's is refused by name before anything runs, since no profile stands under it;
// a laid model's own modalities are read into the pin, and the launch's own file then replaces the laid one.
test("env refuses a laid package other than the catalog's before the run, reads a laid model's modalities into the pin, and writes the launch's own file in the laid one's place", async () => {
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
    `${laid} sets instructions, which the derive does not read; drop it or run --live`,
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
  expect(configurationOf(userHome)?.model).toEqual({
    providerID: "openai",
    model: "example-responses-model",
  });

  expect(env.OPENCODE_CONFIG).toBe(laid);
  expect(recorded.providers).toEqual({
    openai: {
      package: "@opencode/ai/providers/openai/responses",
      settings: { baseURL: "http://127.0.0.1:4242/v1" },
      headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
      models: {
        "example-responses-model": {
          name: "example-responses-model",
          package: "@opencode/ai/providers/openai/responses",
          capabilities: { input: ["text"] },
          disabled: false,
          limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
        },
      },
    },
  });
  expect(recorded.instructions).toBeUndefined();
});

// A real provider's endpoint under each key form: the SDK appends /messages alone to baseURL, so the Anthropic base
// takes /v1; the key stays out of the file behind the variable the one credential line names, authorization as
// Bearer or x-api-key bare by the form, which follows the given headers (a repeated name's values joined); and the
// model carries no limit, so the harness keeps its own window.
test.each([
  ["authorization", REAL_ENDPOINT, { authorization: "Bearer {env:VERBATIM_API_KEY}" }],
  ["x-api-key", X_API_KEY_ENDPOINT, { "x-api-key": "{env:VERBATIM_API_KEY}" }],
] as const)(
  "env spells a real endpoint under the %s form: baseURL is the URL with /v1 appended, the one credential line names the key's variable after the given headers, and the model carries no limit",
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
      model: "claude-opus-5",
      sessionId: SESSION,
    });
    const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
      providers: Record<
        string,
        {
          settings: Record<string, unknown>;
          headers: Record<string, string>;
          models: Record<string, Record<string, unknown>>;
        }
      >;
    };

    const [entry] = Object.values(config.providers);

    expect(env.VERBATIM_API_KEY).toBe(endpoint.key);
    expect(Object.keys(config.providers)).toEqual(["anthropic"]);
    expect(entry?.settings).toEqual({ baseURL: "https://gateway.example.com/llm/v1" });
    expect(entry?.headers).toEqual({
      "anthropic-beta": "feature-one, feature-two",
      "x-test": "1",
      ...credential,
    });
    expect(entry?.models["claude-opus-5"]).not.toHaveProperty("limit");
  },
);
