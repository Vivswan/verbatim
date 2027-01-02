// How the binary is pointed and driven, without running it: the environment that reaches the recorder and keeps
// the binary quiet, and the headless arguments that resume an existing session or start one under its id. A
// missing quiet switch would let a probe reach the network; the real binary is the release tier's business.
//
// The fetch runs for real against a registry on loopback: `latest` is this platform package's tag, and its
// tarball at that version leaves the binary alone at the folder's top. The pipeline's own test holds the rest.
import { expect, onTestFinished, setDefaultTimeout, test, vi } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { omit, sortBy } from "es-toolkit";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  binary,
  binaryEnvironment,
  configuredPaths,
  continuousArgs,
  env,
  fetchBinary,
  fetchDigest,
  latest,
  QUIET_VARIABLES,
  refuseManagedConnection,
  refuseManagedTemp,
  turnArgs,
} from "../../../../src/harnesses/claude-code/launch/launch.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { fenceStart } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath, withVariable } from "../../../helpers/host/env.ts";
import { expectFetchedAtTop, platformPackage } from "../../../helpers/host/npm.ts";
import {
  REAL_ENDPOINT,
  recorderEndpointOf,
  X_API_KEY_ENDPOINT,
} from "../../../helpers/launch/endpoints.ts";
import {
  FULL_SESSION,
  rowsOf,
  settingsPlacement,
  WORKSPACE,
  withScratch,
} from "../harness/fixtures.ts";
import { CLAUDE_BINARY, claudeStub, LATEST_PATH, tarballPath } from "./fixtures.ts";

setDefaultTimeout(CHILD_CAP);

const FETCHED = "9.9.9";
const RECORDER = recorderEndpointOf(harness, "probe-model");

test("the binary's environment drops an inherited CLAUDE_CONFIG_DIR in the default layout and sets the harness home apart from it; a shell spawned with it sees the same", () => {
  onTestFinished(vi.unstubAllEnvs);
  vi.stubEnv("CLAUDE_CONFIG_DIR", "/tmp/example-inherited");
  const workspace = "/tmp/example-work";
  const byDefault = binaryEnvironment({
    home: "/tmp/example-os/.claude",
    userHome: "/tmp/example-os",
    workspace,
  });
  const apart = binaryEnvironment({
    home: "/tmp/example-cfg",
    userHome: "/tmp/example-os",
    workspace,
  });

  expect(byDefault).not.toHaveProperty("CLAUDE_CONFIG_DIR");
  expect(byDefault.HOME).toBe("/tmp/example-os");
  expect(apart.CLAUDE_CONFIG_DIR).toBe("/tmp/example-cfg");
  const variables = (environment: NodeJS.ProcessEnv): string =>
    Bun.spawnSync(["sh", "-c", "set"], {
      env: environment as Record<string, string>,
    }).stdout.toString();
  expect(variables(byDefault)).not.toContain("CLAUDE_CONFIG_DIR=");
  expect(variables(apart)).toContain("CLAUDE_CONFIG_DIR=");
});

// The homes are scratch directories, since env reads the user settings file under the harness home.
test("env sets CLAUDE_CONFIG_DIR only off the default layout: a config directory at its place under the user home runs as a default install, with the variable unset", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-env-"));
  const userHome = join(scratch.path, "user-home");
  const variables = await env({
    endpoint: RECORDER,
    window: undefined,
    tempDir: join(scratch.path, "tmp"),
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(userHome, join(scratch.path, "tmp")),
    home: join(userHome, ".claude"),
    userHome,
    workspace: join(scratch.path, "work"),
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  });

  expect(variables.HOME).toBe(userHome);
  expect(variables).not.toHaveProperty("CLAUDE_CONFIG_DIR");
});

