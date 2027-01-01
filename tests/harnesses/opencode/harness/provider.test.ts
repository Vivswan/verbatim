// The wire follows the provider entry's package as OpenCode 2.7.0 resolves it (packages/core/src/provider.ts,
// github-copilot/models.ts), external facts the source cannot express: the catalog the installed package carries
// routes each row as the vendor's rule says, the github-copilot plug-in's own route for each model of its row, the
// vendor's schema decoding the configuration, and the name fallback's three readings the old name tables got wrong
// (`gpt-5-mini`, the `grok-` and `mai-code-` prefixes, the id's case), held to the vendor's own `routeFor`.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { routeFor } from "@opencode/core/github-copilot/models";
import { decodeCompiledSnapshot } from "@opencode/core/models-dev";
import { bundled } from "@opencode/core/models-dev/bundled";
import { get as packageEntry } from "@opencode/core/provider-packages";
import { Effect } from "effect";
import { type Node, type ObjectBindingPattern, SyntaxKind } from "typescript/ast";
import {
  isBindingElement,
  isCallExpression,
  isElementAccessExpression,
  isFunctionDeclaration,
  isIdentifier,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isStringLiteral,
  isTypeAliasDeclaration,
  isVariableDeclaration,
} from "typescript/ast/is";
import { API, type Checker } from "typescript/async";
import { rootModelProvider, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type ModelMetadata,
  type Step,
} from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import {
  BEDROCK_PROFILE_ONLY_IDS,
  builtEntry,
  CONFIG_PATH,
  CONFIG_READS,
  COPILOT_PROVIDER,
  type Configuration,
  catalogRows,
  configurationOf,
  fallbackEndpoint,
  OWN_PROVIDER,
  PACKAGES,
  type ProviderEntry,
  providerEntryOf,
  providerFor,
  UNFELT_KEYS,
  withProvider,
} from "../../../../src/harnesses/opencode/harness/provider.ts";
import { CONTEXT_LIMIT, OUTPUT_LIMIT } from "../../../../src/harnesses/opencode/harness/records.ts";
import { underProviders } from "../../../../src/harnesses/opencode/session/write.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import { tempRoot } from "../../../../src/shared/temp.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";

// The census runs the installed typescript's own process over the whole project.
setDefaultTimeout(CHILD_CAP);

const LEGACY_RESPONSES = "@opencode/ai/providers/openai-compatible-responses";

// A user home holding the configuration given, as the placement lays it.
function configured(root: string, configuration: unknown): Configuration | undefined {
  const path = join(root, CONFIG_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    typeof configuration === "string" ? configuration : JSON.stringify(configuration),
  );

  return configurationOf(root);
}

// A document of one root trajectory, and a child, each agent naming `model` as given, with the steps given.
function documentOf(
  root: { readonly name?: string; readonly provider?: string } | undefined,
  child?: { readonly name: string; readonly provider?: string },
  steps: readonly Step[] = [],
): SessionDocument {
  const entry = (
    id: string,
    model: typeof root,
    parent?: string,
  ): AtifTrajectory["trajectories"][number] => ({
    type: "trajectory",
    trajectory_id: id,
    trajectory: {
      status: "running",
      agent: { name: "example", ...(model === undefined ? {} : { model }) },
      ...(parent === undefined ? {} : { parent_trajectory_id: parent }),
    },
    steps: parent === undefined ? [...steps] : [],
  });
  const trajectory: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      entry("ses_root", root),
      ...(child === undefined ? [] : [entry("ses_child", child, "ses_root")]),
    ],
    extensions: [],
  };

  return { trajectory, blobs: new Map() };
}

// The root's agent model as a document names it.
function rootModel(document: SessionDocument): ModelMetadata | undefined {
  return document.trajectory.trajectories[0]?.trajectory.agent.model;
}

// The vendor's route for a copilot model, the endpoint its listing's own package advertises handed in as the hook
// hands it (anthropic: messages; the bare openai package: responses; else none, the name deciding), its legacy
// responses path as the entry resolves it.
function vendorRoute(model: string): string {
  const listed = catalogRows()
    .get(COPILOT_PROVIDER)
    ?.models.findLast((candidate) => candidate.id === model);
  const advertising: Readonly<Record<string, "messages" | "responses">> = {
    [PACKAGES.anthropic]: "messages",
    [PACKAGES.openai]: "responses",
  };
  const named = routeFor(model, advertising[listed?.package ?? ""], "").package;

  return named === LEGACY_RESPONSES ? PACKAGES.compatibleResponses : named;
}

test.each([
  [OWN_PROVIDER, "claude-opus-5", PACKAGES.anthropic],
  [OWN_PROVIDER, "example-model", PACKAGES.anthropic],
  ["openai", "gpt-6.3-astra", PACKAGES.responses],
  ["openai", "example-responses-model", PACKAGES.responses],
  [COPILOT_PROVIDER, "gemini-4-neon", PACKAGES.compatible],
  [COPILOT_PROVIDER, "claude-sonnet-5", PACKAGES.anthropic],
  [COPILOT_PROVIDER, "gpt-6.3-astra", PACKAGES.compatibleResponses],
  [COPILOT_PROVIDER, "grok-4.7", PACKAGES.compatibleResponses],
])("the catalog's %s row runs %s through %s", (provider, model, named) => {
  expect(providerEntryOf(provider, model)).toMatchObject({ id: provider, package: named });
});

// The catalog is read by a synchronous projection of the vendor's decoder (models-dev.ts decodeCompiledSnapshot,
// an asynchronous Effect): every row the decoder gives, each model's id, wire id, type, package, input, body and
// status as the decoder has them; the rows the resolution registers are these less the catalog plug-in's filter.
test("the catalog projection gives the vendor's decoder's rows, model for model", async () => {
  if (typeof bundled === "string")
    throw new Error("the installed catalog is a raw snapshot, not a compiled one");

  const theirs = await Effect.runPromise(decodeCompiledSnapshot(bundled));
  const mine = catalogRows();
  const facts = (row: (typeof theirs)[number]) => ({
    id: row.info.id,
    package: row.info.package,
    models: row.models.map((model) => ({
      id: model.id,
      modelID: model.modelID,
      type: model.type,
      package: model.package,
      input: model.capabilities.input,
      body: model.body,
      status: model.status,
    })),
  });

  expect(theirs.length).toBeGreaterThan(0);
  expect([...mine.values()].map(facts)).toEqual(theirs.map(facts));
});

