// The one way every CLI test runs the tool: the entry under bun as a child, so each test sees exactly what a user's
// shell sees, with the environment the test chooses on top of the launcher's.
import { resolve } from "node:path";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";

const ENTRY = resolve(import.meta.dir, "..", "..", "..", "src", "cli", "app", "main.ts");

/** Run `verbatim <args>` with the given variables added to the environment. */
export function verbatimWith(
  env: Readonly<Record<string, string>>,
  ...args: string[]
): Promise<Collected> {
  // Colors are the terminal's; a test reads plain text whatever the launcher's shell set, and bun warns when both
  // variables stand, so the forcing one goes.
  const { FORCE_COLOR: _forced, ...inherited } = process.env;

  return runCollected(["bun", ENTRY, ...args], {
    cwd: process.cwd(),
    env: { ...inherited, NO_COLOR: "1", ...env },
  });
}

/** Run `verbatim <args>` in the launcher's environment. */
export function verbatim(...args: string[]): Promise<Collected> {
  return verbatimWith({}, ...args);
}
