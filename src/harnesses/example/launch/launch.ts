// How the example harness is launched. A fetched launcher runs the same script under the version it was fetched
// as, since every version of the example behaves the same, and the newest release is the shipped script's version.
// The flags go to the script in their `--flag=value` form, so a turn that starts with a dash stays a value.

import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { findShippedScript, runCollected, shippedScript } from "../../../sandbox/process/util.ts";
import type {
  Binary,
  CompactInput,
  EnvInput,
  Launch,
  ResumeInput,
} from "../../contract/records.ts";
import { parseHarnessRef, unlimited } from "../../contract/records.ts";
import {
  ENDPOINT_VAR,
  EXAMPLE_NAME,
  EXAMPLE_SCRIPT,
  EXAMPLE_VERSION,
  MODEL_VAR,
} from "../harness/records.ts";
import { locate } from "../session/locate.ts";

const VERSION_FLAG = "--version";
const TOKENS_BEFORE_COMPACT = unlimited(1200);
const MODULE_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  [".ts", ".mts"],
  [".js", ".mjs"],
]);

function launcherFor(script: string, version: string): string {
  const url = JSON.stringify(pathToFileURL(script).href);
  const call = `main(process.argv.slice(2), process.env, process.cwd(), ${JSON.stringify(version)})`;

  return `import { main } from ${url};\n\nawait ${call};\n`;
}

function launcherName(script: string): string {
  const extension = extname(script);

  return `${basename(script, extension)}${MODULE_EXTENSIONS.get(extension) ?? ".mjs"}`;
}

async function reportedVersion(path: string): Promise<string> {
  const result = await runCollected([process.execPath, path, VERSION_FLAG], {
    cwd: dirname(path),
    env: process.env,
  });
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
  const source = shippedScript(EXAMPLE_SCRIPT);
  const path = join(into, launcherName(source));
  await mkdir(into, { recursive: true });
  await writeFile(path, launcherFor(source, version));

  return { path, version };
}

// The example keeps its sessions under a home shaped like the OS home, so that is where it lives by default.
function homeUnder(osHome: string): string {
  return osHome;
}

async function seed(): Promise<void> {}

async function env(input: EnvInput): Promise<Record<string, string>> {
  return { [ENDPOINT_VAR]: input.recorderUrl, [MODEL_VAR]: input.model };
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
  if (result.code !== 0) throw new Error(`the example script exited ${result.code}`);
}

async function resume(input: ResumeInput): Promise<void> {
  const session = locate(input.home, input.sessionId);
  await runBinary(input.binary, input.workspace, [`--session=${session}`, `--text=${input.text}`]);
}

async function compact(input: CompactInput): Promise<void> {
  const session = locate(input.home, input.sessionId);
  await runBinary(input.binary, input.workspace, [`--session=${session}`, "--compact"]);
}

/** The example's launch group. */
export const launch: Launch = {
  binary,
  latest,
  fetch,
  homeUnder,
  seed,
  env,
  resume,
  compact,
  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
};
