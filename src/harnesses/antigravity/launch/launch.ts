// How agy is started: found on PATH or fetched from the vendor's release manifest into the directory given (the
// download's digest checked, then its archive unpacked from memory), its home left empty, pointed at its endpoint
// through its gateway variables (the URL, the key, which the gateway sends as a bearer token alone, and the headers
// as one JSON object) with its updater off and HOME at its one home, resumed headless, and compacted by the
// `/compact` turn.
//
// agy refuses to resume an id it never saw, so a session the home lacks is first written empty under that id. The
// installer takes no version pin, so `latest` is the version the manifest names and `fetch` serves only that one,
// refusing any other by name.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { extract } from "tar";
import which from "which";
import { driveLines, firstLine, runCollected } from "../../../sandbox/process/util.ts";
import { UnservedVersionError } from "../../../shared/error.ts";
import { EXECUTABLE_MODE } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { tempRootUnder } from "../../../shared/temp.ts";
import type {
  CompactInput,
  ContinuousInput,
  ContinuousProcess,
  EnvInput,
  Launch,
  ResumeInput,
} from "../../contract/harness/harness.ts";
import { unlimited } from "../../contract/harness/harness.ts";
import {
  bearerKey,
  headerJson,
  headerVariable,
  versionRun,
} from "../../contract/harness/launch.ts";
import type { Binary } from "../../contract/records/records.ts";
import { COMPACT_TURN, HARNESS_NAME, homeOf, PROBE_INPUT_TOKENS } from "../harness/records.ts";
import { locate } from "../session/locate.ts";
import { startConversation } from "../session/write.ts";
import { modelLabels } from "./catalog.ts";

const BINARY_NAME = "agy";

/** The switch that keeps agy from updating itself, on every run and on the host's version probe alike (GAPS `quiet`). */
export const QUIET_VARIABLES: Readonly<Record<string, string>> = {
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
};

const ARCHIVE_BINARY_NAME = "antigravity";
const MANIFEST_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const OS_NAMES: Readonly<Record<string, string>> = { linux: "linux", darwin: "darwin" };
const ARCH_NAMES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };
const GATEWAY_WIRE_PROTOCOL = "openai";
const GATEWAY_ROUTE = "/chat/completions";
const GATEWAY_BASE_SUFFIX = "/v1";
const GATEWAY_HEADERS_VARIABLE = "AGY_LLM_GATEWAY_HEADERS";
const PRINT_ARGS = ["--output-format", "json", "--dangerously-skip-permissions"];
// One process fed every turn as a stream-json event on stdin, a result event closing each (the headless page).
const STREAM_ARGS = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--dangerously-skip-permissions",
];
const CONVERSATION_FLAG = "--conversation";
const USER_EVENT = "user";
const RESULT_EVENT = "result";
const SUCCESS_STATUS = "SUCCESS";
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

  await using staging = tempRootUnder(into, "unpack-");
  await extract({ input: bytes, cwd: staging.path, strict: true });
  await rename(join(staging.path, ARCHIVE_BINARY_NAME), path);
  await chmod(path, EXECUTABLE_MODE);

  return path;
}

/**
 * The agy on a PATH-shaped search string, with the version it reports; undefined when none is there. The probe
 * runs on this host, outside any fence, under the quiet switch a run carries.
 *
 * @throws {Error} an agy is there but its --version exits non-zero
 */
