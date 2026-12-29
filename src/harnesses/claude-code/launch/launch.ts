// How Claude Code is started: found on PATH or fetched from npm, pointed at the recorder through its environment,
// and driven headless through `claude -p`. Nothing is seeded: with the quiet switches below the binary pulls nothing
// at start, which the fenced probe showed. The platform package on npm holds the binary; the wrapper package only
// holds a launcher, so the fetch takes the platform package directly, and `latest` is the version its `latest`
// tag names.

import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { chmod, glob, mkdir, rename, rm, stat } from "node:fs/promises";
import { arch, platform } from "node:os";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { extract } from "tar";
import which from "which";
import { latestVersion } from "../../../shared/npm.ts";
import type {
  Binary,
  CompactInput,
  EnvInput,
  Placement,
  ResumeInput,
} from "../../contract/records.ts";
import { isDefaultLayout, unlimited } from "../../contract/records.ts";
import { CONFIG_DIR_VARIABLE, HARNESS_NAME, homeUnder } from "../harness/records.ts";
import { sessionPath } from "../session/locate.ts";

const BINARY_NAME = "claude";
const BINARY_GLOB = `**/{${BINARY_NAME},${BINARY_NAME}.exe}`;
const NPM_REGISTRY = "https://registry.npmjs.org";
const PLATFORM_PACKAGE_PREFIX = "@anthropic-ai/claude-code-";
const TARBALL_NAME = "package.tgz";
const PACKAGE_DIR = "package";
const VERSION_FLAG = "--version";
const VERSION_LINE = /^(\d+\.\d+\.\d+\S*)/;
const EXECUTABLE_MODE = 0o755;
const PROBE_MODEL_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
];
const QUIET_VARIABLES: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  DO_NOT_TRACK: "1",
  IS_SANDBOX: "1",
  TERM: "dumb",
};
const AUTH_TOKEN = "verbatim-probe";
const HEADLESS_ARGS = [
  "-p",
  "--permission-mode",
  "bypassPermissions",
  "--permission-prompts",
  "none",
  "--output-format",
  "json",
];
const COMPACT_COMMAND = "/compact";
const TOKENS_BEFORE_COMPACT = unlimited(95_000);
const SESSION_ID_FLAG = "--session-id";
const RESUME_FLAG = "--resume";

// The prompt follows the end of options, so a text that opens with a dash is a prompt and not an option.
const PROMPT_SEPARATOR = "--";

/** The identity of the `node:os` platform and architecture in npm's package suffixes. */
const MUSL_SUFFIX = "-musl";
const PLATFORM_SUFFIXES: Readonly<Record<string, string>> = {
  "linux-x64": "linux-x64",
  "linux-arm64": "linux-arm64",
  "linux-x64-musl": "linux-x64-musl",
  "linux-arm64-musl": "linux-arm64-musl",
  "darwin-x64": "darwin-x64",
  "darwin-arm64": "darwin-arm64",
  "win32-x64": "win32-x64",
  "win32-arm64": "win32-arm64",
};

/** What a finished headless run left: its exit code and both streams. */
interface Finished {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(
  command: string,
  args: readonly string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<Finished> {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => resolve(exitCode));
  });

  return { code, stdout, stderr };
}

/**
 * The version the binary at `path` reports.
 *
 * @throws {Error} the binary exits non-zero on --version, or prints something that is not a version
 */
async function versionOf(path: string): Promise<string> {
  const { code, stdout, stderr } = await run(path, [VERSION_FLAG], process.cwd());
  if (code !== 0) {
    throw new Error(`${path} ${VERSION_FLAG} exited ${code ?? "by signal"}: ${stderr.trim()}`);
  }

  const version = VERSION_LINE.exec(stdout.trim())?.[1];
  if (version === undefined) {
    throw new Error(
      `${path} ${VERSION_FLAG} printed ${JSON.stringify(stdout.trim())}, not a version`,
    );
  }

  return version;
}

/**
 * The `claude` on PATH and the version it reports, or undefined when there is none.
 *
 * @throws {Error} a `claude` is on PATH but fails --version or prints no version
 */
export async function binary(): Promise<Binary | undefined> {
  const path = await which(BINARY_NAME, { nothrow: true });
  if (path === null) return undefined;

  return { path, version: await versionOf(path) };
}

// The wrapper package's own rules (install.cjs, cli-wrapper.cjs): a Linux whose node report names no glibc runs the
// musl build, and a node with no report the glibc one; an x64 node under Rosetta 2 gets the arm64 build, since the
// x64 one needs AVX.
function libcSuffix(): string {
  if (platform() !== "linux") return "";

  const report =
    typeof process.report?.getReport === "function"
      ? (process.report.getReport() as { header?: { glibcVersionRuntime?: string } })
      : undefined;

  return report !== undefined && report.header?.glibcVersionRuntime === undefined
    ? MUSL_SUFFIX
    : "";
}

function cpu(): string {
  if (platform() !== "darwin" || arch() !== "x64") return arch();

  const translated = spawnSync("sysctl", ["-n", "sysctl.proc_translated"], { encoding: "utf8" });

  return translated.stdout?.trim() === "1" ? "arm64" : arch();
}

