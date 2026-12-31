// How Claude Code is started: found on PATH or fetched from npm, pointed at its endpoint (the recorder, or a real
// provider) through its environment, and driven headless through `claude -p`. Nothing is seeded: with the quiet switches below the binary pulls nothing
// at start, which the fenced probe showed.
//
// The platform package on npm holds the binary; the wrapper package only holds a launcher, so the fetch takes the
// platform package directly, and `latest` is the version its `latest` tag names.

import { readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { identity, pick } from "es-toolkit";
import { KEY_HEADERS, type KeyHeader } from "../../../request/records.ts";
import { driveLines, runCollected } from "../../../sandbox/process/util.ts";
import { isFile, isFileSync, isMissing, within } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, jsonFileOf, loadedJson } from "../../../shared/json.ts";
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
  configuredRebind,
  headerLines,
  hostPlatform,
  npmLaunch,
} from "../../contract/harness/launch.ts";
import type { Endpoint, Placement, Rebind, Roots } from "../../contract/records/records.ts";
import { isDefaultLayout } from "../../contract/records/records.ts";
import { CONFIG_DIR_VARIABLE, HARNESS_NAME, homeUnder, SETTINGS_FILE } from "../harness/records.ts";
import { sessionPath } from "../session/locate.ts";
import { firstChainRow, lastRowEffort, readRows } from "../store/rows.ts";

const BINARY_NAME = "claude";
const PLATFORM_PACKAGE_PREFIX = "@anthropic-ai/claude-code-";
const VERSION_LINE = /^(\d+\.\d+\.\d+\S*)/;
const MODEL_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
];
/** The switches that keep the binary from its own traffic (the env-vars page), set on every run and on the host's version probe alike. */
export const QUIET_VARIABLES: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
  DO_NOT_TRACK: "1",
};

// The harness's undocumented sandbox marker: under it bypassPermissions runs as root (anthropics/claude-code#110770).
const SANDBOX_MARKER: Readonly<Record<string, string>> = { IS_SANDBOX: "1" };

const BASE_URL_VARIABLE = "ANTHROPIC_BASE_URL";
const API_KEY_VARIABLE = "ANTHROPIC_API_KEY";
const AUTH_TOKEN_VARIABLE = "ANTHROPIC_AUTH_TOKEN";
const TEMP_VARIABLE = "CLAUDE_CODE_TMPDIR";
const CUSTOM_HEADERS_VARIABLE = "ANTHROPIC_CUSTOM_HEADERS";
// The binary sends ANTHROPIC_API_KEY as x-api-key and ANTHROPIC_AUTH_TOKEN as a bearer token, so the endpoint's form
// fills one and the other is pinned empty, which the binary reads as unset (measured in the fence on 2.1.358), so a
// settings file's value never fills it.
const KEY_VARIABLES: Readonly<Record<KeyHeader, string>> = {
  "x-api-key": API_KEY_VARIABLE,
  authorization: AUTH_TOKEN_VARIABLE,
};
const CONNECTION_VARIABLES = [
  BASE_URL_VARIABLE,
  ...Object.values(KEY_VARIABLES),
  CUSTOM_HEADERS_VARIABLE,
];
const SETTINGS_FLAG = "--settings";
// The automount root under which the errors page says the harness refuses a working directory without looking it
// up (`/net/<host>`), a link reaching one included, but for one under the same host's automount it was launched
// from; the walk halts on every path under it.
const AUTOMOUNT_ROOT = "/net";

// The pinned variables whose values are the run's own, not fixed words: the launch pins them on every turn, so a
// settings file's value for one never reaches the run.
const PINNED_TO_THE_RUN = [...CONNECTION_VARIABLES, TEMP_VARIABLE] as const;

/** The binary appends `/v1/messages` to its base URL, the Anthropic convention, so the knob takes the base itself. */
export const providerBase: Launch["providerBase"] = identity;
// What `--settings` pins on every turn; the model variables stay a file's to move, which the request reader judges by name.
const PINNED_VARIABLES = [
  ...Object.keys(QUIET_VARIABLES),
  ...Object.keys(SANDBOX_MARKER),
  ...PINNED_TO_THE_RUN,
];

