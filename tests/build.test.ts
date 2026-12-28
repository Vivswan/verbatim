// npm ships dist/ alone, and a program running from it resolves a shipped script at dist/<path under src>.js, so a
// published package whose dist/ lacks a script has no executable to run.
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { EXAMPLE_VERSION } from "../src/harnesses/example/records.ts";
import { parseNetworkCheck } from "../src/sandbox/fence/network.ts";
import { pathsUnder } from "./shared/paths_under.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const BUILD = join(REPO_ROOT, "scripts", "build.ts");
const SCRIPTS = ["sandbox/inside", "sandbox/fence/check", "harnesses/example/script"];
const SHEBANG = "#!/usr/bin/env node\n";
const VERSION = "0.0.0-built";
const EXECUTABLE = 0o111;
const ANSWERS = [
  ["cli.js", ["--version"], 0, `verbatim ${VERSION}\n`],
  ["harnesses/example/script.js", ["--version"], 0, `${EXAMPLE_VERSION}\n`],
  ["sandbox/inside.js", [], 1, ""],
] as const;

function run(
  dist: string,
  script: string,
  args: readonly string[],
): { code: number; stdout: string } {
  const child = Bun.spawnSync([process.execPath, join(dist, script), ...args], {
    cwd: dist,
    stdout: "pipe",
    stderr: "pipe",
  });

  return { code: child.exitCode ?? -1, stdout: child.stdout.toString() };
}

// A package as npm lays it out, package.json with dist/ beside it, where cli.js reads its version one level up.
function buildPackage(root: string): string {
  const dist = join(root, "dist");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "built", version: VERSION }));

  const build = Bun.spawnSync([process.execPath, BUILD, dist], { cwd: REPO_ROOT, stderr: "pipe" });
  if (build.exitCode !== 0) throw new Error(`build exited ${build.exitCode}: ${build.stderr}`);

  return dist;
}

test("the build emits the cli and the three scripts the sandbox resolves, each running as the package will", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const dist = buildPackage(scratch.path);
  // The names src/sandbox/run.ts, src/sandbox/fence/pick.ts, and src/harnesses/example/launch.ts resolve by.
  const expected = ["cli.js", ...SCRIPTS.map((name) => `${name}.js`)].sort();

  expect(pathsUnder(dist, (entry) => entry.isFile())).toEqual(expected);
  for (const file of expected) {
    const path = join(dist, file);
    expect(statSync(path).mode & EXECUTABLE).toBe(EXECUTABLE);
    expect(readFileSync(path, "utf8").startsWith(SHEBANG)).toBe(true);
  }

  // An entry guard inlined into another program fires at that program's import, as the driver's once did.
  for (const [script, args, code, stdout] of ANSWERS) {
    expect(run(dist, script, args)).toEqual({ code, stdout });
  }

  const check = run(dist, "sandbox/fence/check.js", []);
  expect(check.code).toBe(0);
  expect(parseNetworkCheck(JSON.parse(check.stdout))).toBeDefined();
});

// A checkout holding only what the build script loads, so the repository's own dist/ never stands in for a test's.
function scratchCheckout(root: string): string {
  for (const file of [join("scripts", "build.ts"), join("tests", "shared", "paths_under.ts")]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }

  return join(root, "scripts", "build.ts");
}

// Nothing but dist/ is ever removed, and dist/ only as a real directory: a file in its place is refused, and dist/
// named on the command line is a named directory like any other, refused unless absent or empty. The main test
// above is the control: an absent scratch directory builds.
test("a file named dist is refused and kept", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = scratchCheckout(scratch.path);
  const dist = join(scratch.path, "dist");
  writeFileSync(dist, "");

  const run = Bun.spawnSync([process.execPath, build], { cwd: scratch.path, stderr: "pipe" });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is not a directory");
  expect(statSync(dist).isFile()).toBe(true);
});

test("dist/ named on the command line is refused while it holds anything, and what it holds stays", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = scratchCheckout(scratch.path);
  const kept = join(scratch.path, "dist", "kept.txt");
  mkdirSync(dirname(kept));
  writeFileSync(kept, "");

  const argv = [process.execPath, build, join(scratch.path, "dist")];
  const run = Bun.spawnSync(argv, { cwd: scratch.path, stderr: "pipe" });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is not empty");
  expect(existsSync(kept)).toBe(true);
});

test("a link named as the output directory is refused by name, a dangling one included", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const dangling = join(scratch.path, "dangling");
  symlinkSync(join(scratch.path, "missing"), dangling);

  const run = Bun.spawnSync([process.execPath, BUILD, dangling], {
    cwd: REPO_ROOT,
    stderr: "pipe",
  });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is a link");
  expect(lstatSync(dangling).isSymbolicLink()).toBe(true);
});
