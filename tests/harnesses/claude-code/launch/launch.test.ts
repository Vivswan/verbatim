// How the binary is pointed and driven, without running it: the environment that reaches the recorder and keeps
// the binary quiet, and the headless arguments that resume an existing session or start one under its id. A
// missing quiet switch would let a probe reach the network; the real binary is the end-to-end tier's business.
import { expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  binary,
  binaryEnvironment,
  env,
  fetchBinary,
  latest,
  turnArgs,
} from "../../../../src/harnesses/claude-code/launch/launch.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { WORKSPACE, withScratch } from "../harness/fixtures.ts";

test("the binary's environment drops an inherited CLAUDE_CONFIG_DIR in the default layout and sets the harness home apart from it; a shell spawned with it sees the same", () => {
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = "/tmp/example-inherited";
  try {
    const workspace = "/tmp/example-work";
    const byDefault = binaryEnvironment({
      home: "/tmp/example-os/.claude",
      osHome: "/tmp/example-os",
      workspace,
    });
    const apart = binaryEnvironment({
      home: "/tmp/example-cfg",
      osHome: "/tmp/example-os",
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
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test("env sets CLAUDE_CONFIG_DIR only off the default layout: a config directory at its place under the OS home runs as a default install, with the variable unset", async () => {
  const variables = await env({
    recorderUrl: "http://127.0.0.1:4242",
    home: "/tmp/example-os-home/.claude",
    osHome: "/tmp/example-os-home",
    workspace: "/tmp/example-work",
    model: "probe-model",
  });

  expect(variables.HOME).toBe("/tmp/example-os-home");
  expect(variables).not.toHaveProperty("CLAUDE_CONFIG_DIR");
});

test("env points every model variable at the probe model, the endpoint at the recorder, HOME at the OS home, and the config dir at the harness home", async () => {
  const variables = await env({
    recorderUrl: "http://127.0.0.1:4242",
    home: "/tmp/example-home",
    osHome: "/tmp/example-os-home",
    workspace: "/tmp/example-work",
    model: "probe-model",
  });
  expect(variables).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:4242",
    CLAUDE_CONFIG_DIR: "/tmp/example-home",
    HOME: "/tmp/example-os-home",
    ANTHROPIC_MODEL: "probe-model",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "probe-model",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "probe-model",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "probe-model",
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
  expect(variables.ANTHROPIC_AUTH_TOKEN).toMatch(/./);
});

test("a turn resumes a session the home holds and starts one under the id when it does not", async () => {
  await withScratch(async (home) => {
    const workspace = "/tmp/example-work";
    const id = "44444444-4444-4444-8444-444444444444";
    const fresh = await turnArgs(home, workspace, id, "hello");
    expect(fresh).toEqual([
      "-p",
      "--permission-mode",
      "bypassPermissions",
      "--permission-prompts",
      "none",
      "--output-format",
      "json",
      "--session-id",
      id,
      "--",
      "hello",
    ]);

    const path = sessionPath(home, workspace, id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    const resumed = await turnArgs(home, workspace, id, "hello");
    expect(resumed.slice(-4)).toEqual(["--resume", id, "--", "hello"]);
  });
});

async function withStubOnPath<T>(script: string, body: () => Promise<T>): Promise<T> {
  return withScratch(async (dir) => {
    const stub = join(dir, "claude");
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);
    const path = process.env.PATH;
    process.env.PATH = dir;
    try {
      return await body();
    } finally {
      process.env.PATH = path;
    }
  });
}

test("the prompt follows the end of options, so a text that opens with a dash is a prompt and not an option", async () => {
  await withScratch(async (home) => {
    const args = await turnArgs(home, WORKSPACE, "44444444-4444-4444-8444-444444444444", "-v");
    expect(args.slice(-2)).toEqual(["--", "-v"]);
  });
});

test("a claude on PATH that fails or garbles --version is reported with the reason, not taken as absent", async () => {
  await withStubOnPath('echo "nonsense"', async () => {
    await expect(binary()).rejects.toThrow(/printed "nonsense", not a version/);
  });
  await withStubOnPath('echo "broken install" >&2; exit 2', async () => {
    await expect(binary()).rejects.toThrow(/exited 2: broken install/);
  });
});

// The external fact: the version lookup and the download name one platform package, the wrapper publishing one
// per target; the stubbed registry answers the tag, then refuses the tarball.
test("latest asks npm's tag at the scoped route for the platform package fetchBinary then downloads", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-code-latest-"));
  using fetched = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ version: "9.9.9" }))
    .mockResolvedValue(new Response("not found", { status: 404 }));

  expect(await latest()).toBe("9.9.9");
  await expect(fetchBinary("9.9.9", scratch.path)).rejects.toThrow("answered 404");

  const [tag, tarball] = fetched.mock.calls.map(([input]) => String(input));
  const scoped =
    /^https:\/\/registry\.npmjs\.org\/(@anthropic-ai%2F(claude-code-[a-z0-9-]+))\/latest$/.exec(
      tag ?? "",
    );
  expect(scoped).not.toBeNull();
  expect(tarball).toBe(
    `https://registry.npmjs.org/${scoped?.[1]?.replace("%2F", "/")}/-/${scoped?.[2]}-9.9.9.tgz`,
  );
});
