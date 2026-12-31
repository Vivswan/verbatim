// What the script tests share: a package as npm lays it out, package.json with dist/ beside it. The build script
// runs once per test run, into the run's temp directory, and each test copies that dist/ under its own scratch
// root. A bundle reads its version from that package.json, and node reads its module type there, warning on stderr
// when none is declared. The cap on a test that copies the package and runs its programs is a safety net far over
// the seconds that takes, never a fact a test pins.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pRetry from "p-retry";
import { lock } from "proper-lockfile";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { scaled } from "../host/constants.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
// The run's one build, under the launcher's temp directory, which goes with the run; read at load, before a test
// points TMPDIR elsewhere.
const SHARED = join(tmpdir(), "verbatim-built-package");
// A waiter tries the lock every half second for as long as another worker holds it, as the binary cache's lock
// waits (src/profile/store/binaries.ts); any other failure to make the lock is the caller's at once.
const LOCK_WAIT = {
  retries: Number.POSITIVE_INFINITY,
  factor: 1,
  minTimeout: 500,
  maxTimeout: 500,
};
const HELD = "ELOCKED";

/** The build script, the one entry every built package comes from. */
export const BUILD = join(REPO_ROOT, "scripts", "build.ts");

/** The milliseconds a package build and its programs' runs get before the scale, far over what they take alone. */
export const PACKAGE_BUILD_MS = 60_000;

/** How long a test that builds the package and runs its programs may take, in milliseconds. */
export const PACKAGE_BUILD_CAP = scaled(PACKAGE_BUILD_MS);

// The build script run to completion with the event loop free, so the lock's refresh keeps running meanwhile: a
// synchronous spawn starves it, and a waiter then reads the lock as stale and takes it from a live build.
async function runBuild(outdir: string): Promise<void> {
  const build = await runCollected([process.execPath, BUILD, outdir], {
    cwd: REPO_ROOT,
    env: process.env,
  });
  if (build.code !== 0) throw new Error(`build exited ${build.code}: ${build.stderr}`);
}

/**
 * The package's dist/ as the build script writes it, built once per run: the first caller builds under the run's
 * lock while the workers of a parallel run wait for it, and dist/ exists only once a build completed.
 *
 * @throws {Error} the build exited non-zero
 */
export async function builtDist(): Promise<string> {
  const dist = join(SHARED, "dist");
  const building = join(SHARED, "building");
  mkdirSync(SHARED, { recursive: true });
  const release = await pRetry(() => lock(SHARED, { realpath: false }), {
    ...LOCK_WAIT,
    shouldRetry: ({ error }) => "code" in error && error.code === HELD,
  });
  try {
    if (existsSync(dist)) return dist;

    rmSync(building, { recursive: true, force: true });
    await runBuild(building);
    renameSync(building, dist);
  } finally {
    await release();
  }

  return dist;
}

/** The package's dist/ under `root`, a copy of the run's one build, beside a package.json declaring `version`. */
export async function buildPackage(root: string, version: string): Promise<string> {
  const dist = join(root, "dist");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "built", version, type: "module" }),
  );
  cpSync(await builtDist(), dist, { recursive: true });

  return dist;
}