// A managed settings file sits above `--settings`, so a temp directory set there would move the binary's scratch out
// of the sandbox with nothing the launcher can pin; a user file setting it is outranked by the pin (measured in the
// fence on 2.1.353 without the pin: the user file's value won over the environment, the project file's was ignored).
test("a managed settings file, or one under managed-settings.d, setting CLAUDE_CODE_TMPDIR refuses by file and name; a user file setting it is outranked by the pin and passes", async () => {
  await withScratch(async (root) => {
    const file = join(root, "managed-settings.json");
    const dir = join(root, "managed-settings.d");
    mkdirSync(dir);
    expect(() => refuseManagedTemp(undefined)).not.toThrow();
    expect(() => refuseManagedTemp(root)).not.toThrow();

    const dropped = join(dir, "10-temp.json");
    writeFileSync(dropped, JSON.stringify({ env: { CLAUDE_CODE_TMPDIR: "/tmp" } }));
    expect(() => refuseManagedTemp(root)).toThrow(`${dropped} sets CLAUDE_CODE_TMPDIR`);

    writeFileSync(dropped, JSON.stringify({ env: { CLAUDE_CODE_EFFORT_LEVEL: "low" } }));
    writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_TMPDIR: "/tmp" } }));
    expect(() => refuseManagedTemp(root)).toThrow(`${file} sets CLAUDE_CODE_TMPDIR`);
  });

  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-env-"));
  const { placement, files, set } = settingsPlacement(scratch.path);
  set(files.user, { env: { CLAUDE_CODE_TMPDIR: "/tmp" } });
  const variables = await env({
    endpoint: RECORDER,
    window: undefined,
    tempDir: join(scratch.path, "tmp"),
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart(placement.userHome, join(scratch.path, "tmp")),
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  });
  expect(variables.CLAUDE_CODE_TMPDIR).toBe(join(scratch.path, "tmp"));
});

test(
  "env points every model variable at the probe model, the endpoint at the recorder with its key as the auth token, HOME at the user home, the config dir at the harness home, " +
    "and the binary's temp directory at the sandbox's; the other key variable and the header lines ride empty, so the pin is a closed set",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-env-"));
    const home = join(scratch.path, "home");
    const userHome = join(scratch.path, "user-home");
    const temp = join(scratch.path, "tmp");
    const variables = await env({
      endpoint: RECORDER,
      window: undefined,
      tempDir: temp,
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart(userHome, temp),
      home,
      userHome,
      workspace: join(scratch.path, "work"),
      model: "probe-model",
      sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
    });
    expect(variables).toEqual({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:4242",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: RECORDER.key,
      ANTHROPIC_CUSTOM_HEADERS: "",
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_TMPDIR: temp,
      HOME: userHome,
      ANTHROPIC_MODEL: "probe-model",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "probe-model",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "probe-model",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "probe-model",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "probe-model",
      ANTHROPIC_SMALL_FAST_MODEL: "probe-model",
      CLAUDE_CODE_SUBAGENT_MODEL: "probe-model",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_FEATURE_FLAGS: "1",
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
      DO_NOT_TRACK: "1",
      IS_SANDBOX: "1",
    });
  },
);

// A real provider's endpoint through the same knobs: the binary appends /v1/messages to ANTHROPIC_BASE_URL, so the
// URL goes as given, path included; the key is the auth token; the headers are ANTHROPIC_CUSTOM_HEADERS, one
// `name: value` line per name with a repeated name's values joined, as the binary reads the variable.
test("env spells a real endpoint as given: the URL with its path, the key as the auth token, the headers as one line per name with a repeated name's values joined", async () => {
  const variables = await env({
    endpoint: REAL_ENDPOINT,
    window: undefined,
    tempDir: "/tmp/example-temp",
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart("/tmp/example-os-home", "/tmp/example-temp"),
    home: "/tmp/example-home",
    userHome: "/tmp/example-os-home",
    workspace: "/tmp/example-work",
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  });

  expect(variables).toMatchObject({
    ANTHROPIC_BASE_URL: "https://gateway.example.com/llm",
    ANTHROPIC_AUTH_TOKEN: REAL_ENDPOINT.key,
    ANTHROPIC_CUSTOM_HEADERS: "anthropic-beta: feature-one, feature-two\nx-test: 1",
  });
});

