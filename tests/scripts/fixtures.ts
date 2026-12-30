// What the script tests share: a package as npm lays it out, package.json with dist/ beside it, built by the build
// script into a scratch root. A bundle reads its version from that package.json, and node reads its module type
// there, warning on stderr when none is declared. The cap on a test that builds the package and runs its programs
// is a safety net far over the seconds that takes, never a fact a test pins.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scaled } from "../helpers/host/constants.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** The build script, the one entry every built package comes from. */
export const BUILD = join(REPO_ROOT, "scripts", "build.ts");

/** The milliseconds a package build and its programs' runs get before the scale, far over what they take alone. */
export const PACKAGE_BUILD_MS = 60_000;

/** How long a test that builds the package and runs its programs may take, in milliseconds. */
export const PACKAGE_BUILD_CAP = scaled(PACKAGE_BUILD_MS);

/** The package's dist/, built under `root` beside a package.json declaring `version`. */
export function buildPackage(root: string, version: string): string {
  const dist = join(root, "dist");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "built", version, type: "module" }),
  );

  const build = Bun.spawnSync([process.execPath, BUILD, dist], { cwd: REPO_ROOT, stderr: "pipe" });
  if (build.exitCode !== 0) throw new Error(`build exited ${build.exitCode}: ${build.stderr}`);

  return dist;
}
