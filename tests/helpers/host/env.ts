// An environment variable set for the span of one call, for a test that points a fetch at a loopback registry or a
// launcher's search at a folder: the variable goes back to what it was, unset included, however the call ends. And
// TMPDIR pointed at a scratch folder for the span of one test's scope, so "nothing left behind" is a readable fact.
import { mkdtempDisposableSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** The launcher's temp directory, captured before any scope exists. */
export const BASE_TMPDIR = tmpdir();

/** TMPDIR pointed at a fresh folder under the run's own; `leftovers` is what the code under test left there, sorted. */
export interface TmpdirScope extends Disposable {
  readonly path: string;
  leftovers(): string[];
}

/** The variable set to `value`, or unset for undefined, while `run` runs; put back after, however `run` ends. */
export async function withVariable<T>(
  name: string,
  value: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

/** PATH with `dir` first. */
export function pathWith(dir: string): string {
  return [dir, process.env.PATH ?? ""].filter((entry) => entry !== "").join(delimiter);
}

/** `look` with `path` as the PATH, the launcher's restored after, whatever `look` does. */
export function onPath<T>(path: string, look: () => Promise<T>): Promise<T> {
  return withVariable("PATH", path, look);
}

/** Point TMPDIR at a fresh folder until the scope ends, then put the run's directory back and remove the folder. */
export function tmpdirScope(prefix: string): TmpdirScope {
  const scratch = mkdtempDisposableSync(join(BASE_TMPDIR, prefix));
  process.env.TMPDIR = scratch.path;

  return {
    path: scratch.path,
    leftovers: () => readdirSync(scratch.path).sort(),
    [Symbol.dispose]: () => {
      // A scope whose test timed out disposes late, beside the next test's live scope; only the live one puts TMPDIR back.
      if (process.env.TMPDIR === scratch.path) process.env.TMPDIR = BASE_TMPDIR;

      scratch[Symbol.dispose]();
    },
  };
}
