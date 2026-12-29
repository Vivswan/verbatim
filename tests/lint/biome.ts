// The lint tests plant a shape in a scratch tree that extends the repository's biome.json and read what biome
// reports there, so a rule or plugin that stopped firing is seen, where `biome ci` on a clean tree would pass it.
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const BIOME = join(REPO_ROOT, "node_modules", ".bin", "biome");

/** One diagnostic as biome's JSON reporter prints it: the fields the lint tests read. */
export interface BiomeDiagnostic {
  readonly category: string;
  readonly severity: string;
  readonly message: string;
  readonly location: { readonly path: string; readonly start: { readonly line: number } };
}

interface BiomeReport {
  readonly diagnostics: readonly BiomeDiagnostic[];
}

/**
 * Plant `files` (path under the tree to content) in a scratch tree that extends the repository's biome.json, lint
 * it once, and return every diagnostic; the tree goes on every path.
 *
 * @throws {Error} biome exited with anything but 0 (clean) or 1 (findings)
 */
export function lintPlanted(
  files: Readonly<Record<string, string>>,
  prefix: string,
): BiomeDiagnostic[] {
  using scratch = mkdtempDisposableSync(join(tmpdir(), prefix));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(scratch.path, path)), { recursive: true });
    writeFileSync(join(scratch.path, path), content);
  }
  // vcs is off in the scratch layer alone: the tree is no git checkout, and biome would refuse to start without
  // the ignore file the repository's layer asks for.
  writeFileSync(
    join(scratch.path, "biome.json"),
    JSON.stringify({ extends: [join(REPO_ROOT, "biome.json")], vcs: { enabled: false } }),
  );

  const run = Bun.spawnSync(
    ["bun", BIOME, "lint", "--max-diagnostics=200", "--reporter=json", "."],
    {
      cwd: scratch.path,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  // 1 is biome's "the lint found errors", which is the point; anything else is a broken run.
  if (run.exitCode !== 0 && run.exitCode !== 1) {
    throw new Error(
      `biome lint exited ${run.exitCode}: ${run.stderr.toString()}${run.stdout.toString()}`,
    );
  }

  return [...(JSON.parse(run.stdout.toString()) as BiomeReport).diagnostics];
}
