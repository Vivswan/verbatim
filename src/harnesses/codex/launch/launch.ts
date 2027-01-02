// How codex-cli is found, fetched, pointed at its endpoint (the recorder, or a real provider), and driven. `binary` reads the version the codex on
// PATH prints.
//
// `fetch` unpacks the platform build of @openai/codex from the npm registry: the tarball published under the
// package's own name at `<version>-<os>-<arch>`, kept whole since the binary reads ripgrep and its resources beside
// itself under its target triple's vendor directory, with a link at the folder's top naming it for `binary`; never
// on win32, where the sandbox has no fence.
//
// `latest` is the package's `latest` tag, which names the platform build's version. `env` writes the config.toml
// a private CODEX_HOME reads: the home's own config.toml where the placement laid one, and over its keys the
// launcher's: the endpoint, with its headers, under the provider id the thread's rollout records (for a thread not
// yet written, the provider the run asks for, else the launcher's own name; `openai_base_url` for the built-in
// `openai`), the model, analytics and web search off, and the probe's auto-compact limit for a home with no
// config.toml, which has run Codex under the launcher's alone; it names HOME too, which the binary's host roots
// come from.
// The key rides in the variable the launcher's provider table's `env_key` names, or in CODEX_API_KEY for a thread
// under the built-in `openai` provider, which names no `env_key`; the binary sends it as a bearer token, its one form.
//
// `resume` runs one more turn headless under the model the config names, passed as `--model` since `exec resume`
// keeps the thread's recorded model over a config.toml `model` (`launch_value` in `exec/src/lib.rs` at the tag:
// only a launch source displaces saved settings), seeding a session_meta line first when the home holds no thread
// under the id, under the config's provider, which is how a session starts under an id the caller chose. `compact`
// is a resume too: at this version compaction fires at the start of the next turn once the last reported total
// passed the limit, so that turn's first model call is the compaction.

import { basename, dirname, isAbsolute, join } from "node:path";
import { identity, uniqBy } from "es-toolkit";
import { outputFile } from "fs-extra/esm";
import { stringify as stringifyToml } from "smol-toml";
import { type Collected, runCollected } from "../../../sandbox/process/util.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { errorCode } from "../../../shared/paths.ts";
import type {
  CompactInput,
  EnvInput,
  Launch,
  ListingInput,
  ProbeWindow,
  ResumeInput,
} from "../../contract/harness/harness.ts";
import { pastLimit } from "../../contract/harness/harness.ts";
import {
  bearerKey,
  configuredRebind,
  headerLines,
  hostPlatform,
  npmLaunch,
  type PlatformPackage,
} from "../../contract/harness/launch.ts";
import {
  existsAt,
  hostView,
  isFileAt,
  reachedBinds,
  type View,
  viewOf,
} from "../../contract/placement/view.ts";
import type { Placement, Rebind, Roots } from "../../contract/records/records.ts";
import { CONFIG_FILE, type HomeConfig, homeConfig, homeTable } from "../config/file.ts";
import { layeredBudget } from "../config/layers.ts";
import {
  COMPACT_PROMPT_FILE_KEY,
  documentBounds,
  forwardedConfig,
  homeDiscovery,
  type ProjectsTable,
  projectTrust,
} from "../config/settings.ts";
import {
  type CheckoutTrust,
  checkoutTrustOf,
  layerFiles,
  trustedLayers,
  trustLookup,
} from "../config/trust.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  HARNESS_NAME,
  MODEL_PROVIDER,
  type MultiAgentRuntime,
  OPENAI_PROVIDER,
} from "../harness/records.ts";
import { agentsText, projectSkillRoots } from "../request/customizations.ts";
import { locate } from "../session/locate.ts";
import { writeSeed } from "../session/write.ts";
import { readRollout } from "../store/rollout.ts";
import { providerOf } from "../store/util.ts";
import {
  CATALOG_ARGS,
  CATALOG_RUN_MS,
  catalogExemplar,
  codexCatalogOf,
  freshRuntime,
} from "./catalog.ts";
import { placementPaths } from "./placement.ts";

const BINARY_NAME = "codex";
const VERSION_LINE = /codex-cli (\S+)/;
const LAUNCHER_PACKAGE = "@openai/codex";
const UNFENCED_PLATFORM = "win32";
const API_KEY_VARIABLE = "OPENAI_API_KEY";

