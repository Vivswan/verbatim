// How the example harness is launched. A fetched launcher runs the same script under the version it was fetched
// as, since every version of the example behaves the same, and the newest release is the shipped script's version;
// the script sits beside the launcher as a program of its own, so the folder runs wherever it is mounted. The flags
// go to the script in their `--flag=value` form, so a turn that starts with a dash stays a value.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { identity } from "es-toolkit";
import { outputFile } from "fs-extra/esm";
import { KEY_HEADERS } from "../../../request/records.ts";
import {
  driveLines,
  findShippedScript,
  lastLine,
  runCollected,
  shippedCopy,
} from "../../../sandbox/process/util.ts";
import type {
  CompactInput,
  ContinuousInput,
  ContinuousProcess,
  EnvInput,
  Launch,
  ResumeInput,
} from "../../contract/harness/harness.ts";
import { unlimited } from "../../contract/harness/harness.ts";
import { headerJson, headerVariable, versionRun } from "../../contract/harness/launch.ts";
import type { Binary } from "../../contract/records/records.ts";
import { parseHarnessRef } from "../../contract/records/records.ts";
import {
  ENDPOINT_VAR,
  EXAMPLE_NAME,
  EXAMPLE_SCRIPT,
  EXAMPLE_VERSION,
  HEADERS_VAR,
  KEY_HEADER_VAR,
  KEY_VAR,
  MODEL_VAR,
  type OutputMode,
} from "../harness/records.ts";
import { locate } from "../session/locate.ts";

const VERSION_FLAG = "--version";
// The script's program beside a launcher, named .mjs so a package.json above the cache cannot read it as CommonJS.
const PROGRAM_COPY = "program.mjs";
// How a checkout's script becomes a program of its own: bun's bundler, node's target, every import inlined, as the
// package's own build runs it (scripts/bundle_entries.ts); a checkout is developed with bun, so bun is on its PATH.
const BUNDLE_FLAGS = ["build", "--target=node", "--format=esm"];
const TOKENS_BEFORE_COMPACT = unlimited(1200);
// The launcher, named after the script, .mjs for the same reason as the program beside it.
const LAUNCHER = `${basename(EXAMPLE_SCRIPT)}.mjs`;
// The script appends `/v1/messages` itself, the Anthropic convention, so the knob takes the base.
const providerBase: Launch["providerBase"] = identity;

function launcherFor(version: string): string {
  const call = `program(process.argv.slice(2), process.env, process.cwd(), ${JSON.stringify(version)})`;

  return `import { program } from "./${PROGRAM_COPY}";\n\nawait ${call};\n`;
}

// The script as a program of its own: the package's bundle as shipped, a checkout's source bundled by bun, since
// script.ts imports the tree around it and a container mounts the folder alone; with no outfile bun prints the one
// entry's bundle on stdout, the same bytes it would write.
async function programBytes(): Promise<Buffer> {
  const shipped = shippedCopy(EXAMPLE_SCRIPT);
  if (shipped.bundled) return readFile(shipped.path);

  const built = await runCollected(["bun", ...BUNDLE_FLAGS, shipped.path], {
    cwd: dirname(shipped.path),
    env: process.env,
  });
  if (built.code !== 0) {
    throw new Error(`bun build of ${shipped.path} exited ${built.code}: ${built.stderr.trim()}`);
  }

  return Buffer.from(built.stdout);
}

// Every version runs the one shipped program, so the version pins nothing of what `fetch` writes: the cache keys
// the fetched folder by this digest beside the version (README.md, the cache's `binaries/` folder) and fetches
// again once the program or the launcher changed, where a folder fetched earlier would run the old program.
async function fetchDigest(version: string): Promise<string> {
  const hash = createHash("sha256");
  // Each part behind its byte count, as the rules digest frames its files (contract/harness/rules.ts).
  for (const part of [Buffer.from(launcherFor(version)), await programBytes()]) {
    hash.update(`${part.length}\n`);
    hash.update(part);
  }

  return `sha256:${hash.digest("hex")}`;
}

