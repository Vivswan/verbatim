// The repository's own biome, as `biome ci` reads a file: a text formatted under the rules for a path, through the
// binary installed with the repository, so what a script writes passes the lint gate as written.
import { join } from "node:path";
import { REPO_ROOT } from "./bundle_entries.ts";

const BIOME = join(REPO_ROOT, "node_modules", ".bin", "biome");

/**
 * `text` as biome's formatter has it for a file at `path`, relative to the repository root, which picks the rules.
 *
 * @throws {Error} biome exited non-zero, with its stderr
 */
export function biomeFormatted(path: string, text: string): string {
  const biome = Bun.spawnSync([process.execPath, BIOME, "format", "--stdin-file-path", path], {
    cwd: REPO_ROOT,
    stdin: Buffer.from(text),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (biome.exitCode !== 0) throw new Error(`biome format failed:\n${biome.stderr.toString()}`);

  return biome.stdout.toString();
}