// Anthropic's own API takes the key as x-api-key, which the binary sends under ANTHROPIC_API_KEY; the bearer form
// rides in ANTHROPIC_AUTH_TOKEN. The form fills one and the other rides empty, which the binary reads as unset, so
// the endpoint sees one credential header and a settings file's value never fills the other (the fence, 2.1.358).
test("env fills ANTHROPIC_API_KEY under the x-api-key form and ANTHROPIC_AUTH_TOKEN under the bearer form, the other pinned empty so a settings file never fills it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-code-launch-"));
  const placement = {
    home: "/tmp/example-home",
    userHome: "/tmp/example-user-home",
    workspace: "/tmp/example-work",
    tempDir: join(scratch.path, "tmp"),
    runtimeDir: "/tmp/example-runtime",
    environment: fenceStart("/tmp/example-user-home", join(scratch.path, "tmp")),
    model: "probe-model",
    window: undefined,
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  };

  const apiKey = await env({ ...placement, endpoint: X_API_KEY_ENDPOINT });
  const bearer = await env({ ...placement, endpoint: REAL_ENDPOINT });

  expect(apiKey.ANTHROPIC_API_KEY).toBe(X_API_KEY_ENDPOINT.key);
  expect(apiKey.ANTHROPIC_AUTH_TOKEN).toBe("");
  expect(bearer.ANTHROPIC_AUTH_TOKEN).toBe(REAL_ENDPOINT.key);
  expect(bearer.ANTHROPIC_API_KEY).toBe("");
});

test("a turn resumes a session the home holds and starts one under the id when it does not", async () => {
  await withScratch(async (home) => {
    const workspace = "/tmp/example-work";
    const id = "44444444-4444-4444-8444-444444444444";
    const fresh = await turnArgs({ home, workspace, sessionId: id, text: "hello" }, {});
    expect(fresh).toEqual([
      "-p",
      "--permission-mode",
      "bypassPermissions",
      "--permission-prompts",
      "none",
      "--output-format",
      "json",
      "--settings",
      expect.any(String),
      "--session-id",
      id,
      "--",
      "hello",
    ]);

    const path = sessionPath(home, workspace, id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    const resumed = await turnArgs({ home, workspace, sessionId: id, text: "hello" }, {});
    expect(resumed.slice(-4)).toEqual(["--resume", id, "--", "hello"]);
  });
});

// Measured before the pin: a user file's `env.ANTHROPIC_BASE_URL`, laid into the fenced home, sent the run to its URL,
// exit 1 after the binary's retries and no request recorded. A variable `env` adds without a word on pinning fails here.
test("every turn, fresh, resumed, or the continuous process's, pins the endpoint's URL and key, the quiet switches, and the sandbox marker through --settings as the environment holds them; the model variables and the homes stay out", async () => {
  await withScratch(async (home) => {
    const workspace = "/tmp/example-work";
    const sessionId = "44444444-4444-4444-8444-444444444444";
    const variables = await env({
      endpoint: RECORDER,
      window: undefined,
      tempDir: "/tmp/example-temp",
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart("/tmp/example-user-home", "/tmp/example-temp"),
      home,
      userHome: "/tmp/example-user-home",
      workspace,
      model: "probe-model",
      sessionId,
    });
    const modelVariables = [
      "ANTHROPIC_MODEL",
      "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_SONNET_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "ANTHROPIC_DEFAULT_FABLE_MODEL",
      "ANTHROPIC_SMALL_FAST_MODEL",
      "CLAUDE_CODE_SUBAGENT_MODEL",
    ];
    const homes = ["HOME", "CLAUDE_CONFIG_DIR"];
    const environment = { ...variables, PATH: "/usr/bin", USER_OWN: "kept out" };
    const pinnedBy = async (): Promise<{ env: Record<string, string> }> => {
      const args = await turnArgs({ home, workspace, sessionId, text: "hello" }, environment);

      return JSON.parse(args[args.indexOf("--settings") + 1] ?? "");
    };

    const fresh = await pinnedBy();
    expect(fresh).toEqual({ env: omit(variables, [...modelVariables, ...homes]) });

    const path = sessionPath(home, workspace, sessionId);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    expect(await pinnedBy()).toEqual(fresh);

    const streamed = continuousArgs(sessionId, environment);
    expect(JSON.parse(streamed[streamed.indexOf("--settings") + 1] ?? "")).toEqual(fresh);
  });
});

// A managed settings file sits above `--settings` (the settings page), so a connection variable set there would take
// the fenced run off the recorder with nothing the launcher can pin; the refusal names the file and the variable.
test("a managed settings file, or one under managed-settings.d, setting a connection variable (the base URL, either key variable, or the custom headers) refuses by file and name; one setting another variable, or no managed root, passes", async () => {
  await withScratch(async (root) => {
    const file = join(root, "managed-settings.json");
    const dir = join(root, "managed-settings.d");
    mkdirSync(dir);
    expect(() => refuseManagedConnection(undefined)).not.toThrow();
    expect(() => refuseManagedConnection(root)).not.toThrow();

    writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_EFFORT_LEVEL: "low" } }));
    expect(() => refuseManagedConnection(root)).not.toThrow();

    const dropped = join(dir, "10-proxy.json");
    writeFileSync(dropped, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "managed-token" } }));
    expect(() => refuseManagedConnection(root)).toThrow(`${dropped} sets ANTHROPIC_AUTH_TOKEN`);

    for (const [name, value] of [
      ["ANTHROPIC_BASE_URL", "http://127.0.0.1:9/"],
      ["ANTHROPIC_API_KEY", "managed-key"],
      ["ANTHROPIC_CUSTOM_HEADERS", "X-Managed: 1"],
    ] as const) {
      writeFileSync(file, JSON.stringify({ env: { [name]: value } }));
      expect(() => refuseManagedConnection(root), name).toThrow(`${file} sets ${name}`);
    }
  });
});