async function reportedVersion(path: string): Promise<string> {
  const result = await versionRun([process.execPath, path], dirname(path));
  if (result.code !== 0) throw new Error(`${path} ${VERSION_FLAG} exited ${result.code}`);

  return result.stdout.trim();
}

async function binary(): Promise<Binary | undefined> {
  const path = findShippedScript(EXAMPLE_SCRIPT);
  if (path === undefined) return undefined;

  return { path, version: await reportedVersion(path) };
}

async function latest(): Promise<string> {
  return EXAMPLE_VERSION;
}

// The version is held to the reference grammar, since the launcher repeats it and the profile is named by it.
async function fetch(version: string, into: string): Promise<Binary> {
  parseHarnessRef(`${EXAMPLE_NAME}@${version}`);
  await outputFile(join(into, PROGRAM_COPY), await programBytes());
  const path = join(into, LAUNCHER);
  await outputFile(path, launcherFor(version));

  return { path, version };
}

// The example keeps its sessions under a home shaped like the user home, so that is where it lives by default.
function homeUnder(userHome: string): string {
  return userHome;
}

async function seed(): Promise<void> {}

// The example configures no compaction window, so the probe's window is not read.
async function env(input: EnvInput): Promise<Record<string, string>> {
  const { endpoint } = input;

  return {
    [ENDPOINT_VAR]: providerBase(endpoint.url, input.model),
    [MODEL_VAR]: input.model,
    [KEY_VAR]: endpoint.key,
    [KEY_HEADER_VAR]: endpoint.keyHeader,
    ...headerVariable(endpoint, HEADERS_VAR, headerJson),
  };
}

async function runBinary(
  binary: Binary,
  workspace: string,
  args: readonly string[],
): Promise<void> {
  const argv = [process.execPath, binary.path, ...args];
  const result = await runCollected(argv, { cwd: workspace, env: process.env });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.code !== 0) {
    // The script's last line is its reason, which a live turn's failure reports (`failureLine`).
    const reason = lastLine(result.stderr);
    throw new Error(
      `the example script exited ${result.code}${reason === "" ? "" : `: ${reason}`}`,
    );
  }
}

/**
 * One user turn on the session, the script run in `output` mode: `json`, as `resume` drives it, or `text`, where
 * the script's settings report reaches stderr for the settings spec's `report`; the request is the same.
 */
export async function userTurn(input: ResumeInput, output: OutputMode): Promise<void> {
  const session = locate(input.home, input.sessionId);
  await runBinary(input.binary, input.workspace, [
    `--session=${session}`,
    `--text=${input.text}`,
    `--output=${output}`,
  ]);
}

async function resume(input: ResumeInput): Promise<void> {
  await userTurn(input, "json");
}

async function compact(input: CompactInput): Promise<void> {
  const session = locate(input.home, input.sessionId);
  await runBinary(input.binary, input.workspace, [`--session=${session}`, "--compact"]);
}

// The script's `done` after each turn it took.
const TURN_DONE = "done";

/** One script process fed every user turn, each JSON-encoded on its own line as `--turns` reads them (a text with newlines stays one turn); the process the continuous history is measured on. */
export async function continuous(input: ContinuousInput): Promise<ContinuousProcess> {
  const session = locate(input.home, input.sessionId);
  const child = driveLines(
    [process.execPath, input.binary.path, `--session=${session}`, "--turns"],
    { cwd: input.workspace, env: process.env },
  );

  return {
    async turn(text) {
      await child.ask(JSON.stringify(text), (line) => line === TURN_DONE);
    },
    close: () => child.close(),
    kill: () => child.kill(),
  };
}

/** The example's launch group. */
export const launch: Launch = {
  binary,
  latest,
  fetch,
  fetchDigest,
  homeUnder,
  seed,
  providerBase,
  env,
  configuredPaths: () => [],
  resume,
  compact,
  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
  probeWindow: undefined,
  compactionAsksAgain: false,
  keyHeaders: KEY_HEADERS,
};
