// The lint tests plant a shape in a scratch tree that extends the repository's biome.json and read what biome
// reports there, so a rule or plugin that stopped firing is seen, where `biome ci` on a clean tree would pass it.
// A test that plants one statement per line keeps its rows beside their rule and compares in file order, so a
// mismatch reads as the file.
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The repository root, three levels up from tests/helpers/lint/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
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

/** One planted statement and the rule that names it, or none. */
export type PlantedRow = readonly [line: string, named: string | undefined];

function fileAndLine(entry: string): [file: string, line: number] {
  const [file = ""] = entry.split(":");
  const [, line = "0"] = entry.split("@");

  return [file, Number(line)];
}

/** Entries spelled `<path>:<rule>@<line>`, in file then line order, so a mismatch reads as the file. */
export function byLine(a: string, b: string): number {
  const [fileA, lineA] = fileAndLine(a);
  const [fileB, lineB] = fileAndLine(b);

  return fileA.localeCompare(fileB) || lineA - lineB || a.localeCompare(b);
}

/** The planted module's source: the rows' statements, one per line. */
export function plantedSource(rows: readonly PlantedRow[]): string {
  return `${rows.map(([line]) => line).join("\n")}\n`;
}

/** What the rows expect biome to name in `module`, each as `<module>:<rule>@<line>`. */
export function expectedNamed(module: string, rows: readonly PlantedRow[]): string[] {
  return rows.flatMap(([, rule], index) =>
    rule === undefined ? [] : [`${module}:${rule}@${index + 1}`],
  );
}

/** The diagnostics of `categories` at error severity, as `<path>:<rule>@<line>` in file order. */
export function namedErrors(
  diagnostics: readonly BiomeDiagnostic[],
  categories: readonly string[],
): string[] {
  return diagnostics
    .filter((entry) => categories.includes(entry.category) && entry.severity === "error")
    .map((entry) => `${entry.location.path}:${entry.category}@${entry.location.start.line}`)
    .sort(byLine);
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
