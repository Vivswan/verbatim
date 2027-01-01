// The one way every CLI test runs the tool: the entry as a child under bun, or under node where a test names it, so
// each test sees exactly what a user's shell sees, with the environment the test chooses on top of the launcher's.
import { resolve } from "node:path";
import { omit } from "es-toolkit";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { SHIPPED_RUNTIME } from "../../helpers/host/child.ts";

const ENTRY = resolve(import.meta.dir, "..", "..", "..", "src", "cli", "app", "main.ts");

/** The interpreters the checkout's entry starts under: bun develops the code, and the container fence starts the inner programs under the image's node (src/sandbox/fence/backends/container.ts), so the checkout's import graph must load under both. */
export const INTERPRETERS = ["bun", SHIPPED_RUNTIME] as const;

type Interpreter = (typeof INTERPRETERS)[number];

/** The launch of `verbatim <args>`: the entry under the interpreter, with `env` laid over the launcher's environment, a variable given as undefined cleared from it. */
interface Launch {
  readonly command: string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}

// Colors are the terminal's; a test reads plain text whatever the launcher's shell set, and bun warns when both
// variables stand, so the forcing one goes.
function launch(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  through: readonly string[] = [],
  interpreter: Interpreter = "bun",
): Launch {
  const inherited = omit(process.env, ["FORCE_COLOR"]);

  return {
    command: [...through, interpreter, ENTRY, ...args],
    cwd: process.cwd(),
    env: { ...inherited, NO_COLOR: "1", ...env },
  };
}

/** Run `verbatim <args>` as the child of `through` (a command that pins or traces it), with the given variables added to the environment, one given as undefined cleared from it. */
export function verbatimThrough(
  through: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  ...args: string[]
): Promise<Collected> {
  const { command, cwd, env: whole } = launch(env, args, through);

  return runCollected(command, { cwd, env: whole });
}

/** Run `verbatim <args>` with the given variables added to the environment, one given as undefined cleared from it. */
export function verbatimWith(
  env: Readonly<Record<string, string | undefined>>,
  ...args: string[]
): Promise<Collected> {
  return verbatimThrough([], env, ...args);
}

/** Run `verbatim <args>` in the launcher's environment. */
export function verbatim(...args: string[]): Promise<Collected> {
  return verbatimWith({}, ...args);
}

/** Run `verbatim <args>` with the entry started under `interpreter`, in the launcher's environment. */
export function verbatimUnder(interpreter: Interpreter, ...args: string[]): Promise<Collected> {
  const { command, cwd, env } = launch({}, args, [], interpreter);

  return runCollected(command, { cwd, env });
}

/**
 * Run `verbatim <args>` with its stdout closed by the reader before the tool's first write, what `| head` leaves
 * the tool with once it has read its fill; stderr and the exit code come back.
 */
export async function verbatimUnread(
  ...args: string[]
): Promise<{ readonly code: number; readonly stderr: string }> {
  const { command, cwd, env } = launch({}, args);
  const child = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  await child.stdout.cancel();

  return { code: await child.exited, stderr: await new Response(child.stderr).text() };
}
