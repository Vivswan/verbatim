// The catalog rules behind the pins' lists, each pinned on a hand-authored piece of the catalog it reads: the
// catalog's own fields decide (a slug's visibility and route, the line a binary prints, the label beside a gateway
// id), opencode's list is the source pins' union under the plug-in's own wire rule, and the order where a catalog
// has none is the version rule. The binaries are read by scripts/pins_catalog.ts alone; nothing here runs one.
import { expect, test } from "bun:test";
import { wireOf } from "../../../src/harnesses/opencode/harness/records.ts";
import {
  agyLabelCandidates,
  agyListing,
  agyStrings,
  claudeCandidates,
  claudeStrings,
  codexCatalogOf,
  codexStrings,
  newestFirst,
  opencodeStrings,
  versionOf,
} from "../../helpers/repo/catalog.ts";

const CODEX_CATALOG = {
  models: [
    { slug: "gpt-9-plain", visibility: "list", use_responses_lite: false, priority: 2 },
    { slug: "gpt-9-lite", visibility: "list", use_responses_lite: true, priority: 1 },
    { slug: "gpt-9-hidden", visibility: "hide", use_responses_lite: true, priority: 3 },
  ],
};
// What a run prints once it reached the dead endpoint, in the two spellings the errors page names.
const REFUSED = "API Error: Connection refused (ECONNREFUSED)\n";
const REFUSED_TOO = "API Error: ConnectionRefused\n";
const CLAUDE_RUNS = [
  { model: "claude-opus-9", code: 1, output: REFUSED },
  { model: "claude-opus-9-1", code: 1, output: `\n${REFUSED_TOO}` },
  {
    model: "claude-opus-8-5",
    code: 1,
    output: `Claude Opus 8.5 will be retired on January 1, 2030. Consider switching to a newer model.\n${REFUSED}`,
  },
  {
    model: "claude-opus-8",
    code: 1,
    output: `Claude Opus 8 was retired on June 1, 2029. Consider switching to a newer model.\n${REFUSED}`,
  },
  {
    model: "claude-opus-7-1",
    code: 1,
    output: `claude-opus-7-1 is automatically remapped to Opus 9 (the latest Opus). Set CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP=1 to opt out.\n${REFUSED}`,
  },
  {
    model: "claude-haiku-2",
    code: -1,
    output:
      'Claude Code doesn\'t recognize the model "claude-haiku-2", so it assumes a context window of 1m tokens. [claude-code:unrecognized_model]\n',
  },
];
const AGY_LISTING = "Fetching available models...\n";

test("the version an id carries is its first number run, major and minor, and the order is newest first with the versionless last and ties by name", () => {
  expect(versionOf("claude-haiku-4-5-20251001")).toEqual([4, 5]);
  expect(versionOf("gpt-6.3-astra")).toEqual([6, 3]);
  expect(versionOf("gemini-4-neon")).toEqual([4, 0]);
  expect(versionOf("gemini-helium")).toBeUndefined();
  expect(
    newestFirst(
      [
        "gemini-helium",
        "gemini-3.8-flash",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-3.1-pro",
      ].map((model) => ({ model, mark: "" })),
    ).map((entry) => entry.model),
  ).toEqual([
    "gemini-4-argon",
    "gemini-4-neon",
    "gemini-3.8-flash",
    "gemini-3.1-pro",
    "gemini-helium",
  ]);
});

test("codex's printed catalog is read at the boundary, an entry short of a field or an empty list refused, and the slugs its picker offers are listed by priority, each by its route, the hidden ones left out", () => {
  expect(codexCatalogOf(JSON.stringify(CODEX_CATALOG))).toEqual(CODEX_CATALOG);
  expect(() => codexCatalogOf('{"models":[]}')).toThrow("not a codex catalog");
  expect(() => codexCatalogOf('{"models":[{"slug":"gpt-9"}]}')).toThrow("not a codex catalog");
  expect(() => codexCatalogOf("not json")).toThrow("not JSON");
  expect(codexStrings(CODEX_CATALOG)).toEqual({
    listed: [
      { model: "gpt-9-lite", mark: "lite" },
      { model: "gpt-9-plain", mark: "plain" },
    ],
    leftOut: [{ model: "gpt-9-hidden", mark: "hide" }],
  });
});

