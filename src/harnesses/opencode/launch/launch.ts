// How OpenCode is started: found on PATH or fetched from the npm registry the vendor's installer pulls from
// (`latest` is its tag for this platform's package), its config written into the OS home's XDG config directory
// and its store kept under the harness home's XDG data directory, then run headless for one more turn, or asked
// over its own HTTP API for a compaction.
//
// Nothing is seeded: the harness starts offline on its bundled model catalog, and the probe's fenced request
// equalled the unfenced one byte for byte. The context limit sits above the input tokens the plug-in has the
// recorder report on the reply before a compaction, plus the output limit, so only the probe's own compaction runs.
//
// A new session is started with `--title`, which keeps the harness from naming it through a model call; the
// writer titles every session it writes for the same reason.
//
// Every run turn goes to the config's model pin; the compact route follows the stored model instead (GAPS
// `compact-model`). 2.6.7 continues a session on its row's model, else its newest assistant message's where a
// configured provider serves it, and fails on a row's model none serves, which a session converted from another
// harness may name.
//
// So a held session whose stored model is not the pin is moved to it with `--model`, while a new one takes the pin
// as the default and one already on it keeps its row, variant included. A moved session's store then holds a
// `model-switched` row the reader refuses (GAPS `moved-store`); no live run reads its sandbox after the turn.
//
// The text follows `--`: a message opening with a dash may otherwise be read as options, the usage printed and no
// turn run.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Collected, runCollected } from "../../../sandbox/process/util.ts";
import { rootWriter } from "../../../shared/temp.ts";
import { hostPlatform, npmLaunch, type PlatformPackage } from "../../contract/launch.ts";
import type {
  Binary,
  CompactInput,
  EnvInput,
  Launch,
  Placement,
  ResumeInput,
} from "../../contract/records.ts";
import {
  CONTEXT_LIMIT,
  OUTPUT_LIMIT,
  PROVIDER_ID,
  SESSION_TITLE,
  TOKENS_BEFORE_COMPACT,
} from "../harness/records.ts";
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
const API_KEY = "sk-none";
const CONFIG_DIR = [".config", "opencode"] as const;
const CONFIG_FILE = "opencode.json";
const MODEL_SEPARATOR = "/";
const SERVER_URL = /http:\/\/127\.0\.0\.1:\d+/;
const SERVER_PASSWORD = /server password (\S+)/;
const SERVER_USER = "opencode";
const SERVER_START_MS = 30000;
const RUN_MS = 300000;

interface Server {
  readonly url: string;
  readonly password: string;
  stop(): Promise<void>;
}

/** The variables that confine the harness to the placement's homes; `OPENCODE_CONFIG` is where `env` writes the config. */
interface HomeEnv extends Record<string, string> {
  readonly OPENCODE_CONFIG: string;
}

// The store is the data directory under the harness home; the config, the cache, and the state are the OS home's.
function homeEnv(placement: Placement): HomeEnv {
  return {
    HOME: placement.osHome,
    XDG_CONFIG_HOME: join(placement.osHome, ".config"),
    XDG_DATA_HOME: join(placement.home, ".local", "share"),
    XDG_CACHE_HOME: join(placement.osHome, ".cache"),
    XDG_STATE_HOME: join(placement.osHome, ".local", "state"),
    OPENCODE_CONFIG: join(placement.osHome, ...CONFIG_DIR, CONFIG_FILE),
    ANTHROPIC_API_KEY: API_KEY,
  };
}

function config(recorderUrl: string, model: string): Record<string, unknown> {
  const pinned = `${PROVIDER_ID}${MODEL_SEPARATOR}${model}`;

  return {
    update: "disable",
    share: "disabled",
    model: pinned,
    providers: {
      [PROVIDER_ID]: {
        settings: { baseURL: `${recorderUrl}/v1`, apiKey: API_KEY },
        models: {
          [model]: { name: model, limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT } },
        },
      },
    },
    agents: {
      title: { model: pinned },
      summary: { model: pinned },
      compaction: { model: pinned },
    },
  };
}

