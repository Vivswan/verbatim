// What the script tests share: a package as npm lays it out, package.json with dist/ beside it, built by the build
// script into a scratch root. A bundle reads its version from that package.json, and node reads its module type
// there, warning on stderr when none is declared.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** The build script, the one entry every built package comes from. */
export const BUILD = join(REPO_ROOT, "scripts", "build.ts");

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