// The built-in `openai` provider names no `env_key` at this version, and `exec` takes its key from CODEX_API_KEY
// (model-provider-info and exec at the rust-v0.179.0 tag); the launcher's own table names OPENAI_API_KEY. Measured
// in the fence: under the built-in provider with OPENAI_API_KEY alone the requests carried no credential header.
const BUILT_IN_KEY_VARIABLE = "CODEX_API_KEY";

const DEFAULT_HOME_DIR = ".codex";
const HOME_VARIABLE = "CODEX_HOME";
const BIN_DIR = "bin";
const PACKAGE_METADATA = "codex-package.json";
const PROBE_WINDOW: ProbeWindow = { kind: "threshold", tokens: AUTO_COMPACT_TOKEN_LIMIT };
const TOKENS_BEFORE_COMPACT = pastLimit(95_000, PROBE_WINDOW.tokens);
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
// The binary appends `/responses` to base_url, the OpenAI convention, so the knob takes the base itself.
const providerBase: Launch["providerBase"] = identity;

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
  return { HOME: placement.userHome, [HOME_VARIABLE]: placement.home };
}

// The provider the config names is the thread's own: Codex resumes a rollout under the provider its newest file
// records, the header's `model_provider` displaced by each later settings event's `model_provider_id`, any
// thread's (`providerOf`, measured in the fence; `extract.rs` in the state crate; the reader gives the launcher's
// own name under a header naming none back as none, `namedProvider` in read.ts),
// and refuses one the config has no table for (`modelProviderNotConfigured`), so the endpoint goes under that id;
// a thread not yet written takes the provider the run asks for, else the launcher's name, and the seed then
// records it; a thread recording none takes the launcher's name. A built-in other than `openai` takes overrides
// the launcher does not write, so it is refused.
async function recordedProvider(path: string): Promise<string | undefined> {
  const leaf = await readRollout(path);

  return providerOf(leaf.meta.payload, leaf.lines);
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
      `the thread records the model provider ${provider}, a Codex built-in the launcher does not point at its endpoint`,
    );
  }

  return provider ?? MODEL_PROVIDER;
}

// The provider the config names for the thread under `home`: the recorded one under the launcher's rule, the one
// the run asks for while the thread is not yet written.
async function configuredProvider(
  home: string,
  sessionId: string,
  asked: string | undefined,
): Promise<string> {
  const path = locate(home, sessionId);
  if (!existsAt(hostView(), path)) return launchedProvider(asked);

  return launchedProvider(await recordedProvider(path));
}

/**
 * The launcher's own keys of the fence's config.toml: the model, the provider, web search off, the endpoint `base`
 * (the OpenAI base as given, which the binary appends `/responses` to) as the provider's (`openai_base_url` for
 * the built-in provider, whose `model_providers` entry takes a catalog URL alone, no endpoint and no headers,
 * `merge_configured_model_providers`; a table under the id for any other, the endpoint's `headers` as its
 * `http_headers`, its display name the launcher's own since Codex tells its built-in by the display name,
 * `is_openai` compares it with "OpenAI", `client.rs`), and analytics off; the derivation holds a resumed home's
 * config.toml to them.
 *
 * @throws {Error} extra headers under the built-in provider, whose entry carries none
 */
export function laidConfig(
  model: string,
  provider: string,
  base: string,
  headers: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
  const given = Object.keys(headers).length > 0;
  if (provider === OPENAI_PROVIDER && given) {
    throw new Error(
      `the thread records codex's built-in ${OPENAI_PROVIDER} provider, whose entry takes no extra headers`,
    );
  }

  const table: Record<string, unknown> = {
    name: MODEL_PROVIDER,
    base_url: base,
    env_key: API_KEY_VARIABLE,
    wire_api: "responses",
  };
  if (given) table.http_headers = headers;

  const recorder =
    provider === OPENAI_PROVIDER
      ? { openai_base_url: base }
      : { model_providers: { [provider]: table } };

  return {
    model,
    model_provider: provider,
    web_search: "disabled",
    ...recorder,
    analytics: { enabled: false },
  };
}

// The auto-compact limit is the probe's window, and the launcher's for a home with no config.toml alone: one with
// a config.toml settles the thresholds itself, as the derivation reads them (`compactionLimits`); a field run
// passes no window, so the binary keeps its own.
function probeLimit(
  window: ProbeWindow | undefined,
  laid: Record<string, unknown> | undefined,
): Record<string, bigint> {
  if (window === undefined || laid !== undefined) return {};
  if (window.kind !== "threshold") {
    throw new Error(`codex compacts past a threshold; it has no knob for a ${window.kind} window`);
  }

  return { model_auto_compact_token_limit: BigInt(window.tokens) };
}

