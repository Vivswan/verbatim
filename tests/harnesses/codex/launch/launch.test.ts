// What the launcher would get wrong silently: a config.toml the binary ignores or warns about (a key this
// version dropped, an endpoint without the /v1 suffix, analytics left on), a resume command line the binary
// rejects (-C after `exec resume`, a missing approval bypass).
//
// Also: a binary found on PATH whose version is misread, or a non-zero exit swallowed; a resume on an empty home
// that starts no thread under the id the caller chose, or one that seeds over a home it could not read. The
// stand-in binary is a shell script: the unit tier runs no real harness.
//
// The fetch test serves a crafted platform package from a registry on loopback, named through
// VERBATIM_NPM_REGISTRY: `latest` is the launcher package's tag, the tarball at that version with this platform
// appended, the vendor directory chosen for this platform among the others, and the package kept whole behind the
// link; the pipeline's own test holds the rest.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import { escapeRegExp } from "es-toolkit";
import { jsonl } from "js-jsonl";
import { parse as parseToml } from "smol-toml";
import { homeConfig } from "../../../../src/harnesses/codex/config/file.ts";
import { layeredSettings, layerStack } from "../../../../src/harnesses/codex/config/layers.ts";
import {
  configuredHomePaths,
  homeDiscovery,
} from "../../../../src/harnesses/codex/config/settings.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { launch, platformPackage } from "../../../../src/harnesses/codex/launch/launch.ts";
import { locate } from "../../../../src/harnesses/codex/session/locate.ts";
import { hostPlatform } from "../../../../src/harnesses/contract/harness/launch.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { fenceStart } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath, withVariable } from "../../../helpers/host/env.ts";
import { tarballOf, withRegistry } from "../../../helpers/host/npm.ts";
import { REAL_ENDPOINT, recorderEndpointOf } from "../../../helpers/launch/endpoints.ts";

setDefaultTimeout(CHILD_CAP);

const SESSION = "00000000-0000-4000-8000-000000000001";
// The directory the platform package names for each platform: the spec the launcher's selection must meet.
const TRIPLES: Readonly<Record<string, string>> = {
  "linux-x64": "x86_64-unknown-linux-musl",
  "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
};
// This host as the contract spells it, less the musl suffix: codex publishes its static linux builds under the
// glibc host's name.
const PLATFORM = hostPlatform().replace(/-musl$/, "");
const FETCHED = "9.9.9";
const LATEST_PATH = "/@openai%2Fcodex/latest";
const TARBALL_PATH = `/@openai/codex/-/codex-${FETCHED}-${PLATFORM}.tgz`;
const RECORDER = recorderEndpointOf(harness, "probe-model");

// The provider fields of a written config.toml: a type literal, which the parser's table converts to; an interface,
// with no implicit index signature, does not.
type ProviderConfig = {
  readonly model_provider: string;
  readonly openai_base_url?: string;
  readonly model_providers?: Record<string, { readonly base_url: string; readonly name: string }>;
};

// The header fields the reader requires of a rollout the launcher reads the provider from (rollout.schema.json).
const HEADER = {
  id: SESSION,
  timestamp: "2026-03-04T16:00:00.000Z",
  cwd: "/home/example/project",
  cli_version: "0.180.0",
  history_mode: "paginated",
};
// A settings snapshot whole, as Codex's `ThreadSettingsSnapshot` writes one; `developerInstructions` is its free
// text.
function settingsOf(provider: string, developerInstructions: string | null) {
  return {
    model: "example-model",
    model_provider_id: provider,
    approval_policy: "never",
    approvals_reviewer: "user",
    requested_approvals_reviewer: "user",
    permission_profile: { type: "disabled" },
    cwd: "/home/example/project",
    runtime_workspace_roots: ["/home/example/project"],
    collaboration_mode: {
      mode: "default",
      settings: {
        model: "example-model",
        reasoning_effort: null,
        developer_instructions: developerInstructions,
      },
    },
    disabled_plugin_ids: [],
    guardian_retention: { assistant_record_bytes: 3600, user_record_bytes: 3600 },
  };
}

// A header naming one provider, a settings event of the thread naming another, and a later settings event of
// another thread (a sub-agent's, say) naming a third: the lines the launcher's provider read takes, written as the
// rollout file holds them; Codex resumes under the last event's, whatever thread it names (measured, GAPS
// `model-provider`).
function settledRollout(developerInstructions: string | null): string {
  return `${jsonl.stringify([
    {
      timestamp: HEADER.timestamp,
      ordinal: 0,
      type: "session_meta",
      payload: { ...HEADER, model_provider: "example-provider" },
    },
    {
      timestamp: "2026-03-04T16:00:01.000Z",
      ordinal: 1,
      type: "event_msg",
      payload: {
        type: "thread_settings_applied",
        thread_id: SESSION,
        thread_settings: settingsOf("later-provider", developerInstructions),
      },
    },
    {
      timestamp: "2026-03-04T16:00:02.000Z",
      ordinal: 2,
      type: "event_msg",
      payload: {
        type: "thread_settings_applied",
        thread_id: "00000000-0000-4000-8000-00000000eeee",
        thread_settings: settingsOf("other-thread-provider", null),
      },
    },
  ])}\n`;
}

// The catalog the stand-in prints for `debug models --bundled`: the model the tests configure, under the v2 runtime.
const FAKE_CATALOG = JSON.stringify({
  models: [
    {
      slug: "example-model",
      visibility: "list",
      use_responses_lite: false,
      priority: 1,
      supported_reasoning_levels: [],
      multi_agent_version: "v2",
    },
  ],
});

// A stand-in codex: prints a version, or its catalog, records its arguments and environment, exits as told.
function fakeCodex(dir: string, exit = 0, versionLine = "codex-cli 9.9.9"): string {
  const path = join(dir, "codex");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `if [ "$1" = "--version" ]; then echo "${versionLine}"; exit 0; fi`,
      `if [ "$1" = "debug" ]; then printf '%s' '${FAKE_CATALOG}'; exit 0; fi`,
      `printf '%s\\037' "$@" >> "$CODEX_HOME/args.txt"; printf '\\036' >> "$CODEX_HOME/args.txt"`,
      'pwd > "$CODEX_HOME/cwd.txt"',
      `printf '%s\\n' "$HOME" > "$CODEX_HOME/home.txt"`,
      'echo "fake failure" >&2',
      `exit ${exit}`,
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);

  return path;
}

