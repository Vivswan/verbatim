// How OpenCode is started: found on PATH or fetched from the npm registry the vendor's installer pulls from
// (`latest` is its tag for this platform's package), its config written into the user home's XDG config directory
// and its store kept under the harness home's XDG data directory, then run headless for one more turn, or asked
// over its own HTTP API for a compaction.
//
// The config's provider entry carries the endpoint's URL and headers, and names the key through a variable in its
// credential header, x-api-key or Authorization by the endpoint's form, so the key is in no file (GAPS `key-header`).
//
// Nothing is seeded: the harness starts offline on its bundled model catalog, and the probe's fenced request
// equalled the unfenced one byte for byte. The probe's context limit sits above the input tokens the plug-in has
// the recorder report on the reply before a compaction, plus the output limit, so only the probe's own compaction
// runs; a field run writes no limit and keeps the harness's own. A new session is started with `--title`, which
// keeps the harness from naming it through a model call; the
// writer titles every session it writes for the same reason.
//
// Every run turn goes to the config's model pin; the compact route resolves the stored model too, though its summary
// request goes under the compaction agent's model, the pin (GAPS `compact-model`). 2.7.0 continues a session on its
// row's model, else its newest assistant message's where a configured provider serves it, and fails on a row's model
// none serves, which a session converted from another harness may name.
//
// So a held session whose stored model is not the pin is moved to it with `--model`, while a new one takes the pin
// as the default and one already on it keeps its row, variant included. A moved session's store then holds a
// `model-switched` row the reader keeps as a turn row (GAPS `moved-store`); no live run reads its sandbox after the turn.
//
// The text follows `--`: a message opening with a dash may otherwise be read as options, the usage printed and no
// turn run.

import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { execa, type Result } from "execa";
import { outputJsonSync } from "fs-extra/esm";
import { credentialHeader, KEY_HEADERS } from "../../../request/records.ts";
import { type Collected, neverRan, runCollected } from "../../../sandbox/process/util.ts";
import { rootWriter } from "../../../shared/temp.ts";
import type {
  CompactInput,
  EnvInput,
  Launch,
  ResumeInput,
} from "../../contract/harness/harness.ts";
import {
  headerLines,
  hostPlatform,
  npmLaunch,
  type PlatformPackage,
} from "../../contract/harness/launch.ts";
import type { Binary, Roots } from "../../contract/records/records.ts";
import { ancestorSkillRoots } from "../discovery/discovery.ts";
import {
  builtEntry,
  CONFIG_PATH,
  configurationOf,
  OWN_PROVIDER,
  PIN,
  type ProviderEntry,
  pinnedModel,
  providerEntryOf,
} from "../harness/provider.ts";
import {
  CONTEXT_LIMIT,
  OUTPUT_LIMIT,
  SESSION_TITLE,
  TOKENS_BEFORE_COMPACT,
} from "../harness/records.ts";
import { dialectOf, languageModelOf } from "../request/wire.ts";
import { standing } from "../session/locate.ts";

const BINARY_NAME = "opencode";
const VERSION_LINE = /^opencode v?(\S+)/;
const PACKAGE_SCOPE = "@opencode";
const TARGETS: ReadonlySet<string> = new Set([
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "darwin-x64",
  "darwin-arm64",
]);
const MODEL_SEPARATOR = "/";
const SERVER_URL = /http:\/\/127\.0\.0\.1:\d+/;
const SERVER_PASSWORD = /server password (\S+)/;
const SERVER_USER = "opencode";
const SERVER_START_MS = 30000;
const RUN_MS = 300000;
const SERVE_ARGS = ["serve", "--hostname", "127.0.0.1", "--port", "0"];
// The shell's process daemon binds its socket at `<OPENCODE_PTY_SOCKET_DIR>/opencode-pty-<uid>/<32 hex>.sock`, under
// /tmp whatever TMPDIR says (packages/process-daemon/src/daemon/unix.rs at v2.6.7), so the sandbox's runtime
// directory names it. A Unix socket path holds 108 bytes on Linux and 104 on macOS, the NUL among them.
const SOCKET_DIR_VARIABLE = "OPENCODE_PTY_SOCKET_DIR";
const SOCKET_CHILD_PREFIX = "opencode-pty-";
const SOCKET_FILE_LENGTH = 32 + ".sock".length;
const SOCKET_PATH_LIMIT = (process.platform === "darwin" ? 104 : 108) - 1;