// The store's provider hook resolves the document as the launcher would launch it (the contract's rule): the root's
// named provider where the catalog or the configuration carries the entry, the request's model under its provider
// where the root names no model at all, every walked trajectory's models resolved as the walk resolves them, the
// document as given for an empty provider (the admit refuses it by path), a model no entry lists refused by its own
// path, and a refusal by name for a provider the launcher cannot launch under.
test("underProviders resolves the document as the launcher would launch it, refuses a model no entry lists by its path, and refuses by name a provider in neither the catalog nor the configuration", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const target = { home: root.path, userHome: root.path, workspace: root.path };
  configured(root.path, { providers: { "example-gateway": { package: PACKAGES.compatible } } });

  expect(
    rootModel(
      underProviders(documentOf({ name: "example-model", provider: OWN_PROVIDER }), target),
    ),
  ).toEqual({
    name: "example-model",
    provider: OWN_PROVIDER,
  });
  expect(
    rootModel(
      underProviders(documentOf({ name: "example-model", provider: "example-gateway" }), target),
    )?.provider,
  ).toBe("example-gateway");
  expect(rootModel(underProviders(documentOf({ name: "mai-code-2" }), target))).toEqual({
    name: "mai-code-2",
    provider: COPILOT_PROVIDER,
  });
  // A child trajectory's model is resolved too, under the caller's configuration, so a derive beside a live run
  // (whose fence carries the launch's pin alone) reads the caller's resolution for it.
  configured(join(root.path, "gateway"), {
    providers: { "example-gateway": { models: { "example-child": {} } } },
  });
  const withChild = underProviders(documentOf({ name: "mai-code-2" }, { name: "example-child" }), {
    ...target,
    userHome: join(root.path, "gateway"),
  });
  expect(withChild.trajectory.trajectories[1]?.trajectory.agent.model).toEqual({
    name: "example-child",
    provider: "example-gateway",
  });
  expect(rootModel(underProviders(documentOf(undefined), target, "mai-code-2"))).toEqual({
    name: "mai-code-2",
    provider: COPILOT_PROVIDER,
  });
  expect(rootModel(underProviders(documentOf(undefined), target))).toBeUndefined();
  // Nor is a provider read off a later response for it.
  expect(() =>
    underProviders(
      documentOf({ name: "probe-model" }, undefined, [
        { source: "user", content: [{ type: "text", text: "Hi." }] },
        {
          source: "agent",
          model: { name: "gpt-6.3-astra", provider: "openai" },
          content: [{ type: "text", text: "Hello." }],
        },
      ]),
      target,
    ),
  ).toThrow('agent.model.provider: no provider entry lists "probe-model"');
  // The request's model is the root's one source of a provider where it has no agent model at all, so its failed
  // resolution is refused here; an agent model lacking its name is left as given, the walk's to refuse.
  expect(() => underProviders(documentOf(undefined), target, "probe-model")).toThrow(
    'agent.model.provider: no provider entry lists "probe-model"',
  );
  expect(
    rootModel(underProviders(documentOf({ provider: "openai" }), target, "example-model")),
  ).toEqual({ provider: "openai" });
  // A model naming no provider that no entry lists is its own refusal, here as in the walk.
  expect(() => underProviders(documentOf({ name: "probe-model" }), target)).toThrow(
    'agent.model.provider: no provider entry lists "probe-model"',
  );
  expect(
    rootModel(underProviders(documentOf({ name: "probe-model", provider: "" }), target)),
  ).toEqual({
    name: "probe-model",
    provider: "",
  });
  expect(() =>
    underProviders(documentOf({ name: "example-model", provider: "example-other" }), target),
  ).toThrow(
    "opencode cannot launch under example-other: neither the catalog OpenCode 2.7.0 carries nor",
  );
  expect(() =>
    underProviders(documentOf({ name: "example-model", provider: "example-other" }), target),
  ).toThrow(UnwritableDocumentError);
});

