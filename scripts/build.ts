// Bundles what the package ships: the programs it runs as processes (the bin and the sandbox's scripts), one file
// each for node with every import inlined, at the paths src/sandbox/process/util.ts resolves a shipped script by;
// the library entry the same way, without the program banner; and the library's type declarations, tsc's own emit
// over the entry's closure under dist/types/. The version is not in a bundle: src/shared/version.ts reads the
// package.json above it at run time, one level up from the bundle and two from the checkout.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { EXAMPLE_SCRIPT } from "../src/harnesses/example/harness/records.ts";
import { SANDBOX_SCRIPTS } from "../src/sandbox/process/util.ts";
import { pathsUnder } from "../tests/helpers/paths_under.ts";

const REPO_ROOT = realpathSync(resolve(import.meta.dir, ".."));
const SRC = join(REPO_ROOT, "src");
const DIST = join(REPO_ROOT, "dist");
const TSC = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const LIBRARY_TSCONFIG = join(REPO_ROOT, "tsconfig.library.json");
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), EXAMPLE_SCRIPT];

// The entries, the two roots in memory: Bun names every output [dir]/[name].js under root, the bin is dist/cli.js,
// and the library is dist/index.js beside it.
const CLI_ENTRY = join(SRC, "cli.ts");
const LIBRARY_ENTRY = join(SRC, "index.ts");
const PROGRAM_ENTRIES = [CLI_ENTRY, ...SCRIPTS.map((name) => join(SRC, `${name}.ts`))];
const PROGRAMS = ["cli", ...SCRIPTS].map((name) => `${name}.js`);
const LIBRARY = "index.js";
const TYPES = "types";
const TYPES_ENTRY = join(TYPES, "api", "index.d.ts");
const EXPECTED = [...PROGRAMS, LIBRARY].sort();

function fail(message: string): never {
  process.stderr.write(`build: ${message}\n`);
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

async function bundle(
  outdir: string,
  entrypoints: readonly string[],
  files: Readonly<Record<string, string>>,
  banner: string | undefined,
): Promise<void> {
  const result = await Bun.build({
    entrypoints: [...entrypoints],
    files,
    root: SRC,
    outdir,
    target: "node",
    format: "esm",
    ...(banner === undefined ? {} : { banner }),
    minify: false,
    sourcemap: "none",
    throw: false,
  });
  if (!result.success) {
    for (const log of result.logs) process.stderr.write(`${Bun.inspect(log)}\n`);
    fail("bundling failed");
  }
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

await bundle(
  outdir,
  PROGRAM_ENTRIES,
  { [CLI_ENTRY]: 'import "./cli/app/main.ts";\n' },
  "#!/usr/bin/env node",
);
await bundle(
  outdir,
  [LIBRARY_ENTRY],
  { [LIBRARY_ENTRY]: 'export * from "./api/index.ts";\n' },
  undefined,
);
emitDeclarations(outdir);

const built = pathsUnder(outdir, (entry) => entry.isFile());
const bundles = built.filter((file) => !file.startsWith(`${TYPES}/`));
const declarations = built.filter((file) => file.startsWith(`${TYPES}/`));
if (bundles.join("\n") !== EXPECTED.join("\n")) {
  fail(`expected ${EXPECTED.join(", ")}, got ${bundles.join(", ")}`);
}
if (
  !existsSync(join(outdir, TYPES_ENTRY)) ||
  declarations.some((file) => !file.endsWith(".d.ts"))
) {
  fail(`expected ${TYPES_ENTRY} and declarations alone under ${TYPES}/`);
}

for (const file of PROGRAMS) chmodSync(join(outdir, file), 0o755);
for (const file of [...bundles, TYPES_ENTRY]) {
  process.stdout.write(`${file} ${statSync(join(outdir, file)).size} bytes\n`);
}
process.stdout.write(`${TYPES}/ ${declarations.length} declaration files\n`);
