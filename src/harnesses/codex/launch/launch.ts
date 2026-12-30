// How codex-cli is found, fetched, pointed at the recorder, and driven. `binary` reads the version the codex on
// PATH prints.
//
// `fetch` unpacks the platform build of @openai/codex from the npm registry: the tarball published under the
// package's own name at `<version>-<os>-<arch>`, kept whole since the binary reads ripgrep and its resources beside
// itself under its target triple's vendor directory, with a link at the folder's top naming it for `binary`; never
// on win32, where the sandbox has no fence.
//
// `latest` is the package's `latest` tag, which names the platform build's version. `env` writes the config.toml
// a private CODEX_HOME reads: the endpoint, the model, analytics and web search off, a low auto-compact limit; it
// names HOME too, which the binary's host roots come from.
//
// `resume` runs one more turn headless, seeding a session_meta line first when the home holds no thread under the
// id, which is how a session starts under an id the caller chose. `compact` is a resume too: at this version
// compaction fires at the start of the next turn once the last reported total passed the limit, so that turn's
// first model call is the compaction.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stringify as stringifyToml } from "smol-toml";
import { type Collected, runCollected } from "../../../sandbox/process/util.ts";
import { isFileSync } from "../../../shared/fs.ts";
import { hostPlatform, npmLaunch, type PlatformPackage } from "../../contract/launch.ts";
import type { CompactInput, EnvInput, Launch, ResumeInput, Roots } from "../../contract/records.ts";
import { pastLimit } from "../../contract/records.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  MODEL_PROVIDER,
} from "../harness/records.ts";
import { locate } from "../session/locate.ts";
import { writeSeed } from "../session/write.ts";

const BINARY_NAME = "codex";
const VERSION_LINE = /codex-cli (\S+)/;
const LAUNCHER_PACKAGE = "@openai/codex";
const UNFENCED_PLATFORM = "win32";
const API_KEY_VARIABLE = "OPENAI_API_KEY";
const API_KEY = "verbatim";
const CONFIG_FILE = "config.toml";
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

// The TOML writer escapes what a basic string cannot carry raw, a DEL among them, which JSON's escaping leaves as is.
function configText(input: EnvInput): string {
  return stringifyToml({
    model: input.model,
    model_provider: MODEL_PROVIDER,
    model_auto_compact_token_limit: AUTO_COMPACT_TOKEN_LIMIT,
    web_search: "disabled",
    model_providers: {
      [MODEL_PROVIDER]: {
        name: MODEL_PROVIDER,
        base_url: `${input.recorderUrl}/v1`,
        env_key: API_KEY_VARIABLE,
        wire_api: "responses",
      },
    },
    analytics: { enabled: false },
  });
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

async function turn(input: ResumeInput): Promise<void> {
  if (!existsSync(locate(input.home, input.sessionId))) {
    await writeSeed(input.home, input.sessionId, input.workspace, input.binary.version);
  }

  const args = ["exec", ...RESUME_FLAGS, "resume", input.sessionId, "--", input.text];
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
    await writeFile(join(input.home, CONFIG_FILE), configText(input));

    return { ...homesOf(input), [API_KEY_VARIABLE]: API_KEY };
  },

  resume: turn,

  compact(input: CompactInput): Promise<void> {
    return turn({ ...input, text: COMPACTION_TURN_TEXT });
  },

  tokensBeforeCompact: TOKENS_BEFORE_COMPACT,
};