// The argument lists the stand-in was run with under `home`, one per run in run order: a run is one record of
// args.txt, its arguments each closed by a unit separator and the record by a record separator, so a second run,
// an empty argument and a newline anywhere in an argument all read back.
function invocations(home: string): string[][] {
  if (!existsSync(join(home, "args.txt"))) return [];

  return parseCsv(readFileSync(join(home, "args.txt"), "utf8"), {
    delimiter: "\x1f",
    record_delimiter: "\x1f\x1e",
    quote: false,
    relax_column_count: true,
  }) as string[][];
}

/** The config `env` writes under `home` once the thread's rollout there is `rollout`: the provider fields read back. */
async function configOf(home: string, rollout: string): Promise<ProviderConfig> {
  const path = locate(home, SESSION);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rollout);
  await launch.env({
    home,
    userHome: home,
    workspace: home,
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(home, "/tmp/example-temp"),
    model: "example-model",
    sessionId: SESSION,
  });

  return parseToml(readFileSync(join(home, "config.toml"), "utf8")) as ProviderConfig;
}

/** A header line naming `provider`, or naming none. */
function headerOf(provider: string | undefined): string {
  const payload = { ...HEADER, ...(provider === undefined ? {} : { model_provider: provider }) };

  return `${jsonl.stringify([{ timestamp: HEADER.timestamp, ordinal: 0, type: "session_meta", payload }])}\n`;
}

// The fence shows the launch's configured paths to the live run: an absolute `experimental_compact_prompt_file`
// is read where it stands by Codex and the derive alike, and a claim's fresh entry would hide it (a fenced check of
// 0.179.0 stopped on the missing file before). It is bound from the real place the kernel walks to at its
// normalized spelling, a `..` collapsed before a link beside it is followed as Codex collapses it, so
// `link/../prompt` is the link's sibling, and the preflight that refuses a directory reads that sibling too; a
// missing one is none, so Codex stops in the fence as it would on the host; one under the workspace is the laid
// tree's, which the preflight reads from the supplied tree, never from the claim on this host. A relative path or
// one under `~` is laid under its home by `placementPaths`, so it is none here; so is a home with no key or no
// config.toml. The file is read through the launcher's own config reader, so one that is not TOML refuses as env does.
test("configuredPaths binds an absolute compaction prompt file from where it stands at its normalized spelling; nothing for a missing one, one under the workspace, a relative one, one under the user home, no key, or no config.toml", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  const workspace = join(home, "ws");
  const tree = join(home, "tree");
  const roots = { home, userHome: home, workspace, tree: workspace };
  const placement = roots;
  const config = join(home, "config.toml");
  const prompts = join(home, "prompts");
  const target = join(home, "target");
  mkdirSync(prompts);
  mkdirSync(join(target, "sub"), { recursive: true });
  mkdirSync(join(target, "compact.md"));
  // The claim holds a directory of the prompt's name where the supplied tree holds the file.
  mkdirSync(join(workspace, "prompts", "compact.md"), { recursive: true });
  mkdirSync(join(tree, "prompts"), { recursive: true });
  writeFileSync(join(prompts, "compact.md"), "Summarize.\n");
  writeFileSync(join(tree, "prompts", "compact.md"), "Summarize.\n");
  symlinkSync(join(target, "sub"), join(prompts, "link"));
  // The launcher's placement: the laid tree stands for the workspace, the homes where they are.
  const laid = { ...roots, tree };

  expect(launch.configuredPaths(laid)).toEqual([]);

  writeFileSync(config, 'model = "example-model"\n');
  expect(launch.configuredPaths(laid)).toEqual([]);

  for (const relative of ["prompts/compact.md", "~/prompts/compact.md"]) {
    writeFileSync(config, `experimental_compact_prompt_file = ${JSON.stringify(relative)}\n`);
    expect(launch.configuredPaths(laid)).toEqual([]);
  }

  // Through the link, `..` would reach the target's directory of that name; collapsed first, as Codex collapses
  // it, it is the file beside the link, and the preflight that refuses a directory reads the same path.
  const spelled = `${prompts}/link/../compact.md`;
  writeFileSync(config, `experimental_compact_prompt_file = ${JSON.stringify(spelled)}\n`);
  expect(launch.configuredPaths(laid)).toEqual([
    { from: join(realpathSync(home), "prompts", "compact.md"), at: join(prompts, "compact.md") },
  ]);
  expect(configuredHomePaths(homeConfig(viewOf(placement), placement))).toEqual([]);

  const inside = `${workspace}/prompts/missing/../compact.md`;
  writeFileSync(config, `experimental_compact_prompt_file = ${JSON.stringify(inside)}\n`);
  expect(launch.configuredPaths(laid)).toEqual([]);
  expect(configuredHomePaths(homeConfig(viewOf(laid), laid))).toEqual([]);

  // A harness home inside the claim: the fence shows the laid tree at the claim whole and lays the home elsewhere,
  // so a prompt spelled under that home is the tree's file there, whatever stands on this host.
  const nestedHome = join(workspace, ".codex");
  const nested = { home: nestedHome, userHome: workspace, workspace, tree };
  mkdirSync(join(nestedHome, "compact.md"), { recursive: true });
  mkdirSync(join(tree, ".codex"), { recursive: true });
  writeFileSync(join(tree, ".codex", "compact.md"), "Summarize.\n");
  const underHome = join(nestedHome, "compact.md");
  writeFileSync(
    join(nestedHome, "config.toml"),
    `experimental_compact_prompt_file = ${JSON.stringify(underHome)}\n`,
  );
  expect(launch.configuredPaths(nested)).toEqual([]);
  expect(configuredHomePaths(homeConfig(viewOf(nested), nested))).toEqual([]);

  writeFileSync(
    config,
    `experimental_compact_prompt_file = ${JSON.stringify(join(prompts, "missing.md"))}\n`,
  );
  expect(launch.configuredPaths(laid)).toEqual([]);

  // A prompt outside the workspace that this host's link carries into it: the fence shows the laid tree at the
  // claim, so the tree's copy is the source, and a prompt the tree lacks is none, as the fenced Codex finds it.
  symlinkSync(join(workspace, "prompts", "shared.md"), join(prompts, "into-shared.md"));
  symlinkSync(join(workspace, "prompts", "private.md"), join(prompts, "into-private.md"));
  writeFileSync(join(workspace, "prompts", "shared.md"), "host\n");
  writeFileSync(join(workspace, "prompts", "private.md"), "host\n");
  writeFileSync(join(tree, "prompts", "shared.md"), "laid\n");
  for (const [name, bound] of [
    [
      "into-shared.md",
      [
        {
          from: join(realpathSync(tree), "prompts", "shared.md"),
          at: join(prompts, "into-shared.md"),
        },
      ],
    ],
    ["into-private.md", []],
  ] as const) {
    writeFileSync(
      config,
      `experimental_compact_prompt_file = ${JSON.stringify(join(prompts, name))}\n`,
    );
    expect(launch.configuredPaths(laid)).toEqual(bound);
  }

  writeFileSync(config, "= broken\n");
  expect(() => launch.configuredPaths(laid)).toThrow(`${config}:1:1 is not TOML`);
});