interface Server {
  readonly url: string;
  readonly password: string;
  stop(): Promise<void>;
}

/** What the server prints at start, each on a line of its own. */
type Address = Pick<Server, "url" | "password">;

/** The variables that confine the harness to the placement's homes; `OPENCODE_CONFIG` is where `env` writes the config. */
interface HomeEnv extends Record<string, string> {
  readonly OPENCODE_CONFIG: string;
}

// The store is the data directory under the harness home; the config, the cache, and the state are the user home's.
function homeEnv(placement: Roots): HomeEnv {
  return {
    HOME: placement.userHome,
    XDG_CONFIG_HOME: join(placement.userHome, ".config"),
    XDG_DATA_HOME: join(placement.home, ".local", "share"),
    XDG_CACHE_HOME: join(placement.userHome, ".cache"),
    XDG_STATE_HOME: join(placement.userHome, ".local", "state"),
    OPENCODE_CONFIG: join(placement.userHome, CONFIG_PATH),
  };
}

// The provider's SDKs append the route alone to baseURL: `/messages` for the anthropic entrypoint, whose base then
// takes `/v1`; `/responses` or `/chat/completions` for the OpenAI entrypoints, whose base goes as given.
function entryBase(base: string, entry: ProviderEntry): string {
  return dialectOf(languageModelOf(entry)) === "anthropic" ? `${base}/v1` : base;
}

// The base `model` takes under the launcher's own catalog entry (entryBase), as the contract spells the member.
function providerBase(base: string, model: string): string {
  return entryBase(base, providerEntryOf(OWN_PROVIDER, model));
}

// The model is pinned under the run's provider entry with the package and the input modalities that entry resolves
// to, written on the model as well as on the entry, since a listed model's own package outlives an entry's
// (config/plugin/provider.ts); so the harness runs what the derive compiles through. The entry's base follows the
// endpoint in its entrypoint's convention (entryBase). The harness reads `{env:NAME}` in a config value from its
// environment at load, so the credential header, x-api-key or authorization by the endpoint's form, names the
// variable `env` sets and the key is in no file; it follows the endpoint's lines, as `requestHeaders` orders them.
// The model's limits are the probe's window alone.
function config(input: EnvInput, entry: ProviderEntry): Record<string, unknown> {
  const { endpoint, model, window } = input;
  const pinned = `${entry.id}${MODEL_SEPARATOR}${model}`;
  const pinnedModel: Record<string, unknown> = {
    name: model,
    package: entry.package,
    capabilities: { input: [...entry.input] },
    // Enabled by the configuration's own word, which the config plug-in's model transform lays after any plug-in's
    // disable (the copilot plug-in's on its row), so the run serves what the entry resolved.
    disabled: false,
    // The wire id where it is not the model's own (the resolver hands the entrypoint `modelID ?? id`), and the body
    // overlay where the model has one (a speed alias's `speed`), as the entry resolved them.
    ...(entry.modelID === model ? {} : { modelID: entry.modelID }),
    ...(entry.body === undefined ? {} : { body: entry.body }),
  };
  if (window !== undefined) {
    if (window.kind !== "capacity") {
      throw new Error(
        `opencode compacts under its model's window; it has no knob for a ${window.kind} one`,
      );
    }

    pinnedModel.limit = { context: window.context, output: window.output };
  }

  return {
    update: PIN.update,
    share: PIN.share,
    model: pinned,
    providers: {
      [entry.id]: {
        package: entry.package,
        settings: { baseURL: entryBase(endpoint.url, entry) },
        headers: {
          ...headerLines(endpoint),
          ...credentialHeader({ key: `{env:${PIN.keyVariable}}`, keyHeader: endpoint.keyHeader }),
        },
        models: { [model]: pinnedModel },
      },
    },
    agents: Object.fromEntries(PIN.agents.map((agent) => [agent, { model: pinned }])),
  };
}