// The entry follows OpenCode 2.7.0's overlay of the configuration on the catalog, one case per rule of
// config/plugin/provider.ts (overlayProvider, the inherit step, overlayFields) and of the resolver (model.ts
// resolveTypeDefault; model-resolver.ts `module.model(resolved.modelID ?? resolved.id)`), the copilot plug-in's
// hook among them (GithubCopilotPlugin `routeFor(model.modelID ?? model.id)`); each row names the rule it pins.
// The databricks row lists its claude models on anthropic-compatible under an openai-compatible row; the vercel row
// lists `openai/gpt-4o-fast` twice with two wire ids, the last read (provider.ts index builds a Map from the list).
const OVERLAY_RULES: readonly [
  rule: string,
  providers: Record<string, unknown>,
  provider: string,
  model: string,
  expected: Partial<ProviderEntry>,
][] = [
  [
    "the entry's package lands on the row (overlayProvider: item.package over provider.package)",
    { openai: { package: PACKAGES.compatible } },
    "openai",
    "example-model",
    { package: PACKAGES.compatible, modelID: "example-model" },
  ],
  [
    "a listed model's own package stands under the entry's (overlayFields sets model.package where configured alone)",
    { databricks: { package: PACKAGES.compatibleResponses } },
    "databricks",
    "databricks-claude-sonnet-5-5",
    { package: "@opencode/ai/providers/anthropic-compatible" },
  ],
  [
    "a configured model's own package wins over its listing's (overlayFields config.package)",
    { databricks: { models: { "databricks-claude-sonnet-5-5": { package: PACKAGES.anthropic } } } },
    "databricks",
    "databricks-claude-sonnet-5-5",
    { package: PACKAGES.anthropic },
  ],
  [
    "a configured model new to its row inherits the source listing under config.modelID ?? id (inherit = !current.models.has(id))",
    { anthropic: { models: { "example-model": { modelID: "claude-opus-5" } } } },
    "anthropic",
    "example-model",
    { package: PACKAGES.anthropic, modelID: "claude-opus-5", input: ["text", "image", "pdf"] },
  ],
  [
    "a configured model new to its row with no source listing takes the entry's package (inherit with no base)",
    { databricks: { package: PACKAGES.compatibleResponses, models: { "example-model": {} } } },
    "databricks",
    "example-model",
    { package: PACKAGES.compatibleResponses, modelID: "example-model", input: ["text", "image"] },
  ],
  [
    "an inherited listing's package is cleared under an entry package, the entry's landing (overlayFields: item.package clears model.package)",
    {
      "example-routed": {
        canonical: COPILOT_PROVIDER,
        package: PACKAGES.compatibleResponses,
        models: { "claude-sonnet-5": {} },
      },
    },
    "example-routed",
    "claude-sonnet-5",
    { package: PACKAGES.compatibleResponses },
  ],
  [
    "an inherited listing's package stands where the entry names none (the copilot hook's messages route)",
    { "example-routed": { canonical: COPILOT_PROVIDER, models: { "claude-sonnet-5": {} } } },
    "example-routed",
    "claude-sonnet-5",
    { package: PACKAGES.anthropic },
  ],
  [
    "a canonical moving a catalog row makes a model the row lists inherit anew (inherit = changed)",
    {
      anthropic: {
        canonical: COPILOT_PROVIDER,
        package: PACKAGES.compatibleResponses,
        models: { "claude-sonnet-5": {} },
      },
    },
    "anthropic",
    "claude-sonnet-5",
    { package: PACKAGES.compatibleResponses },
  ],
  [
    "a canonical moving a catalog row leaves an unconfigured model on its own listing, the row's package the source's (overlayProvider assigns the source info where changed)",
    { anthropic: { canonical: "openai" } },
    "anthropic",
    "claude-opus-5",
    { package: PACKAGES.responses, modelID: "claude-opus-5", input: ["text", "image", "pdf"] },
  ],
  [
    "a configured modelID on a model the row lists changes the wire id alone (inherit false; overlayFields config.modelID)",
    { [COPILOT_PROVIDER]: { models: { "gemini-4-neon": { modelID: "gpt-6.3-astra" } } } },
    COPILOT_PROVIDER,
    "gemini-4-neon",
    { package: PACKAGES.compatible, modelID: "gpt-6.3-astra", input: ["text", "image"] },
  ],
  [
    "the wire id is the listing's modelID where the configuration names none, the last registered listing's for a repeated id (vercel's speed aliases)",
    {},
    "vercel",
    "openai/gpt-4o-fast",
    { modelID: "openai/gpt-4o" },
  ],
  [
    "a model listed nowhere is named on the wire by its own id, the row's package its own",
    {},
    "openai",
    "example-model",
    { package: PACKAGES.responses, modelID: "example-model", input: ["text", "image"] },
  ],
  [
    "a chat model with no package anywhere takes the type's default, openai-compatible (model.ts resolveTypeDefault)",
    { "example-bare": { models: { "example-model": {} } } },
    "example-bare",
    "example-model",
    { package: PACKAGES.compatible },
  ],
  [
    "a copilot alias's configured model inherits the hooked listing under config.modelID, routed by that id",
    {
      [COPILOT_PROVIDER]: {
        models: {
          "example-chat": { modelID: "gemini-4-neon" },
          "example-responses": { modelID: "gpt-6.3-astra" },
        },
      },
    },
    COPILOT_PROVIDER,
    "example-responses",
    { package: PACKAGES.compatibleResponses, modelID: "gpt-6.3-astra" },
  ],
  [
    "a copilot alias's configured model on a chat route loses pdf with the hooked listing it inherits",
    { [COPILOT_PROVIDER]: { models: { "example-chat": { modelID: "gemini-4-neon" } } } },
    COPILOT_PROVIDER,
    "example-chat",
    { package: PACKAGES.compatible, modelID: "gemini-4-neon", input: ["text", "image"] },
  ],
  [
    "an alias-only entry takes the source row's package and leaves an unconfigured model on the defaults",
    { "example-alias": { canonical: COPILOT_PROVIDER } },
    "example-alias",
    "gpt-6.3-astra",
    { package: PACKAGES.responses, modelID: "gpt-6.3-astra", input: ["text", "image"] },
  ],
  [
    "an alias-only entry's configured model inherits the hooked listing (the alias of github-copilot routes as the row does)",
    { "example-alias": { canonical: COPILOT_PROVIDER, models: { "gemini-4-neon": {} } } },
    "example-alias",
    "gemini-4-neon",
    { package: PACKAGES.compatible, modelID: "gemini-4-neon", input: ["text", "image"] },
  ],
  [
    "a configured model's capabilities.input replaces the listing's whole (mergeCapabilities)",
    { anthropic: { models: { "claude-opus-5": { capabilities: { input: ["text"] } } } } },
    "anthropic",
    "claude-opus-5",
    { input: ["text"] },
  ],
  [
    "a configured model the source does not list keeps the row's own listing (the inherit assigns a base where there is one), under the source's row package",
    { anthropic: { canonical: "openai", models: { "claude-opus-5": {} } } },
    "anthropic",
    "claude-opus-5",
    { package: PACKAGES.responses, modelID: "claude-opus-5", input: ["text", "image", "pdf"] },
  ],
  [
    "a canonical naming no row leaves the row's info as it is (overlayProvider copies the source where it stands)",
    { anthropic: { canonical: "example-missing", models: { "example-model": {} } } },
    "anthropic",
    "example-model",
    { package: PACKAGES.anthropic, modelID: "example-model" },
  ],
  [
    "the provider transform runs entry by entry in the file's order, a later canonical reading the rows as the earlier entry left them",
    {
      "example-source": { package: PACKAGES.compatible, models: { "example-model": {} } },
      anthropic: { canonical: "example-source", models: { "example-model": {} } },
    },
    "anthropic",
    "example-model",
    { package: PACKAGES.compatible, modelID: "example-model" },
  ],
  [
    "a canonical naming an entry configured after it reads no row of it yet, so the row keeps its own info",
    {
      anthropic: { canonical: "example-source", models: { "example-model": {} } },
      "example-source": { package: PACKAGES.compatible, models: { "example-model": {} } },
    },
    "anthropic",
    "example-model",
    { package: PACKAGES.anthropic, modelID: "example-model" },
  ],
  [
    "a model's fields land in the model transform, after every listing is seeded: a later canonical inherits the listing, not an earlier entry's configured package (the phase boundary)",
    {
      openai: { models: { "gpt-6.3-astra": { package: PACKAGES.anthropic } } },
      anthropic: { canonical: "openai", models: { "gpt-6.3-astra": {} } },
    },
    "anthropic",
    "gpt-6.3-astra",
    { package: PACKAGES.responses, modelID: "gpt-6.3-astra" },
  ],
  [
    "the phase boundary holds with the entries reversed, the configured package landing on its own row alone",
    {
      anthropic: { canonical: "openai", models: { "gpt-6.3-astra": {} } },
      openai: { models: { "gpt-6.3-astra": { package: PACKAGES.anthropic } } },
    },
    "openai",
    "gpt-6.3-astra",
    { package: PACKAGES.anthropic, modelID: "gpt-6.3-astra" },
  ],
  [
    "the phase boundary holds with the entries reversed, the inherited listing keeping the source's package",
    {
      anthropic: { canonical: "openai", models: { "gpt-6.3-astra": {} } },
      openai: { models: { "gpt-6.3-astra": { package: PACKAGES.anthropic } } },
    },
    "anthropic",
    "gpt-6.3-astra",
    { package: PACKAGES.responses, modelID: "gpt-6.3-astra" },
  ],
  [
    "a base lacking a field leaves the row's own standing (Object.assign over the existing listing): the speed alias keeps its body under a canonical whose listing has none",
    { anthropic: { canonical: "venice", models: { "claude-opus-5-fast": {} } } },
    "anthropic",
    "claude-opus-5-fast",
    { body: { speed: "fast" }, modelID: "claude-opus-5-fast" },
  ],
  [
    "the entry's body merges under the model's (overlayProvider lays it on the row, model.ts merges provider.body under model.body)",
    { anthropic: { body: { service_tier: "auto" } } },
    "anthropic",
    "claude-opus-5-fast",
    { body: { service_tier: "auto", speed: "fast" } },
  ],
  [
    "the entry's body reaches a model with none of its own",
    { anthropic: { body: { service_tier: "auto" } } },
    "anthropic",
    "claude-opus-5",
    { package: PACKAGES.anthropic, body: { service_tier: "auto" } },
  ],
  [
    "an AI SDK package's settings are translated with the rewrite (aisdk-native.ts rewrite: extraBody lands in the body)",
    { anthropic: { package: "@ai-sdk/anthropic", settings: { extraBody: { example: 1 } } } },
    "anthropic",
    "claude-opus-5",
    { package: PACKAGES.anthropic, body: { example: 1 } },
  ],
  [
    "an AI SDK module's name is rewritten to the native entrypoint (aisdk-native.ts native), the aisdk: spelling too",
    { anthropic: { package: "aisdk:@ai-sdk/anthropic" } },
    "anthropic",
    "example-model",
    { package: PACKAGES.anthropic },
  ],
  [
    "a deprecated listing is not registered (plugin/models-dev.ts snapshots), so its id starts from the default model",
    {},
    "anthropic",
    "claude-opus-4-5",
    { package: PACKAGES.anthropic, modelID: "claude-opus-4-5", input: ["text", "image"] },
  ],
  [
    "a speed alias carries its listing's wire id and body overlay (model-resolver.ts: the body lands on the request's http.body)",
    {},
    "anthropic",
    "claude-opus-5-fast",
    { package: PACKAGES.anthropic, modelID: "claude-opus-5", body: { speed: "fast" } },
  ],
  [
    "a configured body merges over the listing's (overlayFields mergeOverlay), a key in both the configured one",
    { anthropic: { models: { "claude-opus-5-fast": { body: { speed: "slow", example: 1 } } } } },
    "anthropic",
    "claude-opus-5-fast",
    { modelID: "claude-opus-5", body: { speed: "slow", example: 1 } },
  ],
];

test.each(OVERLAY_RULES)("%s", (_rule, providers, provider, model, expected) => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, { providers });

  expect(providerEntryOf(provider, model, configuration)).toMatchObject(expected);
});

