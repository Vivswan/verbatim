// A `claude` on PATH whose --version prints no version, so its probe fails, and which marks each run in a file, so
// a test can tell whether any probe ran at all.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathWith } from "../../e2e/helpers/binary.ts";

/** The PATH that finds the planted binary first, and the file its every run appends a line to. */
export interface NonsenseClaude {
  readonly env: { readonly PATH: string };
  readonly marker: string;
}

/** Plant the binary under `root`, a directory of the caller's that the caller removes. */
export function nonsenseClaude(root: string): NonsenseClaude {
  const bin = join(root, "bin");
  const marker = join(root, "probed");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho ran >> "${marker}"\necho nonsense\n`);
  chmodSync(join(bin, "claude"), 0o755);

  return { env: { PATH: pathWith(bin) }, marker };
}
