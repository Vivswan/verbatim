// How Claude Code is started: found on PATH or fetched from npm, pointed at the recorder through its environment,
// and driven headless through `claude -p`. Nothing is seeded: with the quiet switches below the binary pulls nothing
// at start, which the fenced probe showed.
//
// The platform package on npm holds the binary; the wrapper package only holds a launcher, so the fetch takes the
// platform package directly, and `latest` is the version its `latest` tag names.

import { runCollected } from "../../../sandbox/process/util.ts";
import { isFile } from "../../../shared/fs.ts";
import { hostPlatform, npmLaunch } from "../../contract/launch.ts";
import type { CompactInput, EnvInput, ResumeInput, Roots } from "../../contract/records.ts";
import { isDefaultLayout, unlimited } from "../../contract/records.ts";
import { CONFIG_DIR_VARIABLE, HARNESS_NAME, homeUnder } from "../harness/records.ts";
import { sessionPath } from "../session/locate.ts";
import { lastPerTurnEffort, readRows } from "../store/rows.ts";

const BINARY_NAME = "claude";
const PLATFORM_PACKAGE_PREFIX = "@anthropic-ai/claude-code-";
const VERSION_LINE = /^(\d+\.\d+\.\d+\S*)/;
const PROBE_MODEL_VARIABLES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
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
} = npmLaunch({
  binary: BINARY_NAME,
  versionLine: VERSION_LINE,
  platform: platformPackage,
});

// The variable is set only off the default layout, so a default install's run keeps its config file where the
// binary keeps it then, beside the config directory under HOME.
function homeVariables(placement: Roots): Record<string, string> {
  return isDefaultLayout(placement, homeUnder)
    ? { HOME: placement.osHome }
    : { HOME: placement.osHome, [CONFIG_DIR_VARIABLE]: placement.home };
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

// The effort the session's last response row carries: a resume carries it forward as the binary's own setting, so
// the new turn's control is the session's, not the fence's default (GAPS `per-turn-control`). The rows stream by,
// one at a time, and the last effort read stands.
async function storedEffort(path: string): Promise<string | undefined> {
  let effort: string | undefined;
  for await (const { row } of readRows(path)) effort = lastPerTurnEffort([row]) ?? effort;

  return effort;
}

/** The arguments of one headless turn: a resume at the session's own effort when the session exists, a start under the id when it does not. */
export async function turnArgs(
  home: string,
  workspace: string,
  sessionId: string,
  text: string,
): Promise<string[]> {
  const path = sessionPath(home, workspace, sessionId);
  const exists = await isFile(path);
  const effort = exists ? await storedEffort(path) : undefined;

  return [
    ...HEADLESS_ARGS,
    ...(effort === undefined ? [] : [EFFORT_FLAG, effort]),
    exists ? RESUME_FLAG : SESSION_ID_FLAG,
    sessionId,
    PROMPT_SEPARATOR,
    text,
  ];
}

async function headless(input: ResumeInput): Promise<void> {
  const args = await turnArgs(input.home, input.workspace, input.sessionId, input.text);
  const { code, stdout, stderr } = await runCollected([input.binary.path, ...args], {
    cwd: input.workspace,
    env: binaryEnvironment(input),
  });
  if (code !== 0) {
    const output = [stderr.trim(), stdout.trim()].filter((text) => text !== "").join("\n");
    throw new Error(`${HARNESS_NAME}: exit ${code} on session ${input.sessionId}: ${output}`);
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