// A profile is built under an identity with no configuration laid: the catalog row of the entry's own name, so an
// alias without one has no profile, a row aliased to another row's package has none under that package, and a
// configured wire id or body off the catalog's has none under it; a listing's own body is the catalog's.
test("builtEntry holds an entry to the catalog row of its own name: its package, its wire id and its body", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    providers: {
      "example-plain": { canonical: "openai", models: { "example-model": {} } },
      "example-own": { package: PACKAGES.compatible, models: { "example-model": {} } },
      anthropic: { canonical: "openai", models: { "example-model": {} } },
      [COPILOT_PROVIDER]: { models: { "gemini-4-neon": { modelID: "gpt-6.3-astra" } } },
    },
  });
  const bodied = configured(join(root.path, "bodied"), {
    providers: { openai: { models: { "gpt-6.3-astra": { body: { example: 1 } } } } },
  });

  expect(builtEntry("openai", "example-model", configuration).package).toBe(PACKAGES.responses);
  expect(builtEntry("anthropic", "claude-opus-5-fast", bodied).body).toEqual({ speed: "fast" });
  expect(() => builtEntry("openai", "gpt-6.3-astra", bodied)).toThrow(
    "overlays the request body of gpt-6.3-astra under the openai entry, while the profile was built under the catalog's body",
  );
  expect(() => builtEntry("example-plain", "example-model", configuration)).toThrow(
    "the example-plain entry is",
  );
  expect(() => builtEntry("example-own", "example-model", configuration)).toThrow(
    "alone; a build lays no configuration, so no profile stands under it",
  );
  expect(() => builtEntry("anthropic", "example-model", configuration)).toThrow(
    `gives the anthropic entry the package ${PACKAGES.responses} for example-model, while the profile was built under ${PACKAGES.anthropic}`,
  );
  expect(() => builtEntry(COPILOT_PROVIDER, "gemini-4-neon", configuration)).toThrow(
    "names gemini-4-neon gpt-6.3-astra on the wire under the github-copilot entry, while the profile was built under gemini-4-neon",
  );
});

// The harness loads a project's opencode.json after the launcher's pin (config/discovery.ts), while this plug-in reads
// nothing of it: a key set there would stand in the live run alone, so any key but `$schema` is refused by name before
// a run; the harness's own normalizations (the legacy spellings, `disabled_providers`, `policies`) fall under the one rule.
test("a tree whose opencode.json sets any key but $schema is refused by name before a run, the harness's legacy spellings and policies among them; one with $schema alone stands, and the recorded cwd is not read for it", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const tree = join(root.path, "tree");
  const recorded = join(root.path, "recorded");
  const target = { home: root.path, userHome: root.path, workspace: recorded, tree };
  mkdirSync(tree, { recursive: true });
  mkdirSync(recorded, { recursive: true });
  const document = documentOf({ name: "example-model", provider: OWN_PROVIDER });
  const refused = (name: string, keys: string) =>
    `the project ${name} at the tree's root sets ${keys}, which the derive does not read; drop it or run --live`;

  writeFileSync(
    join(tree, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json" }),
  );
  expect(rootModel(underProviders(document, target))?.provider).toBe(OWN_PROVIDER);
  // The cwd the session records is judged for the session's directory, not read for a project file: the tree is.
  writeFileSync(join(recorded, "opencode.json"), '{ "model": "openai/example-model" }');
  expect(rootModel(underProviders(document, target))?.provider).toBe(OWN_PROVIDER);
  expect(rootModel(underProviders(document, { ...target, tree: undefined }))?.provider).toBe(
    OWN_PROVIDER,
  );
  writeFileSync(
    join(tree, "opencode.jsonc"),
    '{ "providers": { "anthropic": { "models": { "example-model": { "package": "x" } } } }, }',
  );
  expect(() => underProviders(document, target)).toThrow(refused("opencode.jsonc", "providers"));
  rmSync(join(tree, "opencode.jsonc"));

  // One planted file per override the harness would read and the derive not compute: the current keys, an agent's
  // system prompt, the legacy spellings config/normalize.ts lays into them, a policy denying the pinned provider, the
  // legacy enable lists, two keys at once; a key set to null is none.
  const planted: readonly [string, string][] = [
    ['{ "model": "openai/example-model" }', "model"],
    ['{ "instructions": ["a.md"], "model": null }', "instructions"],
    ['{ "agents": { "build": { "system": "Be brief." } } }', "agents"],
    [
      '{ "provider": { "anthropic": { "models": { "probe-model": { "id": "claude-opus-5" } } } } }',
      "provider",
    ],
    ['{ "agent": { "compaction": { "model": "openai/example-model" } } }', "agent"],
    ['{ "mode": { "build": { "model": "openai/example-model" } } }', "mode"],
    ['{ "small_model": "openai/example-model" }', "small_model"],
    [
      '{ "policies": [{ "action": "provider.use", "resource": "anthropic", "effect": "deny" }] }',
      "policies",
    ],
    ['{ "disabled_providers": ["anthropic"] }', "disabled_providers"],
    [
      '{ "enabled_providers": ["openai"], "$schema": "https://opencode.ai/config.json" }',
      "enabled_providers",
    ],
    ['{ "permissions": [], "mcp": {} }', "permissions, mcp"],
  ];
  for (const [text, keys] of planted) {
    writeFileSync(join(tree, "opencode.json"), text);
    expect(() => underProviders(document, target)).toThrow(refused("opencode.json", keys));
  }
});

// The allowlist is the census of every configuration key the plug-in reads, read from the source through the
// installed typescript's checker (the reader the other lint censuses use): provider.ts is the one module of the
// plug-in calling the JSONC parser, and every property read, element read or destructuring off a binding of the parsed
// file (the variables parseJsonc fills), of a configured entry, of a configured model or of its capabilities (the
// bindings the checker types ConfiguredEntry, ConfiguredModel, ConfiguredCapabilities) is CONFIG_READS at that level,
// the allowlist's own machinery (refuseUnread and its helpers, pinnedFile, refuseProjectOverrides) aside; a new read
// lands only with the list. The settings' one key is the vendor's rewrite's (the overlay table's extraBody row).
type Level = keyof typeof CONFIG_READS;
const CENSUS_ALIASES: Readonly<Record<string, Level>> = {
  ConfiguredEntry: "provider",
  ConfiguredModel: "model",
  ConfiguredCapabilities: "capabilities",
};
const ALLOWLIST_MACHINERY: ReadonlySet<string> = new Set([
  "unreadKeys",
  "unreadUnder",
  "unreadRefusal",
  "pinnedFile",
  "refuseUnread",
  "refuseProjectOverrides",
]);
const PARSER = "parseJsonc";

/** Every node under `root` in source order, the functions named in `skipped` left out whole. */
function nodesUnder(root: Node, skipped: ReadonlySet<string>): Node[] {
  const found: Node[] = [];
  const visit = (node: Node): void => {
    if (isFunctionDeclaration(node) && node.name !== undefined && skipped.has(node.name.text))
      return;

    found.push(node);
    node.forEachChild(visit);
  };
  visit(root);

  return found;
}

/** Whether a call under `root` names `callee` bare. */
function callsNamed(root: Node, callee: string): boolean {
  return nodesUnder(root, new Set()).some(
    (node) =>
      isCallExpression(node) && isIdentifier(node.expression) && node.expression.text === callee,
  );
}

/** The key a destructuring element reads, a rest element named as one so the census fails on it. */
function elementKey(element: Node): string | undefined {
  if (!isBindingElement(element)) return undefined;
  if (element.dotDotDotToken !== undefined) return "...rest";
  const named: Node | undefined = element.propertyName ?? element.name;
  if (named === undefined) return "[computed]";

  return isIdentifier(named) || isStringLiteral(named) ? named.text : "[computed]";
}

/** The level of the type at `node`, the nullable part set aside, where the type is one of the aliases'. */
async function levelAt(
  checker: Checker,
  levelOfType: ReadonlyMap<number, Level>,
  node: Node,
): Promise<Level | undefined> {
  const type = await checker.getTypeAtLocation(node);

  return levelOfType.get(type.id) ?? levelOfType.get((await checker.getNonNullableType(type)).id);
}

