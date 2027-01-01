// The ATIF specification's OpenCode formula (Cross-Provider Token Normalization) binds the store's disjoint token
// buckets to ATIF's inclusive counts; a reader or writer that passed a bucket through unchanged would still round
// trip, and misreport every step with cached input or reasoning. The wire a model string takes follows two
// external facts the source cannot express: the routes the endpoint serves each family under (measured by one
// fenced build per family and the host's own route table), and 2.7.0's tool gating by the id (tool/model-policy.ts).

import { expect, setDefaultTimeout, test } from "bun:test";
import { gunzipSync } from "node:zlib";
import { bundled } from "@opencode/core/models-dev/bundled";
import {
  type EditTool,
  metricsOf,
  takesPdf,
  tokensOf,
  wireOf,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import type { DialectName } from "../../../../src/request/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// One row per family the endpoint serves, the ids the GAPS gated-models row lists; the probe name and an id outside
// every family take the plug-in's own entry.
const WIRES: readonly [model: string, dialect: DialectName, editTool: EditTool][] = [
  ["probe-model", "anthropic", "edit"],
  ["claude-opus-5", "anthropic", "edit"],
  ["claude-fable-5.1", "anthropic", "edit"],
  ["gpt-5.3-codex", "openai-responses", "patch"],
  ["gpt-5.6-sol-fast", "openai-responses", "patch"],
  ["gpt-6.3-astra", "openai-responses", "patch"],
  ["grok-4.7", "openai-responses", "edit"],
  ["mai-code-2", "openai-responses", "edit"],
  ["mai-experimental-internal", "openai-responses", "edit"],
  ["gemini-4-neon", "openai-chat", "edit"],
  ["gpt-3.5-turbo", "openai-chat", "patch"],
  ["gpt-3.5-turbo-0613", "openai-chat", "patch"],
  ["gpt-4", "openai-chat", "edit"],
  ["gpt-4-0125-preview", "openai-chat", "edit"],
  ["gpt-4.1-2025-04-14", "openai-chat", "edit"],
  ["gpt-4o-mini", "openai-chat", "edit"],
  ["gpt-oss-120b", "anthropic", "edit"],
  ["kimi-k3.1-pro", "anthropic", "edit"],
];

test.each(WIRES)("%s runs through the %s entry and edits with %s", (model, dialect, editTool) => {
  const wire = wireOf(model);

  expect(wire.dialect).toBe(dialect);
  expect(wire.editTool).toBe(editTool);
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

test("a pdf is taken by the models the bundled catalog's anthropic row gives pdf input, under the entry of that name, and by no other", () => {
  expect(takesPdf("claude-sonnet-5")).toBe(true);
  expect(takesPdf("claude-opus-5")).toBe(true);
  // A claude id spelled outside the catalog starts from the default capabilities, text and image.
  expect(takesPdf("claude-fable-5.1")).toBe(false);
  expect(takesPdf("gpt-6.3-astra")).toBe(false);
  expect(takesPdf("gemini-4-neon")).toBe(false);
  expect(takesPdf("probe-model")).toBe(false);
});

test("the pdf-taking ids are the installed catalog's: every model of its anthropic row with pdf among the input modalities takes one, and an anthropic id the row lacks does not", () => {
  const snapshot = typeof bundled === "string" ? bundled : bundled.base;
  const catalog = JSON.parse(gunzipSync(Buffer.from(snapshot, "base64")).toString()) as readonly {
    readonly info: { readonly id: string };
    readonly models: readonly {
      readonly id: string;
      readonly capabilities: { readonly input: readonly string[] };
    }[];
  }[];
  const row = catalog.find((entry) => entry.info.id === "anthropic");
  const ids = (row?.models ?? []).map((model) => model.id).sort();
  const pdf = (row?.models ?? [])
    .filter((model) => model.capabilities.input.includes("pdf"))
    .map((model) => model.id)
    .sort();
  expect(ids).toHaveLength(21);
  expect(pdf).toContain("claude-opus-5-fast");
  expect(ids.filter(takesPdf)).toEqual(pdf);
  expect(takesPdf("claude-opus-4-1")).toBe(false);
});
