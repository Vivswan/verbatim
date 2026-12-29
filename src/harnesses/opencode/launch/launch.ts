// How OpenCode is started: found on PATH or fetched from the npm registry the vendor's installer pulls from, its
// config written into the OS home's XDG config directory and its store kept under the harness home's XDG data
// directory, then run headless for one more turn, or asked over its own HTTP API for a compaction. Nothing is seeded: the harness starts offline on its bundled model catalog, and the probe's fenced
// request equalled the unfenced one byte for byte. The context limit sits above the input tokens the plug-in has
// the recorder report on the reply before a compaction, plus the output limit, so only the probe's own compaction
// runs.
// A new session is started with `--title`, which keeps the harness from naming it through a model call; the
// writer titles every session it writes for the same reason.

import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import { promisify } from "node:util";
import { extract } from "tar";
import which from "which";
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
import { holds } from "../session/locate.ts";

const BINARY_NAME = "opencode";
const VERSION_LINE = /^opencode v?(\S+)/;
const REGISTRY = "https://registry.npmjs.org";
const PACKAGE_SCOPE = "@opencode";
const LATEST = "latest";
const ARCHIVE_BINARY = "package/bin/opencode";
const TARGETS: Readonly<Record<string, string>> = {
  "linux-x64": "linux-x64",
  "linux-arm64": "linux-arm64",
  "darwin-x64": "darwin-x64",
  "darwin-arm64": "darwin-arm64",
};
const API_KEY = "sk-none";
const CONFIG_DIR = [".config", "opencode"] as const;
const CONFIG_FILE = "opencode.json";
const SERVER_URL = /http:\/\/127\.0\.0\.1:\d+/;
const SERVER_PASSWORD = /server password (\S+)/;
const SERVER_USER = "opencode";
const SERVER_START_MS = 30000;
const RUN_MS = 300000;

const execFileAsync = promisify(execFile);

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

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
  const pinned = `${PROVIDER_ID}/${model}`;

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

function run(binary: Binary, args: readonly string[], placement: Placement): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary.path, args, {
      cwd: placement.workspace,
      env: { ...process.env, ...homeEnv(placement) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), RUN_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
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
    const lines: string[] = [];
    let settled = false;
    let url: string | undefined;
    let password: string | undefined;
    const closed = new Promise<void>((done) => {
      child.once("close", () => done());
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

/**
 * The version a reference means: itself, or the one the registry's `latest` tag names, so the tarball fetched and
 * the profile written are both named by a version. The tag is read at the registry API's scoped-package route,
 * the scope separator percent-encoded.
 *
 * @throws {Error} the registry did not answer, or its answer names no version
 */
async function resolveVersion(target: string, version: string): Promise<string> {
  if (version !== LATEST) return version;

  const url = `${REGISTRY}/${PACKAGE_SCOPE}%2Fcli-${target}/${LATEST}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fetching ${url} answered ${response.status}`);

  const manifest = (await response.json()) as { version?: unknown };
  if (typeof manifest.version !== "string" || manifest.version === "") {
    throw new Error(`${url} names no version`);
  }

  return manifest.version;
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

/** This harness's launch: `run --standalone` for a turn, `serve` plus its compact route for a compaction. */
export const launch: Launch = {
  async binary(): Promise<Binary | undefined> {
    const path = which.sync(BINARY_NAME, { nothrow: true });
    if (path === null) return undefined;

    const { stdout } = await execFileAsync(path, ["--version"]);
    const version = VERSION_LINE.exec(stdout.trim())?.[1];
    if (version === undefined) {
      throw new Error(
        `${path} --version printed ${JSON.stringify(stdout.trim())}, not an opencode version line`,
      );
    }

    return { path, version };
  },

  async fetch(version: string, into: string): Promise<Binary> {
    const target = TARGETS[`${process.platform}-${process.arch}`];
    if (target === undefined) {
      throw new Error(`no opencode build is published for ${process.platform}-${process.arch}`);
    }

    const resolved = await resolveVersion(target, version);
    const url = `${REGISTRY}/${PACKAGE_SCOPE}/cli-${target}/-/cli-${target}-${resolved}.tgz`;
    const response = await fetch(url);
    if (!response.ok || response.body === null) {
      throw new Error(`fetching ${url} answered ${response.status}`);
    }

    mkdirSync(into, { recursive: true });
    const archive = join(into, `cli-${target}-${resolved}.tgz`);
    const unpacked = join(into, ARCHIVE_BINARY);
    const path = join(into, BINARY_NAME);
    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as WebStream),
        createWriteStream(archive),
      );
      await extract({
        file: archive,
        cwd: into,
        filter: (entry) => entry.replace(/^\.\//, "") === ARCHIVE_BINARY,
      });
      if (!existsSync(unpacked)) {
        throw new Error(`${url} holds no ${ARCHIVE_BINARY}`);
      }

      renameSync(unpacked, path);
      chmodSync(path, 0o755);
    } finally {
      rmSync(archive, { force: true });
      rmSync(join(into, ARCHIVE_BINARY.split("/")[0] ?? ""), { recursive: true, force: true });
    }

    return { path, version: resolved };
  },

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
    if (!holds(input.home, input.sessionId)) args.push("--title", SESSION_TITLE);

    const result = await run(input.binary, [...args, input.text], input);
    if (result.status !== 0) {
      throw new Error(
        `opencode run exited ${result.status}:\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-1000)}`,
      );
    }
  },

  async compact(input: CompactInput): Promise<void> {
    const server = await startServer(input.binary, input);
    try {
      const directory = `?location[directory]=${encodeURIComponent(input.workspace)}`;
      await post(server, `/api/session/${input.sessionId}/compact${directory}`);
      await post(server, `/api/experimental/session/${input.sessionId}/wait${directory}`);
    } finally {
      await server.stop();
    }
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
};