/** The name `node` declares, where it declares one by name: a variable, a parameter, or a destructuring element. */
function declaredName(node: Node): Node | undefined {
  const declares =
    isVariableDeclaration(node) || node.kind === SyntaxKind.Parameter || isBindingElement(node);
  if (!declares || !("name" in node)) return undefined;

  const name: Node | undefined = node.name;

  return name !== undefined && isIdentifier(name) ? name : undefined;
}

/** Whether `node` declares a variable the parser fills. */
function filledByParser(node: Node): boolean {
  return (
    isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    isCallExpression(node.initializer) &&
    isIdentifier(node.initializer.expression) &&
    node.initializer.expression.text === PARSER
  );
}

/** A property or element read at `node`: the value read and the key, a computed key named as one. */
function accessOf(node: Node): { readonly expression: Node; readonly key: string } | undefined {
  if (isPropertyAccessExpression(node)) return { expression: node.expression, key: node.name.text };
  if (!isElementAccessExpression(node)) return undefined;

  const key = node.argumentExpression;

  return { expression: node.expression, key: isStringLiteral(key) ? key.text : "[computed]" };
}

/** The bindings of the configuration among `nodes`, by symbol id: every declared name of an alias's type, and the variables the parser fills. */
async function bindingsOf(
  checker: Checker,
  levelOfType: ReadonlyMap<number, Level>,
  nodes: readonly Node[],
): Promise<ReadonlyMap<number, Level>> {
  const found = new Map<number, Level>();
  for (const node of nodes) {
    const name = declaredName(node);
    if (name === undefined) continue;

    const level = filledByParser(node) ? "file" : await levelAt(checker, levelOfType, name);
    const symbol = level === undefined ? undefined : await checker.getSymbolAtLocation(name);
    if (level !== undefined && symbol !== undefined) found.set(symbol.id, level);
  }

  return found;
}

/** The level of the value `expression` reads from: its binding's where it names one of the configuration's, else its type's (a chained or indexed read off a typed entry or model). */
async function levelOfExpression(
  checker: Checker,
  levelOfType: ReadonlyMap<number, Level>,
  levelOfBinding: ReadonlyMap<number, Level>,
  expression: Node,
): Promise<Level | undefined> {
  const symbol = isIdentifier(expression)
    ? await checker.getSymbolAtLocation(expression)
    : undefined;
  const bound = symbol === undefined ? undefined : levelOfBinding.get(symbol.id);

  return bound ?? (await levelAt(checker, levelOfType, expression));
}

/** The level a destructuring pattern reads at: its initializer's binding, else the pattern's own type. */
async function levelOfPattern(
  checker: Checker,
  levelOfType: ReadonlyMap<number, Level>,
  levelOfBinding: ReadonlyMap<number, Level>,
  pattern: ObjectBindingPattern,
): Promise<Level | undefined> {
  const initializer = isVariableDeclaration(pattern.parent)
    ? pattern.parent.initializer
    : undefined;
  const taken =
    initializer === undefined
      ? undefined
      : await levelOfExpression(checker, levelOfType, levelOfBinding, initializer);

  return taken ?? (await levelAt(checker, levelOfType, pattern));
}

/** The keys read off the bindings among `nodes`, by level: property reads, element reads, and destructuring. */
async function readsOf(
  checker: Checker,
  levelOfType: ReadonlyMap<number, Level>,
  levelOfBinding: ReadonlyMap<number, Level>,
  nodes: readonly Node[],
): Promise<Record<Level, Set<string>>> {
  const reads: Record<Level, Set<string>> = {
    file: new Set(),
    provider: new Set(),
    settings: new Set(),
    model: new Set(),
    capabilities: new Set(),
  };
  for (const node of nodes) {
    const access = accessOf(node);
    if (access === undefined) continue;

    const level = await levelOfExpression(checker, levelOfType, levelOfBinding, access.expression);
    if (level !== undefined) reads[level].add(access.key);
  }
  for (const node of nodes) {
    if (!isObjectBindingPattern(node)) continue;

    const level = await levelOfPattern(checker, levelOfType, levelOfBinding, node);
    if (level === undefined) continue;

    for (const element of node.elements) reads[level].add(elementKey(element) ?? "[computed]");
  }

  return reads;
}

test("CONFIG_READS is the census of the configuration keys the plug-in's source reads, level by level", async () => {
  const root = process.cwd();
  const plugin = join(root, "src", "harnesses", "opencode");
  await using api = new API({ cwd: root });
  const parsing: string[] = [];
  for (const file of pathsUnder(plugin, (entry) => entry.isFile() && entry.name.endsWith(".ts"))) {
    await using retained = await api.createSourceFileFromFile(join(plugin, file));
    if (callsNamed(retained.sourceFile, PARSER)) parsing.push(file);
  }
  expect(parsing).toEqual(["harness/provider.ts"]);

  const config = join(root, "tsconfig.json");
  await using snapshot = await api.createSnapshot({ openProjects: [config] });
  const project = snapshot.getConfiguredProject(config);
  if (project === undefined) throw new Error(`${config} opened no project`);
  const file = await project.program.getSourceFile(join(plugin, "harness", "provider.ts"));
  if (file === undefined) throw new Error("provider.ts is outside the project");
  const { checker } = project;

  // The levels by type: each alias's type id.
  const levelOfType = new Map<number, Level>();
  for (const statement of file.statements) {
    if (!isTypeAliasDeclaration(statement)) continue;

    const level = CENSUS_ALIASES[statement.name.text];
    if (level !== undefined) {
      levelOfType.set((await checker.getTypeAtLocation(statement.name)).id, level);
    }
  }
  expect(levelOfType.size).toBe(Object.keys(CENSUS_ALIASES).length);
  const nodes = nodesUnder(file, ALLOWLIST_MACHINERY);
  const levelOfBinding = await bindingsOf(checker, levelOfType, nodes);
  const reads = await readsOf(checker, levelOfType, levelOfBinding, nodes);

  expect(reads.settings.size).toBe(0);
  expect(CONFIG_READS.settings).toEqual(["extraBody"]);
  for (const level of ["file", "provider", "model", "capabilities"] as const) {
    expect([...reads[level]].toSorted()).toEqual([...CONFIG_READS[level]].toSorted());
  }
  // The unfelt keys are read nowhere and overlap the census nowhere.
  for (const level of ["file", "provider", "settings", "model", "capabilities"] as const) {
    expect(UNFELT_KEYS[level].filter((key) => CONFIG_READS[level].includes(key))).toEqual([]);
  }
});

// The catalog plug-in's filter is not a function the package exports (plugin/models-dev.ts `snapshots` sits inside the
// plug-in's chunk), so the bedrock ids it leaves out are spelled here and held to the installed chunk's list: a
// vendor bump that moves the list fails by name.
test("the bedrock profile-only ids are the installed catalog plug-in's, id for id", () => {
  const chunks = join(process.cwd(), "node_modules", "@opencode", "core", "dist", "chunks");
  const spelled = readdirSync(chunks)
    .map((name) => readFileSync(join(chunks, name), "utf8"))
    .map((text) => /BEDROCK_PROFILE_ONLY_IDS = \[([^\]]*)\]/.exec(text)?.[1])
    .find((found) => found !== undefined);
  if (spelled === undefined) throw new Error("no installed chunk spells BEDROCK_PROFILE_ONLY_IDS");

  const theirs = [...spelled.matchAll(/"([^"]+)"/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
  expect(theirs.length).toBeGreaterThan(0);
  expect([...BEDROCK_PROFILE_ONLY_IDS].sort()).toEqual(theirs.sort());
});

