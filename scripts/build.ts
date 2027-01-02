// Bundles what the package ships, scripts/bundle_entries.ts's list: the programs (the bin and the sandbox's scripts),
// one file each for node with every import inlined, at the paths src/sandbox/process/util.ts resolves a shipped
// script by; the library entry the same way, without the program banner; and the library's one declaration file at
// the path package.json's exports map names, the declarations the public surface reaches and nothing else. The
// version is not in a bundle: src/cli/app/version.ts reads the package.json above it at run time, one level up from
// the bundle and three from the checkout.
//
// package.json's dependencies are the packages the bundles leave to run time and the declaration file leaves to the
// consumer's type checker, so the build reads the imports each output keeps and refuses when the lists differ: nothing
// is left today, and every package the code imports is a devDependency. @vercel/nft reads the records from the written
// bundles: Bun's metafile lists no imports on an output, an external one included.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { nodeFileTrace } from "@vercel/nft";
import { parse } from "parse-package-name";
import { build } from "rolldown";
import { parseSync, Visitor } from "rolldown/utils";
import { dts } from "rolldown-plugin-dts";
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
const API_ENTRY = join(SRC, "api", "entry", "index.ts");
const LIBRARY_TSCONFIG = join(REPO_ROOT, "tsconfig.library.json");
const PROGRAM_FILES = PROGRAMS.map((name) => `${name}.js`);
const LIBRARY_FILE = `${LIBRARY}.js`;
const TYPES = "types";
const TYPES_ENTRY = `${TYPES}/api/entry/index.d.ts`;
const EXPECTED = [...PROGRAM_FILES, LIBRARY_FILE, TYPES_ENTRY].sort();
// Each shipped output's imports, as the drift names them.
const OUTPUTS = [
  ["bundles", "the bundles import"],
  ["declarations", "the declaration file imports"],
] as const;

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

// A specifier a consumer resolves as a package or a builtin: neither relative nor absolute.
function isBare(specifier: string): boolean {
  return !specifier.startsWith(".") && !isAbsolute(specifier);
}

/**
 * The packages the declaration text `code` names, node's builtins left out, sorted: its import declarations, its
 * re-exports from a module, and its inline `import("pkg")` types, which TypeScript emits for an inferred type from a
 * package and the rollup leaves as written, outside its chunk's import list. Text the parser cannot read is refused,
 * never an empty list.
 *
 * @throws {Error} the parser reported an error
 */
export function declarationImports(code: string): string[] {
  const { program, module, errors } = parseSync("index.d.ts", code);
  if (errors.length > 0) {
    const messages = errors.map((error) => error.message);
    throw new Error(`the declaration text does not parse:\n${messages.join("\n")}`);
  }

  const specifiers = new Set(
    module.staticImports.map((statement) => statement.moduleRequest.value),
  );
  for (const entry of module.staticExports.flatMap((statement) => statement.entries)) {
    if (entry.moduleRequest !== null) specifiers.add(entry.moduleRequest.value);
  }
  new Visitor({
    TSImportType(node) {
      specifiers.add(node.source.value);
    },
  }).visit(program);

  return [...specifiers].filter((specifier) => isBare(specifier) && !isBuiltin(specifier)).sort();
}

/** The packages the shipped outputs import, by output: the bundles' run-time imports and the declaration file's type imports. */
export interface ShippedImports {
  readonly bundles: readonly string[];
  readonly declarations: readonly string[];
}

/** One line per package on one side alone: a package an output imports that `declared` does not name, by that output, and a declared name no output imports. */
export function dependencyDrift(declared: readonly string[], imports: ShippedImports): string[] {
  const named = new Set(declared);
  const imported = new Set<string>();
  const unlisted: string[] = [];
  for (const [output, verb] of OUTPUTS) {
    const names = [...new Set(imports[output].map((specifier) => parse(specifier).name))].sort();
    for (const name of names) {
      imported.add(name);
      if (!named.has(name))
        unlisted.push(`${verb} ${name}, which package.json's dependencies do not list`);
    }
  }
  const unused = [...named.difference(imported)].sort();

  return [
    ...unlisted,
    ...unused.map(
      (name) =>
        `package.json's dependencies list ${name}, which the outputs inline or never import`,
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

/**
 * Writes the package's one declaration file at `TYPES_ENTRY` under `outdir` and returns the packages it names.
 * Every bare specifier is external, so a third-party type the surface re-exports stays an import of that package,
 * never an inlined copy; a warning from the rollup is a reading left incomplete: refused.
 */
async function emitDeclarations(outdir: string): Promise<string[]> {
  const warnings: string[] = [];
  const warned = (...message: unknown[]) => warnings.push(message.join(" "));
  const { output } = await build({
    input: API_ENTRY,
    external: isBare,
    onLog: (level, log) => {
      if (level === "warn") warned(log.message);
    },
    // The timings advisory is a warning about this build's own plugin, not about the declarations.
    checks: { bundlerTimings: false },
    plugins: [
      dts({
        dtsOnly: true,
        generator: "tsgo",
        tsconfig: LIBRARY_TSCONFIG,
        typecheck: true,
        // The plugin's info line, the compiler it emits with, stays out of the build's file list.
        logger: { info: () => undefined, warn: warned, error: warned },
      }),
    ],
    write: false,
    output: { format: "es" },
  }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return fail("declaration emit failed");
  });
  const [rolled, ...others] = output;
  if (warnings.length > 0 || others.length > 0) {
    fail(
      "the declaration rollup is incomplete",
      ...warnings,
      ...others.map((chunk) => chunk.fileName),
    );
  }

  const entry = join(outdir, TYPES_ENTRY);
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, rolled.code);

  // The rollup's own import list is the reading's control: an import it lists that the reading missed is a gap in the reading.
  const named = declarationImports(rolled.code);
  const missed = rolled.imports.filter(
    (specifier) => isBare(specifier) && !isBuiltin(specifier) && !named.includes(specifier),
  );
  if (missed.length > 0) fail("the declaration reading missed the rollup's own imports", ...missed);

  return named;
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
  const bundled = await externalImports(outputs);
  const declarations = await emitDeclarations(outdir);
  const drift = dependencyDrift(Object.keys(manifest.dependencies), {
    bundles: bundled,
    declarations,
  });
  if (drift.length > 0) fail(...drift);

  const built = pathsUnder(outdir, (entry) => entry.isFile());
  if (built.join("\n") !== EXPECTED.join("\n")) {
    fail(`expected ${EXPECTED.join(", ")}, got ${built.join(", ")}`);
  }

  for (const file of PROGRAM_FILES) chmodSync(join(outdir, file), 0o755);
  for (const file of built) {
    process.stdout.write(`${file} ${statSync(join(outdir, file)).size} bytes\n`);
  }
}
