// How codex-cli is found, fetched, pointed at the recorder, and driven. `binary` reads the version the codex on
// PATH prints.
//
// `fetch` unpacks the platform build of @openai/codex from the npm registry: the tarball published under the
// package's own name at `<version>-<os>-<arch>`, kept whole since the binary reads ripgrep and its resources beside
// itself under its target triple's vendor directory, with a link at the folder's top naming it for `binary`; never
// on win32, where the sandbox has no fence.
//
// `latest` is the package's `latest` tag, which names the platform build's version. `env` writes the config.toml
// a private CODEX_HOME reads: the home's own config.toml where the placement laid one, and over its keys the
// launcher's: the endpoint under the provider id the thread's rollout records (for a thread not yet written, the
// provider the run asks for, else the launcher's own name; `openai_base_url` for the built-in `openai`), the
// model, analytics and web search off, and a low auto-compact limit for a home with no config.toml, which has run
// Codex under the launcher's alone; it names HOME too, which the binary's host roots come from.
//
// `resume` runs one more turn headless under the model the config names, passed as `--model` since `exec resume`
// keeps the thread's recorded model over a config.toml `model` (`launch_value` in `exec/src/lib.rs` at the tag:
// only a launch source displaces saved settings), seeding a session_meta line first when the home holds no thread
// under the id, under the config's provider, which is how a session starts under an id the caller chose. `compact`
// is a resume too: at this version compaction fires at the start of the next turn once the last reported total
// passed the limit, so that turn's first model call is the compaction.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stringify as stringifyToml } from "smol-toml";
import { type Collected, runCollected } from "../../../sandbox/process/util.ts";
import { isFileSync } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, parsedObject } from "../../../shared/json.ts";
import { fileLines } from "../../../shared/lines.ts";
import { hostPlatform, npmLaunch, type PlatformPackage } from "../../contract/launch.ts";
import type { CompactInput, EnvInput, Launch, ResumeInput, Roots } from "../../contract/records.ts";
import { pastLimit } from "../../contract/records.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  MODEL_PROVIDER,
  OPENAI_PROVIDER,
} from "../harness/records.ts";
import { CONFIG_FILE, forwardedConfig, homeConfig } from "../request/settings.ts";
import { locate } from "../session/locate.ts";
import { writeSeed } from "../session/write.ts";

const BINARY_NAME = "codex";
const VERSION_LINE = /codex-cli (\S+)/;
const LAUNCHER_PACKAGE = "@openai/codex";
const UNFENCED_PLATFORM = "win32";
const API_KEY_VARIABLE = "OPENAI_API_KEY";
const API_KEY = "verbatim";
const DEFAULT_HOME_DIR = ".codex";
const HOME_VARIABLE = "CODEX_HOME";
const BIN_DIR = "bin";
const PACKAGE_METADATA = "codex-package.json";
const TOKENS_BEFORE_COMPACT = pastLimit(95_000, AUTO_COMPACT_TOKEN_LIMIT);
const RESUME_FLAGS = [
  "--skip-git-repo-check",
  "--dangerously-bypass-approvals-and-sandbox",
  "--json",
];
const STDERR_TAIL = 2000;
// Codex's built-in provider ids (`RESERVED_MODEL_PROVIDER_IDS` in `config_toml.rs`): `openai` takes its endpoint
// from `openai_base_url`; the others take restricted overrides of their own (a Bedrock or GCP `base_url` among
// them) that the launcher does not write, so a thread recording one is refused.
const RESERVED_PROVIDERS = [
  "amazon-bedrock",
  "amazon-bedrock-runtime",
  "gcp",
  "ollama",
  "lmstudio",
];
const THREAD_SETTINGS_APPLIED = "thread_settings_applied";

/** What codex publishes for a host: the tarball's platform suffix, and the target triple its vendor directory is named by. */
interface Published {
  readonly suffix: string;
  readonly triple: string;
}

// Per host as the contract spells it; the linux builds are static musl binaries, so a host without glibc takes the
// glibc host's package. linux-x64 is the one the probe unpacked, the rest follow the package's convention.
const LINUX_X64: Published = { suffix: "linux-x64", triple: "x86_64-unknown-linux-musl" };
const LINUX_ARM64: Published = { suffix: "linux-arm64", triple: "aarch64-unknown-linux-musl" };
const PACKAGES: Readonly<Record<string, Published>> = {
  "linux-x64": LINUX_X64,
  "linux-x64-musl": LINUX_X64,
  "linux-arm64": LINUX_ARM64,
  "linux-arm64-musl": LINUX_ARM64,
  "darwin-x64": { suffix: "darwin-x64", triple: "x86_64-apple-darwin" },
  "darwin-arm64": { suffix: "darwin-arm64", triple: "aarch64-apple-darwin" },
};