const MANAGED_SETTINGS_FILE = "managed-settings.json";
const MANAGED_SETTINGS_DIR = "managed-settings.d";

// The system directory the binary reads managed settings from, by platform (https://code.claude.com/docs/en/managed-settings).
const MANAGED_SETTINGS_ROOTS: Readonly<Record<string, string>> = {
  darwin: "/Library/Application Support/ClaudeCode",
  linux: "/etc/claude-code",
  win32: "C:\\Program Files\\ClaudeCode",
};

// The variable the binary takes its entrypoint from, into the billing header, the user_id member and the user-agent
// alike (GAPS `launcher-owned`): set to the written session's own, so a resume sends what the session's rows carry.
const ENTRYPOINT_VARIABLE = "CLAUDE_CODE_ENTRYPOINT";

const PERMISSION_ARGS = [
  "-p",
  "--permission-mode",
  "bypassPermissions",
  "--permission-prompts",
  "none",
];
// What each output mode adds to the permission args: json prints the result as one object; text leaves the pair
// out, so the binary prints its reply and its own report of a laid settings file reaches stderr, which json keeps.
const OUTPUT_ARGS: Readonly<Record<HeadlessOutput, readonly string[]>> = {
  json: ["--output-format", "json"],
  text: [],
};
// One headless process fed every turn: a user message per line of stream-json in, stream-json events out (which
// --verbose unlocks), the turn done at its `result` event.
const STREAM_ARGS = [
  ...PERMISSION_ARGS,
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
];
const RESULT_EVENT = "result";
const EFFORT_FLAG = "--effort";
const COMPACT_COMMAND = "/compact";
const TOKENS_BEFORE_COMPACT = unlimited(95_000);
const SESSION_ID_FLAG = "--session-id";
const RESUME_FLAG = "--resume";

// The prompt follows the end of options, so a text that opens with a dash is a prompt and not an option.
const PROMPT_SEPARATOR = "--";

/** The platforms npm's package suffixes name, the host's own spelling. */
const PLATFORM_SUFFIXES: ReadonlySet<string> = new Set([
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "win32-arm64",
]);

/** How a headless turn prints: `json`, the result as one object; `text`, the reply as the binary spells it, its settings report on stderr. */
export type HeadlessOutput = "json" | "text";

// The platform package holds the binary somewhere under its top, found by name: only linux-x64's layout was seen.
function platformPackage(): { name: string } {
  const suffix = hostPlatform();
  if (!PLATFORM_SUFFIXES.has(suffix)) {
    throw new Error(`${HARNESS_NAME}: no npm platform package for ${suffix}`);
  }

  return { name: `${PLATFORM_PACKAGE_PREFIX}${suffix}` };
}

/** The installed `claude`, npm's `latest` for this platform's package, and the fetch of a version. */
export const {
  binary,
  latest,
  fetch: fetchBinary,
  fetchDigest,
} = npmLaunch({
  binary: BINARY_NAME,
  versionLine: VERSION_LINE,
  platform: platformPackage,
  // The version probe runs on this host, outside any fence, under the quiet switches a run carries.
  versionEnv: () => QUIET_VARIABLES,
});

// The variable is set only off the default layout, so a default install's run keeps its config file where the
// binary keeps it then, beside the config directory under HOME.
function homeVariables(placement: Roots): Record<string, string> {
  return isDefaultLayout(placement, homeUnder)
    ? { HOME: placement.userHome }
    : { HOME: placement.userHome, [CONFIG_DIR_VARIABLE]: placement.home };
}

/**
 * The environment the binary is spawned with: this process's, the placement's homes over it, and no inherited
 * config directory in the default layout, so the binary reads the directory the writer and the derive use.
 */
export function binaryEnvironment(placement: Roots): NodeJS.ProcessEnv {
  const { [CONFIG_DIR_VARIABLE]: _inherited, ...rest } = process.env;

  return { ...rest, ...homeVariables(placement) };
}

/** Nothing: with the quiet switches set the binary pulls nothing at start. */
export async function seed(_home: string): Promise<void> {}

// The directory's JSON files as the binary merges them: alphabetical, hidden names and entries that are no regular
// file skipped; none for a missing directory.
function managedDirectoryFiles(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }

  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .sort()
    .map((name) => join(dir, name))
    .filter((path) => isFileSync(path));
}