async function withStubOnPath<T>(script: string, body: () => Promise<T>): Promise<T> {
  return withScratch(async (dir) => {
    const stub = join(dir, "claude");
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);

    return onPath(dir, body);
  });
}

// The fence shows the launch's configured paths to the live run (`permissions.additionalDirectories`, which the
// harness lists in its environment block and the derive reads on this host; a fenced check of 2.1.358 read a
// remainder there before). The launcher reads the user file's one field, no schema over the rest, so a key the
// derive refuses by name still leaves the live run its directories, and skips a file that is not a JSON object as
// the harness's own `-p` run does. Each entry is bound from the real place the kernel walks to at its normalized
// spelling (a `..` collapsed before a link beside it is followed, the gaps row holding the harness's own order
// unverified); a link to a directory keeps its spelling; a trailing separator goes; a relative entry, a non-string,
// a missing path, a file (which the derive refuses by name) and a path under a file are none. An entry under the
// workspace is the laid tree's, never looked up on this host, where a claim's parent may be closed to this user;
// one this host's links carry into the workspace is bound from the laid tree's copy, none where the tree lacks it.
test("configuredPaths binds absolute additional directories at their spelling, a link into the workspace from the tree's copy; a relative entry, a non-string, a file, a missing path, one under the workspace, or a skipped file is none", async () => {
  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const closed = join(dir, "closed");
    const tree = join(dir, "tree");
    // The workspace as a trajectory claims it, a trailing separator kept, holds its entries all the same.
    const roots: Placement = { home, userHome: dir, workspace: `${join(closed, "work")}/`, tree };
    const settings = join(home, "settings.json");
    const real = realpathSync(dir);
    const docs = join(dir, "docs");
    const work = join(dir, "work");
    mkdirSync(home);
    mkdirSync(join(docs, "notes"), { recursive: true });
    mkdirSync(join(work, "x"), { recursive: true });
    mkdirSync(join(closed, "work", "docs"), { recursive: true });
    // The host's workspace holds `private` where the tree lacks it: a lookup read on the host would bind it.
    mkdirSync(join(closed, "work", "private"), { recursive: true });
    mkdirSync(join(tree, "shared"), { recursive: true });
    writeFileSync(join(work, "prompt.md"), "");
    symlinkSync(docs, join(work, "docs-link"));
    // Two links into the claimed workspace: the tree holds `shared`, the host's workspace alone `private`. A third to the claim's parent,
    // which the fence makes fresh when this user cannot open it: its own spelling is the source, for the plan.
    symlinkSync(join(closed, "work", "shared"), join(work, "into-shared"));
    symlinkSync(join(closed, "work", "private"), join(work, "into-private"));
    symlinkSync(closed, join(work, "alias"));

    expect(configuredPaths(roots)).toEqual([]);

    writeFileSync(
      settings,
      JSON.stringify({ unmeasuredKey: true, permissions: { deny: ["Bash"] } }),
    );
    expect(configuredPaths(roots)).toEqual([]);

    const additionalDirectories = [
      `${join(work, "docs-link")}/`,
      `${join(work, "docs-link")}/../x`,
      join(work, "prompt.md"),
      "relative/dir",
      5,
      join(work, "missing"),
      join(work, "prompt.md", "under-a-file"),
      join(closed, "work", "docs"),
      join(dir, "docs"),
      join(work, "into-shared"),
      join(work, "into-private"),
      join(work, "alias"),
    ];
    writeFileSync(settings, JSON.stringify({ permissions: { additionalDirectories } }));
    // The closed directory stands in for a claim's parent this user cannot open: the entry under the workspace is
    // skipped before any lookup, so no EACCES reaches the reader; the directory exists, so a user the mode does not
    // stop (CAP_DAC_OVERRIDE) would list it without the skip, and the control stands for that user too.
    chmodSync(closed, 0o000);
    try {
      expect(configuredPaths(roots)).toEqual([
        { from: join(real, "docs"), at: join(work, "docs-link") },
        { from: join(real, "work", "x"), at: join(work, "x") },
        { from: join(real, "docs"), at: join(dir, "docs") },
        { from: join(real, "tree", "shared"), at: join(work, "into-shared") },
        { from: closed, at: join(work, "alias") },
      ]);
    } finally {
      chmodSync(closed, 0o700);
    }

    for (const skipped of ["[]", "{", ""]) {
      writeFileSync(settings, skipped);
      expect(configuredPaths(roots)).toEqual([]);
    }
  });
});