// The copilot plug-in's model transform disables its row's gpt-5-chat-latest after the configuration's provider
// transform created it and before the configuration's model transform, which re-enables it under `disabled: false`
// alone; a disabled model is no candidate for a name naming no provider.
test("a configured gpt-5-chat-latest under github-copilot is disabled by the plug-in unless the configuration says disabled: false, and is no candidate", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    providers: {
      [COPILOT_PROVIDER]: { models: { "gpt-5-chat-latest": {} } },
      anthropic: { models: { "gpt-5-chat-latest": {} } },
    },
  });
  const enabled = configured(join(root.path, "enabled"), {
    providers: { [COPILOT_PROVIDER]: { models: { "gpt-5-chat-latest": { disabled: false } } } },
  });

  expect(() => providerEntryOf(COPILOT_PROVIDER, "gpt-5-chat-latest", configuration)).toThrow(
    "github-copilot/gpt-5-chat-latest is disabled there",
  );
  expect(providerEntryOf(COPILOT_PROVIDER, "gpt-5-chat-latest", enabled).package).toBe(
    PACKAGES.responses,
  );
  expect(providerFor("gpt-5-chat-latest", "agent.model", configuration)).toBe("anthropic");
});

// The copilot plug-in registers before the config plug-in (ProviderPlugins pre and post), so its route runs over
// the catalog listing and a configured model's own package and modalities are laid over the route afterwards; a
// configured entry naming a canonical provider takes that catalog row (config/plugin/provider.ts overlayProvider).
test("under github-copilot a configured model's package and modalities overlay the route, and a configured canonical provider takes that row", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    providers: {
      [COPILOT_PROVIDER]: {
        models: {
          "gemini-4-neon": {
            package: PACKAGES.anthropic,
            capabilities: { input: ["text", "pdf"] },
          },
          "example-chat-model": { capabilities: { input: ["text"] } },
        },
      },
      "example-alias": { canonical: "openai", models: { "example-model": {} } },
    },
  });

  expect(providerEntryOf(COPILOT_PROVIDER, "gemini-4-neon", configuration)).toMatchObject({
    id: COPILOT_PROVIDER,
    package: PACKAGES.anthropic,
    modelID: "gemini-4-neon",
    input: ["text", "pdf"],
  });
  expect(providerEntryOf(COPILOT_PROVIDER, "example-chat-model", configuration)).toMatchObject({
    id: COPILOT_PROVIDER,
    package: PACKAGES.responses,
    modelID: "example-chat-model",
    input: ["text"],
  });
  expect(providerEntryOf(COPILOT_PROVIDER, "grok-4.7", configuration).package).toBe(
    PACKAGES.compatibleResponses,
  );
  expect(providerEntryOf("example-alias", "example-model", configuration)).toMatchObject({
    id: "example-alias",
    package: PACKAGES.responses,
    modelID: "example-model",
    input: ["text", "image"],
  });
  expect(providerEntryOf("example-alias", "gpt-6.3-astra", configuration).package).toBe(
    PACKAGES.responses,
  );
});

// The vendor's own words (github-copilot/models.ts): GPT-5 and later except GPT-5 mini, Grok and MAI Code on
// /responses, Gemini and the rest on /chat/completions; the hook routes the row's listed models with no package of
// their own by that rule, and the port is held to the vendor's `routeFor` on ids of every reading, listed or not.
const FALLBACKS: readonly [model: string, endpoint: "chat" | "responses"][] = [
  ["gpt-5", "responses"],
  ["gpt-10-terra", "responses"],
  ["gpt-5-mini", "chat"],
  ["gpt-5-mini-2026", "chat"],
  ["gpt-4.1-2025-04-14", "chat"],
  ["gpt-4o", "chat"],
  ["grok-5", "responses"],
  ["mai-code-3", "responses"],
  ["mai-experimental-internal", "chat"],
  ["xgrok-1", "chat"],
  ["GPT-6-astra", "chat"],
  ["claude-fable-9", "chat"],
  ["gemini-9-neon", "chat"],
];

test.each(FALLBACKS)(
  "the copilot name fallback routes %s to %s, as the vendor's routeFor does",
  (model, endpoint) => {
    expect(fallbackEndpoint(model)).toBe(endpoint);
    expect(vendorRoute(model)).toBe(
      endpoint === "chat" ? PACKAGES.compatible : PACKAGES.compatibleResponses,
    );
  },
);

// The hook runs over the row's own listing (GithubCopilotPlugin's provider hook iterates `item.models`), so the
// listed gpt, grok and mai ids without a package take the name route, and a model the row does not list is outside
// its reach: the configured or the row's own package (`openai/responses`) stands, as under any other entry.
test.each([
  ["gpt-6.3-astra", PACKAGES.compatibleResponses],
  ["gpt-5.4-nano", PACKAGES.compatibleResponses],
  ["grok-4.5", PACKAGES.compatibleResponses],
  ["mai-code-2-flash", PACKAGES.compatibleResponses],
  ["gemini-4-hydrogen", PACKAGES.compatible],
  ["claude-haiku-5.5", PACKAGES.anthropic],
])("the copilot row's listed %s routes to %s, the vendor's route", (model, named) => {
  expect(providerEntryOf(COPILOT_PROVIDER, model).package).toBe(named);
  expect(vendorRoute(model)).toBe(named);
});

test("the one alias the entry resolves is the vendor's: the legacy responses path names the generated responses entrypoint", () => {
  expect(packageEntry(LEGACY_RESPONSES)).toBe(packageEntry(PACKAGES.compatibleResponses));
  expect(packageEntry(LEGACY_RESPONSES)?.api).toBe("responses");
});

test("the configuration's entry overlays the catalog's row: its package, a model's own, the old scope moved, the legacy path aliased, a v1 module rewritten, an entry of its own; a disabled model, a foreign package and a typed model refuse", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    model: "openai/example-responses-model#high",
    providers: {
      openai: {
        package: PACKAGES.compatible,
        models: {
          "example-chat-model": { package: "@opencode-ai/ai/providers/openai/chat" },
          "example-embedding": { type: "embedding" },
        },
      },
      "example-gateway": { package: LEGACY_RESPONSES },
      "example-legacy": { package: "@ai-sdk/openai" },
      "example-foreign": { package: "example-pkg" },
      "example-disabled": { models: { "example-model": { disabled: true } } },
    },
  });

  expect(configuration?.model).toEqual({ providerID: "openai", model: "example-responses-model" });
  expect(providerEntryOf("openai", "example-model", configuration)).toMatchObject({
    id: "openai",
    package: PACKAGES.compatible,
  });
  expect(providerEntryOf("openai", "example-chat-model", configuration)).toMatchObject({
    id: "openai",
    package: "@opencode/ai/providers/openai/chat",
  });
  expect(providerEntryOf("example-gateway", "example-model", configuration)).toMatchObject({
    id: "example-gateway",
    package: PACKAGES.compatibleResponses,
  });
  expect(() => providerEntryOf("openai", "example-embedding", configuration)).toThrow(
    "openai/example-embedding is typed embedding there, which no session's request takes",
  );
  expect(() => providerEntryOf("example-disabled", "example-model", configuration)).toThrow(
    "example-disabled/example-model is disabled there, which no session's request takes",
  );
  // An AI SDK module's name is rewritten to the native entrypoint the vendor maps it to (aisdk-native.ts native).
  expect(providerEntryOf("example-legacy", "example-model", configuration).package).toBe(
    PACKAGES.openai,
  );
  expect(() => providerEntryOf("example-foreign", "example-model", configuration)).toThrow(
    'the example-foreign entry\'s package "example-pkg" is no @opencode/ai provider entrypoint',
  );
  // Without the configuration the catalog alone decides.
  expect(providerEntryOf("openai", "example-model").package).toBe(PACKAGES.responses);
});