// One package per platform, the musl build on a Linux without glibc as the installer picks it, the binary at its
// one place in the package; the layout holds for every platform package at 2.7.0 (the archive row).
function platformPackage(): PlatformPackage {
  const target = hostPlatform();
  if (!TARGETS.has(target)) throw new Error(`no opencode build is published for ${target}`);

  return { name: `${PACKAGE_SCOPE}/cli-${target}`, entry: join("bin", BINARY_NAME) };
}

// A turn that outlives RUN_MS is killed, so a harness that hangs on a reply ends as a failed turn.
function run(binary: Binary, args: readonly string[], placement: Roots): Promise<Collected> {
  return runCollected([binary.path, ...args], {
    cwd: placement.workspace,
    env: { ...process.env, ...homeEnv(placement) },
    timeout: RUN_MS,
  });
}

// The server's lines so far, indented under a reason, so the probe runner keeps the reason as the failure.
function printed(lines: readonly string[]): string {
  return lines.map((line) => `  ${line}`).join("\n");
}

// A server that ended before its address and password: by its exit, named with what it printed, or without ever
// running, which is execa's error saying why.
function endedBefore(ended: Pick<Result, "exitCode" | "signal">, lines: readonly string[]): never {
  if (neverRan(ended)) throw ended;

  throw new Error(
    `opencode serve exited ${ended.exitCode ?? ended.signal} before printing its address and password; it printed:\n${printed(lines)}`,
  );
}

// The server stays up through the compaction, so its start alone is bounded: it settles on the address and the
// password, read from either stream as the server prints them, on the server ending first, or on the clock, and a
// start that fails stops the server first. `stop` is SIGTERM, then execa's SIGKILL five seconds later for a server
// that ignores it.
async function startServer(binary: Binary, placement: Roots): Promise<Server> {
  const lines: string[] = [];
  const address = Promise.withResolvers<Address>();
  let url: string | undefined;
  let password: string | undefined;
  // biome-ignore lint/correctness/useYield: a transform yielding nothing is execa's sink; the lines are read here and go nowhere else
  const watch = function* (line: string): Generator<never> {
    if (url !== undefined && password !== undefined) return;

    lines.push(line);
    url ??= SERVER_URL.exec(line)?.[0];
    password ??= SERVER_PASSWORD.exec(line)?.[1];
    if (url !== undefined && password !== undefined) address.resolve({ url, password });
  };
  const child = execa(binary.path, SERVE_ARGS, {
    cwd: placement.workspace,
    env: homeEnv(placement),
    stdin: "ignore",
    stdout: watch,
    stderr: watch,
    reject: false,
  });
  // The server writes under the sandbox's roots, so it is on record until it ends.
  const writer = rootWriter(child);
  const ended = child.finally(() => writer[Symbol.dispose]());
  const stop = async (): Promise<void> => {
    child.kill();
    await ended;
  };
  const starting = new AbortController();
  const outcome = await Promise.race([
    address.promise.then((found) => ({ found })),
    ended.then((result) => ({ ended: result })),
    sleep(SERVER_START_MS, undefined, { signal: starting.signal }).then(() => ({ late: true })),
  ]).finally(() => starting.abort());
  if ("found" in outcome) return { ...outcome.found, stop };

  await stop();
  if ("ended" in outcome) endedBefore(outcome.ended, lines);

  throw new Error(
    `opencode serve printed no address and password in ${SERVER_START_MS} ms; it printed:\n${printed(lines)}`,
  );
}

