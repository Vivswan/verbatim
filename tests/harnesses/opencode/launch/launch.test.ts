// The launch's environment and binary lookup: the config file env() writes points every provider call at the
// recorder, pins the one model for the turn and the three side agents, keeps the context limit above the output
// limit so a reported usage can cross it, and the variables confine the harness to the temp home; the tokens the
// probe reports before a compaction stay between the answer measured not to compact and the window, so the harness
// compacts at the compact turn and not inside the one before; binary() reports the version from PATH or nothing. A
// pin that stopped reaching the harness would pass the unit tier and only show in a real run.
import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposableSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "../../../../src/harnesses/opencode/launch/launch.ts";

const BINARY = "opencode";
// The input tokens an answer reported that the harness did not compact at the next turn (GAPS.md's compaction row).
const MEASURED_NOT_COMPACTED = 2000;

test("env writes the config into the OS home's config directory, points the harness at the recorder, and confines it: the store under the harness home, everything else under the OS home", async () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-env-"));
  const home = join(root, "home");
  const osHome = join(root, "os-home");
  try {
    const env = await launch.env({
      home,
      osHome,
      workspace: join(root, "ws"),
      recorderUrl: "http://127.0.0.1:4242",
      model: "probe-model",
    });
    expect(env.XDG_DATA_HOME).toBe(join(home, ".local", "share"));
    for (const key of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG"]) {
      expect(env[key], key).toStartWith(`${osHome}/`);
    }

    expect(env.HOME).toBe(osHome);
    expect(env.ANTHROPIC_API_KEY).toBeDefined();
    const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG ?? "", "utf8")) as {
      model: string;
      providers: Record<
        string,
        {
          settings: { baseURL: string };
          models: Record<string, { limit: { context: number; output: number } }>;
        }
      >;
      agents: Record<string, { model: string }>;
      update: string;
      share: string;
    };
    const [provider] = Object.keys(config.providers);
    const settings = config.providers[provider ?? ""];
    expect(settings?.settings.baseURL).toBe("http://127.0.0.1:4242/v1");
    expect(Object.keys(settings?.models ?? {})).toEqual(["probe-model"]);
    expect(config.model).toBe(`${provider}/probe-model`);
    for (const agent of ["title", "summary", "compaction"]) {
      expect(config.agents[agent]?.model, agent).toBe(`${provider}/probe-model`);
    }

    const limit = settings?.models["probe-model"]?.limit;
    expect((limit?.context ?? 0) > (limit?.output ?? 0)).toBe(true);
    expect(launch.tokensBeforeCompact).toBeGreaterThan(MEASURED_NOT_COMPACTED);
    expect(launch.tokensBeforeCompact).toBeLessThan(limit?.context ?? 0);
    expect([config.update, config.share]).toEqual(["disable", "disabled"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("binary reports nothing when PATH has no opencode, and the version line otherwise", async () => {
  const saved = process.env.PATH;
  const dir = mkdtempSync(join(tmpdir(), "verbatim-opencode-bin-"));
  try {
    process.env.PATH = dir;
    expect(await launch.binary()).toBeUndefined();
    writeFileSync(join(dir, BINARY), "#!/bin/sh\necho 'opencode v9.9.9'\n", { mode: 0o755 });
    expect(await launch.binary()).toEqual({ path: join(dir, BINARY), version: "9.9.9" });
  } finally {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("latest asks the registry's tag for this platform's package and names the version it answers; fetch asks for the tarball of the version given, nothing first", async () => {
  const target = `${process.platform}-${process.arch}`;
  using fetched = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ version: "9.9.9" }))
    .mockResolvedValue(new Response(null, { status: 500 }));
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-fetch-"));

  expect(await launch.latest()).toBe("9.9.9");
  await expect(launch.fetch("9.9.9", dir.path)).rejects.toThrow("answered 500");
  expect(fetched.mock.calls.map(([input]) => String(input))).toEqual([
    `https://registry.npmjs.org/@opencode%2Fcli-${target}/latest`,
    `https://registry.npmjs.org/@opencode/cli-${target}/-/cli-${target}-9.9.9.tgz`,
  ]);
});