test("the prompt follows the end of options, so a text that opens with a dash is a prompt and not an option", async () => {
  await withScratch(async (home) => {
    const args = await turnArgs(
      { home, workspace: WORKSPACE, sessionId: "44444444-4444-4444-8444-444444444444", text: "-v" },
      {},
    );
    expect(args.slice(-2)).toEqual(["--", "-v"]);
  });
});

// The version probe runs the binary on this host, outside any fence, so it carries the whole set of switches a run
// carries against the binary's own traffic (the env-vars page), over the parent's own values; the stub exits on one
// at another value, which binary reports.
test("a claude's --version on PATH runs under the quiet switches a run carries, over the parent's values", async () => {
  const switches = Object.keys(QUIET_VARIABLES);
  const checks = Object.entries(QUIET_VARIABLES).map(
    ([name, value]) =>
      `[ "$${name}" = "${value}" ] || { echo "${name} is not ${value}" >&2; exit 5; }`,
  );
  const probe = (): Promise<void> =>
    withStubOnPath(`${checks.join("\n")}\necho "1.2.3 (Claude Code)"`, async () => {
      expect((await binary())?.version).toBe("1.2.3");
    });
  await switches.reduce<() => Promise<void>>(
    (body, name) => () => withVariable(name, "0", body),
    probe,
  )();
});

test("a claude on PATH that fails or garbles --version is reported with the reason, not taken as absent", async () => {
  await withStubOnPath('echo "nonsense"', async () => {
    await expect(binary()).rejects.toThrow(/printed "nonsense", not a version/);
  });
  await withStubOnPath('echo "broken install" >&2; exit 2', async () => {
    await expect(binary()).rejects.toThrow(/exited 2: broken install/);
  });
});

test("latest is npm's tag for this platform's package, whose tarball at that version fetch unpacks: the binary alone at the folder's top, verified, and found by binary with the folder on PATH", async () => {
  await withScratch(async (dir) => {
    const tarball = await platformPackage(dir, claudeStub(FETCHED));
    await expectFetchedAtTop(
      { binary, latest, fetch: fetchBinary, fetchDigest },
      {
        latestPath: LATEST_PATH,
        tarballPath: tarballPath(FETCHED),
        tarball,
        version: FETCHED,
        binary: CLAUDE_BINARY,
      },
      join(dir, "into"),
    );
  });
});