// The home's forwarded keys (`forwardedConfig`: the ones the derivation reads or refuses by name, never the inert
// rest) under the launcher's own (`laidConfig`). The home's integers come as bigint and its floats as numbers, and
// the writer keeps each its kind (`numbersAsFloat`), so `10000.0` stays the float Codex's integer keys refuse; the
// TOML writer escapes what a basic string cannot carry raw, a DEL among them, which JSON's escaping leaves as is.
function configText(
  input: EnvInput,
  provider: string,
  laid: Record<string, unknown> | undefined,
): string {
  const { endpoint, window } = input;
  const lines = endpoint.headers.length === 0 ? {} : headerLines(endpoint);

  return stringifyToml(
    {
      ...(laid === undefined ? {} : forwardedConfig(laid)),
      ...laidConfig(input.model, provider, providerBase(endpoint.url, input.model), lines),
      ...probeLimit(window, laid),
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

  return isFileAt(hostView(), join(root, PACKAGE_METADATA)) ? root : undefined;
}

// Every turn of the binary sees this process's environment, which carries the key `env` set, and the homes given
// over it.
function run(path: string, args: readonly string[], placement: Roots): Promise<Collected> {
  return runCollected([path, ...args], {
    cwd: placement.workspace,
    env: { ...process.env, ...homesOf(placement) },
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

// The runtime a fresh thread of `model` takes, read from the bundled catalog the binary prints (the same listing
// the profile's `catalog` exemplar comes from); none where the config names no model.
async function seedRuntime(
  input: ResumeInput,
  model: string | undefined,
): Promise<MultiAgentRuntime | undefined> {
  if (model === undefined) return undefined;

  const { code, stdout, stderr } = await run(input.binary.path, CATALOG_ARGS, input);
  if (code !== 0) {
    throw new Error(
      `codex ${CATALOG_ARGS.join(" ")} exited ${code}: ${stderr.slice(-STDERR_TAIL)}`,
    );
  }

  return freshRuntime(catalogExemplar(codexCatalogOf(stdout), model));
}

// A thread the home holds none of starts from a seed under the config's provider and the runtime a fresh thread
// of its model takes (Codex resumes the seed, and a resumed thread naming none would run v1 whatever the
// catalog says), so Codex resumes it under the table `env` wrote as a new thread of the model would run.
async function turn(input: ResumeInput): Promise<void> {
  const laid = homeTable(hostView(), input.home);
  const model = configuredString(laid, "model");
  const provider = configuredString(laid, "model_provider");
  if (!existsAt(hostView(), locate(input.home, input.sessionId))) {
    const runtime = await seedRuntime(input, model);
    await writeSeed(
      input.home,
      input.sessionId,
      input.workspace,
      input.binary.version,
      provider,
      runtime,
    );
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

// A layer file looked up as a file, declared where one stands; a lookup the kernel fails otherwise than by absence
// (a loop of links, a name it refuses) is no file there and nothing declared, as the derive's own read has it, and
// a failure of this process's own is raised.
function layerFileStands(view: View, path: string): void {
  try {
    isFileAt(view, path);
  } catch (cause) {
    if (errorCode(cause) === undefined) throw cause;
  }
}

// Whether the `projects` table of the home's config.toml marks the active project untrusted, so Codex loads no
// project document (`load_project_instructions` returns before reading, as the derive has it); a config.toml the
// derivation refuses lends no table (`documentBounds`) and gates nothing.
function untrusted(projects: ProjectsTable | undefined, view: View, trust: CheckoutTrust): boolean {
  return projectTrust(projects, trustLookup(view, trust)) === "untrusted";
}

// The project-document budget as the fenced run's loader settles it: `project_doc_max_bytes` folded over the
// trusted layers `trustedLayers` loads through the view (the layer files declared as they are read), the one key
// alone (`layeredBudget`), so a layer raising or lowering it bounds the launch's walk as it bounds the run's, whatever
// other key of the stack the derive refuses (a live run the derive's refusal pointed at still binds the documents
// the run reads); what the home alone lends (`lent`, `documentBounds`) where the home's markers or a layer file
// refuse before any key is read.
function settledBudget(config: HomeConfig, view: View, trust: CheckoutTrust, lent: bigint): bigint {
  try {
    const discovery = homeDiscovery(config);

    return layeredBudget(config, trustedLayers(discovery, view, trust));
  } catch {
    return lent;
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

  homeUnder(userHome: string): string {
    return join(userHome, DEFAULT_HOME_DIR);
  },

  // Codex pulls nothing at start; the home it writes into stands before any hook runs (the sandbox makes it).
  async seed(): Promise<void> {},

  providerBase,

  async env(input: EnvInput): Promise<Record<string, string>> {
    const key = bearerKey(HARNESS_NAME, input.endpoint);
    // The home's config.toml as the placement laid it, read as the derivation reads it (`homeTable`), so a file
    // Codex could not load is refused by its path and position alone, no line of it quoted.
    const provider = await configuredProvider(input.home, input.sessionId, input.provider);
    await outputFile(
      join(input.home, CONFIG_FILE),
      configText(input, provider, homeTable(hostView(), input.home)),
    );

    const keyVariable = provider === OPENAI_PROVIDER ? BUILT_IN_KEY_VARIABLE : API_KEY_VARIABLE;

    return { ...homesOf(input), [keyVariable]: key };
  },

  // The compaction prompt file config.toml names by absolute path, which Codex reads where it stands before any
  // turn, walked as the kernel walks it (Codex collapses a `..` first, as the normalized spelling does); nothing
  // where nothing stands, which stops Codex on the host and in the fence alike. A relative one is laid under its
  // home by `placementPaths`.
  configuredPaths(placement: Placement): readonly Rebind[] {
    // The home's config.toml, read once as the home is: the compaction prompt file it names by absolute path, walked
    // as Codex walks it (a `..` collapsed first), and the home paths it has the fence lay.
    const config = homeConfig(viewOf(placement), placement);
    const file = config.table?.[COMPACT_PROMPT_FILE_KEY];
    const prompt =
      typeof file === "string" && isAbsolute(file) ? configuredRebind(placement, file) : undefined;
    // What the derive's own walks reach outside the workspace, run over the one view the launch declares from: the
    // project document walk (a document above the workspace under a root marker, the trust root's metadata), the
    // skill walk (a root above the claim, a directory a link under any root leads out to, the files read there),
    // every layer directory's `.codex/config.toml` and hooks file from the project root down (trusted or not, as
    // Codex reads them), the target of a link a workspace file makes out of it, into a home included (GAPS
    // `ancestors`, `symlink-out`). Each read records what it reaches and runs on its own. A config.toml the
    // derivation refuses lends each walk Codex's own defaults (`documentBounds`); the document walk's budget is the
    // one the fenced run's loader settles over the trusted layers (`settledBudget`). A project the `projects` table marks
    // untrusted loads no document (`load_project_instructions` returns before reading, as the derive has it), so
    // none is declared. A layer file is looked up as a file (`layerFileStands`).
    const bounds = documentBounds(config);
    const reached = reachedBinds(viewOf(placement, placementPaths(placement, config)), [
      (view) => {
        const trust = checkoutTrustOf(view);
        const budget = untrusted(bounds.projects, view, trust)
          ? 0n
          : settledBudget(config, view, trust, bounds.budget);
        agentsText(view, placement, budget, bounds.markers);
      },
      (view) => {
        projectSkillRoots(view, bounds.markers, "launch");
      },
      (view) => {
        const files = layerFiles(view, bounds.markers, checkoutTrustOf(view));
        for (const path of files) layerFileStands(view, path);
      },
    ]);

    return uniqBy([...(prompt === undefined ? [] : [prompt]), ...reached], (bind) => bind.at);
  },

  // The bundled catalog's entry for the model, read inside the fence through the listing's run: `debug models
  // --bundled` loads the embedded models.json alone, no refresh, no account.
  async catalog(input: ListingInput, model: string): Promise<JsonObject> {
    const run = await input.command(CATALOG_ARGS, CATALOG_RUN_MS);
    if (run.code !== 0) {
      throw new Error(`codex ${CATALOG_ARGS.join(" ")} exited ${run.code}: ${run.stderr.trim()}`);
    }

    // The exemplar's JSON boundary: the profile stores it as a payload.
    return catalogExemplar(codexCatalogOf(run.stdout), model) as JsonObject;
  },

  resume: turn,

  compact(input: CompactInput): Promise<void> {
    return turn({ ...input, text: COMPACTION_TURN_TEXT });
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
  probeWindow: PROBE_WINDOW,
  compactionAsksAgain: false,
  keyHeaders: ["authorization"],
};
