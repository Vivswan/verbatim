// HOME and the XDG directories point at a scratch directory, removed when the run ends, so no test can touch the
// developer's own home; tests/shared/preload.ts refuses a run that skipped this launcher. The one reserved argument
// is --e2e, first, which selects bunfig.e2e.toml; everything else reaches `bun test` unchanged.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";

const REPO_ROOT = resolve(import.meta.dir, "..");
const LAUNCHER_MARK = "VERBATIM_TEST_LAUNCHER";
const UNIT_COMMAND = ["bun", "test"];
const E2E_COMMAND = ["bun", "--config=bunfig.e2e.toml", "test"];

function launcherEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }

  return Object.assign(env, {
    HOME: home,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    [LAUNCHER_MARK]: "1",
  });
}

async function runTests(command: readonly string[], args: readonly string[]): Promise<number> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-test-home-"));
  let child: Subprocess | undefined;
  const forward = (signal: NodeJS.Signals): void => {
    child?.kill(signal);
  };

  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    child = Bun.spawn([...command, ...args], {
      cwd: REPO_ROOT,
      env: launcherEnv(home),
      stdio: ["inherit", "inherit", "inherit"],
    });
    return await child.exited;
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
    rmSync(home, { recursive: true, force: true });
  }
}

const argv = process.argv.slice(2);
const e2e = argv[0] === "--e2e";

process.exit(await runTests(e2e ? E2E_COMMAND : UNIT_COMMAND, e2e ? argv.slice(1) : argv));