// The managed settings files the binary reads under `root`: the file, then the directory's; none off a platform without one.
function managedSettingsFiles(root: string | undefined): string[] {
  if (root === undefined) return [];

  return [
    join(root, MANAGED_SETTINGS_FILE),
    ...managedDirectoryFiles(join(root, MANAGED_SETTINGS_DIR)),
  ];
}

/**
 * Refuses a managed settings file under `root` whose `env` block sets a connection variable: a managed file sits
 * above `--settings` (https://code.claude.com/docs/en/settings#settings-precedence), so no pin keeps the run on its
 * endpoint.
 *
 * @throws {Error} a managed file sets a connection variable (`CONNECTION_VARIABLES`: the base URL, either key
 *   variable, or the custom headers), named with the file, or cannot be read as a JSON object
 */
export function refuseManagedConnection(root: string | undefined): void {
  for (const file of managedSettingsFiles(root)) {
    const env = jsonFileOf(file)?.env;
    if (!isJsonObject(env)) continue;

    const set = CONNECTION_VARIABLES.find((name) => env[name] !== undefined);
    if (set !== undefined) {
      throw new Error(
        `${file} sets ${set}, which outranks the launcher's ${SETTINGS_FLAG}, so the fenced run would leave its endpoint`,
      );
    }
  }
}

// Both key variables, the endpoint's form filling one and the other empty, so the `--settings` pin holds both.
function keyVariables(endpoint: Endpoint): Record<string, string> {
  return Object.fromEntries(
    KEY_HEADERS.map((form) => [
      KEY_VARIABLES[form],
      form === endpoint.keyHeader ? endpoint.key : "",
    ]),
  );
}

// The binary reads its extra headers as `Name: Value` lines, newline-separated, so a repeated name goes as one
// line with its values joined.
function customHeaderLines(endpoint: Endpoint): string {
  return Object.entries(headerLines(endpoint))
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
}

// The entrypoint the session's first chain row carries, the row the derive reads too (a later row may carry
// another, a session resumed through another surface); none where the session is not written yet (a start under
// the id), so the binary's own headless default stands. The rows stream by, and the first chain row ends the read.
async function storedEntrypoint(path: string): Promise<string | undefined> {
  if (!(await isFile(path))) return undefined;

  for await (const { row } of readRows(path)) {
    const first = firstChainRow([row]);
    if (first !== undefined) return first.entrypoint;
  }

  return undefined;
}

// The user file as the harness's own `-p` run reads it: one that is not a JSON object is skipped and the run goes
// on (the settings page); one it cannot read is taken as skipped too, unmeasured (the gaps row); the derive refuses
// such a file by its path on its own side.
function skippableSettings(file: string): JsonObject | undefined {
  return loadedJson(file, file, () => true);
}

// Whether a path lies under the automount root, where no name is looked up: the walk halts there and the launch
// binds nothing, as the harness refuses such a working directory without looking it up (the errors page).
function underAutomount(path: string): boolean {
  return within(AUTOMOUNT_ROOT, path);
}

/**
 * The additional working directories the user settings file names by absolute path, each as the harness lists it
 * (GAPS `settings-files`): the one field a fenced run must see as the file names it, read with no schema over the
 * rest of the file, and laid in the fence where the harness would read them, never under the automount root. A
 * relative entry, a value that is no string, a file at the path, a missing path, and a file the harness's own run
 * skips are none.
 */
export function configuredPaths(placement: Placement): readonly Rebind[] {
  const permissions = skippableSettings(join(placement.home, SETTINGS_FILE))?.permissions;
  const directories = isJsonObject(permissions) ? permissions.additionalDirectories : undefined;
  if (!Array.isArray(directories)) return [];

  return directories.flatMap((entry) =>
    typeof entry === "string" && isAbsolute(entry)
      ? (configuredRebind(placement, entry, ["directory"], underAutomount) ?? [])
      : [],
  );
}

/**
 * Refuses a managed settings file under `root` whose `env` block sets the binary's temp directory: a managed file
 * sits above `--settings`, so the pin would not hold and the binary's scratch would leave the sandbox. A user or
 * project file setting it is outranked by the pin (measured in the fence on 2.1.353: without the pin, the user
 * file's value won over the environment and the project file's was ignored).
 *
 * @throws {Error} a managed file sets CLAUDE_CODE_TMPDIR, named with the file, or cannot be read as a JSON object
 */