// The two homes as the binary reads them: its host roots from HOME, everything of its own from CODEX_HOME.
function homesOf(placement: Roots): Record<string, string> {
  return { HOME: placement.osHome, [HOME_VARIABLE]: placement.home };
}

// The provider the config names is the thread's own: Codex resumes a rollout under the `model_provider_id` of
// its last settings event, else the `model_provider` its first line records (`extract.rs` in the state crate
// applies both to the thread's metadata, `apply_event_msg` the events; `resumed_thread_settings` in the history
// crate reads the snapshot back), and refuses one the config has no table for (`modelProviderNotConfigured`), so
// the recorder goes under that id; a thread not yet written takes the provider the run asks for, else the launcher's name, and the
// seed then records it; a thread recording none takes the launcher's name. A built-in other than `openai` takes
// overrides the launcher does not write, so it is refused.
// The provider a rollout's lines record, as the resume takes it: the header's `model_provider`, displaced by the
// `model_provider_id` of each later `thread_settings_applied` event, in file order; nothing where no line names one.
function providerFromLines(lines: Iterable<JsonObject | undefined>): string | undefined {
  let provider: string | undefined;
  for (const line of lines) {
    const payload = isJsonObject(line?.payload) ? line.payload : undefined;
    if (line?.type === "session_meta" && typeof payload?.model_provider === "string") {
      provider = payload.model_provider;
    }
    const settings =
      payload?.type === THREAD_SETTINGS_APPLIED && isJsonObject(payload.thread_settings)
        ? payload.thread_settings.model_provider_id
        : undefined;
    if (typeof settings === "string") provider = settings;
  }

  return provider;
}

async function recordedProvider(path: string): Promise<string | undefined> {
  const lines: (JsonObject | undefined)[] = [];
  for await (const text of fileLines(path)) lines.push(parsedObject(text));

  return providerFromLines(lines);
}

/**
 * The provider the launcher lays for a thread recording `provider`: the launcher's own name where the thread
 * records none; a built-in other than `openai` is refused, since its overrides are ones the launcher never writes.
 *
 * @throws {Error} naming the built-in
 */
export function launchedProvider(provider: string | undefined): string {
  if (provider !== undefined && RESERVED_PROVIDERS.includes(provider)) {
    throw new Error(
      `the thread records the model provider ${provider}, a Codex built-in the launcher does not point at the recorder`,
    );
  }

  return provider ?? MODEL_PROVIDER;
}

async function providerOf(
  home: string,
  sessionId: string,
  asked: string | undefined,
): Promise<string> {
  const path = locate(home, sessionId);
  if (!existsSync(path)) return launchedProvider(asked);

  return launchedProvider(await recordedProvider(path));
}

/**
 * The launcher's own keys of the fence's config.toml: the model, the provider, web search off, the recorder as
 * the provider's endpoint (`openai_base_url` for the built-in provider, whose `model_providers` entry takes a
 * catalog URL alone, no endpoint, `merge_configured_model_providers`; a table under the id for any other, its
 * display name the launcher's own since Codex tells its built-in by the display name, `is_openai` compares it
 * with "OpenAI", `client.rs`), and analytics off; the derivation holds a resumed home's config.toml to them.
 */
export function laidConfig(
  model: string,
  provider: string,
  recorderUrl: string,
): Record<string, unknown> {
  const endpoint = `${recorderUrl}/v1`;
  const recorder =
    provider === OPENAI_PROVIDER
      ? { openai_base_url: endpoint }
      : {
          model_providers: {
            [provider]: {
              name: MODEL_PROVIDER,
              base_url: endpoint,
              env_key: API_KEY_VARIABLE,
              wire_api: "responses",
            },
          },
        };

  return {
    model,
    model_provider: provider,
    web_search: "disabled",
    ...recorder,
    analytics: { enabled: false },
  };
}

// The home's forwarded keys (`forwardedConfig`: the ones the derivation reads or refuses by name, never the inert
// rest) under the launcher's own (`laidConfig`). The auto-compact limit is the launcher's for a home with no
// config.toml alone: one with a config.toml settles the thresholds itself, as the derivation reads them
// (`compactionLimits`). The home's integers come as bigint and its floats as numbers, and the writer keeps each
// its kind (`numbersAsFloat`), so `10000.0` stays the float Codex's integer keys refuse; the TOML writer escapes
// what a basic string cannot carry raw, a DEL among them, which JSON's escaping leaves as is.
function configText(
  input: EnvInput,
  provider: string,
  laid: Record<string, unknown> | undefined,
): string {
  const limit =
    laid === undefined ? { model_auto_compact_token_limit: BigInt(AUTO_COMPACT_TOKEN_LIMIT) } : {};

  return stringifyToml(
    {
      ...(laid === undefined ? {} : forwardedConfig(laid)),
      ...laidConfig(input.model, provider, input.recorderUrl),
      ...limit,
    },
    { numbersAsFloat: true },
  );
}

