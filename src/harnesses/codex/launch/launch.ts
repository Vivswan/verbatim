// How codex-cli is found, fetched, pointed at the recorder, and driven. `binary` reads the version the codex on
// PATH prints. `fetch` unpacks the platform package from the npm registry (the @openai/codex package itself is a
// launcher; the binary lives in the -<os>-<arch> package beside it, and a link at the folder's top names it for
// `binary`; CODEX_NPM_REGISTRY names another registry root, for a mirror or a test), never on win32, where the
// sandbox has no fence. `latest` is the launcher package's `latest` tag at that registry, which the platform
// package follows. `env` writes the config.toml a private CODEX_HOME reads: the endpoint, the model, analytics
// and web search off, a low auto-compact limit; it names HOME too, which the binary's host roots come from.
// `resume` runs one more turn headless, seeding a session_meta line first when the home holds no thread under the
// id, which is how a session starts under an id the caller chose.
// `compact` is a resume too: at this version compaction fires at the start of the next turn once the last
// reported total passed the limit, so that turn's first model call is the compaction.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, constants, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { extract } from "tar";
import which from "which";
import { latestVersion } from "../../../shared/npm.ts";
import type {
  Binary,
  CompactInput,
  EnvInput,
  Launch,
  Placement,
  ResumeInput,
} from "../../contract/records.ts";
import { pastLimit } from "../../contract/records.ts";
import { MODEL_PROVIDER } from "../harness/records.ts";
import { locate } from "../session/locate.ts";
import { writeSeed } from "../session/write.ts";

const BINARY_NAME = "codex";
const VERSION_LINE = /codex-cli (?<version>\S+)/;
const REGISTRY = "https://registry.npmjs.org";
const REGISTRY_VARIABLE = "CODEX_NPM_REGISTRY";
const LAUNCHER_PACKAGE = "@openai/codex";
const PACKAGE_PATH = `/${LAUNCHER_PACKAGE}/-/`;
const PLATFORM_PACKAGE = `${process.platform}-${process.arch}`;
const UNFENCED_PLATFORM = "win32";
const VENDOR_DIR = join("package", "vendor");
const API_KEY_VARIABLE = "OPENAI_API_KEY";
const API_KEY = "verbatim";
const CONFIG_FILE = "config.toml";
const DEFAULT_HOME_DIR = ".codex";
const AUTO_COMPACT_TOKEN_LIMIT = 20000;
const TOKENS_BEFORE_COMPACT = pastLimit(95_000, AUTO_COMPACT_TOKEN_LIMIT);
const COMPACTION_TURN_TEXT = "Continue.";
const RESUME_FLAGS = [
  "--skip-git-repo-check",
  "--dangerously-bypass-approvals-and-sandbox",
  "--json",
];
const STDERR_TAIL = 2000;

// The target triple the package names its platform directory by; linux-x64 is the one the probe unpacked, the
// rest follow the package's convention.
const TARGET_TRIPLE: Readonly<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
};

// The two homes as the binary reads them: its host roots from HOME, everything of its own from CODEX_HOME.
function homesOf(placement: Placement): Record<string, string> {
  return { HOME: placement.osHome, CODEX_HOME: placement.home };
}

