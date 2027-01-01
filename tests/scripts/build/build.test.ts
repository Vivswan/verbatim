// npm ships dist/ alone, and a program running from it resolves a shipped script at dist/<path under src>.js, so a
// published package whose dist/ lacks a script has no executable to run; the library entry and its declarations
// ship beside them, at the paths package.json's exports map names. Its dependencies are the packages the bundles
// leave to run time, so the build refuses a list that differs from the outputs' import records.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import manifest from "../../../package.json" with { type: "json" };
import { dependencyDrift, externalImports } from "../../../scripts/build.ts";
import { GIT_WORKER_SCRIPT } from "../../../src/git/sync.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { EXAMPLE_SCRIPT, EXAMPLE_VERSION } from "../../../src/harnesses/example/harness/records.ts";
import { parseNetworkCheck } from "../../../src/sandbox/fence/control/network.ts";
import { SANDBOX_SCRIPTS } from "../../../src/sandbox/process/util.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { BUILD, buildPackage, PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

setDefaultTimeout(CHILD_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const TSC = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const SHEBANG = "#!/usr/bin/env node\n";
const VERSION = "0.0.0-built";
const EXECUTABLE = 0o111;
// A file in the bundle directory holding a JSON object that is no program's input, by its name relative to that
// directory: the old programs ran on it (the inner one to an unknown harness, the command one to a type error) where
// the codecs refuse it by name before anything runs.
const FOREIGN_INPUT = "foreign.json";
// What each program answers: its exit and stdout, and the text its stderr must carry; the two sandbox programs
// each name themselves in their usage line, so a bundle that inlined the other's main would answer wrongly.
const ANSWERS = [
  ["cli.js", ["--version"], 0, `verbatim ${VERSION}\n`, ""],
  [`${EXAMPLE_SCRIPT}.js`, ["--version"], 0, `${EXAMPLE_VERSION}\n`, ""],
  [
    `${SANDBOX_SCRIPTS.inside}.js`,
    [],
    1,
    "",
    `usage: ${SANDBOX_SCRIPTS.inside} <input.json> <result.json>`,
  ],
  [
    `${SANDBOX_SCRIPTS.command}.js`,
    [],
    1,
    "",
    `usage: ${SANDBOX_SCRIPTS.command} <input.json> <result.json>`,
  ],
  [
    `${SANDBOX_SCRIPTS.inside}.js`,
    [FOREIGN_INPUT, "result.json"],
    1,
    "",
    `${FOREIGN_INPUT} is not the input ${SANDBOX_SCRIPTS.inside} takes`,
  ],
  [
    `${SANDBOX_SCRIPTS.command}.js`,
    [FOREIGN_INPUT, "result.json"],
    1,
    "",
    `${FOREIGN_INPUT} is not the input ${SANDBOX_SCRIPTS.command} takes`,
  ],
  [
    `${GIT_WORKER_SCRIPT}.js`,
    [],
    1,
    "",
    "git/worker is the git reader's worker thread, started by the derive alone",
  ],
] as const;
// A consumer of the published declarations through the exports map's types path, on the ES2025 lib with Node's
// types alone and every declaration checked.
const CONSUMER = [
  'import type { JsonValue, NumberLiteral } from "../dist/types/api/entry/index.js";',
  "",
  'export const literal: NumberLiteral["rawJSON"] | undefined = undefined;',
  "export const value: JsonValue = 1;",
  "",
].join("\n");
const CONSUMER_TSCONFIG = {
  compilerOptions: {
    strict: true,
    noEmit: true,
    target: "es2025",
    lib: ["ES2025"],
    module: "esnext",
    moduleResolution: "bundler",
    types: ["node"],
    skipLibCheck: false,
  },
  files: ["consumer.ts"],
};
// An output as bun writes one: the program banner, builtins in both spellings, packages (one reached by two paths
// under its name), a builtin and a package required through bun's createRequire binding, a string that merely holds
// a require (ajv's `equal.code`, which only its standalone generator emits), and a dynamic import.
const OUTPUT = [
  "#!/usr/bin/env node",
  'import { createRequire } from "node:module";',
  'import { readFileSync } from "fs";',
  'import which from "which";',
  'import { other } from "@scope/pkg/other";',
  'import { paths } from "@scope/pkg/sub";',
  "var __require = /* @__PURE__ */ createRequire(import.meta.url);",
  "var equal = { code: 'require(\"ajv/dist/runtime/equal\").default' };",
  'var fs = __require(/* webpackIgnore: true */ "fs");',
  'var tar = __require("tar");',
  'var lazy = () => import("yaml");',
  "export { equal, fs, lazy, other, paths, readFileSync, tar, which };",
  "",
].join("\n");

function run(
  dist: string,
  script: string,
  args: readonly string[],
): { code: number; stdout: string; stderr: string } {
  const child = Bun.spawnSync([process.execPath, join(dist, script), ...args], {
    cwd: dist,
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: child.exitCode ?? -1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

test(
  "the build emits the cli and every script the sandbox resolves, each running as the package will, and the library with its declarations where the exports map points",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
    const dist = await buildPackage(scratch.path, VERSION);
    const scripts = [...Object.values(SANDBOX_SCRIPTS), GIT_WORKER_SCRIPT, EXAMPLE_SCRIPT];
    const programs = ["cli.js", ...scripts.map((name) => `${name}.js`)];
    const built = pathsUnder(dist, (entry) => entry.isFile());
    const exported = manifest.exports["."];

    expect(built.filter((file) => !file.startsWith("types/"))).toEqual(
      [...programs, "index.js"].sort(),
    );
    for (const file of programs) {
      const path = join(dist, file);
      expect(statSync(path).mode & EXECUTABLE).toBe(EXECUTABLE);
      expect(readFileSync(path, "utf8").startsWith(SHEBANG)).toBe(true);
    }
    expect(readFileSync(join(dist, "index.js"), "utf8").startsWith(SHEBANG)).toBe(false);
    expect(statSync(join(dist, "index.js")).mode & EXECUTABLE).toBe(0);
    expect(
      built.filter((file) => file.startsWith("types/")).every((file) => file.endsWith(".d.ts")),
    ).toBe(true);
    for (const path of [exported.types, exported.default]) {
      expect(existsSync(join(scratch.path, path))).toBe(true);
    }

    // The bundle ships no sources, so the derive digests it reads are the build's stamp: each registered plug-in's
    // under its own name, as this checkout computes it, in the cli and in the library alike.
    for (const file of ["cli.js", "index.js"]) {
      const text = readFileSync(join(dist, file), "utf8");
      for (const plugin of HARNESSES) {
        expect(text).toMatch(
          new RegExp(`"?${RegExp.escape(plugin.name)}"?:\\s*"${await rulesDigest(plugin.name)}"`),
        );
      }
      // The stamp stands in the rules module's place, so bun's import scanner, which a checkout reads the derive
      // closure with through the Bun global, ships in neither output: Node 24 runs them with no Bun at all.
      expect(text).not.toMatch(/\bBun\b|Transpiler/);
    }

    // The repository compiles against the esnext lib, so a declaration naming a type an older lib lacks (RawJSON,
    // es2026.json's) passes here and fails every consumer on ES2025; one such consumer compiles the declarations.
    const consumer = join(scratch.path, "consumer");
    mkdirSync(consumer);
    symlinkSync(join(REPO_ROOT, "node_modules"), join(scratch.path, "node_modules"));
    writeFileSync(join(consumer, "consumer.ts"), CONSUMER);
    writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify(CONSUMER_TSCONFIG));
    const tsc = Bun.spawnSync([TSC, "-p", join(consumer, "tsconfig.json")], {
      cwd: consumer,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(`${tsc.stdout}${tsc.stderr}`).toBe("");
    expect(tsc.exitCode).toBe(0);

    // An entry guard inlined into another program fires at that program's import, as the driver's once did; a
    // program handed a file that is not its input refuses it by name, through the codec the bundle carries, before
    // anything runs.
    writeFileSync(join(dist, FOREIGN_INPUT), "{}\n");
    for (const [script, args, code, stdout, stderr] of ANSWERS) {
      const answer = run(dist, script, args);
      expect({ code: answer.code, stdout: answer.stdout }).toEqual({ code, stdout });
      expect(answer.stderr).toContain(stderr);
    }

    const check = run(dist, `${SANDBOX_SCRIPTS.check}.js`, []);
    expect(check.code).toBe(0);
    expect(parseNetworkCheck(JSON.parse(check.stdout))).toBeDefined();
  },
  PACKAGE_BUILD_CAP,
);

// The gate's controls; the main build test above is its positive case on the real bundles and the real list.
test("the reading keeps an output's package specifiers, bun's require binding included, drops builtins and a string holding a require, refuses an output it cannot parse, and the drift names each package once", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const output = join(scratch.path, "cli.js");
  const broken = join(scratch.path, "broken.js");
  writeFileSync(output, OUTPUT);
  writeFileSync(broken, 'import { which } from "which";\nimport {\n');

  await expect(externalImports([output, broken])).rejects.toThrow("Failed to parse");
  const imports = await externalImports([output]);

  expect(imports).toEqual(["@scope/pkg/other", "@scope/pkg/sub", "tar", "which", "yaml"]);
  expect(dependencyDrift(["@scope/pkg", "tar", "which", "yaml"], imports)).toEqual([]);
  expect(dependencyDrift(["which"], imports)).toEqual([
    "the bundles import @scope/pkg, which package.json's dependencies do not list",
    "the bundles import tar, which package.json's dependencies do not list",
    "the bundles import yaml, which package.json's dependencies do not list",
  ]);
  expect(dependencyDrift(["@scope/pkg", "diff", "tar", "which", "yaml"], imports)).toEqual([
    "package.json's dependencies list diff, which the bundles inline or never import",
  ]);
});

/**
 * The files under `root` that `entry` loads, relative to it and sorted: the script and its transitive imports as bun
 * resolves them. A package stays out (the scratch checkout links node_modules), and a type-only import, which bun
 * drops, is not loaded.
 *
 * @throws {Error} an import does not resolve
 */
async function loadedBy(entry: string, root: string): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    packages: "external",
    metafile: true,
    absPaths: ["metafile"],
    throw: false,
  });
  if (!result.success || result.metafile === undefined) {
    throw new Error(
      `${entry} does not load:\n${result.logs.map((log) => Bun.inspect(log)).join("\n")}`,
    );
  }

  const base = realpathSync(root);

  return Object.keys(result.metafile.inputs)
    .map((input) => relative(base, realpathSync(input)))
    .sort();
}