async function post(server: Server, path: string): Promise<void> {
  const response = await fetch(`${server.url}${path}`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${SERVER_USER}:${server.password}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  if (!response.ok) {
    throw new Error(
      `POST ${path} answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
    );
  }
}

/** The byte length the shell daemon's socket path has under `runtimeDir`, and the most a Unix socket path holds on this platform: what sizes a runtime directory, the test launcher's as the sandbox's. */
export function socketPathLength(runtimeDir: string): {
  readonly length: number;
  readonly limit: number;
} {
  const uid = process.geteuid?.() ?? 0;
  const socket = join(runtimeDir, `${SOCKET_CHILD_PREFIX}${uid}`, "x".repeat(SOCKET_FILE_LENGTH));

  return { length: Buffer.byteLength(socket), limit: SOCKET_PATH_LIMIT };
}

// The socket directory for a run, the runtime directory itself; one whose socket path would not fit refuses by name.
function socketDir(runtimeDir: string): string {
  const { length, limit } = socketPathLength(runtimeDir);
  if (length > limit) {
    throw new Error(
      `the sandbox's runtime directory ${runtimeDir} leaves the shell daemon's socket path ${length} bytes, past the ${limit} a Unix socket path holds; XDG_RUNTIME_DIR, else /tmp, names it`,
    );
  }

  return runtimeDir;
}

/** This harness's launch: `run --standalone` for a turn, `serve` plus its compact route for a compaction. */
export const launch: Launch = {
  ...npmLaunch({ binary: BINARY_NAME, versionLine: VERSION_LINE, platform: platformPackage }),

  // The store and the config both hang from HOME through the XDG directories, so the harness home is the user home.
  homeUnder(userHome: string): string {
    return userHome;
  },

  async seed(): Promise<void> {},

  providerBase,

  // The entry is read from the configuration the placement laid and held to the catalog's package (a laid override
  // is refused before the run, as the derive refuses it after); the file is then the launch's own.
  async env(input: EnvInput): Promise<Record<string, string>> {
    const socket = socketDir(input.runtimeDir);
    const env = homeEnv(input);
    // The entry is held to the catalog's package before the run, as the derive holds it after (builtEntry).
    const entry = builtEntry(
      input.provider ?? OWN_PROVIDER,
      input.model,
      configurationOf(input.userHome),
    );
    outputJsonSync(env.OPENCODE_CONFIG, config(input, entry), { spaces: 2 });

    return { ...env, [PIN.keyVariable]: input.endpoint.key, [SOCKET_DIR_VARIABLE]: socket };
  },

  // The skill roots the harness reads above its working directory, which the fence shows read-only where they stand
  // (GAPS `skills`); the OS home's roots are laid by `placementPaths`, and one inside the workspace is the laid
  // tree's. A workspace inside one of those roots is refused by the walk, as the derive refuses it.
  configuredPaths: ancestorSkillRoots,

  async resume(input: ResumeInput): Promise<void> {
    const args = [
      "run",
      "--standalone",
      "--format",
      "json",
      "--auto",
      "--session",
      input.sessionId,
    ];
    const session = standing(input.home, input.sessionId);
    if (session.held) {
      const pin = pinnedModel(homeEnv(input).OPENCODE_CONFIG);
      const { model } = session;
      if (model === undefined || model.providerID !== pin.providerID || model.id !== pin.id) {
        args.push("--model", pin.spelled);
      }
    } else args.push("--title", SESSION_TITLE);

    const result = await run(input.binary, [...args, "--", input.text], input);
    if (result.code !== 0) {
      throw new Error(
        `opencode run exited ${result.code}:\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-1000)}`,
      );
    }
  },

  async compact(input: CompactInput): Promise<void> {
    const server = await startServer(input.binary, input);
    try {
      await post(server, `/api/session/${input.sessionId}/compact`);
      await post(server, `/api/experimental/session/${input.sessionId}/wait`);
    } finally {
      await server.stop();
    }
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
  probeWindow: { kind: "capacity", context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
  compactionAsksAgain: true,
  keyHeaders: KEY_HEADERS,
};
