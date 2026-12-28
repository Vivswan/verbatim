// Bundles the programs the package runs as processes, one file each for node with every import inlined, at the
// paths src/sandbox/util.ts resolves a shipped script by. The version is not in the bundle: src/version.ts
// reads the package.json one level up at run time.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { EXAMPLE_SCRIPT } from "../src/harnesses/example/records.ts";
import { SANDBOX_SCRIPTS } from "../src/sandbox/util.ts";
import { pathsUnder } from "../tests/shared/paths_under.ts";

const REPO_ROOT = realpathSync(resolve(import.meta.dir, ".."));
const SRC = join(REPO_ROOT, "src");
const DIST = join(REPO_ROOT, "dist");
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), EXAMPLE_SCRIPT];

// The entries, the cli's in memory: Bun names every output [dir]/[name].js under root, and the bin is dist/cli.js.
const CLI_ENTRY = join(SRC, "cli.ts");
const ENTRIES = [CLI_ENTRY, ...SCRIPTS.map((name) => join(SRC, `${name}.ts`))];
const EXPECTED = ["cli", ...SCRIPTS].map((name) => `${name}.js`).sort();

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

const result = await Bun.build({
  entrypoints: ENTRIES,
  files: { [CLI_ENTRY]: 'import "./cli/main.ts";\n' },
  root: SRC,
  outdir,
  target: "node",
  format: "esm",
  banner: "#!/usr/bin/env node",
  minify: false,
  sourcemap: "none",
  throw: false,
});
if (!result.success) {
  for (const log of result.logs) process.stderr.write(`${Bun.inspect(log)}\n`);
  fail("bundling failed");
}

const built = pathsUnder(outdir, (entry) => entry.isFile());
if (built.join("\n") !== EXPECTED.join("\n")) {
  fail(`expected ${EXPECTED.join(", ")}, got ${built.join(", ")}`);
}

for (const file of built) {
  const path = join(outdir, file);
  chmodSync(path, 0o755);
  process.stdout.write(`${file} ${statSync(path).size} bytes\n`);
}