// One package per platform, the musl build on a Linux without glibc as the installer picks it, the binary at its
// one place in the package; the layout was seen for linux-x64 alone.
function platformPackage(): PlatformPackage {
  const target = hostPlatform();
  if (!TARGETS.has(target)) throw new Error(`no opencode build is published for ${target}`);

  return { name: `${PACKAGE_SCOPE}/cli-${target}`, entry: join("bin", BINARY_NAME) };
}

// A turn that outlives RUN_MS is killed, so a harness that hangs on a reply ends as a failed turn.
function run(binary: Binary, args: readonly string[], placement: Placement): Promise<Collected> {
  return runCollected([binary.path, ...args], {
    cwd: placement.workspace,
    env: { ...process.env, ...homeEnv(placement) },
    timeout: RUN_MS,
  });
}

/** Reads the server's address and password from its output, one whole line at a time. */
function startServer(binary: Binary, placement: Placement): Promise<Server> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary.path, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: placement.workspace,
      env: { ...process.env, ...homeEnv(placement) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const writer = rootWriter(child);
    const lines: string[] = [];
    let settled = false;
    let url: string | undefined;
    let password: string | undefined;
    const closed = new Promise<void>((done) => {
      child.once("close", () => {
        writer[Symbol.dispose]();
        done();
      });
    });
    const stop = (): Promise<void> => {
      child.kill("SIGTERM");

      return closed;
    };
    const settle = (outcome: () => void): void => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);
      outcome();
    };
    const timer = setTimeout(
      () =>
        settle(() =>
          stop().then(() =>
            reject(
              new Error(
                `opencode serve printed no address in ${SERVER_START_MS} ms:\n${lines.join("\n")}`,
              ),
            ),
          ),
        ),
      SERVER_START_MS,
    );
    const watch = (line: string): void => {
      lines.push(line);
      url ??= SERVER_URL.exec(line)?.[0];
      password ??= SERVER_PASSWORD.exec(line)?.[1];
      if (url === undefined || password === undefined) return;

      const found = { url, password, stop };
      settle(() => resolve(found));
    };
    createInterface({ input: child.stdout }).on("line", watch);
    createInterface({ input: child.stderr }).on("line", watch);
    child.on("error", (error) => settle(() => reject(error)));
    closed.then(() =>
      settle(() =>
        reject(
          new Error(`opencode serve exited before printing its address:\n${lines.join("\n")}`),
        ),
      ),
    );
  });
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

/** The model the config pins, as `run --model` takes it and as its two fields. */
interface Pin {
  readonly spelled: string;
  readonly providerID: string;
  readonly id: string;
}

// The pin env() wrote into the config, `<provider>/<model>`, split at its first separator as the harness splits it.
function pinnedModel(placement: Placement): Pin {
  const file = homeEnv(placement).OPENCODE_CONFIG;
  const { model } = JSON.parse(readFileSync(file, "utf8")) as { readonly model?: unknown };
  const at = typeof model === "string" ? model.indexOf(MODEL_SEPARATOR) : -1;
  if (typeof model !== "string" || at <= 0) {
    throw new Error(`${file} pins no <provider>/<model>; env() writes it before a turn`);
  }

  return { spelled: model, providerID: model.slice(0, at), id: model.slice(at + 1) };
}

/** This harness's launch: `run --standalone` for a turn, `serve` plus its compact route for a compaction. */
export const launch: Launch = {
  ...npmLaunch({ binary: BINARY_NAME, versionLine: VERSION_LINE, platform: platformPackage }),

  // The store and the config both hang from HOME through the XDG directories, so the harness home is the OS home.
  homeUnder(osHome: string): string {
    return osHome;
  },

  async seed(): Promise<void> {},

  async env(input: EnvInput): Promise<Record<string, string>> {
    const env = homeEnv(input);
    mkdirSync(join(input.osHome, ...CONFIG_DIR), { recursive: true });
    writeFileSync(
      env.OPENCODE_CONFIG,
      `${JSON.stringify(config(input.recorderUrl, input.model), null, 2)}\n`,
    );

    return env;
  },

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
      const pin = pinnedModel(input);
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
};