test("opencode lists the source harnesses' strings once each, newest first, under the entry the plug-in's wire rule gives them", () => {
  expect(
    opencodeStrings(
      ["claude-opus-8-5", "gpt-9-astra", "gemini-9-argon", "claude-opus-9", "gpt-9-astra"],
      (model) => wireOf(model).provider,
    ),
  ).toEqual({
    listed: [
      { model: "claude-opus-9", mark: "anthropic" },
      { model: "gemini-9-argon", mark: "openai-chat" },
      { model: "gpt-9-astra", mark: "openai-responses" },
      { model: "claude-opus-8-5", mark: "anthropic" },
    ],
    leftOut: [],
  });
});

test("claude-code's candidates are the ids the binary's text spells, once each; a run's line sorts the id, accepted or retiring listed, unrecognized, retired and remapped left out, either refusal spelling the evidence, and a silent run or one cut at its bound before any line is no reading", () => {
  expect(
    claudeCandidates("xclaude-opus-9-1AWS_IDclaude-opus-9-1claude-haiku-2-20300101zclaude-code-2"),
  ).toEqual(["claude-code-2", "claude-haiku-2-20300101", "claude-opus-9-1"]);
  expect(claudeStrings(CLAUDE_RUNS)).toEqual({
    listed: [
      { model: "claude-opus-9-1", mark: "accepted" },
      { model: "claude-opus-9", mark: "accepted" },
      { model: "claude-opus-8-5", mark: "retiring" },
    ],
    leftOut: [
      { model: "claude-opus-8", mark: "retired" },
      { model: "claude-opus-7-1", mark: "remapped" },
      { model: "claude-haiku-2", mark: "unrecognized" },
    ],
  });
  expect(() => claudeStrings([{ model: "claude-opus-9", code: 1, output: "" }])).toThrow(
    "no reading under claude-opus-9",
  );
  expect(() => claudeStrings([{ model: "claude-opus-9", code: -1, output: REFUSED }])).toThrow(
    "no reading under claude-opus-9",
  );
});

test("agy's labels name its candidates, its listing is read line by line, and the strings are the defaults newest first then the labeled candidates newest first, each id once, a bare default listed, its own entries beside either listing, a default no headless turn starts under, and a bare candidate listed nowhere left out", () => {
  expect(
    agyLabelCandidates("Gemini 9 Argon (High)\u0000Gemini 9 Argon (Low)Claude Opus 9.5 (Medium)"),
  ).toEqual(["claude-opus-9-5", "claude-opus-9.5", "gemini-9-argon"]);
  const named = agyListing(
    `${AGY_LISTING}gemini-9-argon\tGemini 9 Argon (High)\nclaude-opus-9.5\tclaude-opus-9.5\nclaude-opus-9-5\tclaude-opus-9-5\ngemini-3-flash-preview\tGemini 3 Flash\ngemini-orchestrator\tOrchestrator\ngemini-planner\tPlanner\n`,
  );
  const defaults = agyListing(
    `${AGY_LISTING}gemini-8-preview\tGemini 8\nclaude-opus-9.5\tclaude-opus-9.5\ngemini-7-preview\tgemini-7-preview\ngemini-orchestrator\tOrchestrator\n`,
  );

  expect(named.slice(0, 2)).toEqual([
    { id: "gemini-9-argon", label: "Gemini 9 Argon (High)" },
    { id: "claude-opus-9.5", label: "claude-opus-9.5" },
  ]);
  const read = agyStrings({
    candidates: ["claude-opus-9-5", "claude-opus-9.5", "gemini-9-argon", "gemini-3-flash-preview"],
    named,
    defaults,
  });
  expect(read.listed).toEqual([
    { model: "claude-opus-9.5", mark: "default" },
    { model: "gemini-8-preview", mark: "Gemini 8" },
    { model: "gemini-7-preview", mark: "default" },
    { model: "gemini-9-argon", mark: "Gemini 9 Argon (High)" },
  ]);
  expect(read.leftOut).toEqual([
    { model: "gemini-orchestrator", mark: "agy's own entry" },
    { model: "claude-opus-9-5", mark: "unlabeled" },
    { model: "gemini-3-flash-preview", mark: expect.stringContaining("exits 3") },
    { model: "gemini-planner", mark: "agy's own entry" },
  ]);
});