// Measured on 2.1.353 in the fence: the binary carries CLAUDE_CODE_ENTRYPOINT into the billing header and the
// user_id member (`t3-code`, `sdk-ts`, an invented word), so a resume under the rows' value sends what the session's
// own process did; without it the headless default, `sdk-cli`, would differ from every session started elsewhere.
// The first chain row is the one the derive reads too, so a session whose later rows carry another value (one
// resumed through another surface) sends the first's on both sides.
test("env hands the binary the written session's entrypoint, the first chain row's over a later row's; a session not yet written sets none", async () => {
  await withScratch(async (home) => {
    const id = "66666666-6666-4666-8666-666666666666";
    const input = {
      endpoint: RECORDER,
      window: undefined,
      home,
      userHome: home,
      workspace: WORKSPACE,
      model: "probe-model",
      sessionId: id,
      tempDir: "/tmp/example-temp",
      runtimeDir: "/tmp/example-runtime",
      environment: fenceStart(home, "/tmp/example-temp"),
    };
    expect(await env(input)).not.toHaveProperty("CLAUDE_CODE_ENTRYPOINT");

    const rows = await rowsOf<StoreRow>(FULL_SESSION);
    let seen = 0;
    await writeRows(
      sessionPath(home, WORKSPACE, id),
      rows.map((row) =>
        "entrypoint" in row ? { ...row, entrypoint: seen++ === 0 ? "t3-code" : "sdk-ts" } : row,
      ),
    );
    expect(await env(input)).toMatchObject({ CLAUDE_CODE_ENTRYPOINT: "t3-code" });
  });
});

// The harness reads a turn's effort back from the session's rows (GAPS `per-turn-control`), so a resume carries the
// session's own setting forward: the last response row's effort, its `perTurnEffort` where the row carries the key
// (a null one none), else its `effort`, goes to the binary as `--effort`, and the new turn's control in the fence is
// the one the session's own harness would send.
test("a resume passes the session's last recorded effort as --effort: a row's perTurnEffort where it carries the key, else its effort; a null perTurnEffort, or neither field, passes none", async () => {
  await withScratch(async (home) => {
    const id = "55555555-5555-4555-8555-555555555555";
    const path = sessionPath(home, WORKSPACE, id);
    const rows = await rowsOf<StoreRow>(FULL_SESSION);
    const last = rows.findLast((row) => row.type === "assistant");
    // The fixture's response rows carry `effort: high` and no `perTurnEffort`; every response row's two fields
    // become `fields`, the last response row's `lastFields`.
    const shaped = (
      fields: Readonly<Record<string, unknown>>,
      lastFields: Readonly<Record<string, unknown>> = fields,
    ): StoreRow[] =>
      rows.map((row) => {
        if (row.type !== "assistant") return row;
        const bare = omit(row, ["effort", "perTurnEffort"]) as StoreRow;

        return { ...bare, ...(row === last ? lastFields : fields) };
      });
    const argsOf = async (shape: readonly StoreRow[]): Promise<string[]> => {
      await writeRows(path, shape);

      return turnArgs({ home, workspace: WORKSPACE, sessionId: id, text: "hello" }, {});
    };
    const resumed = ["--resume", id, "--", "hello"];
    const withEffort = (level: string): string[] => ["--effort", level, ...resumed];

    const lastRow = shaped(
      { effort: "high", perTurnEffort: "high" },
      { effort: "high", perTurnEffort: "xhigh" },
    );
    expect((await argsOf(lastRow)).slice(-6)).toEqual(withEffort("xhigh"));
    expect((await argsOf(shaped({ effort: "high" }))).slice(-6)).toEqual(withEffort("high"));
    for (const none of [shaped({ effort: "high", perTurnEffort: null }), shaped({})]) {
      const args = await argsOf(none);
      expect(args).not.toContain("--effort");
      expect(args.slice(-4)).toEqual(resumed);
    }
  });
});