function platformPackage(): string {
  const key = `${platform()}-${cpu()}${libcSuffix()}`;
  const suffix = PLATFORM_SUFFIXES[key];
  if (suffix === undefined) throw new Error(`${HARNESS_NAME}: no npm platform package for ${key}`);

  return `${PLATFORM_PACKAGE_PREFIX}${suffix}`;
}

async function download(url: string, into: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`${HARNESS_NAME}: ${url} answered ${response.status}`);
  }

  await pipeline(response.body, createWriteStream(into));
}

async function findBinary(dir: string): Promise<string | undefined> {
  for await (const match of glob(BINARY_GLOB, { cwd: dir })) {
    return join(dir, match);
  }

  return undefined;
}

/**
 * The version npm's `latest` tag names for this platform's package, the one `fetchBinary` downloads.
 *
 * @throws {Error} the platform has no package, the registry did not answer, or its answer names no version
 */
export async function latest(): Promise<string> {
  return latestVersion(NPM_REGISTRY, platformPackage());
}

/**
 * Fetches the binary at `version` from npm's platform package into `into`, which the caller owns.
 *
 * @returns the binary under `into` and the version it reports
 * @throws {Error} the platform has no package, the download fails, the tarball holds no binary, or the binary
 *   reports another version than asked
 */
export async function fetchBinary(version: string, into: string): Promise<Binary> {
  const name = platformPackage();
  const bare = name.slice(name.indexOf("/") + 1);
  const tarball = join(into, TARBALL_NAME);
  await mkdir(into, { recursive: true });
  await download(`${NPM_REGISTRY}/${name}/-/${bare}-${version}.tgz`, tarball);
  await extract({ file: tarball, cwd: into });
  await rm(tarball);

  const found = await findBinary(join(into, PACKAGE_DIR));
  if (found === undefined)
    throw new Error(`${HARNESS_NAME}: ${name}@${version} holds no ${BINARY_NAME}`);

  const path = join(into, basename(found));
  await rename(found, path);
  await rm(join(into, PACKAGE_DIR), { recursive: true });
  await chmod(path, EXECUTABLE_MODE);
  const reported = await versionOf(path);
  if (reported !== version) {
    throw new Error(`${HARNESS_NAME}: fetched ${version} but the binary reports ${reported}`);
  }

  return { path, version };
}

// The variable is set only off the default layout, so a default install's run keeps its config file where the
// binary keeps it then, beside the config directory under HOME.
function homeVariables(placement: Placement): Record<string, string> {
  return isDefaultLayout(placement, homeUnder)
    ? { HOME: placement.osHome }
    : { HOME: placement.osHome, [CONFIG_DIR_VARIABLE]: placement.home };
}

/**
 * The environment the binary is spawned with: this process's, the placement's homes over it, and no inherited
 * config directory in the default layout, so the binary reads the directory the writer and the derive use.
 */
export function binaryEnvironment(placement: Placement): NodeJS.ProcessEnv {
  const { [CONFIG_DIR_VARIABLE]: _inherited, ...rest } = process.env;

  return { ...rest, ...homeVariables(placement) };
}

/** Nothing: with the quiet switches set the binary pulls nothing at start. */
export async function seed(_home: string): Promise<void> {}

/**
 * The environment that points the binary at the recorder and the placement's homes, asks for the model, and keeps
 * it quiet.
 */
export async function env(input: EnvInput): Promise<Record<string, string>> {
  const models = Object.fromEntries(PROBE_MODEL_VARIABLES.map((name) => [name, input.model]));

  return {
    ...QUIET_VARIABLES,
    ...models,
    ...homeVariables(input),
    ANTHROPIC_BASE_URL: input.recorderUrl,
    ANTHROPIC_AUTH_TOKEN: AUTH_TOKEN,
  };
}

/** The arguments of one headless turn: a resume when the session exists, a start under the id when it does not. */
export async function turnArgs(
  home: string,
  workspace: string,
  sessionId: string,
  text: string,
): Promise<string[]> {
  const exists = await stat(sessionPath(home, workspace, sessionId)).then(
    (info) => info.isFile(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;

      throw error;
    },
  );

  return [
    ...HEADLESS_ARGS,
    exists ? RESUME_FLAG : SESSION_ID_FLAG,
    sessionId,
    PROMPT_SEPARATOR,
    text,
  ];
}

async function headless(input: ResumeInput): Promise<void> {
  const args = await turnArgs(input.home, input.workspace, input.sessionId, input.text);
  const { code, stdout, stderr } = await run(
    input.binary.path,
    args,
    input.workspace,
    binaryEnvironment(input),
  );
  if (code !== 0) {
    const output = [stderr.trim(), stdout.trim()].filter((text) => text !== "").join("\n");
    throw new Error(
      `${HARNESS_NAME}: exit ${code ?? "by signal"} on session ${input.sessionId}: ${output}`,
    );
  }
}

/** One more user turn on the session, headless, no permission prompts; a missing session starts under its id. */
export async function resume(input: ResumeInput): Promise<void> {
  await headless(input);
}

/** The harness's own compaction over the session: the slash command through a headless turn. */
export async function compact(input: CompactInput): Promise<void> {
  await headless({ ...input, text: COMPACT_COMMAND });
}

/** The reply before a compaction: the harness compacts on its command alone under no limit `env` configures. */
export const tokensBeforeCompact = TOKENS_BEFORE_COMPACT;
