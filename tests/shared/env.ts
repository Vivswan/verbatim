// An environment variable set for the span of one call, for a test that points a fetch at a loopback registry or a
// launcher's search at a folder: the variable goes back to what it was, unset included, however the call ends.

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