export function refuseManagedTemp(root: string | undefined): void {
  for (const file of managedSettingsFiles(root)) {
    const env = jsonFileOf(file)?.env;
    if (isJsonObject(env) && env[TEMP_VARIABLE] !== undefined) {
      throw new Error(
        `${file} sets ${TEMP_VARIABLE}, which outranks the launcher's ${SETTINGS_FLAG}, so the run's scratch would leave the sandbox`,
      );
    }
  }
}

/**
 * The environment that points the binary at the endpoint and the placement's homes, asks for the model, carries the
 * key in the variable its header form names and the endpoint's header lines (empty when it carries none, so the
 * `--settings` pin holds the variable against a settings file's line; measured in the fence on 2.1.358), keeps it
 * quiet, puts its temp directory under the sandbox's, and hands it the written session's entrypoint where the home
 * holds the session. The plug-in sets no compaction window (CLAUDE_CODE_AUTO_COMPACT_WINDOW stays unset), so the
 * probe's window is not read.
 *
 * @throws {Error} a managed settings file on this machine sets a connection variable or the temp directory
 */
export async function env(input: EnvInput): Promise<Record<string, string>> {
  const managedRoot = MANAGED_SETTINGS_ROOTS[process.platform];
  refuseManagedConnection(managedRoot);
  refuseManagedTemp(managedRoot);
  const { endpoint } = input;
  const models = Object.fromEntries(MODEL_VARIABLES.map((name) => [name, input.model]));
  const entrypoint = await storedEntrypoint(
    sessionPath(input.home, input.workspace, input.sessionId),
  );

  return {
    ...QUIET_VARIABLES,
    ...SANDBOX_MARKER,
    ...models,
    ...homeVariables(input),
    [BASE_URL_VARIABLE]: providerBase(endpoint.url, input.model),
    ...keyVariables(endpoint),
    [CUSTOM_HEADERS_VARIABLE]: customHeaderLines(endpoint),
    // The binary's own temp directory (`claude-<uid>` under it on Unix, `claude` on Windows) follows this variable on
    // every platform; its macOS default is /tmp whatever TMPDIR says (https://code.claude.com/docs/en/env-vars,
    // CLAUDE_CODE_TMPDIR). Pinned through --settings with the connection variables, so no user or project file moves it.
    [TEMP_VARIABLE]: input.tempDir,
    ...(entrypoint === undefined ? {} : { [ENTRYPOINT_VARIABLE]: entrypoint }),
  };
}

// The effort the session's last response row carries: a resume carries it forward as the binary's own setting, so
// the new turn's control is the session's, not the fence's default (GAPS `per-turn-control`). The rows stream by,
// one at a time, and the last effort read stands.
async function storedEffort(path: string): Promise<string | undefined> {
  let effort: string | undefined;
  for await (const { row } of readRows(path)) effort = lastRowEffort([row]) ?? effort;

  return effort;
}

/**
 * The `--settings` pin of a turn spawned in `environment`: the connection variables, the quiet switches, the sandbox
 * marker, and the temp directory as the environment holds them, above the user, project, and local files, since a
 * settings file's `env` block replaces a variable the binary inherited
 * (https://code.claude.com/docs/en/settings#settings-precedence); the field run's own command takes it too.
 */
export function settingsPin(environment: NodeJS.ProcessEnv): [flag: string, settings: string] {
  return [SETTINGS_FLAG, JSON.stringify({ env: pick(environment, PINNED_VARIABLES) })];
}

/** The arguments of one headless turn spawned in `environment`, printing as `output` says: the fence's variables pinned, then a resume at the session's own effort when the session exists, or a start under the id when it does not. */
export async function turnArgs(
  turn: Pick<ResumeInput, "home" | "workspace" | "sessionId" | "text">,
  environment: NodeJS.ProcessEnv,
  output: HeadlessOutput,
): Promise<string[]> {
  const path = sessionPath(turn.home, turn.workspace, turn.sessionId);
  const exists = await isFile(path);
  const effort = exists ? await storedEffort(path) : undefined;

  return [
    ...PERMISSION_ARGS,
    ...OUTPUT_ARGS[output],
    ...settingsPin(environment),
    ...(effort === undefined ? [] : [EFFORT_FLAG, effort]),
    exists ? RESUME_FLAG : SESSION_ID_FLAG,
    turn.sessionId,
    PROMPT_SEPARATOR,
    turn.text,
  ];
}

