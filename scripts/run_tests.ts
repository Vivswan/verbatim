// Every test run goes through here, with HOME, the temp directory, and the XDG directories under a scratch directory
// removed when it ends.
// The unit tier's PATH is one scratch bin, so no unit test can reach a harness installed on the machine.
// A run killed outright never reaches its cleanup, so each run starts by sweeping the homes of runs that are gone.

import { mkdirSync, mkdtempDisposableSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import which from "which";

const REPO_ROOT = resolve(import.meta.dir, "..");
const LAUNCHER_MARK = "VERBATIM_TEST_LAUNCHER";
const TIER_MARK = "VERBATIM_TEST_TIER";
const UNIT_COMMAND = ["bun", "test"];
const E2E_COMMAND = ["bun", "--config=bunfig.e2e.toml", "test"];
const UNIT_TOOLS = ["node", "git", "sh", "ip", "unshare", "bwrap", "docker", "podman"];
const HOME_PREFIX = "verbatim-test-home-";
const HOME_NAME = new RegExp(`^${HOME_PREFIX}([1-9]\\d*)-[A-Za-z0-9]{6}$`);

// Only ESRCH says the owner is gone: EPERM is a live process of another user, and any other answer keeps the home.
function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// A home's name carries the pid of the launcher that owns it, in the exact shape mkdtemp makes of HOME_PREFIX:
// the pid, a dash, and six random characters. A pid reused by an unrelated process keeps that one home until the
// run after it.
function sweepStaleHomes(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const owner = HOME_NAME.exec(entry.name)?.[1];
    if (owner === undefined || !entry.isDirectory() || !isGone(Number(owner))) continue;
    rmSync(join(root, entry.name), { recursive: true, force: true });
  }
}

/** The unit tier's whole PATH: one scratch bin holding the running bun and the UNIT_TOOLS found on the host. */
function unitPath(home: string): string {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "bun"));
  for (const tool of UNIT_TOOLS) {
    const found = which.sync(tool, { nothrow: true });
    if (found !== null) symlinkSync(resolve(found), join(bin, tool));
  }
  return bin;
}

function launcherEnv(home: string, tier: "unit" | "e2e"): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }

  const tmp = join(home, "tmp");
  mkdirSync(tmp);

  return Object.assign(env, {
    HOME: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    PATH: tier === "unit" ? unitPath(home) : (process.env.PATH ?? ""),
    [LAUNCHER_MARK]: "1",
    [TIER_MARK]: tier,
  });
}

async function runTests(
  command: readonly string[],
  args: readonly string[],
  tier: "unit" | "e2e",
): Promise<number> {
  sweepStaleHomes(tmpdir());
  using home = mkdtempDisposableSync(join(tmpdir(), `${HOME_PREFIX}${process.pid}-`));
  let child: Subprocess | undefined;
  const forward = (signal: NodeJS.Signals): void => {
    child?.kill(signal);
  };

  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    child = Bun.spawn([...command, ...args], {
      cwd: REPO_ROOT,
      env: launcherEnv(home.path, tier),
      stdio: ["inherit", "inherit", "inherit"],
    });
    return await child.exited;
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
}

const argv = process.argv.slice(2);
const e2e = argv[0] === "--e2e";

process.exit(
  await runTests(
    e2e ? E2E_COMMAND : UNIT_COMMAND,
    e2e ? argv.slice(1) : argv,
    e2e ? "e2e" : "unit",
  ),
);
