// The fixture set's own invariant: every pinned neutral scenario is still exercised by at least two dialects, so
// a scenario cannot drift out of the cross-dialect check without this noticing.
import { expect, setDefaultTimeout, test } from "bun:test";
import { DIALECTS } from "../../src/request/dialects.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { fixtures, neutralScenarios, refusing } from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

test("every pinned neutral scenario has a fixture in at least two dialects", () => {
  const coverage: [scenario: string, dialects: number][] = neutralScenarios().map((scenario) => [
    scenario,
    Object.keys(DIALECTS).filter((dialect) => fixtures(dialect).some(([name]) => name === scenario))
      .length,
  ]);

  expect(coverage.filter(([, count]) => count < 2)).toEqual([]);
});

// The refusal matcher is bounded at both ends of its path: a refusal naming a path over the pinned one
// (params.extras.params.max_tokens for params.max_tokens) passed the translation census as the pinned refusal once,
// and one naming a path under it (messages[0] for messages) would the same way.
test.each<[path: string, message: string, matches: boolean]>([
  [
    "params.max_tokens",
    "openai-chat requires params.max_tokens, which the request does not name",
    true,
  ],
  [
    "params.max_tokens",
    "openai-chat requires params.extras.params.max_tokens, which the request does not name",
    false,
  ],
  [
    "params.max_tokens",
    "openai-chat requires params.max_tokens.cap, which the request does not name",
    false,
  ],
  ["messages", "anthropic requires messages, which the request does not carry", true],
  ["messages", "anthropic requires messages[0], which the request does not carry", false],
])('refusing("requires", %p) on %p is %p', (path, message, matches) => {
  expect(refusing("requires", path).test(message)).toBe(matches);
});