/** A headless turn as the spawn collected it: the exit code, what the binary wrote to stderr, and its stderr then its stdout trimmed and joined, which an exit is reported with. */
export interface CollectedTurn {
  readonly code: number;
  readonly stderr: string;
  readonly written: string;
}

/**
 * One more user turn on the session, headless, no permission prompts, printing as `output` says, collected whole;
 * a missing session starts under its id. The spawn collects the binary's stderr, so a caller that needs it on this
 * process's stderr (the settings report) writes it on.
 */
export async function collectedTurn(
  input: ResumeInput,
  output: HeadlessOutput,
): Promise<CollectedTurn> {
  const environment = binaryEnvironment(input);
  const args = await turnArgs(input, environment, output);
  const { code, stdout, stderr } = await runCollected([input.binary.path, ...args], {
    cwd: input.workspace,
    env: environment,
  });
  const written = [stderr.trim(), stdout.trim()].filter((text) => text !== "").join("\n");

  return { code, stderr, written };
}

/**
 * The collected turn's stderr once it exited zero.
 *
 * @throws {Error} the binary exited non-zero, with what it wrote
 */
async function headlessTurn(input: ResumeInput, output: HeadlessOutput): Promise<string> {
  const { code, stderr, written } = await collectedTurn(input, output);
  if (code !== 0) {
    throw new Error(`${HARNESS_NAME}: exit ${code} on session ${input.sessionId}: ${written}`);
  }

  return stderr;
}

/** One more user turn on the session, headless, no permission prompts; a missing session starts under its id. */
export async function resume(input: ResumeInput): Promise<void> {
  await headlessTurn(input, "json");
}

/** The harness's own compaction over the session: the slash command through a headless turn. */
export async function compact(input: CompactInput): Promise<void> {
  await headlessTurn({ ...input, text: COMPACT_COMMAND }, "json");
}

// A stream-json event of the result kind, which closes a turn, read off a line; nothing for any other line (an
// assistant event, a system event, text the binary prints).
function resultEventOf(line: string): JsonObject | undefined {
  try {
    const event: unknown = JSON.parse(line);

    return isJsonObject(event) && event.type === RESULT_EVENT ? event : undefined;
  } catch {
    return undefined;
  }
}

/** The arguments of the one process that takes every turn of `sessionId` spawned in `environment`: the same pin as a headless turn, so a settings file moves it off its endpoint no more, then the stream switches and the id. */
export function continuousArgs(sessionId: string, environment: NodeJS.ProcessEnv): string[] {
  return [...settingsPin(environment), ...STREAM_ARGS, SESSION_ID_FLAG, sessionId];
}

/** One headless process started under the session id and fed every user turn as stream-json, as a person types them. The continuous history is measured on this process. */
export async function continuous(input: ContinuousInput): Promise<ContinuousProcess> {
  const environment = binaryEnvironment(input);
  const child = driveLines([input.binary.path, ...continuousArgs(input.sessionId, environment)], {
    cwd: input.workspace,
    env: environment,
  });

  return {
    // A turn the harness ended in an error result is no answered turn: the error is reported before the next
    // is typed, the result's own text first.
    async turn(text) {
      const message = { type: "user", message: { role: "user", content: text } };
      const line = await child.ask(
        JSON.stringify(message),
        (candidate) => resultEventOf(candidate) !== undefined,
      );
      const event = resultEventOf(line);
      if (event?.is_error === true) {
        throw new Error(
          `${HARNESS_NAME}: the turn ended in an error result on session ${input.sessionId}: ${String(event.result ?? event.subtype ?? line)}`,
        );
      }
    },
    close: () => child.close(),
    kill: () => child.kill(),
  };
}

/** The reply before a compaction: the harness compacts on its command alone under no limit `env` configures. */
export const tokensBeforeCompact = TOKENS_BEFORE_COMPACT;