/**
 * The platform package for `host`, as the contract spells this machine: the tarball sits under the launcher package,
 * named by the version with the platform suffix appended, the binary under its triple's vendor directory.
 *
 * @throws {Error} on win32, where the sandbox has no fence, or for a host codex publishes no package for
 */
export function platformPackage(host: string = hostPlatform()): PlatformPackage {
  if (host.startsWith(`${UNFENCED_PLATFORM}-`)) {
    throw new Error(
      `codex on ${UNFENCED_PLATFORM}: the sandbox has no fence there, so fetch refuses`,
    );
  }

  const published = PACKAGES[host];
  if (published === undefined) throw new Error(`no codex package is known for ${host}`);

  return {
    name: LAUNCHER_PACKAGE,
    tarballVersion: (version) => `${version}-${published.suffix}`,
    entry: join("vendor", published.triple, BIN_DIR, BINARY_NAME),
  };
}

// `--version` lays helper binaries under CODEX_HOME (0.179.0 says so where it cannot), so a fetched binary's run
// is pointed at the folder it was fetched into, and an installed one keeps the caller's own home.
function versionEnv(into: string | undefined): Readonly<Record<string, string>> {
  return into === undefined ? {} : { [HOME_VARIABLE]: into };
}

// The native binary's package as codex's own install-context reads it: bin/ holding the binary, codex-package.json
// a file beside bin/, and ripgrep and the resources beside them. The platform package's vendor/<triple>, a fetched
// or kept copy of one, and the standalone release all have it; the npm launcher script, or a binary with nothing
// beside it, has none.
function installRoot(path: string): string | undefined {
  const bin = dirname(path);
  if (basename(bin) !== BIN_DIR) return undefined;

  const root = dirname(bin);

  return isFileSync(join(root, PACKAGE_METADATA)) ? root : undefined;
}

// Every turn of the binary sees this process's environment, the homes given over it, and the key the config names.
function run(path: string, args: readonly string[], placement: Roots): Promise<Collected> {
  return runCollected([path, ...args], {
    cwd: placement.workspace,
    env: { ...process.env, ...homesOf(placement), [API_KEY_VARIABLE]: API_KEY },
  });
}

// A string the config names under `key`, nothing where it names none or the home has no config.
function configuredString(
  laid: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = laid?.[key];

  return typeof value === "string" ? value : undefined;
}

// A thread the home holds none of starts from a seed under the config's provider, so Codex resumes it under the
// table `env` wrote.
async function turn(input: ResumeInput): Promise<void> {
  const laid = homeConfig(input.home).table;
  const model = configuredString(laid, "model");
  const provider = configuredString(laid, "model_provider");
  if (!existsSync(locate(input.home, input.sessionId))) {
    await writeSeed(input.home, input.sessionId, input.workspace, input.binary.version, provider);
  }

  const args = [
    "exec",
    ...RESUME_FLAGS,
    ...(model === undefined ? [] : ["--model", model]),
    "resume",
    input.sessionId,
    "--",
    input.text,
  ];
  const { code, stderr } = await run(input.binary.path, args, input);
  if (code !== 0) {
    throw new Error(
      `codex exec resume ${input.sessionId} exited ${code}: ${stderr.slice(-STDERR_TAIL)}`,
    );
  }
}

/** The codex-cli launcher. */
export const launch: Launch = {
  ...npmLaunch({
    binary: BINARY_NAME,
    versionLine: VERSION_LINE,
    platform: platformPackage,
    keepPackage: true,
    versionEnv,
    installRoot,
  }),

  homeUnder(osHome: string): string {
    return join(osHome, DEFAULT_HOME_DIR);
  },

  async seed(home: string): Promise<void> {
    await mkdir(home, { recursive: true });
  },

  async env(input: EnvInput): Promise<Record<string, string>> {
    await mkdir(input.home, { recursive: true });
    // The home's config.toml as the placement laid it, read as the derivation reads it (`homeConfig`), so a file
    // Codex could not load is refused by its path and position alone, no line of it quoted.
    const provider = await providerOf(input.home, input.sessionId, input.provider);
    await writeFile(
      join(input.home, CONFIG_FILE),
      configText(input, provider, homeConfig(input.home).table),
    );

    return { ...homesOf(input), [API_KEY_VARIABLE]: API_KEY };
  },

  resume: turn,

  compact(input: CompactInput): Promise<void> {
    return turn({ ...input, text: COMPACTION_TURN_TEXT });
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
};