// A link inside the workspace that reaches outside it: the fence shows the workspace at the claim as it stands, so
// the link's text is walked from the claim, and the derive reads what it lands on there (this host's file beside
// the claim), never the file beside the workspace's own path, which the link reaches outside the fence.
test("the compaction prompt behind a link out of the workspace reads where the link lands from the claim, never beside the workspace's own path", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const real = realpathSync(scratch.path);
  const source = join(real, "source", "work");
  const claimed = join(real, "claimed", "work");
  const home = join(real, "home");
  mkdirSync(source, { recursive: true });
  mkdirSync(claimed, { recursive: true });
  mkdirSync(home);
  writeFileSync(join(real, "source", "prompt.md"), "SOURCE\n");
  writeFileSync(join(real, "claimed", "prompt.md"), "CLAIM\n");
  symlinkSync(join("..", "prompt.md"), join(source, "link.md"));
  writeFileSync(
    join(home, "config.toml"),
    `experimental_compact_prompt_file = ${JSON.stringify(join(claimed, "link.md"))}\n`,
  );
  const placement = { home, userHome: real, workspace: claimed, tree: source };
  const config = homeConfig(viewOf(placement), placement);

  expect(layeredSettings(config, homeDiscovery(config), layerStack([])).compactPrompt).toBe(
    "CLAIM",
  );
});

test("env writes the config.toml a private CODEX_HOME reads, with the keys this version accepts, the recorder's key in the variable env_key names, and names both homes", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const userHome = scratch.path;
  const home = join(userHome, "codex-home");
  const env = await launch.env({
    home,
    userHome,
    workspace: join(userHome, "ws"),
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(userHome, "/tmp/example-temp"),
    model: "example-model",
    sessionId: SESSION,
  });
  const config = parseToml(readFileSync(join(home, "config.toml"), "utf8"), {
    integersAsBigInt: true,
  });
  const providers = config.model_providers as Record<string, Record<string, unknown>>;

  expect(env).toEqual({ HOME: userHome, CODEX_HOME: home, OPENAI_API_KEY: RECORDER.key });
  expect(config).toMatchObject({
    model: "example-model",
    model_provider: "verbatim",
    web_search: "disabled",
    analytics: { enabled: false },
  });
  expect(providers).toEqual({
    verbatim: {
      name: "verbatim",
      base_url: "http://127.0.0.1:4242/v1",
      env_key: "OPENAI_API_KEY",
      wire_api: "responses",
    },
  });
  expect(env[String(providers.verbatim?.env_key)]).toBe(RECORDER.key);
  // An integer in kind, whatever the writer does with a home's floats: Codex's `Option<i64>` key refuses a float.
  const autoCompact = config.model_auto_compact_token_limit;
  expect(typeof autoCompact).toBe("bigint");
  expect(Number(autoCompact)).toBeGreaterThan(0);
  expect(launch.tokensBeforeCompact).toBeGreaterThan(Number(autoCompact));
  expect(config).not.toHaveProperty("preferred_auth_method");
});

// A real provider's endpoint: codex appends /responses to base_url, so the URL goes as given, path included; the
// key rides in the variable env_key names; the headers are the table's http_headers, a repeated name's values
// joined; and no compaction limit is written, so the binary keeps its own.
test("env spells a real endpoint: base_url is the URL as given, the key is in the env_key variable, the headers are http_headers, and no compaction limit is written", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  const env = await launch.env({
    home,
    userHome: home,
    workspace: join(home, "ws"),
    endpoint: REAL_ENDPOINT,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(home, "/tmp/example-temp"),
    model: "example-model",
    sessionId: SESSION,
  });
  const config = parseToml(readFileSync(join(home, "config.toml"), "utf8"));

  expect(env.OPENAI_API_KEY).toBe(REAL_ENDPOINT.key);
  expect(config.model_providers).toEqual({
    verbatim: {
      name: "verbatim",
      base_url: "https://gateway.example.com/llm",
      env_key: "OPENAI_API_KEY",
      wire_api: "responses",
      http_headers: { "anthropic-beta": "feature-one, feature-two", "x-test": "1" },
    },
  });
  expect(config).not.toHaveProperty("model_auto_compact_token_limit");
});