export async function binaryOn(searchPath: string): Promise<Binary | undefined> {
  const path = which.sync(BINARY_NAME, { nothrow: true, path: searchPath }) ?? undefined;
  if (path === undefined) return undefined;

  const { code, stdout, stderr } = await versionRun([path], process.cwd(), QUIET_VARIABLES);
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

// agy keeps its store and its app data under HOME alone, so the harness home is the user home.
function homeUnder(userHome: string): string {
  return userHome;
}

// agy pulls nothing at start: a run in an empty home inside the fence completes without a seed.
async function seed(): Promise<void> {}

// agy posts to `/v1/chat/completions` relative to the gateway URL, or to `/chat/completions` when the URL ends with
// `/v1` (Google's deploy page), so an OpenAI base ending in `/v1` goes as given. Any other base takes its
// `/chat/completions` route and a `#`: what agy appends falls in the fragment (GAPS `gateway-url`).
function providerBase(base: string): string {
  if (base.endsWith(GATEWAY_BASE_SUFFIX)) return base;

  return `${base}${GATEWAY_ROUTE}#`;
}

// The gateway list names the string as given: an id agy labels it shows under Google's own label, and a label
// handed back is a name agy does not know, sent as the body's model; the build and the request path resolve a
// label to its id before any run (`modelUnder`), the profile stored and read under the id (GAPS `model-labels`).
// The headers go as the JSON object Google documents beside
// `KEY: VALUE` pairs separated by commas or line breaks, since the object keeps a comma inside a value (GAPS
// `gateway-headers`). The plug-in configures no compaction window, so the probe's window is not read.
async function env(input: EnvInput): Promise<Record<string, string>> {
  const { endpoint } = input;

  return {
    HOME: homeOf(input),
    AGY_LLM_GATEWAY_URL: providerBase(endpoint.url),
    AGY_LLM_GATEWAY_API_KEY: bearerKey(HARNESS_NAME, endpoint),
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: GATEWAY_WIRE_PROTOCOL,
    AGY_LLM_GATEWAY_MODELS: input.model,
    ...QUIET_VARIABLES,
    ...headerVariable(endpoint, GATEWAY_HEADERS_VARIABLE, headerJson),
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
    startConversation(input.sessionId, {
      home,
      userHome: input.userHome,
      workspace: input.workspace,
    });
  }

  await printTurn(input.binary, home, input.workspace, input.sessionId, input.text);
}

// agy compacts a conversation when told `/compact` as a turn, headless included.
async function compact(input: CompactInput): Promise<void> {
  await printTurn(input.binary, homeOf(input), input.workspace, input.sessionId, COMPACT_TURN);
}

/** The arguments of the one process that takes every turn of the conversation `sessionId`: the stream switches and the id. */
export function continuousArgs(sessionId: string): string[] {
  return [...STREAM_ARGS, CONVERSATION_FLAG, sessionId];
}

// The result event a stdout line carries, closing a turn, or nothing for any other line.
function resultEventOf(line: string): JsonObject | undefined {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isJsonObject(event) || event.event !== RESULT_EVENT || !isJsonObject(event.result)) {
    return undefined;
  }

  return event.result;
}

// A result's error as the refusal quotes it: a string as it is, any other value as JSON, nothing for none.
function detailOf(error: unknown): string {
  if (error === undefined || error === "") return "";

  return `: ${typeof error === "string" ? error : JSON.stringify(error)}`;
}

/**
 * One headless process on the conversation `sessionId`, started empty where the home lacks it, fed every user turn
 * as a stream-json event as a person types them (the headless page): the process the continuous history is measured
 * on (GAPS `continuous-history`, measured on 1.6.7 inside the fence). A turn whose result is not a success is
 * reported before the next is typed.
 */
export async function continuous(input: ContinuousInput): Promise<ContinuousProcess> {
  const home = homeOf(input);
  if (!existsSync(locate(home, input.sessionId))) {
    startConversation(input.sessionId, {
      home,
      userHome: input.userHome,
      workspace: input.workspace,
    });
  }

  const child = driveLines([input.binary.path, ...continuousArgs(input.sessionId)], {
    cwd: input.workspace,
    env: { ...process.env, HOME: home },
  });

  return {
    async turn(text) {
      const line = await child.ask(
        JSON.stringify({ event: USER_EVENT, message: { content: text } }),
        (candidate) => resultEventOf(candidate) !== undefined,
      );
      const result = resultEventOf(line);
      if (result?.status !== SUCCESS_STATUS) {
        throw new Error(
          `agy --conversation ${input.sessionId} ended a turn with status ${String(result?.status ?? "none")}${detailOf(result?.error)}`,
        );
      }
    },
    close: () => child.close(),
    kill: () => child.kill(),
  };
}

/** The launch half of the plug-in. */
export const launch: Launch = {
  binary,
  latest,
  fetch: fetchBinary,
  fetchDigest: undefined,
  homeUnder,
  seed,
  providerBase,
  env,
  configuredPaths: () => [],
  modelLabels,
  resume,
  compact,
  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
  probeWindow: undefined,
  compactionAsksAgain: false,
  keyHeaders: ["authorization"],
};
