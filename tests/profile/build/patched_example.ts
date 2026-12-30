// The example's script with its request bodies rewritten on the way to the recorder: one launcher for every variant
// of the example a build test runs as its binary, the variation being the one function each hands it.
import { main } from "../../../src/harnesses/example/launch/script.ts";
import type { JsonObject } from "../../../src/shared/json.ts";

/**
 * Run the example as the process's own program, each request body passed through `patch` before it is posted.
 *
 * @param patch - the body a call posts, as the variant has it
 */
export async function runPatched(patch: (body: JsonObject) => JsonObject): Promise<void> {
  const post = globalThis.fetch;

  globalThis.fetch = ((input, init) => {
    if (typeof init?.body !== "string") return post(input, init);

    const body = JSON.parse(init.body) as JsonObject;

    return post(input, { ...init, body: JSON.stringify(patch(body)) });
  }) as typeof fetch;

  await main(process.argv.slice(2), process.env, process.cwd());
}
