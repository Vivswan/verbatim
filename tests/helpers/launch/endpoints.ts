// The endpoints every plug-in's env() test spells: the recorder's, as the sandbox passes it to a harness of each
// dialect, and a real provider's, hand-written behind a gateway path with a key and three headers, one name twice,
// so a knob that drops the path, the key, or a repeated name's second value shows in one assertion; the same
// provider taking the key as x-api-key, so a knob that sends one form under the other shows too.

import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { Endpoint } from "../../../src/harnesses/contract/records/records.ts";
import { recorderEndpoint } from "../../../src/sandbox/process/environment.ts";

const RECORDER_ORIGIN = "http://127.0.0.1:4242";

/** The recorder as the sandbox passes it to `plugin` under `model`, and under `provider` where a run names one: the origin with the entry's dialect's base, the one key, no headers. */
export function recorderEndpointOf(
  plugin: Pick<Harness, "dialect">,
  model: string,
  provider?: string,
): Endpoint {
  return recorderEndpoint(RECORDER_ORIGIN, plugin.dialect(model, provider));
}

/** A real provider behind a gateway path, with a key and a repeated header; every value is an example. */
export const REAL_ENDPOINT: Endpoint = {
  url: "https://gateway.example.com/llm",
  key: "sk-example-field-key",
  keyHeader: "authorization",
  headers: [
    ["X-Test", "1"],
    ["anthropic-beta", "feature-one"],
    ["anthropic-beta", "feature-two"],
  ],
};

/** The same provider taking the key as `x-api-key`, Anthropic's own header; every value is an example. */
export const X_API_KEY_ENDPOINT: Endpoint = { ...REAL_ENDPOINT, keyHeader: "x-api-key" };