// A caller's home lays its config.toml into the sandbox, so a fenced run meets the home's own settings (measured on
// 0.179.0: an effort, a summary, a tier and a feature switch each reached the request this way), under the keys the
// launcher must own for the recorder to answer; the auto-compact limit is the launcher's only for a home with no
// config.toml, which has run Codex under the launcher's alone, as `compactionLimits` reads such a home.
test("env forwards the keys the derivation reads or refuses from a laid config.toml under the launcher's own, leaves the inert keys behind, and writes the auto-compact limit for a home with no config.toml alone", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  writeFileSync(
    join(home, "config.toml"),
    [
      'model = "example-other"',
      'model_provider = "elsewhere"',
      'model_reasoning_effort = "high"',
      "model_context_window = 10000.0",
      'personality = "friendly"',
      "daybreak = true",
      'developer_instructions = "Be brief."',
      "project_root_markers = []",
      'web_search = "live"',
      "hide_agent_reasoning = true",
      "",
      "[features]",
      "reasoning_effort_override = false",
      "",
      "[agents]",
      "max_depth = 2",
      "",
      "[tools.update_plan]",
      "",
      "[analytics]",
      "enabled = true",
      'sink = "stdout"',
      "",
      '[projects."/home/example/project"]',
      'trust_level = "untrusted"',
      "",
      "[model_providers.elsewhere]",
      'name = "Elsewhere"',
      'base_url = "https://example.com/v1"',
      "",
    ].join("\n"),
  );
  await launch.env({
    home,
    userHome: home,
    workspace: join(home, "ws"),
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(home, "/tmp/example-temp"),
    model: "example-model",
    sessionId: SESSION,
  });

  // Read as Codex's integer keys read it: the home's float stays a float, which the loader then refuses, as the
  // derivation does; no limit is written over a home that holds a config.toml. The keys measured inert
  // (`personality`, `daybreak`, the `agents` table, an empty `tools.update_plan` table) and the keys the derivation
  // reads (`developer_instructions`, `project_root_markers`) are forwarded whole, a live run meeting them as the
  // home has them; `hide_agent_reasoning`, which reaches no request, the home's provider table and its analytics
  // sink stay behind.
  const written = readFileSync(join(home, "config.toml"), "utf8");
  expect(written).toContain("model_context_window = 10000.0");
  expect(parseToml(written, { integersAsBigInt: true })).toEqual({
    model: "example-model",
    model_provider: "verbatim",
    model_reasoning_effort: "high",
    model_context_window: 10000,
    personality: "friendly",
    daybreak: true,
    developer_instructions: "Be brief.",
    project_root_markers: [],
    web_search: "disabled",
    features: { reasoning_effort_override: false },
    agents: { max_depth: 2n },
    tools: { update_plan: {} },
    projects: { "/home/example/project": { trust_level: "untrusted" } },
    analytics: { enabled: false },
    model_providers: {
      verbatim: {
        name: "verbatim",
        base_url: "http://127.0.0.1:4242/v1",
        env_key: "OPENAI_API_KEY",
        wire_api: "responses",
      },
    },
  });
});

// A laid config.toml Codex itself could not load is refused by its path and position alone: the parser's own
// message quotes the file's lines, and a config.toml holds private values beside the fault.
test("env refuses a laid config.toml that is not TOML by its path and position, quoting no line of it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  writeFileSync(
    join(home, "config.toml"),
    'model_auto_compact_token_limit =\napi_key = "sk-private-value"\n',
  );
  let thrown = "";
  try {
    await launch.env({
      home,
      userHome: home,
      workspace: join(home, "ws"),
      endpoint: RECORDER,
      window: launch.probeWindow,
      tempDir: "/tmp/example-temp",
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart(home, "/tmp/example-temp"),
      model: "example-model",
      sessionId: SESSION,
    });
  } catch (error) {
    thrown = messageOf(error);
  }

  expect(thrown).toMatch(
    new RegExp(`^${escapeRegExp(join(home, "config.toml"))}:\\d+:\\d+ is not TOML$`),
  );
});

// JSON's escaping leaves a DEL raw, and TOML refuses one raw in a basic string: the hand-written config was not
// TOML once a value carried one.
test("env writes a config a TOML parser reads back whole, a model name carrying a DEL included", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const home = scratch.path;
  const model = "example\u007fmodel";
  await launch.env({
    home,
    userHome: home,
    workspace: home,
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(home, "/tmp/example-temp"),
    model,
    sessionId: SESSION,
  });

  const config = parseToml(readFileSync(join(home, "config.toml"), "utf8"));

  expect(config.model).toBe(model);
});

// The built-in `openai` provider names no `env_key` at 0.179.0 and `exec` reads CODEX_API_KEY, so the key rides
// there for a thread under it and in the table's OPENAI_API_KEY otherwise; measured in the fence with the recorder:
// under the built-in with OPENAI_API_KEY alone no credential header went, with CODEX_API_KEY the bearer did.
test("env hands the key to the built-in openai provider through CODEX_API_KEY and to the launcher's table through OPENAI_API_KEY, never both", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const input = (home: string, provider: string | undefined) => ({
    home,
    userHome: home,
    workspace: join(home, "ws"),
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: join(home, "tmp"),
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(home, join(home, "tmp")),
    model: "example-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
    ...(provider === undefined ? {} : { provider }),
  });

  const builtIn = await launch.env(input(join(scratch.path, "built-in"), "openai"));
  const own = await launch.env(input(join(scratch.path, "own"), undefined));

  expect(builtIn.CODEX_API_KEY).toBe(RECORDER.key);
  expect(builtIn).not.toHaveProperty("OPENAI_API_KEY");
  expect(own.OPENAI_API_KEY).toBe(RECORDER.key);
  expect(own).not.toHaveProperty("CODEX_API_KEY");
});