// Values the caller gives are TOML basic strings: JSON's escaping is TOML's for them.
function configText(input: EnvInput): string {
  return [
    `model = ${JSON.stringify(input.model)}`,
    `model_provider = "${MODEL_PROVIDER}"`,
    `model_auto_compact_token_limit = ${AUTO_COMPACT_TOKEN_LIMIT}`,
    'web_search = "disabled"',
    "",
    `[model_providers.${MODEL_PROVIDER}]`,
    `name = "${MODEL_PROVIDER}"`,
    `base_url = ${JSON.stringify(`${input.recorderUrl}/v1`)}`,
    `env_key = "${API_KEY_VARIABLE}"`,
    'wire_api = "responses"',
    "",
    "[analytics]",
    "enabled = false",
    "",
  ].join("\n");
}

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function run(
  path: string,
  args: readonly string[],
  cwd: string,
  homes: Readonly<Record<string, string>>,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const child = spawn(path, args, {
    cwd,
    env: { ...process.env, ...homes, [API_KEY_VARIABLE]: API_KEY },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code] = (await once(child, "close")) as [number | null];

  return { code, stdout, stderr };
}

// A codex that is there but answers badly is named, never mistaken for no codex at all.
async function versionOf(path: string, home: string): Promise<string> {
  const { code, stdout, stderr } = await run(path, ["--version"], process.cwd(), {
    CODEX_HOME: home,
  });
  if (code !== 0) throw new Error(`${path} --version exited ${code}: ${stderr.trim()}`);

  const version = VERSION_LINE.exec(stdout)?.groups?.version;
  if (version === undefined)
    throw new Error(`${path} --version printed ${stdout.trim()}, not a version`);

  return version;
}

// The registry root the launcher and the platform package are read from, a mirror's when the variable names one.
function registryRoot(): string {
  return (process.env[REGISTRY_VARIABLE] ?? REGISTRY).replace(/\/$/, "");
}

async function unpack(url: string, into: string): Promise<void> {
  const response = await globalThis.fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`${url}: ${response.status} ${response.statusText}`);
  }

  await extract({ input: response.body, cwd: into });
}

function tripleOf(platform: string): string {
  const triple = TARGET_TRIPLE[platform];
  if (triple === undefined) throw new Error(`no codex package is known for ${platform}`);

  return triple;
}

async function unpackedBinary(into: string, triple: string): Promise<string> {
  const vendor = join(into, VENDOR_DIR);
  const entries = await readdir(vendor, { withFileTypes: true });
  if (!entries.some((entry) => entry.isDirectory() && entry.name === triple)) {
    throw new Error(`${vendor} holds no ${triple} directory`);
  }

  const path = join(vendor, triple, "bin", BINARY_NAME);
  if (!(await executable(path))) throw new Error(`${path} is not an executable`);

  return path;
}

async function turn(input: ResumeInput): Promise<void> {
  if (!existsSync(locate(input.home, input.sessionId))) {
    await writeSeed(input.home, input.sessionId, input.workspace, input.binary.version);
  }

  const args = ["exec", ...RESUME_FLAGS, "resume", input.sessionId, "--", input.text];
  const { code, stderr } = await run(input.binary.path, args, input.workspace, homesOf(input));
  if (code !== 0) {
    throw new Error(
      `codex exec resume ${input.sessionId} exited ${code}: ${stderr.slice(-STDERR_TAIL)}`,
    );
  }
}

/** The codex-cli launcher. */
export const launch: Launch = {
  async binary(): Promise<Binary | undefined> {
    const path = await which(BINARY_NAME, { nothrow: true });
    if (path === null) return undefined;

    return { path, version: await versionOf(path, process.env.CODEX_HOME ?? "") };
  },

  latest(): Promise<string> {
    return latestVersion(registryRoot(), LAUNCHER_PACKAGE);
  },

  async fetch(version: string, into: string): Promise<Binary> {
    if (process.platform === UNFENCED_PLATFORM) {
      throw new Error(
        `codex ${version} on ${UNFENCED_PLATFORM}: the sandbox has no fence there, so fetch refuses`,
      );
    }

    const triple = tripleOf(PLATFORM_PACKAGE);
    await mkdir(into, { recursive: true });
    await unpack(`${registryRoot()}${PACKAGE_PATH}codex-${version}-${PLATFORM_PACKAGE}.tgz`, into);
    const path = await unpackedBinary(into, triple);
    const reported = await versionOf(path, into);
    if (reported !== version) {
      throw new Error(`${path} reports codex-cli ${reported}, not the ${version} that was fetched`);
    }

    // The executable stays in the package, beside the files it finds by its own path; a link at the folder's top
    // is what `binary` finds with the folder on PATH.
    const link = join(into, BINARY_NAME);
    await rm(link, { force: true });
    await symlink(relative(into, path), link);

    return { path, version: reported };
  },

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