// The harness reads a CLAUDE.md from every directory above its cwd (GAPS ancestors) and follows a link a workspace
// file makes out of the workspace; a fence's fresh entry hides both unless bound, so each is declared from its real
// place at its spelling, beside the settings file's directories, and the fence shows them read-only. The
// workspace's own files are the tree's and the homes' files are laid, so neither is declared.
test("configuredPaths declares the ancestors' CLAUDE.md files and a linked workspace CLAUDE.md's target, beside the settings file's directories; the workspace's own and the homes' files declare nothing", async () => {
  await withScratch(async (dir) => {
    const root = realpathSync(dir);
    const home = join(root, "os-home", ".claude");
    const workspace = join(root, "gp", "parent", "project");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const roots = { home, userHome: dirname(home), workspace, tree: workspace };
    const itself = (path: string) => ({ at: path, from: path });
    writeFileSync(join(home, "CLAUDE.md"), "User rule.\n");
    writeFileSync(join(workspace, "CLAUDE.md"), "Project rule.\n");

    expect(configuredPaths(roots)).toEqual([]);

    writeFileSync(join(root, "gp", "CLAUDE.md"), "Grandparent rule.\n");
    writeFileSync(join(root, "gp", "parent", "CLAUDE.md"), "Parent rule.\n");
    expect(sortBy(configuredPaths(roots), ["at"])).toEqual([
      itself(join(root, "gp", "CLAUDE.md")),
      itself(join(root, "gp", "parent", "CLAUDE.md")),
    ]);

    rmSync(join(workspace, "CLAUDE.md"));
    writeFileSync(join(root, "shared.md"), "Shared rule.\n");
    symlinkSync(join("..", "..", "..", "shared.md"), join(workspace, "CLAUDE.md"));
    mkdirSync(join(root, "docs"));
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { additionalDirectories: [join(root, "docs")] } }),
    );
    expect(sortBy(configuredPaths(roots), ["at"])).toEqual([
      itself(join(root, "docs")),
      itself(join(root, "gp", "CLAUDE.md")),
      itself(join(root, "gp", "parent", "CLAUDE.md")),
      itself(join(root, "shared.md")),
    ]);
  });
});

// The config directory's own CLAUDE.md is the user file; every other file under the config directory is an
// ancestor's or the workspace's, read and declared as any, so a config directory that is the user home hides no
// project file above a workspace under it, and that file decides the fallback (GAPS ancestors).
test("configuredPaths declares an ancestor CLAUDE.md under a config directory that is the user home, which keeps the workspace AGENTS.md unread", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-launch-"));
  const home = realpathSync(scratch.path);
  const workspace = join(home, "repos", "app");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(home, "repos", "CLAUDE.md"), "# Parent\n");
  writeFileSync(join(home, "shared.md"), "# Shared\n");
  symlinkSync(join("..", "..", "shared.md"), join(workspace, "AGENTS.md"));
  const roots = { home, userHome: home, workspace, tree: workspace };

  expect(configuredPaths(roots).map((bind) => bind.at)).toEqual([join(home, "repos", "CLAUDE.md")]);
});

// An instruction file above the workspace is declared wherever it stands, under the user home included, where the
// fence lays only the config directory's own entries (a CLAUDE.md beside the config directory is an ancestor's, the
// config directory's CLAUDE.md the user file's own); the workspace's AGENTS.md, its link target with it, is read
// where no CLAUDE.md stands in the workspace or above it and left unread once one does (GAPS ancestors).
test("configuredPaths declares a workspace AGENTS.md's target where no CLAUDE.md stands anywhere, then an ancestor CLAUDE.md under the user home alone, never the config directory's own", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-launch-"));
  const userHome = realpathSync(scratch.path);
  const home = join(userHome, ".claude");
  const workspace = join(userHome, "projects", "app");
  mkdirSync(home);
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(home, "CLAUDE.md"), "# User file\n");
  writeFileSync(join(userHome, "shared.md"), "# Shared\n");
  symlinkSync(join("..", "..", "shared.md"), join(workspace, "AGENTS.md"));
  const roots = { home, userHome, workspace, tree: workspace };

  expect(configuredPaths(roots).map((bind) => bind.at)).toEqual([join(userHome, "shared.md")]);

  writeFileSync(join(userHome, "CLAUDE.md"), "# Home root\n");
  expect(configuredPaths(roots).map((bind) => bind.at)).toEqual([join(userHome, "CLAUDE.md")]);

  writeFileSync(join(workspace, "CLAUDE.md"), "# Project\n");
  expect(configuredPaths(roots).map((bind) => bind.at)).toEqual([join(userHome, "CLAUDE.md")]);
});