// A thread Codex ran records the provider it ran under, and `exec resume` refuses a thread whose provider the
// config has no table for (0.179.0: `modelProviderNotConfigured`, measured in the fence with a rollout naming a
// foreign id), so the recorder's table is written under the thread's own id.
test("env names the recorded provider: a foreign id is the table and the key, pointing at the recorder; the launcher's own name stands for none; the built-in openai takes openai_base_url and another built-in is refused", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const under = (name: string, provider: string | undefined) =>
    configOf(join(scratch.path, name), headerOf(provider));

  const foreign = await under("foreign", "example-provider");
  const own = await under("own", "verbatim");
  const none = await under("none", undefined);
  // The built-in `openai` takes its endpoint from `openai_base_url`: its `model_providers` table takes a catalog
  // URL alone (`config_toml.rs`); another built-in takes overrides the launcher does not write.
  const builtIn = await under("built-in", "openai");

  expect(foreign.model_provider).toBe("example-provider");
  expect(Object.keys(foreign.model_providers ?? {})).toEqual(["example-provider"]);
  expect(foreign.model_providers?.["example-provider"]?.base_url).toBe("http://127.0.0.1:4242/v1");
  expect(own.model_provider).toBe("verbatim");
  expect(Object.keys(own.model_providers ?? {})).toEqual(["verbatim"]);
  expect(none.model_provider).toBe("verbatim");
  expect(Object.keys(none.model_providers ?? {})).toEqual(["verbatim"]);
  expect(builtIn.model_provider).toBe("openai");
  expect(builtIn.openai_base_url).toBe("http://127.0.0.1:4242/v1");
  expect(builtIn.model_providers).toBeUndefined();
  // Codex tells its built-in by the display name "OpenAI" (`is_openai`), so a custom table's name is the
  // launcher's own, whatever the id is spelled like.
  const spelled = await under("spelled", "OpenAI");
  expect(spelled.model_providers?.OpenAI?.name).toBe("verbatim");
  expect(foreign.model_providers?.["example-provider"]?.name).toBe("verbatim");
  await expect(under("bedrock", "amazon-bedrock")).rejects.toThrow(
    "the thread records the model provider amazon-bedrock",
  );
  // Codex resumes under the last settings event's provider before the header's, another thread's event included
  // (measured on 0.179.0: the turn ran with that provider's table alone, `modelProviderNotConfigured` named it
  // with the owned event's table alone).
  expect((await configOf(join(scratch.path, "settled"), settledRollout(null))).model_provider).toBe(
    "other-thread-provider",
  );
});

// JSON leaves U+2028 unescaped inside a string, and node's readline takes it for a line ending: a settings event
// whose developer instructions held one came apart into two lines that were no JSON, and the provider it named was
// lost to the header's, under which Codex refuses the resume. The control is the same event with the character escaped.
test("env reads the provider from a settings event whose text holds a Unicode line separator, as from the escaped spelling", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  // The header and the event carrying the separator alone, so the provider read is that event's own.
  const separated = `${settledRollout("one\u2028two").trimEnd().split("\n").slice(0, 2).join("\n")}\n`;
  const escaped = separated.replace("\u2028", "\\u2028");

  const providerOf = async (name: string, rollout: string) =>
    (await configOf(join(scratch.path, name), rollout)).model_provider;

  expect(await providerOf("escaped", escaped)).toBe("later-provider");
  expect(await providerOf("separated", separated)).toBe("later-provider");
});

test("binary reads the version of the codex on PATH; none when PATH has no codex; a refusal when it prints no version", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const path = fakeCodex(dir);

  expect(await onPath(dir, () => launch.binary())).toEqual({ path, version: "9.9.9" });
  expect(await onPath(join(dir, "empty"), () => launch.binary())).toBeUndefined();

  fakeCodex(dir, 0, "something else");
  await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
    'printed "something else", not a version',
  );
});

test("an installed codex's --version runs under the caller's own CODEX_HOME, untouched by the launcher", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const path = join(scratch.path, "codex");
  writeFileSync(
    path,
    '#!/bin/sh\n[ "$CODEX_HOME" = "/example/caller-home" ] || { echo "CODEX_HOME is $CODEX_HOME" >&2; exit 5; }\necho "codex-cli 9.9.9"\n',
    { mode: 0o755 },
  );

  const found = await withVariable("CODEX_HOME", "/example/caller-home", () =>
    onPath(scratch.path, () => launch.binary()),
  );

  expect(found).toEqual({ path, version: "9.9.9" });
});

test("binary reports a codex whose --version exits non-zero, rather than saying there is none", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const path = join(dir, "codex");
  writeFileSync(path, "#!/bin/sh\necho 'broken install' >&2\nexit 3\n");
  chmodSync(path, 0o755);

  await expect(onPath(dir, () => launch.binary())).rejects.toThrow(
    `${path} --version exited 3: broken install`,
  );
});

test("resume refuses a home whose sessions path cannot be read, rather than seeding over it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "sessions"), "not a directory");

  await expect(
    launch.resume({ home, userHome: dir, workspace: dir, sessionId: SESSION, text: "x", binary }),
  ).rejects.toThrow("ENOTDIR");
  expect(invocations(home)).toEqual([]);
});

// `exec resume` keeps the thread's recorded model over the config's (`launch_value` in `exec/src/lib.rs`: config.toml
// is no launch source), so the model goes on the command line, where `--model` is a global flag (`exec/src/cli.rs`).
test("resume runs the given binary in the workspace: the headless flags, the config's model as --model, then resume and the id, the text last", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const workspace = join(dir, "ws");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  await launch.env({
    home,
    userHome: dir,
    workspace,
    endpoint: RECORDER,
    window: launch.probeWindow,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(dir, "/tmp/example-temp"),
    model: "m",
    sessionId: SESSION,
  });
  mkdirSync(home, { recursive: true });
  await launch.resume({
    home,
    userHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "-C is text here",
    binary,
  });

  expect(invocations(home)).toEqual([
    [
      "exec",
      "--skip-git-repo-check",
      "--dangerously-bypass-approvals-and-sandbox",
      "--json",
      "--model",
      "m",
      "resume",
      SESSION,
      "--",
      "-C is text here",
    ],
  ]);
  // The stand-in prints its physical working directory, so a scratch root behind a symlink is resolved too.
  expect(readFileSync(join(home, "cwd.txt"), "utf8").trimEnd()).toBe(realpathSync(dir));
  expect(readFileSync(join(home, "home.txt"), "utf8").trimEnd()).toBe(dir);
});

