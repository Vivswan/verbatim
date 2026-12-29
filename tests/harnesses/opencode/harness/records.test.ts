// The ATIF specification's OpenCode formula (Cross-Provider Token Normalization) binds the store's disjoint token
// buckets to ATIF's inclusive counts; a reader or writer that passed a bucket through unchanged would still round
// trip, and misreport every step with cached input or reasoning.
import { expect, test } from "bun:test";
import { metricsOf, tokensOf } from "../../../../src/harnesses/opencode/harness/records.ts";

test("a row's tokens read as ATIF's inclusive counts, input adding the cache counts and output the reasoning, and the step's metrics write back as the row's buckets", () => {
  const tokens = { input: 100, output: 6, reasoning: 2, cache: { read: 40, write: 10 } };
  const metrics = metricsOf(tokens, 0.5);

  expect(metrics).toEqual({
    input_tokens: 150,
    output_tokens: 8,
    cache_read_tokens: 40,
    cache_write_tokens: 10,
    reasoning_tokens: 2,
    cost_usd: 0.5,
  });
  expect(tokensOf({ source: "agent", metrics })).toEqual(tokens);
});