test("a model the catalog types outside chat, and a provider in neither the configuration nor the catalog, are refused by name", () => {
  expect(() => providerEntryOf("openai", "text-embedding-3-small")).toThrow(
    "openai/text-embedding-3-small is typed embedding there, which no session's request takes",
  );
  expect(() => providerEntryOf(COPILOT_PROVIDER, "gpt-image-2.5-flare")).toThrow(
    "github-copilot/gpt-image-2.5-flare is typed image there",
  );
  expect(() => providerEntryOf("example-gateway", "example-model")).toThrow(
    'no provider entry "example-gateway": no configuration names none and the catalog OpenCode 2.7.0 carries has no such row',
  );
});

// The grammar is the vendor's (schema/config): a `<provider>/<model>` selection with or without its `#variant`, or
// the explicit object; an entry's keys as 2.7.0 spells them, each malformation named by its path.
test("the configuration is decoded by the vendor's schema: both selection forms are read, a bare model and a malformed entry are refused by their paths, and an absent file is none", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const file = join(root.path, CONFIG_PATH);

  expect(configurationOf(root.path)).toBeUndefined();
  expect(configurationOf("")).toBeUndefined();
  expect(
    configured(root.path, { model: { providerID: "openai", model: "example-model" } })?.model,
  ).toEqual({ providerID: "openai", model: "example-model" });
  expect(() => configured(root.path, { model: "example-model" })).toThrow(
    `${file}: model: Expected a string matching the RegExp`,
  );
  expect(() => configured(root.path, { providers: { openai: { package: 3 } } })).toThrow(
    `${file}: providers.openai: Expected string at ["package"]`,
  );
  // The file is read against the keys the derive computes the route from, beside the ones no request feels; any
  // other is refused by name, the harness's own normalizations among them (config/normalize.ts: the legacy
  // `provider` map, `disabled_providers`, `policies`), and a key the vendor's decoder would strip in an entry or a
  // model too; a `model` selection naming a provider with no row (the legacy `azure-cognitive-services`, which the
  // harness renames to `azure`) the same; a file of read keys alone, the display names among them, is read.
  const unread = (keys: string) =>
    `${file} sets ${keys}, which the derive does not read; drop it or run --live`;
  expect(() =>
    configured(root.path, { provider: { openai: { models: { "example-model": {} } } } }),
  ).toThrow(unread("provider"));
  expect(() =>
    configured(root.path, {
      policies: [{ action: "provider.use", resource: "anthropic", effect: "deny" }],
    }),
  ).toThrow(unread("policies"));
  expect(() => configured(root.path, { disabled_providers: ["anthropic"], theme: "dark" })).toThrow(
    unread("disabled_providers, theme"),
  );
  expect(() =>
    configured(root.path, {
      providers: {
        openai: {
          headers: { "x-example": "1" },
          models: { "example-model": { limit: { context: 1, output: 1 }, variants: {} } },
        },
      },
    }),
  ).toThrow(
    unread(
      "providers.openai.headers, providers.openai.models.example-model.limit, providers.openai.models.example-model.variants",
    ),
  );
  expect(() =>
    configured(root.path, {
      model: "azure-cognitive-services/gpt-5",
      providers: { azure: {}, anthropic: { models: { "gpt-5": {} } } },
    }),
  ).toThrow(
    `${file} sets model azure-cognitive-services/gpt-5, whose provider is no row the derive has`,
  );
  // A legacy id as an entry's key is renamed by the harness too (`azure-cognitive-services` to `azure`), so the
  // entry would land on another row than the fold's: refused by name, before the selection is judged.
  expect(() =>
    configured(root.path, {
      model: "azure-cognitive-services/gpt-5",
      providers: { "azure-cognitive-services": { models: { "gpt-5": {} } } },
    }),
  ).toThrow(unread("providers.azure-cognitive-services (a row the harness renames)"));
  // Under `settings` and `capabilities` the same rule holds key by key: a base URL, the entry's headers and a
  // reasoning capability change the live request while the derive computes none of them; `extraBody` (the rewrite
  // lays it in the body) and `input` are read.
  expect(() =>
    configured(root.path, {
      providers: {
        openai: {
          settings: { baseURL: "https://proxy.example.com/v1", headers: { "x-custom": "1" } },
          models: { "example-model": { capabilities: { input: ["text"], reasoning: true } } },
        },
      },
    }),
  ).toThrow(
    unread(
      "providers.openai.settings.baseURL, providers.openai.settings.headers, providers.openai.models.example-model.capabilities.reasoning",
    ),
  );
  // The launch's own pin, written over the file before a run (launch.ts config), is read as the launch laid it: every
  // key beyond the read ones is the derive's own constant there, and the credential header names the launch's key
  // variable, which no file of the user's does; one agent pinned to another model is no pin of the launch's, so the
  // file is read as the user's and its keys refused.
  const pinned = "openai/example-responses-model";
  const pin = {
    update: "disable",
    share: "disabled",
    model: pinned,
    providers: {
      openai: {
        package: "@opencode/ai/providers/openai/responses",
        settings: { baseURL: "http://127.0.0.1:4242/v1" },
        headers: { authorization: "Bearer {env:VERBATIM_API_KEY}" },
        models: {
          "example-responses-model": {
            name: "example-responses-model",
            package: "@opencode/ai/providers/openai/responses",
            capabilities: { input: ["text"] },
            disabled: false,
            limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
          },
        },
      },
    },
    agents: { title: { model: pinned }, summary: { model: pinned }, compaction: { model: pinned } },
  };
  expect(configured(root.path, pin)?.model).toEqual({
    providerID: "openai",
    model: "example-responses-model",
  });
  expect(() =>
    configured(root.path, {
      ...pin,
      agents: { ...pin.agents, compaction: { model: "openai/example-model" } },
    }),
  ).toThrow(
    unread(
      "update, share, agents, providers.openai.headers, providers.openai.settings.baseURL, providers.openai.models.example-responses-model.limit",
    ),
  );
  // A field run pins no window: the same file without the limit is the launch's too; a base under the model's own
  // settings is no pin's, so that file is the user's and every key beyond the read ones is refused.
  const pinnedModel = pin.providers.openai.models["example-responses-model"];
  const { limit: _limit, ...fieldModel } = pinnedModel;
  const withModel = (model: unknown) => ({
    ...pin,
    providers: {
      openai: { ...pin.providers.openai, models: { "example-responses-model": model } },
    },
  });
  expect(configured(root.path, withModel(fieldModel))?.model).toEqual({
    providerID: "openai",
    model: "example-responses-model",
  });
  expect(() =>
    configured(
      root.path,
      withModel({ ...pinnedModel, settings: { baseURL: "http://127.0.0.1:4242/v1" } }),
    ),
  ).toThrow(
    unread(
      "update, share, agents, providers.openai.headers, providers.openai.settings.baseURL, providers.openai.models.example-responses-model.limit, providers.openai.models.example-responses-model.settings.baseURL",
    ),
  );
  expect(
    configured(root.path, {
      $schema: "https://opencode.ai/config.json",
      model: "azure/gpt-5",
      providers: {
        azure: { name: "Azure" },
        anthropic: { models: { "gpt-5": { name: "GPT", releaseDate: "2026-01-01" } } },
      },
    })?.model,
  ).toEqual({ providerID: "azure", model: "gpt-5" });
  expect(() =>
    configured(root.path, {
      providers: { openai: { models: { m: { capabilities: { input: [1] } } } } },
    }),
  ).toThrow(
    `${file}: providers.openai: Expected string at ["models"]["m"]["capabilities"]["input"][0]`,
  );
  // The vendor's loader parses the file with jsonc-parser, a trailing comma allowed (config.ts parseInline).
  expect(configured(root.path, '{ "model": "openai/example-model", }')?.model).toEqual({
    providerID: "openai",
    model: "example-model",
  });
  expect(() => configured(root.path, "{ not json")).toThrow(file);
});

