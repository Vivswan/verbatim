// Bundles what the package ships, scripts/bundle_entries.ts's list: the programs (the bin and the sandbox's scripts),
// one file each for node with every import inlined, at the paths src/sandbox/process/util.ts resolves a shipped
// script by; the library entry the same way, without the program banner; and the library's type declarations, tsc's
// own emit over the entry's closure under dist/types/. The version is not in a bundle: src/cli/app/version.ts reads the
// package.json above it at run time, one level up from the bundle and three from the checkout.
//
// package.json's dependencies are the packages the bundles leave to run time, so the build reads the import records
// each output keeps and refuses when the two lists differ: nothing is left today, and every package the code imports
// is a devDependency. @vercel/nft reads the records from the written outputs: Bun's metafile lists no imports on an
// output, an external one included.
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { nodeFileTrace } from "@vercel/nft";
import { parse } from "parse-package-name";
import manifest from "../package.json" with { type: "json" };
import { pathsUnder } from "../src/shared/fs.ts";
import {
  BUNDLE_TARGET,
  type Bundle,
  bundles,
  LIBRARY,
  PROGRAMS,
  REPO_ROOT,
  SRC,
} from "./bundle_entries.ts";

const DIST = join(REPO_ROOT, "dist");
const TSC = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const LIBRARY_TSCONFIG = join(REPO_ROOT, "tsconfig.library.json");
const PROGRAM_FILES = PROGRAMS.map((name) => `${name}.js`);
const LIBRARY_FILE = `${LIBRARY}.js`;
const TYPES = "types";
const TYPES_ENTRY = `${TYPES}/api/entry/index.d.ts`;
const EXPECTED = [...PROGRAM_FILES, LIBRARY_FILE].sort();

// js-yaml 3 requires esprima inside a try, through an aliased `require`, for its `!!js/function` type, which
// gray-matter's safeLoad schema never reaches; the built program runs without it, so the specifier is no dependency.
const GUARDED_REQUIRES: ReadonlySet<string> = new Set(["esprima"]);

function fail(...lines: readonly string[]): never {
  for (const line of lines) process.stderr.write(`build: ${line}\n`);
  process.exit(1);
}

// What may stand at an output path: nothing, or a directory; a link of any kind is refused, dist/ because only a
// real directory is replaced, a named path because mkdir and the bundler would act through it.
function requireDirectoryOrAbsent(path: string): void {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined || entry.isDirectory()) return;

  const kind = entry.isSymbolicLink() ? "a link" : "not a directory";
  fail(`${path} is ${kind}; the output directory must be a directory or absent`);
}

/**
 * The specifiers the built bundles at `paths` load at run time, node's builtins and the guarded requires left out,
 * sorted: nft's reading of each output's imports and requires, a createRequire binding's among them. The resolver
 * records each specifier and resolves it to nothing, so nothing past the bundles is traced; file references stay
 * unread, since a bundled library's `/proc` read is no dependency. A warning from nft is a reading left incomplete:
 * refused, never an empty list.
 *
 * @throws {Error} nft warned: an output it could not parse or analyze
 */
export async function externalImports(paths: readonly string[]): Promise<string[]> {
  const specifiers = new Set<string>();
  const { warnings } = await nodeFileTrace([...paths], {
    base: "/",
    analysis: { emitGlobs: false, computeFileReferences: false },
    resolve: async (specifier) => {
      if (!isBuiltin(specifier) && !GUARDED_REQUIRES.has(specifier)) specifiers.add(specifier);

      return [];
    },
  });
  if (warnings.size > 0) {
    const messages = [...warnings].map((warning) => warning.message);
    throw new Error(`the reading of the bundles is incomplete:\n${messages.join("\n")}`);
  }

  return [...specifiers].sort();
}

/** One line per package on one side alone: an imported package `declared` does not name, and a declared name no specifier in `imports` belongs to. */
export function dependencyDrift(declared: readonly string[], imports: readonly string[]): string[] {
  const imported = new Set(imports.map((specifier) => parse(specifier).name));
  const named = new Set(declared);
  const unlisted = [...imported.difference(named)].sort();
  const unused = [...named.difference(imported)].sort();

  return [
    ...unlisted.map(
      (name) => `the bundles import ${name}, which package.json's dependencies do not list`,
    ),
    ...unused.map(
      (name) =>
        `package.json's dependencies list ${name}, which the bundles inline or never import`,
    ),
  ];
}

/** Writes the bundle under `outdir` and returns each output's path; a failed build ends the process with its logs. */
export async function bundle(
  outdir: string,
  { entrypoints, files, banner, format }: Bundle,
): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [...entrypoints],
    files,
    ...BUNDLE_TARGET,
    format,
    root: SRC,
    outdir,
    ...(banner === undefined ? {} : { banner }),
    minify: false,
    sourcemap: "none",
    throw: false,
  });
  if (!result.success) {
    for (const log of result.logs) process.stderr.write(`${Bun.inspect(log)}\n`);
    fail("bundling failed");
  }

  return result.outputs.map((artifact) => resolve(outdir, artifact.path));
}

function emitDeclarations(outdir: string): void {
  const argv = [
    process.execPath,
    TSC,
    "-p",
    LIBRARY_TSCONFIG,
    "--declarationDir",
    join(outdir, TYPES),
  ];
  const tsc = Bun.spawnSync(argv, { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
  if (tsc.exitCode !== 0) {
    process.stderr.write(`${tsc.stdout}${tsc.stderr}`);
    fail("declaration emit failed");
  }
}

if (import.meta.main) {
  // dist/ is the build's own and is replaced whole, so nothing stale ships; a named directory, dist/ included, is
  // someone else's and is never removed, so it must be absent or empty.
  const named = process.argv[2];
  const outdir = named === undefined ? DIST : resolve(named);
  requireDirectoryOrAbsent(outdir);
  if (named === undefined) {
    rmSync(DIST, { recursive: true, force: true });
  } else {
    mkdirSync(outdir, { recursive: true });
    if (readdirSync(outdir).length > 0) {
      fail(`${outdir} is not empty; build into an empty or absent directory`);
    }
  }

  const outputs: string[] = [];
  for (const shipped of await bundles()) outputs.push(...(await bundle(outdir, shipped)));
  const drift = dependencyDrift(Object.keys(manifest.dependencies), await externalImports(outputs));
  if (drift.length > 0) fail(...drift);
  emitDeclarations(outdir);

  const built = pathsUnder(outdir, (entry) => entry.isFile());
  const emitted = built.filter((file) => !file.startsWith(`${TYPES}/`));
  const declarations = built.filter((file) => file.startsWith(`${TYPES}/`));
  if (emitted.join("\n") !== EXPECTED.join("\n")) {
    fail(`expected ${EXPECTED.join(", ")}, got ${emitted.join(", ")}`);
  }
  if (!declarations.includes(TYPES_ENTRY) || declarations.some((file) => !file.endsWith(".d.ts"))) {
    fail(`expected ${TYPES_ENTRY} and declarations alone under ${TYPES}/`);
  }

  for (const file of PROGRAM_FILES) chmodSync(join(outdir, file), 0o755);
  for (const file of [...emitted, TYPES_ENTRY]) {
    process.stdout.write(`${file} ${statSync(join(outdir, file)).size} bytes\n`);
  }
  process.stdout.write(`${TYPES}/ ${declarations.length} declaration files\n`);
}