// A probe under the built-in provider starts a thread the home holds none of: `env` names the asked provider
// (measured: codex keeps the built-in identity under openai_base_url) and the seed records it, so the resumed thread
// reads the table `env` wrote (`resumed_thread_settings`). The seed names the runtime a fresh thread of the
// configured model takes, read from the catalog the binary prints, since Codex resumes the seed and gives a
// resumed thread naming none v1 whatever the catalog says (`multi_agent_version_from_items`).
test("env on a home without the thread names the asked provider, and resume seeds the thread under it and under the catalog's runtime for the configured model", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  const envUnder = (provider: string) =>
    launch.env({
      home,
      userHome: dir,
      workspace: dir,
      endpoint: RECORDER,
      window: launch.probeWindow,
      tempDir: "/tmp/example-temp",
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart(dir, "/tmp/example-temp"),
      model: "example-model",
      provider,
      sessionId: SESSION,
    });
  const configured = () => parseToml(readFileSync(join(home, "config.toml"), "utf8"));
  await envUnder("openai");
  expect(configured().model_provider).toBe("openai");
  expect(configured().openai_base_url).toBe("http://127.0.0.1:4242/v1");
  // An asked built-in other than openai is refused on the fresh home as a recorded one is, never written as a
  // custom table Codex rejects.
  await expect(envUnder("ollama")).rejects.toThrow(
    "a Codex built-in the launcher does not point at its endpoint",
  );

  await launch.resume({
    home,
    userHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "x",
    binary,
  });
  const [meta] = readFileSync(locate(home, SESSION), "utf8").trimEnd().split("\n");
  const payload = (
    JSON.parse(meta ?? "{}") as {
      payload: { model_provider: string; multi_agent_version?: string };
    }
  ).payload;
  expect(payload.model_provider).toBe("openai");
  expect(payload.multi_agent_version).toBe("v2");

  // The thread's own record wins over an asked provider once it is written.
  await envUnder("example-provider");
  expect(configured().model_provider).toBe("openai");
});

test("resume on a home without the thread seeds one session_meta line under the id, with no base instructions and, under a home naming no model, no runtime", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  const binary = { path: fakeCodex(dir), version: "9.9.9" };
  mkdirSync(home, { recursive: true });
  await launch.resume({
    home,
    userHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "Hello.",
    binary,
  });
  await launch.resume({
    home,
    userHome: dir,
    workspace: dir,
    sessionId: SESSION,
    text: "\nAgain.\nAnd more.",
    binary,
  });

  const path = locate(home, SESSION);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  const first = JSON.parse(lines[0] ?? "{}") as {
    type: string;
    ordinal: number;
    payload: Record<string, unknown>;
  };

  expect(lines).toHaveLength(1);
  expect(first.type).toBe("session_meta");
  expect(first.ordinal).toBe(0);
  expect(first.payload).toMatchObject({
    id: SESSION,
    session_id: SESSION,
    cwd: dir,
    runtime_workspace_roots: [dir],
    cli_version: "9.9.9",
    model_provider: "verbatim",
  });
  expect(first.payload.base_instructions).toBeUndefined();
  expect(first.payload.multi_agent_version).toBeUndefined();
  expect(invocations(home).map((args) => args.at(-1))).toEqual(["Hello.", "\nAgain.\nAnd more."]);
});

test("compact is one more resumed turn, and a non-zero exit surfaces with the binary's stderr", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  await launch.compact({
    home,
    userHome: dir,
    workspace: dir,
    sessionId: SESSION,
    binary: { path: fakeCodex(dir), version: "9.9.9" },
  });
  expect(invocations(home)).toEqual([
    [
      "exec",
      "--skip-git-repo-check",
      "--dangerously-bypass-approvals-and-sandbox",
      "--json",
      "resume",
      SESSION,
      "--",
      "Continue.",
    ],
  ]);

  const failing = { path: fakeCodex(join(dir, "home"), 3), version: "9.9.9" };
  await expect(
    launch.resume({
      home,
      userHome: dir,
      workspace: dir,
      sessionId: SESSION,
      text: "x",
      binary: failing,
    }),
  ).rejects.toThrow("exited 3: fake failure");
});

// A platform package as the registry serves it: package.json at its top, and per listed triple
// package/vendor/<triple>/bin/codex, a stand-in without the executable bit printing the version given for it once
// CODEX_HOME names the folder it is run from through the link at its top, since the real binary lays helper
// binaries under CODEX_HOME on --version; codex-package.json beside bin/, by which the binary knows its package; and
// codex-path/rg beside them, which the package must keep.
async function packageTarball(
  dir: string,
  versions: Readonly<Record<string, string>>,
): Promise<Blob> {
  const root = join(dir, "tarball");
  mkdirSync(join(root, "package"), { recursive: true });
  writeFileSync(join(root, "package", "package.json"), "{}\n");
  for (const [triple, version] of Object.entries(versions)) {
    const vendor = join(root, "package", "vendor", triple);
    mkdirSync(join(vendor, "bin"), { recursive: true });
    mkdirSync(join(vendor, "codex-path"), { recursive: true });
    writeFileSync(
      join(vendor, "codex-package.json"),
      '{ "layoutVersion": 1, "entrypoint": "bin/codex" }\n',
    );
    writeFileSync(
      join(vendor, "bin", "codex"),
      [
        "#!/bin/sh",
        `here=$(cd "\${0%/*}" && pwd)`,
        '[ "$CODEX_HOME" = "$here" ] || { echo "CODEX_HOME is $CODEX_HOME, not $here" >&2; exit 5; }',
        `echo "codex-cli ${version}"`,
        "",
      ].join("\n"),
      { mode: 0o644 },
    );
    writeFileSync(join(vendor, "codex-path", "rg"), "");
  }

  return tarballOf(root, ["package"]);
}

