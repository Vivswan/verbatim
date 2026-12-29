// The one way every CLI test runs the tool: the entry under bun as a child, so each test sees exactly what a user's
// shell sees, with the environment the test chooses on top of the launcher's.
import { resolve } from "node:path";

const ENTRY = resolve(import.meta.dir, "..", "..", "..", "src", "cli", "app", "main.ts");

/** What a run printed and how it exited. */
export interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run `verbatim <args>` with the given variables added to the environment. */
export async function verbatimWith(
  env: Readonly<Record<string, string>>,
  ...args: string[]
): Promise<Outcome> {
  const child = Bun.spawn(["bun", ENTRY, ...args], {
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { code, stdout, stderr };
}

/** Run `verbatim <args>` in the launcher's environment. */
export function verbatim(...args: string[]): Promise<Outcome> {
  return verbatimWith({}, ...args);
}
