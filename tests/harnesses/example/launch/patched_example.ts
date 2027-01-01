// The example's script with its request bodies rewritten on the way to the recorder: one launcher for every variant
// of the example a build test runs as its binary, the variation being the one function each hands it.
import { main, type Send, sendOverHttp } from "../../../../src/harnesses/example/launch/script.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";

/**
 * Run the example as the process's own program, each request body passed through `patch` before it is posted
 * over the script's own transport, under the head the script sends.
 *
 * @param patch - the body a call posts, as the variant has it
 */
export async function runPatched(patch: (body: JsonObject) => JsonObject): Promise<void> {
  const patched: Send = (url, headers, body) =>
    sendOverHttp(url, headers, JSON.stringify(patch(JSON.parse(body) as JsonObject)));

  await main(process.argv.slice(2), process.env, process.cwd(), undefined, patched);
}