test("latest is the launcher package's tag; fetch unpacks the platform package at that version whole, picks this platform's vendor directory among the others, and links the executable at the folder's top, where binary finds it", async () => {
  const triple = TRIPLES[PLATFORM];
  if (triple === undefined) throw new Error(`no triple is known for ${PLATFORM}`);

  const decoy = Object.entries(TRIPLES).find(([key]) => key !== PLATFORM)?.[1] ?? "";
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const dir = scratch.path;
  const tarball = await packageTarball(dir, { [triple]: FETCHED, [decoy]: "0.0.0" });
  const routes = { [LATEST_PATH]: JSON.stringify({ version: FETCHED }), [TARBALL_PATH]: tarball };
  await withRegistry(routes, async (requested) => {
    const into = join(dir, "into");
    const version = await launch.latest();
    const binary = await launch.fetch(version, into);

    expect(version).toBe(FETCHED);
    // The root is the vendor directory the binary reads ripgrep and its resources from, by its real path.
    expect(binary).toEqual({
      path: join(into, "codex"),
      version: FETCHED,
      root: join(realpathSync(into), "package", "vendor", triple),
    });
    expect(requested).toEqual([LATEST_PATH, TARBALL_PATH]);
    // The link at the folder's top is relative, so the folder can be copied or moved whole, and the package stays
    // around the executable, which reads ripgrep and its resources beside itself.
    expect(readlinkSync(join(into, "codex"))).toBe(
      join("package", "vendor", triple, "bin", "codex"),
    );
    expect(readdirSync(into).sort()).toEqual(["codex", "package"]);
    expect(existsSync(join(into, "package", "package.json"))).toBe(true);
    expect(existsSync(join(into, "package", "vendor", triple, "codex-path", "rg"))).toBe(true);
    // The fetched binary's version run got CODEX_HOME from the launcher; an installed one's keeps the caller's.
    expect(
      await withVariable("CODEX_HOME", into, () => onPath(into, () => launch.binary())),
    ).toEqual(binary);
  });
});

// Codex ships one static musl build per linux architecture under the glibc host's name, so the contract's musl
// spelling must map to it rather than to no package; a host it publishes nothing for is refused by its spelling.
test("a linux host without glibc takes the package named for the glibc host; a host codex publishes nothing for is refused by name, a win32 host for the fence it lacks", () => {
  const musl = platformPackage("linux-arm64-musl");

  expect(musl.tarballVersion?.("1.2.3")).toBe("1.2.3-linux-arm64");
  expect(musl.entry).toBe(join("vendor", "aarch64-unknown-linux-musl", "bin", "codex"));
  expect(() => platformPackage("freebsd-x64")).toThrow("no codex package is known for freebsd-x64");
  expect(() => platformPackage("win32-x64")).toThrow("the sandbox has no fence there");
});

// The standalone installer lays the native binary as the platform package does, codex-package.json beside its bin/,
// which is how the binary itself finds its package; nothing above that directory names the layout, and the npm
// launcher script, or a codex with nothing beside it, has no root to declare.
test("binary declares the package a native codex reads its files from, codex-package.json beside its bin; none for a codex with nothing beside it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const release = join(scratch.path, "releases", "9.9.9-x");
  mkdirSync(join(release, "bin"), { recursive: true });
  writeFileSync(join(release, "codex-package.json"), '{ "layoutVersion": 1 }\n');
  const standalone = fakeCodex(join(release, "bin"));
  const plain = fakeCodex(scratch.path);
  // Not the layout: a codex outside a bin/ under the marker, or in a bin/ beside a directory of the marker's name.
  const tools = join(scratch.path, "home-like", "tools");
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(scratch.path, "home-like", "codex-package.json"), "{}\n");
  const outsideBin = fakeCodex(tools);
  const dirMarked = join(scratch.path, "dir-marked", "bin");
  mkdirSync(dirMarked, { recursive: true });
  mkdirSync(join(scratch.path, "dir-marked", "codex-package.json"));
  const besideDir = fakeCodex(dirMarked);

  expect(await onPath(join(release, "bin"), () => launch.binary())).toEqual({
    path: standalone,
    version: "9.9.9",
    root: realpathSync(release),
  });
  expect(await onPath(scratch.path, () => launch.binary())).toEqual({
    path: plain,
    version: "9.9.9",
  });
  expect(await onPath(tools, () => launch.binary())).toEqual({
    path: outsideBin,
    version: "9.9.9",
  });
  expect(await onPath(dirMarked, () => launch.binary())).toEqual({
    path: besideDir,
    version: "9.9.9",
  });
});

// A home skill root that is a link is read at its configured spelling, the place the fence lays the copy at, so the
// shared tree behind it is declared nowhere: the copy carries it.
test("configuredPaths declares nothing for the tree behind a linked home skill root", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const shared = join(root, "shared");
  const workspace = join(root, "work");
  mkdirSync(home);
  mkdirSync(workspace);
  mkdirSync(join(shared, "demo"), { recursive: true });
  writeFileSync(join(shared, "demo", "SKILL.md"), "---\nname: demo\ndescription: Shared.\n---\n");
  symlinkSync(shared, join(home, "skills"));

  expect(launch.configuredPaths({ home, userHome: root, workspace, tree: workspace })).toEqual([]);
});

// Codex's skill walk follows a directory link under a workspace root (`discovery.rs`), so a link leading out of the
// workspace reads a directory the fence's fresh tree would hide: the launch runs the derive's walk over the one view
// and declares the directory at its real place and the skill file read there (the directory link is the derive's
// route to it; a file link is passed over, so none is declared for one).
test("configuredPaths declares the directory a workspace skill root's link leads out to, and the skill file read there", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const shared = join(root, "shared");
  const workspace = join(root, "work");
  mkdirSync(home);
  mkdirSync(shared);
  writeFileSync(join(shared, "SKILL.md"), "---\nname: demo\ndescription: Shared.\n---\n");
  mkdirSync(join(workspace, ".agents", "skills"), { recursive: true });
  symlinkSync(join("..", "..", "..", "shared"), join(workspace, ".agents", "skills", "demo"));
  const roots = { home, userHome: join(root, "os-home"), workspace, tree: workspace };

  expect(launch.configuredPaths(roots)).toEqual([
    { at: shared, from: shared },
    { at: join(shared, "SKILL.md"), from: join(shared, "SKILL.md") },
  ]);
});

