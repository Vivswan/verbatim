// The ATIF specification's OpenCode formula (Cross-Provider Token Normalization) binds the store's disjoint token
// buckets to ATIF's inclusive counts; a reader or writer that passed a bucket through unchanged would still round
// trip, and misreport every step with cached input or reasoning. The edit tool follows an external fact the source
// cannot express: 2.7.0's tool gating by the id (tool/model-policy.ts), lowercased as the policy reads it. A
// response's model is spelled as the harness stamps one: a response naming no model carries the session's
// reference whole, and a refusal of a borrowed field names the record it was borrowed from.

import { expect, setDefaultTimeout, test } from "bun:test";
import type { Step } from "../../../../src/atif/document/records.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import {
  type EditTool,
  editToolOf,
  isProviderId,
  metricsOf,
  responseModel,
  tokensOf,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import { fieldPath } from "../../../../src/shared/json.ts";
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

// The selection's own provider id (config/model.ts ProviderID): a reference is split at `/` and `#`, and an empty
// id names no row.
test("a provider id is one the selection reads: without `/` or `#`, and not empty", () => {
  expect(isProviderId("anthropic")).toBe(true);
  expect(isProviderId("github-copilot")).toBe(true);
  expect(isProviderId("")).toBe(false);
  expect(isProviderId("a/b")).toBe(false);
  expect(isProviderId("a#b")).toBe(false);
});

test("a response naming no model is stamped with the session's reference whole at the agent's field, one naming its model takes the name's own variant else the record's, and a borrowed provider is refused at the agent's field", () => {
  const session = {
    model: { id: "claude-opus-5", providerID: "anthropic", variant: "high" },
    holder: "trajectories[1].agent",
  };
  const holder = "trajectories[1].steps[0]";
  const step = (model?: Step["model"]): Step => ({
    source: "agent",
    content: [],
    ...(model === undefined ? {} : { model }),
  });
  const kept = { id: "claude-opus-5", providerID: "anthropic", variant: "max" };

  // The inherited reference is the agent's whole, variant included, named at the agent's field under its own trajectory.
  expect(responseModel(step(), session, holder)).toEqual({
    model: session.model,
    path: "trajectories[1].agent.model.name",
  });
  expect(responseModel(step(), session, holder, kept)).toEqual({
    model: session.model,
    path: "trajectories[1].agent.model.name",
  });
  // A named model's variant is the name's own suffix, else the record's for this very model, else none: a bare name
  // under a session at `#high` stays bare.
  expect(responseModel(step({ name: "claude-opus-5" }), session, holder)).toEqual({
    model: { id: "claude-opus-5", providerID: "anthropic" },
    path: `${holder}.model.name`,
  });
  expect(responseModel(step({ name: "claude-opus-5#low" }), session, holder, kept)).toEqual({
    model: { id: "claude-opus-5", providerID: "anthropic", variant: "low" },
    path: `${holder}.model.name`,
  });
  expect(responseModel(step({ name: "claude-opus-5" }), session, holder, kept)).toEqual({
    model: kept,
    path: `${holder}.${fieldPath(...RECORD_KEYS, "model")}`,
  });
  // A session naming no variant lends none: the record's stands for an inherited name too.
  const bare = { model: { id: "claude-opus-5", providerID: "anthropic" }, holder: "agent" };
  expect(responseModel(step(), bare, "steps[0]", kept)).toEqual({
    model: kept,
    path: `steps[0].${fieldPath(...RECORD_KEYS, "model")}`,
  });
  // A step naming only its model borrows the session's provider, so that provider's refusal names the agent's field.
  expect(() =>
    responseModel(
      step({ name: "claude-opus-5" }),
      { model: { id: "claude-opus-5", providerID: "a/b" }, holder: "agent" },
      "steps[0]",
    ),
  ).toThrow('agent.model.provider: "a/b" is no provider id the harness reads: one without / or #');
  expect(() =>
    responseModel(step({ name: "claude-opus-5", provider: "a/b" }), session, "steps[0]"),
  ).toThrow(
    'steps[0].model.provider: "a/b" is no provider id the harness reads: one without / or #',
  );
  // An inherited name that is no reference is the agent's field's refusal too.
  expect(() =>
    responseModel(
      step(),
      { model: { id: "a#b#c", providerID: "anthropic" }, holder: "trajectories[1].agent" },
      holder,
    ),
  ).toThrow('trajectories[1].agent.model.name: "a#b#c" is no model reference the harness reads');
});
