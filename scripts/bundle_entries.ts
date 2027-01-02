// What the package ships, named once: the programs (the bin, the sandbox's scripts, the git reader's worker) and the library, each one file
// for node with every import inlined. scripts/build.ts writes them under dist/, and scripts/third_party_notices.ts
// bundles the same entries in memory to list the packages they inline. The two roots, src/cli.ts and src/index.ts,
// exist in memory alone: Bun names every output [dir]/[name].js under root, so the bin lands at dist/cli.js and the
// library at dist/index.js beside it, while the sandbox's scripts keep the paths src/sandbox/process/util.ts resolves.
// The derive digests exist in memory too, in the place of src/harnesses/contract/harness/rules.ts: the bundle ships no
// sources to hash, so the build stamps the digests this checkout computes.
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BuildConfig } from "bun";
import { GIT_WORKER_SCRIPT } from "../src/git/sync.ts";
import { HARNESSES } from "../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../src/harnesses/contract/harness/rules.ts";
import { EXAMPLE_SCRIPT } from "../src/harnesses/example/harness/records.ts";
import { SANDBOX_SCRIPTS } from "../src/sandbox/process/util.ts";

export const REPO_ROOT = realpathSync(resolve(import.meta.dir, ".."));
export const SRC = join(REPO_ROOT, "src");
const CLI = "cli";
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), GIT_WORKER_SCRIPT, EXAMPLE_SCRIPT];

/** The programs' names under dist/, the cli first, without the extension. */
export const PROGRAMS = [CLI, ...SCRIPTS];

/** The library's name under dist/, without the extension. */
export const LIBRARY = "index";

const CLI_ENTRY = join(SRC, `${CLI}.ts`);
const LIBRARY_ENTRY = join(SRC, `${LIBRARY}.ts`);
const RULES_MODULE = join(SRC, "harnesses", "contract", "harness", "rules.ts");
const EXECUTABLE_ENTRY = join(SRC, "executable", "main.ts");
const STAMP_MODULE = join(SRC, "executable", "stamp.ts");
const NODE_MODULES = join(REPO_ROOT, "node_modules");

/**
 * The installed modules the bundles stand in for, the adapters: each a file the opencode package modules reach whose
 * build for node one of the two runtimes cannot load or that would ship a native addon, each entry's reason above it.
 * The programs' and the library's `files` carry them, so the build, the notices' inventory and
 * tests/scripts/build/opencode_core.test.ts read one list; tests/scripts/build/build.test.ts starts every program
 * under node and reads the library's output for its digests and its Bun reads.
 */
export const ADAPTERS: Readonly<Record<string, string>> = {
  // @opencode/util's runtime importer, whose node variant imports node:module's registerHooks, which Bun lacks: one
  // resolving through createRequire, which both have (the fold never calls it; the import goes through a built
  // function, so the import records read no specifier off it).
  [join(NODE_MODULES, "@opencode", "util", "dist", "runtime", "import.node.js")]: [
    'import { createRequire } from "node:module";',
    'import path from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'const load = new Function("specifier", "return import(specifier);");',
    "export function importModule(specifier) {",
    "  return load(specifier);",
    "}",
    "export function resolveModule(specifier, directory) {",
    '  const resolved = createRequire(pathToFileURL(path.join(directory, "package.json"))).resolve(specifier);',
    '  return resolved.startsWith("node:") ? resolved : pathToFileURL(resolved).href;',
    "}",
    "",
  ].join("\n"),

  // jsonc-parser's UMD main, which a chunk of the package requires and whose wrapper keeps its relative requires
  // unbundled, so a node start fails on them: the package's ESM build.
  [join(NODE_MODULES, "jsonc-parser", "lib", "umd", "main.js")]:
    'export * from "../esm/main.js";\n',

  // The file finder's node variant (`#fff`, in the session modules' graph), whose start imports `@ff-labs/fff-node`
  // and its native addon, which the bundle would emit beside the programs: the package's workerd variant, which
  // refuses by name, since verbatim runs no file finder.
  [join(NODE_MODULES, "@opencode", "core", "dist", "filesystem", "fff.node.js")]:
    'export * from "./fff.workerd.js";\n',
};

/** What resolves into a bundle, node's target and the esm format: the build and the notices' inventory share it. */
export const BUNDLE_TARGET: Pick<BuildConfig, "target" | "format"> = {
  target: "node",
  format: "esm",
};

/** One bundle: its entries, the sources of those that exist in memory alone, the banner each output opens with, and its module format. */
export interface Bundle {
  readonly entrypoints: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly banner: string | undefined;
  readonly format: "esm" | "cjs";
}

// The rules module as the bundle carries it: each shipped plug-in's derive digest, computed from this checkout,
// under the one export the bundled code reads.
async function stampedRules(): Promise<string> {
  const digests = Object.fromEntries(
    await Promise.all(
      HARNESSES.map(async (plugin) => [plugin.name, await rulesDigest(plugin.name)]),
    ),
  );

  return [
    `const DIGESTS = ${JSON.stringify(digests)};`,
    "export async function rulesDigest(name) {",
    "  const digest = DIGESTS[name];",
    "  if (digest === undefined) {",
    '    throw new Error("no derive digest was stamped for " + name + " when this bundle was built");',
    "  }",
    "  return digest;",
    "}",
    "",
  ].join("\n");
}

/**
 * The programs, then the library; a program opens with the shebang that makes it one. Both inline the rules module,
 * stamped once per call, so a module importing a path constant from here walks no rule folder, and the adapters.
 */
export async function bundles(): Promise<readonly Bundle[]> {
  const rules = { [RULES_MODULE]: await stampedRules(), ...ADAPTERS };

  return [
    {
      entrypoints: PROGRAMS.map((name) => join(SRC, `${name}.ts`)),
      files: { [CLI_ENTRY]: 'import "./cli/app/main.ts";\n', ...rules },
      banner: "#!/usr/bin/env node",
      format: "esm",
    },
    {
      entrypoints: [LIBRARY_ENTRY],
      files: { [LIBRARY_ENTRY]: 'export * from "./api/entry/index.ts";\n', ...rules },
      banner: undefined,
      format: "esm",
    },
  ];
}

/** The single executable's main (src/executable/main.ts) in CommonJS, as Node 24's injected script must be, with the programs' asset `keys` and their `digest`, the name of their laid-out copy, stamped in. */
export function executableBundle(digest: string, keys: readonly string[]): Bundle {
  const stamp = [
    `export const PROGRAMS_DIGEST = ${JSON.stringify(digest)};`,
    `export const PROGRAM_ASSETS = ${JSON.stringify(keys)};`,
    "",
  ].join("\n");

  return {
    entrypoints: [EXECUTABLE_ENTRY],
    files: { [STAMP_MODULE]: stamp },
    banner: undefined,
    format: "cjs",
  };
}