// Codex reads the project's AGENTS.md through a link (`std::fs::read` follows it, `agents_md.rs`); a target outside
// the workspace is what a fence's fresh entry would hide, so it is declared from its real place at its spelling, and
// the fence shows it read-only; a regular AGENTS.md is the tree's and declares nothing (GAPS symlink-out).
test("configuredPaths declares the target of a linked AGENTS.md outside the workspace, from its real place at its spelling; a regular AGENTS.md declares nothing", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const workspace = join(root, "ws");
  mkdirSync(home);
  mkdirSync(workspace);
  const roots = { home, userHome: join(root, "os-home"), workspace, tree: workspace };

  writeFileSync(join(workspace, "AGENTS.md"), "# Project\n");
  expect(launch.configuredPaths(roots)).toEqual([]);

  rmSync(join(workspace, "AGENTS.md"));
  writeFileSync(join(root, "shared.md"), "# Shared\n");
  symlinkSync(join("..", "shared.md"), join(workspace, "AGENTS.md"));
  expect(launch.configuredPaths(roots)).toEqual([
    { at: join(root, "shared.md"), from: join(root, "shared.md") },
  ]);
});

// The document walk's budget is the one the fenced run's loader settles: the home's `project_doc_max_bytes` under a
// trusted layer's (config/src/loader/mod.rs folds the project layers over the user layer; `layeredBudget`), so a
// home reading nothing (0) and a trusted `.codex/config.toml` raising it to 1024 reads the document, and the launch
// declares the file its link leads out to; under the home's value alone the walk read nothing and the fence lacked
// the file the derive quoted. The one key is read whatever else the layer sets: beside a key the derive refuses
// through a layer (`model_context_window`, unmeasured there), the live run the refusal points at still reads the
// document, so the launch still binds it.
test("configuredPaths declares a linked AGENTS.md's target under the budget a trusted layer sets over a home that reads nothing, a key the derive refuses beside it or not", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const workspace = join(root, "ws");
  mkdirSync(home);
  mkdirSync(join(workspace, ".git"), { recursive: true });
  writeFileSync(join(root, "note.md"), "# Note\n");
  symlinkSync(join("..", "note.md"), join(workspace, "AGENTS.md"));
  writeFileSync(
    join(home, "config.toml"),
    `project_doc_max_bytes = 0\n[projects.${JSON.stringify(workspace)}]\ntrust_level = "trusted"\n`,
  );
  const roots = { home, userHome: join(root, "os-home"), workspace, tree: workspace };

  expect(launch.configuredPaths(roots)).toEqual([]);

  mkdirSync(join(workspace, ".codex"));
  const layer = join(workspace, ".codex", "config.toml");
  const declared = [{ at: join(root, "note.md"), from: join(root, "note.md") }];
  writeFileSync(layer, "project_doc_max_bytes = 1024\n");
  expect(launch.configuredPaths(roots)).toEqual(declared);
  writeFileSync(layer, "project_doc_max_bytes = 1024\nmodel_context_window = 200000\n");
  expect(launch.configuredPaths(roots)).toEqual(declared);
});

// The home's markers and trust table are read apart from its budget, as Codex reads them: a home whose
// `project_doc_max_bytes` Codex would refuse (-1) still names the root marker and trusts the project, so a trusted
// layer's budget bounds the walk: raised to 1024 it reads the root's document, and the launch declares the marker
// and the document; lowered to 0 it reads none, the marker alone declared, where the same layer untrusted (no
// `projects` entry) leaves the home's refused value lending Codex's default, which reads the document. The one
// refused value took the markers and the table with it before, and the launch declared nothing.
test("configuredPaths declares the root's marker and document under a home whose refused budget a trusted layer raises, the marker alone under a trusted zero, both where the layer is not trusted", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const repository = join(root, "repo");
  const workspace = join(repository, "ws");
  mkdirSync(home);
  mkdirSync(join(repository, ".project"), { recursive: true });
  mkdirSync(join(workspace, ".codex"), { recursive: true });
  writeFileSync(join(repository, "AGENTS.md"), "# Repository\n");
  const layer = join(workspace, ".codex", "config.toml");
  const configured = (trusted: boolean): void =>
    writeFileSync(
      join(home, "config.toml"),
      `project_doc_max_bytes = -1\nproject_root_markers = [".project"]\n${trusted ? `[projects.${JSON.stringify(workspace)}]\ntrust_level = "trusted"\n` : ""}`,
    );
  const roots = { home, userHome: join(root, "os-home"), workspace, tree: workspace };
  const marker = { at: join(repository, ".project"), from: join(repository, ".project") };
  const document = { at: join(repository, "AGENTS.md"), from: join(repository, "AGENTS.md") };

  writeFileSync(layer, "project_doc_max_bytes = 1024\n");
  configured(true);
  expect(launch.configuredPaths(roots)).toEqual([marker, document]);
  writeFileSync(layer, "project_doc_max_bytes = 0\n");
  expect(launch.configuredPaths(roots)).toEqual([marker]);
  configured(false);
  expect(launch.configuredPaths(roots)).toEqual([marker, document]);
});

// Codex loads no project document for a project the `projects` table marks untrusted (`load_project_instructions`
// returns before the read; agents_md.rs), and neither does the derive, so the launch declares no ancestor AGENTS.md
// for it, where a trusted one's is declared from its real place (GAPS ancestors).
test("configuredPaths declares an ancestor AGENTS.md under the project root for a trusted workspace and the marker alone for one the projects table marks untrusted", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-launch-"));
  const root = realpathSync(scratch.path);
  const home = join(root, "home");
  const repository = join(root, "repo");
  const workspace = join(repository, "ws");
  mkdirSync(home);
  mkdirSync(join(repository, ".git"), { recursive: true });
  mkdirSync(workspace);
  writeFileSync(join(repository, "AGENTS.md"), "# Repository\n");
  const roots = { home, userHome: join(root, "os-home"), workspace, tree: workspace };
  const configured = (level: string): void =>
    writeFileSync(
      join(home, "config.toml"),
      `[projects.${JSON.stringify(workspace)}]\ntrust_level = ${JSON.stringify(level)}\n`,
    );

  // The marker directory the walk probes is declared whatever the trust, so the fenced Codex finds the same root.
  const marker = { at: join(repository, ".git"), from: join(repository, ".git") };
  configured("trusted");
  expect(launch.configuredPaths(roots)).toEqual([
    marker,
    { at: join(repository, "AGENTS.md"), from: join(repository, "AGENTS.md") },
  ]);
  configured("untrusted");
  expect(launch.configuredPaths(roots)).toEqual([marker]);
});