test("a model naming no provider resolves to the configuration's selection, else the one configured entry listing it as chat, else the one catalog row serving it as chat, else is refused naming the candidates", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    // The selection counts where its row holds the model (Model.default needs an enabled model under a row), so
    // the gateway configures the selected one too.
    model: "example-gateway/claude-opus-5",
    providers: {
      "example-gateway": { models: { "example-model": {}, "claude-opus-5": {} } },
      "example-embeddings": { models: { "mai-code-2": { type: "embedding" } } },
      "example-disabled": { models: { "mai-code-2": { disabled: true } } },
    },
  });

  expect(providerFor("claude-opus-5", "agent.model", configuration)).toBe("example-gateway");
  expect(providerFor("example-model", "agent.model", configuration)).toBe("example-gateway");
  // A selection naming a row that does not hold the model counts for nothing (Model.default needs an enabled model
  // under a row), so the one entry configuring the model decides.
  const selecting = configured(join(root.path, "selecting"), {
    model: "openai/example-model",
    providers: { anthropic: { models: { "example-model": {} } } },
  });
  expect(providerFor("example-model", "agent.model", selecting)).toBe("anthropic");
  // A configured entry typing the model outside chat, or disabling it, is no candidate, so the catalog's one row
  // decides; the same typing on that row's own entry leaves no candidate at all.
  expect(providerFor("mai-code-2", "agent.model", configuration)).toBe(COPILOT_PROVIDER);
  expect(providerFor("mai-code-2", "agent.model")).toBe(COPILOT_PROVIDER);
  const excluded = configured(join(root.path, "excluded"), {
    providers: { [COPILOT_PROVIDER]: { models: { "mai-code-2": { type: "embedding" } } } },
  });
  expect(() => providerFor("mai-code-2", "agent.model", excluded)).toThrow(
    'no provider entry lists "mai-code-2"',
  );
  expect(() => providerFor("claude-opus-5", "agent.model")).toThrow(
    /agent\.model\.provider: \d+ provider entries list "claude-opus-5" \(.*\banthropic\b.*\); name the one the session runs under/,
  );
  expect(() => providerFor("probe-model", "agent.model")).toThrow(
    'agent.model.provider: no provider entry lists "probe-model"; name the provider the session runs under',
  );
  // A deprecated listing is not registered (plugin/models-dev.ts), so its row is no candidate: the anthropic row
  // lists claude-opus-4-5 as deprecated and is not among the rows named.
  const deprecated = (() => {
    try {
      return providerFor("claude-opus-4-5", "agent.model");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  })();
  expect(deprecated).toContain('provider entries list "claude-opus-4-5"');
  expect(deprecated).not.toMatch(/\banthropic\b/);
});

// An empty name or provider is left to the walk, and a trajectory outside the reachable ones as given.
test("withProvider fills an agent model naming no provider by its trajectory's path and a nameless agent's steps by theirs, and rootModelProvider reads the result", () => {
  const resolved = withProvider(
    documentOf({ name: "mai-code-2" }, { name: "example-model", provider: "example-gateway" }),
    undefined,
  );
  const [root, child] = resolved.trajectory.trajectories;
  expect(root?.trajectory.agent.model).toEqual({ name: "mai-code-2", provider: COPILOT_PROVIDER });
  expect(child?.trajectory.agent.model).toEqual({
    name: "example-model",
    provider: "example-gateway",
  });
  expect(rootModelProvider(resolved.trajectory)).toEqual({
    provider: COPILOT_PROVIDER,
    path: "agent.model.provider",
  });

  // A named provider, an empty name and an empty provider are left as given, the walk's to refuse by path.
  const emptyProvider = documentOf({ name: "probe-model", provider: "" });
  expect(withProvider(emptyProvider, undefined).trajectory).toEqual(emptyProvider.trajectory);
  expect(withProvider(documentOf({ name: "", provider: "" }), undefined).trajectory).toEqual(
    documentOf({ name: "", provider: "" }).trajectory,
  );

  const stepped = documentOf(undefined, undefined, [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    { source: "agent", model: { name: "mai-code-2" }, content: [{ type: "text", text: "Hello." }] },
  ]);
  const [only] = withProvider(stepped, undefined).trajectory.trajectories;
  expect(only?.steps[1]?.model).toEqual({ name: "mai-code-2", provider: COPILOT_PROVIDER });
  expect(rootModelProvider(withProvider(stepped, undefined).trajectory)).toEqual({
    provider: COPILOT_PROVIDER,
    path: "steps[1].model.provider",
  });
  expect(rootModelProvider(stepped.trajectory)).toBeUndefined();

  const unlisted = documentOf({ name: "mai-code-2" }, { name: "probe-model" });
  expect(() => withProvider(unlisted, undefined)).toThrow(UnwritableDocumentError);
  expect(() => withProvider(unlisted, undefined)).toThrow(
    'trajectories[1].agent.model.provider: no provider entry lists "probe-model"',
  );
  expect(
    withProvider(unlisted, undefined, (index) => index === 0).trajectory.trajectories[0]?.trajectory
      .agent.model,
  ).toEqual({ name: "mai-code-2", provider: COPILOT_PROVIDER });
  expect(() =>
    withProvider(
      documentOf(undefined, undefined, [{ source: "agent", model: { name: "probe-model" } }]),
      undefined,
    ),
  ).toThrow('steps[0].model.provider: no provider entry lists "probe-model"');
});

// The input modalities are the configured model's list, else the listed model's, else text and image (model.ts
// mergeCapabilities, Capabilities.default): the huggingface row lists openai/gpt-oss-20b on text alone, the copilot row
// lists gemini-4-neon with pdf and the plug-in's chat route drops it, its claude row keeps pdf on the messages route.
test("the entry carries the input modalities the model takes: the configured model's, else the listed model's, else text and image, pdf dropped on a copilot chat route", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    providers: {
      anthropic: { models: { "example-model": { capabilities: { input: ["text", "pdf"] } } } },
    },
  });
  const input = (provider: string, model: string, given?: Configuration) =>
    providerEntryOf(provider, model, given).input;

  expect(input(OWN_PROVIDER, "claude-opus-5")).toEqual(["text", "image", "pdf"]);
  expect(input(OWN_PROVIDER, "claude-fable-5.1")).toEqual(["text", "image"]);
  expect(input(OWN_PROVIDER, "example-model")).toEqual(["text", "image"]);
  expect(input(OWN_PROVIDER, "example-model", configuration)).toEqual(["text", "pdf"]);
  expect(input("huggingface", "openai/gpt-oss-20b")).toEqual(["text"]);
  expect(input(COPILOT_PROVIDER, "claude-sonnet-5")).toEqual(["text", "image", "pdf"]);
  expect(input(COPILOT_PROVIDER, "gemini-4-neon")).toEqual(["text", "image"]);
  expect(input(COPILOT_PROVIDER, "example-unlisted-model")).toEqual(["text", "image"]);
});

// The plug-in declares no provider identity of its own beyond the launcher's (the pins' routes are the release tier's
// to declare); any entry the catalog or a configuration carries is launchable, and the dialect is its package's.
test("the plug-in's dialect is the entry's package's, the launcher's own entry where the run names none", () => {
  expect(harness.dialect("gpt-6.3-astra")).toBe("anthropic");
  expect(harness.dialect("example-responses-model", "openai")).toBe("openai-responses");
  expect(harness.dialect("gemini-4-neon", COPILOT_PROVIDER)).toBe("openai-chat");
  expect(harness.dialect("example-unlisted-model", COPILOT_PROVIDER)).toBe("openai-responses");
  expect(harness.dialect("gpt-6.3-astra", COPILOT_PROVIDER)).toBe("openai-responses");
  expect(() => harness.dialect("gemini-4-neon", "google")).toThrow(
    "the google entry's package @opencode/ai/providers/google/interactions is not one the derive compiles through",
  );
});
