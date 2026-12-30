// How agy is started: found on PATH or fetched from the vendor's release manifest into the directory given (the
// download's digest checked, then its archive unpacked from memory), its home left empty, pointed at the recorder
// through its gateway variables with its updater off and HOME at its one home, resumed headless, and compacted by
// the `/compact` turn.
//
// agy refuses to resume an id it never saw, so a session the home lacks is first written empty under that id. The
// installer takes no version pin, so `latest` is the version the manifest names and `fetch` serves only that one,
// refusing any other by name.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { extract } from "tar";
import which from "which";
import { firstLine, runCollected } from "../../../sandbox/process/util.ts";
import { UnservedVersionError } from "../../../shared/error.ts";
import { EXECUTABLE_MODE } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type {
  Binary,
  CompactInput,
  EnvInput,
  Launch,
  ResumeInput,
} from "../../contract/records.ts";
import { unlimited } from "../../contract/records.ts";
import { homeOf, modelIdOf, PROBE_INPUT_TOKENS } from "../harness/records.ts";
import { locate } from "../session/locate.ts";
import { startConversation } from "../session/write.ts";

const BINARY_NAME = "agy";
const ARCHIVE_BINARY_NAME = "antigravity";
const MANIFEST_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const OS_NAMES: Readonly<Record<string, string>> = { linux: "linux", darwin: "darwin" };
const ARCH_NAMES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };
const GATEWAY_WIRE_PROTOCOL = "openai";
const GATEWAY_API_KEY = "verbatim";
const PRINT_ARGS = ["--output-format", "json", "--dangerously-skip-permissions"];
const COMPACT_COMMAND = "/compact";
const TOKENS_BEFORE_COMPACT = unlimited(PROBE_INPUT_TOKENS);

interface Manifest {
  readonly version: string;
  readonly url: string;
  readonly sha512: string;
}

function platform(): string {
  const os = OS_NAMES[process.platform];
  const arch = ARCH_NAMES[process.arch];
  if (os === undefined || arch === undefined) {
    throw new Error(`agy has no build for ${process.platform} ${process.arch}`);
  }

  return `${os}_${arch}`;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);

  return response.json();
}

async function fetchBytes(url: string, sha512: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);

  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha512").update(bytes).digest("hex");
  if (digest !== sha512)
    throw new Error(`${url}: sha512 ${digest} is not the manifest's ${sha512}`);

  return bytes;
}

function isManifest(value: unknown): value is Manifest {
  if (!isJsonObject(value)) return false;

  const { version, url, sha512 } = value;

  // An empty field is a malformed manifest, never a version offered: the installer refuses an empty url or sha512,
  // and an empty version would name nothing to judge a pin against.
  return [version, url, sha512].every((field) => typeof field === "string" && field !== "");
}

