// Bundles src/cli/main.ts into dist/cli.js: one file for node with every import inlined, under the shebang `npx`
// runs it by. The version is not in the bundle: src/version.ts reads the package.json beside dist/ at run time.
import { chmodSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const ENTRY = join(REPO_ROOT, "src", "cli", "main.ts");
const OUTDIR = join(REPO_ROOT, "dist");
const OUTFILE = join(OUTDIR, "cli.js");

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  naming: "cli.js",
  target: "node",
  format: "esm",
  banner: "#!/usr/bin/env node",
  minify: false,
  sourcemap: "none",
  throw: false,
});

if (!result.success) {
  for (const log of result.logs) process.stderr.write(`${Bun.inspect(log)}\n`);
  process.stderr.write("build: bundling failed\n");
  process.exit(1);
}

const [artifact, ...extra] = result.outputs;
if (artifact === undefined || extra.length > 0 || artifact.path !== OUTFILE) {
  const paths = result.outputs.map((output) => output.path).join(", ");
  process.stderr.write(`build: expected ${OUTFILE} alone, got ${paths}\n`);
  process.exit(1);
}

chmodSync(OUTFILE, 0o755);
process.stdout.write(`dist/cli.js ${artifact.size} bytes\n`);
