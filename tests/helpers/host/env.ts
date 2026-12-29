// An environment variable set for the span of one call, for a test that points a fetch at a loopback registry or a
// launcher's search at a folder: the variable goes back to what it was, unset included, however the call ends.
import { delimiter } from "node:path";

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