// A checkout holding what the build script loads and nothing else, so the repository's own dist/ never stands in
// for a test's; the list is derived, since a hand list missed each new source file until a run went red.
async function scratchCheckout(root: string): Promise<string> {
  for (const file of await loadedBy(BUILD, REPO_ROOT)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));

  return join(root, "scripts", "build.ts");
}

test("the files a script loads are its transitive imports as bun resolves them, a package and a type-only import left out; an import that resolves to nothing is refused, never left out", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const planted = {
    "a.ts": [
      'import { readFileSync } from "node:fs";',
      'import which from "which";',
      'import type { T } from "./typed.ts";',
      'import { b } from "./b.ts";',
      "console.log(readFileSync, which, b);",
      "export type { T };",
      "",
    ].join("\n"),
    "b.ts": 'export { c as b } from "./c.ts";\n',
    "c.ts": "export const c = 1;\n",
    "typed.ts": "export type T = number;\n",
  };
  for (const [file, text] of Object.entries(planted)) writeFileSync(join(scratch.path, file), text);
  const entry = join(scratch.path, "a.ts");

  expect(await loadedBy(entry, scratch.path)).toEqual(["a.ts", "b.ts", "c.ts"]);

  writeFileSync(join(scratch.path, "c.ts"), 'export { c } from "./missing.ts";\n');
  await expect(loadedBy(entry, scratch.path)).rejects.toThrow("missing.ts");
});

// Nothing but dist/ is ever removed, and dist/ only as a real directory: a file in its place is refused, and dist/
// named on the command line is a named directory like any other, refused unless absent or empty. The main test
// above is the control: an absent scratch directory builds.
test("a file named dist is refused and kept", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = await scratchCheckout(scratch.path);
  const dist = join(scratch.path, "dist");
  writeFileSync(dist, "");

  const run = Bun.spawnSync([process.execPath, build], { cwd: scratch.path, stderr: "pipe" });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is not a directory");
  expect(statSync(dist).isFile()).toBe(true);
});

test("dist/ named on the command line is refused while it holds anything, and what it holds stays", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = await scratchCheckout(scratch.path);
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