// The archive unpacks from memory in a folder of its own under `into`, removed on every path, and only the binary
// moves out; a bare download is the binary itself.
async function unpack(bytes: Buffer, url: string, into: string): Promise<string> {
  const path = join(into, BINARY_NAME);
  if (!url.endsWith(".tar.gz")) {
    await writeFile(path, bytes);
    await chmod(path, EXECUTABLE_MODE);

    return path;
  }

  const staging = await mkdtemp(join(into, "unpack-"));
  try {
    await extract({ input: bytes, cwd: staging, strict: true });
    await rename(join(staging, ARCHIVE_BINARY_NAME), path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await chmod(path, EXECUTABLE_MODE);

  return path;
}

/**
 * The agy on a PATH-shaped search string, with the version it reports; undefined when none is there.
 *
 * @throws {Error} an agy is there but its --version exits non-zero
 */
export async function binaryOn(searchPath: string): Promise<Binary | undefined> {
  const path = which.sync(BINARY_NAME, { nothrow: true, path: searchPath }) ?? undefined;
  if (path === undefined) return undefined;

  const { code, stdout, stderr } = await runCollected([path, "--version"], {
    cwd: process.cwd(),
    env: process.env,
  });
  if (code !== 0) throw new Error(`${path} --version exited ${code}: ${stderr.trim()}`);

  return { path, version: stdout.trim() };
}

async function binary(): Promise<Binary | undefined> {
  return binaryOn(process.env.PATH ?? "");
}

async function readManifest(manifestUrl: string): Promise<Manifest> {
  const manifest = await fetchJson(manifestUrl);
  if (!isManifest(manifest)) throw new Error(`${manifestUrl}: no version, url, and sha512`);

  return manifest;
}

/**
 * The version the manifest at `manifestUrl` names, the one release it serves. `launch.latest` is this at the
 * vendor's manifest; the URL is a parameter so a test can serve a manifest of its own.
 *
 * @throws {Error} the manifest is unreachable or malformed
 */
export async function latestRelease(manifestUrl: string): Promise<string> {
  return (await readManifest(manifestUrl)).version;
}

/**
 * The agy binary the manifest at `manifestUrl` names, written under `into`; the manifest names one version, so any
 * other is refused by name. `launch.fetch` is this at the vendor's manifest; the URL is a parameter so a test can
 * serve a manifest of its own.
 *
 * @throws {UnservedVersionError} the manifest names another version than `version`
 * @throws {Error} the manifest is unreachable or malformed, or the download's sha512 differs from the manifest's
 */
export async function fetchRelease(
  manifestUrl: string,
  version: string,
  into: string,
): Promise<Binary> {
  const manifest = await readManifest(manifestUrl);
  if (manifest.version !== version) {
    throw new UnservedVersionError(
      `agy ${version} cannot be fetched: the installer pins no version and offers only ${manifest.version}`,
      version,
      manifest.version,
    );
  }

  await mkdir(into, { recursive: true });
  const path = await unpack(await fetchBytes(manifest.url, manifest.sha512), manifest.url, into);

  return { path, version };
}

function manifestUrl(): string {
  return `${MANIFEST_BASE_URL}/${platform()}.json`;
}

async function latest(): Promise<string> {
  return latestRelease(manifestUrl());
}

async function fetchBinary(version: string, into: string): Promise<Binary> {
  return fetchRelease(manifestUrl(), version, into);
}

// agy keeps its store and its app data under HOME alone, so the harness home is the OS home.
function homeUnder(osHome: string): string {
  return osHome;
}

// agy pulls nothing at start: a run in an empty home inside the fence completes without a seed.
async function seed(): Promise<void> {}

// The gateway list names the id under a measured label (GAPS `model-labels`): a label handed back is a name agy does
// not know, stored under a hash placeholder and sent as the body's model.
async function env(input: EnvInput): Promise<Record<string, string>> {
  return {
    HOME: homeOf(input),
    AGY_LLM_GATEWAY_URL: input.recorderUrl,
    AGY_LLM_GATEWAY_API_KEY: GATEWAY_API_KEY,
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: GATEWAY_WIRE_PROTOCOL,
    AGY_LLM_GATEWAY_MODELS: modelIdOf(input.model),
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
}

// One headless turn on a conversation: agy prints one JSON result; anything else is refused without echoing it,
// a failed exit by its code and stderr's first line.
async function printTurn(
  binary: Binary,
  home: string,
  workspace: string,
  sessionId: string,
  text: string,
): Promise<void> {
  const args = [...PRINT_ARGS, "--conversation", sessionId, "-p", text];
  const { code, stdout, stderr } = await runCollected([binary.path, ...args], {
    cwd: workspace,
    env: { ...process.env, HOME: home },
  });
  if (code !== 0) {
    throw new Error(`agy --conversation ${sessionId} exited ${code}: ${firstLine(stderr)}`);
  }

  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw new Error(`agy --conversation ${sessionId} printed no JSON result`);
  }
  if (!isJsonObject(result) || result.status !== "SUCCESS") {
    const status =
      isJsonObject(result) && typeof result.status === "string" ? result.status : "none";
    throw new Error(`agy --conversation ${sessionId} ended with status ${status}`);
  }
}

async function resume(input: ResumeInput): Promise<void> {
  const home = homeOf(input);
  if (!existsSync(locate(home, input.sessionId))) {
    startConversation(input.sessionId, { home, workspace: input.workspace });
  }

  await printTurn(input.binary, home, input.workspace, input.sessionId, input.text);
}

// agy compacts a conversation when told `/compact` as a turn, headless included.
async function compact(input: CompactInput): Promise<void> {
  await printTurn(input.binary, homeOf(input), input.workspace, input.sessionId, COMPACT_COMMAND);
}

/** The launch half of the plug-in. */
export const launch: Launch = {
  binary,
  latest,
  fetch: fetchBinary,
  homeUnder,
  seed,
  env,
  resume,
  compact,
  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
};
