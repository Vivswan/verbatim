// The ATIF specification's OpenCode formula (Cross-Provider Token Normalization) binds the store's disjoint token
// buckets to ATIF's inclusive counts; a reader or writer that passed a bucket through unchanged would still round
// trip, and misreport every step with cached input or reasoning. The edit tool follows an external fact the source
// cannot express: 2.7.0's tool gating by the id (tool/model-policy.ts), lowercased as the policy reads it.

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  type EditTool,
  editToolOf,
  metricsOf,
  tokensOf,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// One id per gate: the probe name and the ids outside `gpt-` take edit, a gpt-5 id patch, a gpt-4 or oss one edit.
const EDIT_TOOLS: readonly [model: string, editTool: EditTool][] = [
  ["probe-model", "edit"],
  ["claude-opus-5", "edit"],
  ["gpt-5.3-codex", "patch"],
  ["GPT-6.3-astra", "patch"],
  ["gpt-4o-mini", "edit"],
  ["gpt-4.1-2025-04-14", "edit"],
  ["gpt-oss-120b", "edit"],
  ["gemini-4-neon", "edit"],
];

test.each(EDIT_TOOLS)("%s edits with %s", (model, editTool) => {
  expect(editToolOf(model)).toBe(editTool);
});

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
