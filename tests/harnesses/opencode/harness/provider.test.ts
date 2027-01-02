// The wire follows the provider entry's package as OpenCode 2.7.0 resolves it (packages/core/src/provider.ts,
// github-copilot/models.ts), external facts the source cannot express: the catalog the installed package carries
// routes each row as the vendor's rule says, the github-copilot plug-in's own route for each model of its row (the
// vendor's `routeFor` under the endpoint the hook hands it, held here to that call over the raw listing), and the
// vendor's schema decoding the configuration.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { routeFor } from "@opencode/core/github-copilot/models";
import { decodeCompiledSnapshot } from "@opencode/core/models-dev";
import { bundled } from "@opencode/core/models-dev/bundled";
import { get as packageEntry } from "@opencode/core/provider-packages";
import { Effect } from "effect";
import { attempt } from "es-toolkit";
import { outputFileSync, outputJsonSync } from "fs-extra/esm";
import {
  reducedForProvider,
  requestModelOf,
  sessionProvider,
  underCaller,
} from "../../../../src/api/profile/harnesses.ts";
import { rootModelProvider, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  ATIF_SCHEMA_VERSION,
  type AtifTrajectory,
  type ModelMetadata,
  type Step,
} from "../../../../src/atif/document/records.ts";
import {
  type RequestModel,
  type ResolvedSession,
  type RunStart,
  recordedRoot,
  type SettledRoot,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import { hostView } from "../../../../src/harnesses/contract/placement/view.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { projectConfigurationsOf } from "../../../../src/harnesses/opencode/discovery/discovery.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import {
  BEDROCK_PROFILE_ONLY_IDS,
  builtEntry,
  CONFIG_PATH,
  CONFIG_PLUGIN_CHUNK,
  CONFIG_READS,
  COPILOT_PROVIDER,
  type Configuration,
  catalogRows,
  configurationOf,
  OWN_PROVIDER,
  PACKAGES,
  PROFILE_IDENTITIES,
  type ProviderEntry,
  providerEntryOf,
  providerFor,
  refuseProjectOverrides,
  resolveSelection,
  selectionOf,
  servedUnder,
  UNFELT_KEYS,
  withProvider,
} from "../../../../src/harnesses/opencode/harness/provider.ts";
import {
  CONTEXT_LIMIT,
  OUTPUT_LIMIT,
  PROVIDER_SPELLING,
} from "../../../../src/harnesses/opencode/harness/records.ts";
import { runEnvironmentOf } from "../../../../src/harnesses/opencode/launch/environment.ts";
import { admit, underProviders } from "../../../../src/harnesses/opencode/session/write.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { osTempDir, tempRoot } from "../../../../src/shared/temp.ts";
import { fenceStart } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import {
  droppedConfigurationLine,
  MALFORMED_PROJECT_CONFIGURATION,
  MALFORMED_PROJECT_ERRORS,
  PROFILE,
} from "./store.ts";

// The census runs the installed typescript's own process over the whole project.
setDefaultTimeout(CHILD_CAP);

const LEGACY_RESPONSES = "@opencode/ai/providers/openai-compatible-responses";

// The environment a run whose three roots are `root` starts from, the one a read outside the fence substitutes the
// configuration's tokens under; and such a run's start as the fence hands it to the launcher, its base alone.
function environmentUnder(root: string): Readonly<Record<string, string>> {
  return runEnvironmentOf({ home: root, userHome: root, workspace: root }, osTempDir());
}

function runStartUnder(root: string): RunStart {
  return {
    home: root,
    userHome: root,
    workspace: root,
    tempDir: osTempDir(),
    runtimeDir: osTempDir(),
    environment: fenceStart(root, osTempDir()),
  };
}

// A user home holding the configuration given, as the placement lays it.
function configured(root: string, configuration: unknown): Configuration | undefined {
  const path = join(root, CONFIG_PATH);
  if (typeof configuration === "string") outputFileSync(path, configuration);
  else outputJsonSync(path, configuration);

  return configurationOf(root, environmentUnder(root), hostView());
}

// The identity serving a selection under `provider`, the selection resolved first as the plug-in resolves it.
function served(provider: string, model: string, configuration?: Configuration): string {
  const resolution = resolveSelection(provider, selectionOf(provider, model), configuration);
  if (resolution.kind !== "selected") throw new Error(resolution.why);

  return servedUnder(provider, model, resolution.selected, configuration);
}

// A document of one root trajectory, and a child, each agent naming `model` as given, with the steps given; the
// root's agent named `agentName`.
function documentOf(
  root: ModelMetadata | undefined,
  child?: { readonly name: string; readonly provider?: string },
  steps: readonly Step[] = [],
  agentName = "example",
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
      agent: {
        name: parent === undefined ? agentName : "example",
        ...(model === undefined ? {} : { model }),
      },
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

// The root's agent model as the plug-in resolves a document (underProviders).
function rootModel(resolved: ResolvedSession): ModelMetadata | undefined {
  return resolved.document.trajectory.trajectories[0]?.trajectory.agent.model;
}

// The root's provider as a document's own record names it: what the identity hook is handed where no resolution ran before it.
function rootOf(document: SessionDocument): SettledRoot {
  const root = recordedRoot(rootModelProvider(document.trajectory));
  if (root === undefined) throw new Error("the document lends its root no provider");

  return root;
}

// What a call throws, read by its class and its words: a caller's argument is refused as a usage error, no refusal by path.
function thrown(run: () => unknown): Error {
  const [error] = attempt(run);
  if (!(error instanceof Error)) throw new Error("the call threw nothing");

  return error;
}

// A model the caller gave for the request, as the api settles it.
function given(name: string): RequestModel {
  return { source: "given", name };
}

// The document's own model as the api settles it on the document as given, none where it names none.
function own(document: SessionDocument): RequestModel | undefined {
  return requestModelOf(undefined, document.trajectory);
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
// where the root names no model at all, every walked trajectory's models resolved as the walk resolves them.
//
// Refused: an empty provider at its field in the walk's words before any profile is read, a model no entry lists
// by its own path, and a provider the launcher cannot launch under by name.
test("underProviders resolves the document as the launcher would launch it, refuses a model no entry lists by its path, and refuses by name a provider in neither the catalog nor the configuration", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const target = { home: root.path, userHome: root.path, workspace: root.path, tree: root.path };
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
  expect(withChild.document.trajectory.trajectories[1]?.trajectory.agent.model).toEqual({
    name: "example-child",
    provider: "example-gateway",
  });
  expect(rootModel(underProviders(documentOf(undefined), target, given("mai-code-2")))).toEqual({
    name: "mai-code-2",
    provider: COPILOT_PROVIDER,
  });
  expect(rootModel(underProviders(documentOf(undefined), target))).toBeUndefined();
  // The root's provider goes back with its source: the document's own record naming it, or the request's settled
  // model where the root lent none, whole, so a refusal takes its class and coordinates from it. A step of another
  // source naming a model lends no provider, so its name is settled like the argument (it once blocked the
  // settlement instead, and the agent took no provider).
  const spoken = documentOf(undefined, undefined, [
    { source: "user", model: { name: "mai-code-2" }, content: [{ type: "text", text: "Hi." }] },
  ]);
  const settledOnStep = underProviders(spoken, target, own(spoken));
  expect(rootModel(settledOnStep)).toEqual({ name: "mai-code-2", provider: COPILOT_PROVIDER });
  expect(settledOnStep.root).toEqual({
    provider: COPILOT_PROVIDER,
    source: {
      kind: "model",
      model: {
        source: "document",
        name: "mai-code-2",
        holder: "steps[0].model",
        path: "steps[0].model.name",
      },
    },
  });
  expect(underProviders(spoken, target, given("mai-code-2#bogus")).root).toEqual({
    provider: COPILOT_PROVIDER,
    source: { kind: "model", model: { source: "given", name: "mai-code-2#bogus" } },
  });
  expect(underProviders(documentOf({ name: "mai-code-2" }), target).root).toEqual({
    provider: COPILOT_PROVIDER,
    source: {
      kind: "record",
      record: { provider: COPILOT_PROVIDER, holder: "agent.model", path: "agent.model.provider" },
    },
  });
  expect(underProviders(documentOf(undefined), target).root).toBeUndefined();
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
  // The request's model is the root's one source of a provider where it has no agent model and no agent step
  // lends one (a reply naming its provider lends it), so its failed resolution is refused here, the caller's
  // argument as a usage error naming it.
  const argued = thrown(() => underProviders(documentOf(undefined), target, given("probe-model")));
  expect(argued).not.toBeInstanceOf(UnwritableDocumentError);
  expect(argued.message).toBe(
    `the model "probe-model" given for the request resolves to no entry a request derives under: no provider entry lists "probe-model"; name the provider the session runs under ${PROVIDER_SPELLING}`,
  );
  // A root agent model the walk refuses whole lends no provider and is settled beside none, whatever else it
  // carries and however the request's model is spelled: the store's refusal stands, whole, before the settlement.
  const nameless = "the store spells a model by its name and provider; this one would have no name";
  const unnamed: ModelMetadata[] = [
    {},
    { name: "" },
    { version: "1" },
    { provider: "openai" },
    { name: "", provider: "" },
    { name: "\ud800", provider: COPILOT_PROVIDER },
    { name: "\ud800", provider: "" },
  ];
  const refusals = unnamed.flatMap((record) => {
    const saying = documentOf(record, undefined, [
      {
        source: "user",
        model: { name: "mai-code-2#bogus" },
        content: [{ type: "text", text: "Hi." }],
      },
    ]);

    return [own(saying), given("mai-code-2#bogus")].map((model) => {
      const refused = thrown(() => underProviders(saying, target, model));

      return {
        record,
        source: model?.source,
        class: refused.constructor.name,
        paths: refused instanceof UnsupportedFieldsError ? refused.paths : undefined,
      };
    });
  });
  expect(refusals).toEqual(
    unnamed.flatMap((record) =>
      (["document", "given"] as const).map((source) => ({
        record,
        source,
        class: "UnsupportedFieldsError",
        paths: ["agent.model", "steps[0].model"],
      })),
    ),
  );
  expect(() => underProviders(documentOf({}), target, given("mai-code-2"))).toThrow(
    `agent.model: ${nameless}`,
  );
  // An agent whose every field the walk names (a lone-surrogate name beside a nameless model) keeps its record
  // through the drops: the refusal is the document's, never a read of a field of nothing.
  const agentless = thrown(() =>
    underProviders(
      documentOf({ provider: "" }, undefined, [], "\ud800"),
      target,
      given("mai-code-2"),
    ),
  );
  expect(agentless).toBeInstanceOf(UnsupportedFieldsError);
  expect(agentless).toMatchObject({ paths: ["agent.model", "agent.name"] });
  // The refusal is the store's whole, every field at once, as `to` gives it.
  const compacted = thrown(() =>
    underProviders(
      documentOf({ version: "1" }, undefined, [
        { source: "user", content: [{ type: "text", text: "Hi." }] },
        {
          source: "agent",
          model: { name: "mai-code-2", provider: COPILOT_PROVIDER },
          content: [{ type: "text", text: "Hello." }],
          compaction: { trigger: "auto", summary: "Earlier work" },
        },
      ]),
      target,
    ),
  );
  expect(compacted).toBeInstanceOf(UnsupportedFieldsError);
  expect(compacted).toMatchObject({ paths: ["agent.model", "steps[1].compaction"] });
  // A request's model spelled `<provider>/<id>[#variant]` names the entry the request runs under, as the harness
  // reads a reference, whatever the records name; the root's source is the argument, so a refusal of it is the caller's.
  const spelledBare = underProviders(
    documentOf(undefined),
    target,
    given("openai/gpt-6.3-astra#high"),
  );
  expect(rootModel(spelledBare)).toEqual({ name: "gpt-6.3-astra#high", provider: "openai" });
  expect(spelledBare.root).toEqual({
    provider: "openai",
    source: { kind: "model", model: { source: "given", name: "openai/gpt-6.3-astra#high" } },
  });
  expect(spelledBare.model).toBe("gpt-6.3-astra#high");
  const filled = underProviders(
    documentOf({ name: "claude-opus-5" }, { name: "example-child" }),
    target,
    given("openai/gpt-6.3-astra"),
  );
  expect(rootModel(filled)).toEqual({ name: "claude-opus-5", provider: "openai" });
  expect(filled.document.trajectory.trajectories[1]?.trajectory.agent.model).toEqual({
    name: "example-child",
    provider: "openai",
  });
  expect(filled.root).toEqual({
    provider: "openai",
    source: { kind: "model", model: { source: "given", name: "openai/gpt-6.3-astra" } },
  });
  const kept = underProviders(
    documentOf({ name: "claude-opus-5", provider: OWN_PROVIDER }),
    target,
    given("openai/gpt-6.3-astra"),
  );
  expect(rootModel(kept)).toEqual({ name: "claude-opus-5", provider: OWN_PROVIDER });
  expect([kept.root?.provider, kept.model]).toEqual(["openai", "gpt-6.3-astra"]);
  // A spelling without a provider is the string alone under the session's provider; the document's own name
  // holding a `/` is an id, the kitani row's, where the argument's first segment is always the provider.
  expect(
    underProviders(
      documentOf({ name: "claude-opus-5", provider: OWN_PROVIDER }),
      target,
      given("gpt-6.3-astra"),
    ).model,
  ).toBe("gpt-6.3-astra");
  expect(
    underProviders(documentOf(undefined), target, given("kitani/google/gemma-4-12b-it")).root
      ?.provider,
  ).toBe("kitani");
  expect(underProviders(documentOf({ name: "google/gemma-4-12b-it" }), target).root?.provider).toBe(
    "kitani",
  );
  // A spelled provider the launcher cannot launch under, and a spelling that is no reference, are the argument's
  // usage errors, before any record is read.
  const unlaunchable = thrown(() =>
    underProviders(documentOf(undefined), target, given("example-nope/gpt-6.3-astra")),
  );
  expect(unlaunchable).not.toBeInstanceOf(UnwritableDocumentError);
  expect(unlaunchable.message).toStartWith(
    'the model "example-nope/gpt-6.3-astra" given for the request resolves to no entry a request derives under: opencode cannot launch under example-nope:',
  );
  for (const spelling of ["openai/", "/gpt-6.3-astra", "a#b/c", "openai/gpt-6.3-astra#high#low"]) {
    const malformed = thrown(() => underProviders(documentOf(undefined), target, given(spelling)));
    expect(malformed).not.toBeInstanceOf(UnwritableDocumentError);
    expect(malformed.message).toBe(
      `the model ${JSON.stringify(spelling)} given for the request is no model reference the harness reads: <provider>/<id>[#variant], the provider before the first /, or <id>[#variant] alone under the session's provider`,
    );
  }
  // A model naming no provider that no entry lists is its own refusal, here as in the walk.
  expect(() => underProviders(documentOf({ name: "probe-model" }), target)).toThrow(
    'agent.model.provider: no provider entry lists "probe-model"',
  );
  // A root lending the empty provider is refused at that field as the walk's own, class and words, before any
  // profile is read. The walk runs to its fixed point, as `to` runs it: a name no entry lists under the empty
  // provider is the document no drop makes writable, the writer's own refusal at the field the drop left.
  const emptied = thrown(() =>
    underProviders(documentOf({ name: "mai-code-2", provider: "" }), target),
  );
  expect(emptied).toBeInstanceOf(UnsupportedFieldsError);
  expect(emptied).toMatchObject({
    fields: [
      {
        path: "agent.model.provider",
        why: "the store spells a provider by a word; an empty one is none, so the agent's stands",
      },
    ],
  });
  expect(() => underProviders(documentOf({ name: "probe-model", provider: "" }), target)).toThrow(
    UnwritableDocumentError,
  );
  expect(() => underProviders(documentOf({ name: "probe-model", provider: "" }), target)).toThrow(
    'agent.model.provider: no provider entry lists "probe-model"',
  );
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
    "the entry's headers lay on the row and the model row's over them, a later name replacing an earlier one whatever its case (overlayProvider item.headers, overlayFields config.headers, provider.ts index mergeHeaders)",
    {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        headers: { "X-Example": "entry", "x-other": "1" },
        models: { "example-model": { headers: { "x-example": "row" } } },
      },
    },
    "example-gateway",
    "example-model",
    { headers: { "x-example": "row", "x-other": "1" } },
  ],
  [
    "a canonical source's configured headers are copied onto the alias with its record (overlayProvider: Object.assign(provider, structuredClone(source.provider)) where the canonical moved), and the alias speaks as the source",
    {
      "example-shared": { package: "@ai-sdk/anthropic", headers: { "X-Tenant": "example" } },
      "example-gateway": { canonical: "example-shared", models: { "example-model": {} } },
    },
    "example-gateway",
    "example-model",
    {
      headers: { "X-Tenant": "example" },
      canonical: "example-shared",
      package: PACKAGES.anthropic,
    },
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
    "an alias-only entry runs a model it lists none of as the row the launch pins under it, seeded from the source's listing (the hooked copilot row's: its package and its pdf input)",
    { "example-alias": { canonical: COPILOT_PROVIDER } },
    "example-alias",
    "gpt-6.3-astra",
    {
      package: PACKAGES.compatibleResponses,
      modelID: "gpt-6.3-astra",
      input: ["text", "image", "pdf"],
    },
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

// A profile is built under an identity with no configuration laid: the catalog row of the entry's own name, or for
// an entry the configuration alone defines the profile identity whose catalog route is the entry's package (the
// launcher's own and the declared openai), so an own entry speaking another package has no profile, a row aliased
// to another row's package has none under that package, and a configured wire id or body off the serving row's has
// none under it; a listing's own body is the catalog's.
test("builtEntry holds an entry to the catalog row serving it: its own name's, or the profile identity speaking its package; its package, its wire id and its body", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const configuration = configured(root.path, {
    providers: {
      "example-plain": { canonical: "openai", models: { "example-model": {} } },
      "example-own": { package: PACKAGES.compatible, models: { "example-model": {} } },
      "example-gateway": { package: "@ai-sdk/anthropic", models: { "example-model": {} } },
      "example-aliased": {
        package: "@ai-sdk/anthropic",
        models: { "example-model": { modelID: "example-wire-id" } },
      },
      anthropic: { canonical: "openai", models: { "example-model": {} } },
      [COPILOT_PROVIDER]: { models: { "gemini-4-neon": { modelID: "gpt-6.3-astra" } } },
    },
  });
  const bodied = configured(join(root.path, "bodied"), {
    providers: { openai: { models: { "gpt-6.3-astra": { body: { example: 1 } } } } },
  });
  const file = join(root.path, CONFIG_PATH);
  const unserved = (entry: string, named: string) =>
    `the ${entry} entry is ${file}'s alone and speaks ${named} for example-model, which no profile identity speaks (anthropic (${PACKAGES.anthropic}), openai (${PACKAGES.responses})); a configured entry is served through the catalog row of its package`;

  expect(builtEntry("openai", "example-model", configuration)).toMatchObject({
    under: "openai",
    entry: { package: PACKAGES.responses },
  });
  expect(builtEntry("anthropic", "claude-opus-5-fast", bodied).entry.body).toEqual({
    speed: "fast",
  });
  expect(builtEntry("example-gateway", "example-model", configuration)).toMatchObject({
    under: OWN_PROVIDER,
    entry: { id: "example-gateway", package: PACKAGES.anthropic, modelID: "example-model" },
  });
  // An alias speaking as the anthropic row inherits a listed model's listing (the inherit step), so the compile builds
  // on that listing: its wire id, its body, its own betas, none of them configured.
  const aliased = configured(join(root.path, "aliased"), {
    providers: {
      "example-alias": { canonical: OWN_PROVIDER, models: { "claude-opus-5-fast": {} } },
    },
  });
  const inherited = builtEntry("example-alias", "claude-opus-5-fast", aliased);
  expect(inherited.under).toBe(OWN_PROVIDER);
  expect(inherited.entry).toMatchObject({
    id: "example-alias",
    canonical: OWN_PROVIDER,
    package: PACKAGES.anthropic,
    modelID: "claude-opus-5",
    body: { speed: "fast" },
    model: { modelID: "claude-opus-5", headers: { "anthropic-beta": "fast-mode-2026-02-01" } },
  });
  expect(inherited.entry).not.toHaveProperty("headers");
  expect(served("example-gateway", "example-model", configuration)).toBe(OWN_PROVIDER);
  expect(served("openai", "example-model", configuration)).toBe("openai");
  expect(() => builtEntry("openai", "gpt-6.3-astra", bodied)).toThrow(
    "overlays the request body of gpt-6.3-astra under the openai entry, while the profile was built under the catalog's body",
  );
  // An alias of the openai row speaks Responses, the declared openai identity's route: served under it.
  expect(builtEntry("example-plain", "example-model", configuration)).toMatchObject({
    under: "openai",
    entry: { id: "example-plain", package: PACKAGES.responses, canonical: "openai" },
  });
  expect(() => builtEntry("example-own", "example-model", configuration)).toThrow(
    unserved("example-own", PACKAGES.compatible),
  );
  expect(() => served("example-own", "example-model", configuration)).toThrow(
    unserved("example-own", PACKAGES.compatible),
  );
  expect(() => builtEntry("example-aliased", "example-model", configuration)).toThrow(
    "names example-model example-wire-id on the wire under the example-aliased entry, while the profile was built under example-model",
  );
  expect(() => builtEntry("anthropic", "example-model", configuration)).toThrow(
    `gives the anthropic entry the package ${PACKAGES.responses} for example-model, while the profile was built under ${PACKAGES.anthropic}`,
  );
  expect(() => builtEntry(COPILOT_PROVIDER, "gemini-4-neon", configuration)).toThrow(
    "names gemini-4-neon gpt-6.3-astra on the wire under the github-copilot entry, while the profile was built under gemini-4-neon",
  );
});

// The identities a configured entry may be served through are the ones the plug-in builds profiles under: the
// launcher's own and every declared provider, github-copilot never (its plug-in's request hooks add headers to its
// row's requests that an entry of another name does not send), so a declaration lands with the list.
test("PROFILE_IDENTITIES is the launcher's own identity and the declared providers, github-copilot left out", () => {
  const declared = [harness.ownProvider, ...(harness.providers ?? []).map((own) => own.id)];
  expect([...PROFILE_IDENTITIES]).toEqual(
    declared.filter((id): id is string => id !== undefined && id !== COPILOT_PROVIDER),
  );
});

// The headers a configuration lays on an entry and on its model row reach the entry as the harness merges them
// (core provider.ts index: the entry's under the row's, a later name replacing an earlier one whatever its case),
// the credential names left out since the launch fills that slot; a value holding a token is read substituted, as
// the harness reads the whole file; a connection field the recorder keeps from no request is refused by name.
test("a configured entry's headers merge as the harness merges them, the credential names dropped, a token substituted, a connection field refused by name", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const file = join(root.path, CONFIG_PATH);
  const configuration = configured(root.path, {
    providers: {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        settings: { baseURL: "https://gateway.example.com/v1", apiKey: "example-key" },
        headers: { "X-Example": "entry", "x-other": "1", Authorization: "Bearer example-token" },
        models: {
          "example-model": {
            headers: { "x-example": "row", "X-Api-Key": "example-key" },
            limit: { context: 150_000 },
            settings: { baseURL: "https://gateway.example.com/models/v1" },
          },
          "example-plain": {},
        },
      },
      anthropic: { headers: { "x-example": "catalog" } },
    },
  });

  const entry = providerEntryOf("example-gateway", "example-model", configuration);
  expect(entry.headers).toEqual({ "x-example": "row", "x-other": "1" });
  expect(Object.keys(entry.headers ?? {})).toEqual(["x-example", "x-other"]);
  const plain = providerEntryOf("example-gateway", "example-plain", configuration);
  expect(plain.headers).toEqual({ "X-Example": "entry", "x-other": "1" });
  // A catalog row's configured headers are the configuration's alone: the listing's own stay on the model.
  const own = providerEntryOf("anthropic", "claude-opus-5-fast", configuration);
  expect(own.headers).toEqual({ "x-example": "catalog" });
  // The display name the identity block prints: the row's where the configuration names one, else the listing's,
  // else the id (overlayFields `if (config.name) model.name = config.name`).
  expect(providerEntryOf("example-gateway", "example-plain", configuration).name).toBe(
    "example-plain",
  );
  expect(own.name).toBe(providerEntryOf("anthropic", "claude-opus-5-fast").name);
  expect(own.name).not.toBe("claude-opus-5-fast");
  const renamed = configured(join(root.path, "renamed"), {
    providers: {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        models: { "example-model": { name: "Gateway Model" } },
      },
    },
  });
  expect(providerEntryOf("example-gateway", "example-model", renamed).name).toBe("Gateway Model");
  expect(own.model.headers).toEqual({ "anthropic-beta": "fast-mode-2026-02-01" });
  expect(providerEntryOf("anthropic", "claude-opus-5-fast")).not.toHaveProperty("headers");

  // A token in a header value is substituted before the read, as every token of the file is (the harness substitutes
  // the document before its parse, under the run's environment): a variable that environment lacks reads as the
  // empty string, HOME as the user home the run starts from.
  const substituted = configured(join(root.path, "substituted"), {
    providers: {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        headers: {
          "x-token": "{env:EXAMPLE_TOKEN}",
          "x-home": "{env:HOME}",
          authorization: "Bearer {env:EXAMPLE_KEY}",
        },
      },
    },
  });
  expect(providerEntryOf("example-gateway", "example-model", substituted).headers).toEqual({
    "x-token": "",
    "x-home": join(root.path, "substituted"),
  });
  // A connection field the recorder keeps from no request (the host a gateway might route by) is unmeasured.
  const framed = configured(join(root.path, "framed"), {
    providers: {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        headers: { Host: "gateway.example.com", "x-example": "1" },
      },
    },
  });
  expect(() => providerEntryOf("example-gateway", "example-model", framed)).toThrow(
    `${join(root.path, "framed", CONFIG_PATH)}: providers.example-gateway sets the header Host, a connection field the recorder keeps from no request, so no measurement covers it; drop it`,
  );
  expect(configuration?.path).toBe(file);
});

// The admission and the provider's resolution read the configuration's `{file:}` tokens under the placement's
// views, the tree bound at the claim: a token naming a file under the recorded cwd reads the tree's file there, not
// this host's at that path, so the admission a request runs (reduceSession under the one placement the request runs
// in) and the derive read one configuration. The admission handed the claim alone read the host's file before, and
// refused what the derive accepted.
test("admit and underProviders read a {file:} token under the claim from the tree bound there, not from this host's directory at the claim", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const claim = join(root.path, "claim");
  const tree = join(root.path, "tree");
  mkdirSync(claim);
  mkdirSync(tree);
  writeFileSync(join(claim, "disabled.txt"), "true\n");
  writeFileSync(join(tree, "disabled.txt"), "false\n");
  const token = `{file:${join(claim, "disabled.txt")}}`;
  configured(
    root.path,
    `{ "providers": { "openai": { "models": { "example-model": { "disabled": ${token} } } } } }`,
  );
  const document = documentOf({ name: "example-model" });
  const bound = { home: root.path, userHome: root.path, workspace: claim, tree };
  const host = { ...bound, tree: claim };
  const unlisted = 'no provider entry lists "example-model"';

  expect(rootModel(underProviders(document, bound))).toEqual({
    name: "example-model",
    provider: "openai",
  });
  expect(() => admit(document, PROFILE, bound)).not.toThrow();
  expect(() => underProviders(document, host)).toThrow(unlisted);
  expect(() => admit(document, PROFILE, host)).toThrow(unlisted);
});

// The harness loads a project's opencode.json after the launcher's pin, the files its own discovery finds
// (config/discovery.ts: the tree's and every directory's above it, the `.opencode` directory's among them, the user
// home's own roots left out), while this plug-in reads nothing of them: a key set there would stand in the live run
// alone, so any key but `$schema` is refused by name before a run; the harness's own normalizations (the legacy
// spellings, `disabled_providers`, `policies`) fall under the one rule. The refusal is the request's, where its
// placement is prepared (`placementNotices`, which `request` reads before anything runs) and where the derive reads
// the files; the provider's resolution (`underProviders`) reads the user home's configuration alone, so `to`, which
// lays no request tree, writes a session whose recorded cwd holds such a file.
test("a project file the discovery finds over the view (the tree at the recorded workspace, its .opencode, the workspace's ancestors) setting any key but $schema is refused by name before a run; $schema alone stands; tree host ancestors unread", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const tree = join(root.path, "above", "tree");
  const recorded = join(root.path, "recorded");
  const target = { home: root.path, userHome: root.path, workspace: recorded, tree };
  mkdirSync(tree, { recursive: true });
  mkdirSync(recorded, { recursive: true });
  const document = documentOf({ name: "example-model", provider: OWN_PROVIDER });
  const refused = (file: string, keys: string) =>
    `the project configuration ${file} sets ${keys}, which the derive does not read`;
  const prepared = () => harness.placementNotices?.(target);

  writeFileSync(
    join(tree, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json" }),
  );
  expect(prepared()).toEqual([]);
  expect(rootModel(underProviders(document, target))?.provider).toBe(OWN_PROVIDER);
  // The host's own file at the recorded cwd stands behind the tree bound there: the tree's files are read in its place.
  writeFileSync(join(recorded, "opencode.json"), '{ "model": "openai/example-model" }');
  expect(prepared()).toEqual([]);
  writeFileSync(
    join(tree, "opencode.jsonc"),
    '{ "providers": { "anthropic": { "models": { "example-model": { "package": "x" } } } }, }',
  );
  expect(prepared).toThrow(refused(join(recorded, "opencode.jsonc"), "providers"));
  expect(rootModel(underProviders(document, target))?.provider).toBe(OWN_PROVIDER);
  rmSync(join(tree, "opencode.jsonc"));
  // The `.opencode` directory's file is the discovery's too, named at the workspace; a file above the recorded
  // workspace on this host is loaded, one above the tree's own host place is not (the tree stands at the workspace);
  // the user home's own configuration directory is not a project's.
  mkdirSync(join(tree, ".opencode"));
  writeFileSync(join(tree, ".opencode", "opencode.jsonc"), '{ "instructions": ["a.md"] }');
  expect(prepared).toThrow(refused(join(recorded, ".opencode", "opencode.jsonc"), "instructions"));
  rmSync(join(tree, ".opencode"), { recursive: true });
  writeFileSync(
    join(root.path, "above", "opencode.json"),
    '{ "small_model": "openai/example-model" }',
  );
  expect(prepared()).toEqual([]);
  rmSync(join(root.path, "above", "opencode.json"));
  writeFileSync(join(root.path, "opencode.json"), '{ "small_model": "openai/example-model" }');
  expect(prepared).toThrow(refused(join(root.path, "opencode.json"), "small_model"));
  rmSync(join(root.path, "opencode.json"));
  // A file that is not JSONC is dropped as the harness drops it (config.ts parseInfo warns and runs on without it),
  // not refused for a key the parser's recovery reads: the run proceeds, the drop reported with the file and its
  // syntax errors at their offsets; a valid file beside it still refuses by its keys.
  writeFileSync(join(tree, "opencode.json"), MALFORMED_PROJECT_CONFIGURATION);
  const roots = target;
  expect(
    refuseProjectOverrides(projectConfigurationsOf(roots, runEnvironmentOf(roots, osTempDir()))),
  ).toEqual([{ path: join(recorded, "opencode.json"), errors: MALFORMED_PROJECT_ERRORS }]);
  writeFileSync(join(tree, "opencode.jsonc"), '{ "instructions": ["a.md"] }');
  expect(prepared).toThrow(refused(join(recorded, "opencode.jsonc"), "instructions"));
  rmSync(join(tree, "opencode.jsonc"));
  // The plug-in says the drop to a request's caller as the harness's warning would, naming the file.
  expect(harness.placementNotices?.(roots)).toEqual([
    droppedConfigurationLine(join(recorded, "opencode.json")),
  ]);
  // A token the harness substitutes before the parse is substituted here by the package's own step: a file token
  // reads the file relative to the configuration's directory through the view, so the file parses and refuses by
  // its keys as the literal does.
  writeFileSync(join(tree, "enabled.txt"), "false\n");
  writeFileSync(
    join(tree, "opencode.json"),
    '{ "instructions": ["a.md"], "autoupdate": {file:enabled.txt} }',
  );
  expect(prepared).toThrow(refused(join(recorded, "opencode.json"), "instructions, autoupdate"));
  writeFileSync(join(tree, "opencode.json"), '{ "instructions": ["a.md"], "autoupdate": false }');
  expect(prepared).toThrow(refused(join(recorded, "opencode.json"), "instructions, autoupdate"));
  rmSync(join(tree, "enabled.txt"));
  writeFileSync(
    join(tree, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json" }),
  );
  mkdirSync(join(root.path, ".config", "opencode"), { recursive: true });
  writeFileSync(
    join(root.path, ".config", "opencode", "opencode.json"),
    '{ "model": "anthropic/example-model" }',
  );
  expect(rootModel(underProviders(document, target))?.provider).toBe(OWN_PROVIDER);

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
    expect(prepared).toThrow(refused(join(recorded, "opencode.json"), keys));
  }
});

// The allowlist is held to the fold it gates. The config provider plug-in's own source (the chunk its entrypoint
// re-exports, the one provider.ts runs) is read for every key it takes off a provider entry (`item.<key>` in its
// transforms and overlays, `provider.<key>` in its integration transform), off a model row (`config.<key>`), off a
// row's settings (`settings?.<key>`) and off its capabilities (`capabilities?.<key>`, with the keys the model
// service's capability merge takes, in the chunk the plug-in imports that from). Every provider, model and
// capabilities key in CONFIG_READS and UNFELT_KEYS is one the fold reads, and every key the fold reads outside both
// is refused by name where a file sets it, so a key the fold starts reading lands only with the list. The settings
// keys are read outside the fold (the rewrite's `extraBody`; the connection's `baseURL` and `apiKey`), and the file's
// two are the entries the plug-in takes its providers from and the selection it lays as the default model.
type Level = keyof typeof CONFIG_READS;
type FoldLevel = Exclude<Level, "file" | "settings">;
const PARSER = "parseJsonc(";

/** The chunk `path` imports a binding matching `binding` from: its path and its text. */
function importedChunk(
  path: string,
  binding: string,
): { readonly path: string; readonly text: string } {
  const text = readFileSync(path, "utf8");
  const match = text.match(new RegExp(`import \\{[^}]*\\b${binding}\\b[^}]*\\} from "([^"]+)"`));
  if (match?.[1] === undefined) throw new Error(`${path} imports no ${binding} from a chunk`);
  const chunk = resolve(dirname(path), match[1]);

  return { path: chunk, text: readFileSync(chunk, "utf8") };
}

/**
 * Every `<name>.<key>` read in `text` (an optional chain, a spread too), a member named `<name>` of another value and
 * an assignment to the key left out; under `owner`, the reads off `<owner>.<name>` alone (the configured entry's or
 * model's nested record).
 */
function readsOff(text: string, name: string, owner?: string): Set<string> {
  const head = owner === undefined ? `(?<!\\w\\.)(?<!\\w)${name}` : `\\b(?:${owner})\\.${name}`;
  const pattern = new RegExp(`${head}\\??\\.(\\w+)\\b(?!\\s*=[^=])`, "g");

  return new Set([...text.matchAll(pattern)].flatMap((match) => match[1] ?? []));
}

/** `text` with the declaration of the function `name` cut out. */
function withoutFunction(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`);
  const end = text.indexOf("\n}\n", start);
  if (start < 0 || end < 0) throw new Error(`no function ${name} in the chunk`);

  return text.slice(0, start) + text.slice(end + 3);
}

test("CONFIG_READS and UNFELT_KEYS are held to the keys the harness's own fold reads: each key of theirs is one the config provider plug-in reads off an entry, a model or its capabilities, and each key it reads outside them is refused by name", () => {
  const plugin = join(process.cwd(), "src", "harnesses", "opencode");
  const parsing = pathsUnder(
    plugin,
    (entry) => entry.isFile() && entry.name.endsWith(".ts"),
  ).filter((file) => readFileSync(join(plugin, file), "utf8").includes(PARSER));
  expect(parsing).toEqual(["harness/provider.ts"]);

  // The plug-in's entrypoint under the package's one export pattern (`./*` to `./dist/*.js`), from the repository root.
  const core = join(process.cwd(), "node_modules", "@opencode", "core");
  const pattern: unknown = JSON.parse(readFileSync(join(core, "package.json"), "utf8"));
  expect(pattern).toMatchObject({ exports: { "./*": { import: "./dist/*.js" } } });
  const entry = join(core, "dist", "config", "plugin", "provider.js");
  const { path, text: chunk } = importedChunk(entry, "Plugin\\d*");
  // The derive imports the plug-in from that chunk itself (provider.ts, chunks.d.ts), named once there.
  expect(basename(path, ".js")).toBe(CONFIG_PLUGIN_CHUNK);
  // The configured entry is `item` in the transforms and the overlays (a variant is `item` in overlayVariants
  // alone), the configured model `config` throughout, a pending step's `step.config` in the model transform (the
  // one other `config` is the service the plug-in reads its entries from, which it calls and never indexes); the
  // integration transform reads the entry as `provider`.
  const transforms = withoutFunction(chunk, "overlayVariants");
  const integration = chunk.slice(
    chunk.indexOf("ctx.integration.transform"),
    chunk.indexOf("ctx.provider.transform"),
  );
  const merge = importedChunk(path, "mergeCapabilities\\d*").text;
  const mergeStart = merge.search(/var mergeCapabilities\d* = \(config, base\) => \{/);
  const mergeBody = merge.slice(mergeStart, merge.indexOf("\n};", mergeStart));
  const foldReads: Record<FoldLevel, ReadonlySet<string>> = {
    provider: new Set([...readsOff(transforms, "item"), ...readsOff(integration, "provider")]),
    model: new Set([...readsOff(chunk, "config"), ...readsOff(chunk, "config", "step")]),
    capabilities: new Set([
      ...readsOff(chunk, "capabilities", "item|config"),
      ...readsOff(mergeBody, "config"),
    ]),
  };
  expect([...readsOff(chunk, "settings", "item|config")]).toEqual(["baseURL"]);
  expect(chunk).toMatch(/latest\d*\(loaded\.entries, "model"\)/);
  expect(chunk).toContain("file.info.providers");
  expect([...CONFIG_READS.file].toSorted()).toEqual(["model", "providers"]);
  expect(CONFIG_READS.settings).toEqual(["extraBody"]);
  expect([...UNFELT_KEYS.settings].toSorted()).toEqual(["apiKey", "baseURL"]);
  for (const level of ["file", "provider", "settings", "model", "capabilities"] as const) {
    expect(UNFELT_KEYS[level].filter((key) => CONFIG_READS[level].includes(key))).toEqual([]);
  }
  const unlisted = (level: FoldLevel): string[] =>
    [...foldReads[level]]
      .filter((key) => !CONFIG_READS[level].includes(key) && !UNFELT_KEYS[level].includes(key))
      .toSorted();
  for (const level of ["provider", "model", "capabilities"] as const) {
    const listed = [...CONFIG_READS[level], ...UNFELT_KEYS[level]];
    expect(listed.filter((key) => !foldReads[level].has(key))).toEqual([]);
  }
  expect(unlisted("provider")).toEqual(["compatibility", "env", "identity"]);
  expect(unlisted("model")).toEqual(["compatibility", "family", "realtime", "variants"]);
  expect(unlisted("capabilities")).toEqual(["freeform", "reasoning", "temperature", "tools"]);

  // Each unlisted key, set at its level, is refused by its path before the fold runs.
  using scratch = tempRoot("verbatim-opencode-provider-");
  const file = join(scratch.path, CONFIG_PATH);
  const at: Record<FoldLevel, string> = {
    provider: "providers.openai",
    model: "providers.openai.models.example-model",
    capabilities: "providers.openai.models.example-model.capabilities",
  };
  const planted = (level: FoldLevel, key: string): JsonObject => {
    if (level === "provider") return { providers: { openai: { [key]: {} } } };
    const row = level === "model" ? { [key]: {} } : { capabilities: { [key]: {} } };

    return { providers: { openai: { models: { "example-model": row } } } };
  };
  for (const level of ["provider", "model", "capabilities"] as const) {
    for (const key of unlisted(level)) {
      expect(() => configured(scratch.path, planted(level, key))).toThrow(
        `${file} sets ${at[level]}.${key}, which the derive does not read`,
      );
    }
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
// alone. The pinned row says so where the user's row says nothing of it (pinnedRow: the launch's pin and the derive's
// fold alike), so the model resolves under the row with or without a configuration and is held to the row's
// Responses route through builtEntry; a row disabling it itself stays refused; a disabled model is no candidate for
// a name naming no provider, since a candidate is read off the user's rows, not the pinned one.
test("github-copilot's gpt-5-chat-latest, disabled by the plug-in, resolves enabled under the pinned row with or without a configuration and through builtEntry; a row disabling it is refused, and it is no candidate", () => {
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
  const disabled = configured(join(root.path, "disabled"), {
    providers: { [COPILOT_PROVIDER]: { models: { "gpt-5-chat-latest": { disabled: true } } } },
  });

  for (const laid of [configuration, enabled, undefined]) {
    expect(builtEntry(COPILOT_PROVIDER, "gpt-5-chat-latest", laid)).toMatchObject({
      under: COPILOT_PROVIDER,
      entry: {
        package: PACKAGES.responses,
        modelID: "gpt-5-chat-latest",
        model: { enabled: true },
      },
      built: {
        package: PACKAGES.responses,
        modelID: "gpt-5-chat-latest",
        model: { enabled: true },
      },
    });
  }
  expect(() => providerEntryOf(COPILOT_PROVIDER, "gpt-5-chat-latest", disabled)).toThrow(
    "github-copilot/gpt-5-chat-latest is disabled there",
  );
  expect(providerFor("gpt-5-chat-latest", "agent.model", configuration)).toBe("anthropic");
});

// A model string with a `#variant` suffix selects the row under the bare id, the key the harness reads for it, and
// applies the variant from that row's `variants` (model-resolver.ts resolveModel: withVariant before any package
// loads), `default` naming none: so a row the configuration disables refuses under the suffix as under the bare id,
// a header the configuration lays on the row reaches the suffixed entry, a copilot listing keeps its route, a
// catalog variant's settings ride on the entry's listing, and a variant the row lacks is refused with the resolver's
// own words, since the harness fails on it before any request. Measured wrong before this: the suffixed string was
// looked up as an unlisted model, so the disabled row resolved, the header went missing and the route fell to the
// row's default.
test("a variant-suffixed model resolves under the bare id's row: a disabled row refuses, a configured header reaches it, a copilot listing keeps its route, a catalog variant's settings apply, and a variant the row lacks is refused", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const disabled = configured(root.path, {
    providers: { openai: { models: { "example-model": { disabled: true } } } },
  });
  const headed = configured(join(root.path, "headed"), {
    providers: {
      openai: { models: { "example-model": { headers: { "X-Example": "example" } } } },
    },
  });

  for (const model of ["example-model", "example-model#default"]) {
    expect(() => providerEntryOf("openai", model, disabled)).toThrow(
      "openai/example-model is disabled there",
    );
    expect(providerEntryOf("openai", model, headed)).toMatchObject({
      modelID: "example-model",
      headers: { "X-Example": "example" },
      model: { id: "example-model" },
    });
    expect(providerFor(model, "agent.model", headed)).toBe("openai");
  }
  expect(providerEntryOf(COPILOT_PROVIDER, "gemini-4-neon#default")).toMatchObject({
    package: PACKAGES.compatible,
    modelID: "gemini-4-neon",
    model: { id: "gemini-4-neon" },
  });
  expect(builtEntry(COPILOT_PROVIDER, "gemini-4-neon#default", undefined).built.package).toBe(
    PACKAGES.compatible,
  );
  // The selection as every stored model is compared to it: the bare id, the variant as spelled.
  expect(selectionOf(OWN_PROVIDER, "claude-opus-5#high")).toEqual({
    id: "claude-opus-5",
    providerID: OWN_PROVIDER,
    variant: "high",
  });
  expect(selectionOf(OWN_PROVIDER, "claude-opus-5#default").variant).toBe("default");
  expect(selectionOf(OWN_PROVIDER, "claude-opus-5")).toEqual({
    id: "claude-opus-5",
    providerID: OWN_PROVIDER,
  });
  const high = providerEntryOf(OWN_PROVIDER, "claude-opus-5#high");
  expect(high.model.settings).toMatchObject({
    thinking: { type: "adaptive", display: "summarized" },
    effort: "high",
  });
  expect(providerEntryOf(OWN_PROVIDER, "claude-opus-5").model.settings?.effort).toBeUndefined();
  expect(() => providerEntryOf("openai", "example-model#nope", headed)).toThrow(
    "Variant unavailable for openai/example-model: nope",
  );
  // A configured alias of a row is served through the identity speaking its package, matched under the bare id: the
  // openai row lists the variant where the anthropic row, tried first, has no such model and so no variant of it.
  const aliased = configured(join(root.path, "aliased"), {
    providers: { "my-gateway": { canonical: "openai" } },
  });
  expect(served("my-gateway", "gpt-6.3-astra#high", aliased)).toBe("openai");
  expect(builtEntry("my-gateway", "gpt-6.3-astra#high", aliased)).toMatchObject({
    under: "openai",
    entry: { canonical: "openai", model: { settings: { reasoningEffort: "high" } } },
    built: { package: PACKAGES.responses, model: { settings: { reasoningEffort: "high" } } },
  });
  // An alias whose model inherits its listing, variants included, through `modelID` is held to the serving row under
  // the bare id first: the wire id the configuration moved off the row refuses before the row's variants are asked,
  // which the row's own listing of the alias id lacks (`persistent` is the inherited listing's alone).
  const aliasedId = configured(join(root.path, "aliased-id"), {
    providers: {
      "my-custom-alias": {
        canonical: "openai",
        models: { "my-alias": { modelID: "gpt-6.3-astra" } },
      },
    },
  });
  expect(providerEntryOf("my-custom-alias", "my-alias#persistent", aliasedId).modelID).toBe(
    "gpt-6.3-astra",
  );
  expect(() => builtEntry("my-custom-alias", "my-alias#persistent", aliasedId)).toThrow(
    "names my-alias#persistent gpt-6.3-astra on the wire under the my-custom-alias entry, while the profile was built under my-alias",
  );
  // A string that is no reference tail refuses at the model's own path, named as given, never as an error naming
  // an entry the document did not supply.
  expect(() => providerFor("gpt-5.6#none#extra", "agent.model", aliased)).toThrow(
    UnwritableDocumentError,
  );
  expect(() => providerFor("gpt-5.6#none#extra", "agent.model")).toThrow(
    'agent.model.name: "gpt-5.6#none#extra" is no model reference the harness reads: an id, then at most one #variant',
  );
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

// The hook runs over the row's own listing (GithubCopilotPlugin's provider hook iterates `item.models`), so the
// listed gpt, grok and mai ids without a package take the vendor's name route (GPT-5 and later except GPT-5 mini,
// Grok and MAI Code on /responses, the rest on /chat/completions), and a model the row does not list is outside its
// reach: the configured or the row's own package (`openai/responses`) stands, as under any other entry.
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

  expect(configuration?.model).toEqual({
    providerID: "openai",
    id: "example-responses-model",
    variant: "high",
  });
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

  expect(configurationOf(root.path, environmentUnder(root.path), hostView())).toBeUndefined();
  expect(
    configured(root.path, { model: { providerID: "openai", model: "example-model" } })?.model,
  ).toEqual({ providerID: "openai", id: "example-model" });
  // A token standing for a value, not inside a string, is the harness's own order made visible: the file is no JSONC
  // as written and is read after the substitution fills it (config.ts loadDocument), so a `disabled` read from a file
  // holding `false` decodes as the boolean; a parse of the text as written would refuse the file.
  writeFileSync(join(root.path, ".config", "opencode", "disabled.txt"), "false\n");
  expect(
    configured(
      root.path,
      '{ "providers": { "openai": { "models": { "example-model": { "disabled": {file:disabled.txt} } } } } }',
    )?.providers.openai?.models?.["example-model"]?.disabled,
  ).toBe(false);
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
  const unread = (keys: string) => `${file} sets ${keys}, which the derive does not read`;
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
  ).toThrow(unread("providers.openai.models.example-model.variants"));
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
  // Under `settings` and `capabilities` the same rule holds key by key: the AI SDK spelling of headers under
  // `settings` and a reasoning capability change the live request while the derive computes none of them;
  // `extraBody` (the rewrite lays it in the body) and `input` are read, and the base URL and the key under
  // `settings` are the launch's own under the fence, so they are read past.
  expect(() =>
    configured(root.path, {
      providers: {
        openai: {
          settings: {
            baseURL: "https://proxy.example.com/v1",
            apiKey: "example-key",
            headers: { "x-custom": "1" },
          },
          models: { "example-model": { capabilities: { input: ["text"], reasoning: true } } },
        },
      },
    }),
  ).toThrow(
    unread(
      "providers.openai.settings.headers, providers.openai.models.example-model.capabilities.reasoning",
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
    id: "example-responses-model",
  });
  expect(() =>
    configured(root.path, {
      ...pin,
      agents: { ...pin.agents, compaction: { model: "openai/example-model" } },
    }),
  ).toThrow(unread("update, share, agents"));
  // A field run pins no window: the same file without the limit, or with the row's own, is the launch's too, as is
  // one whose model row carries the user's own settings (the pin copies the user's rows as written, a base among
  // them replaced by the launch's); the entries read as any configuration's.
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
    id: "example-responses-model",
  });
  expect(
    configured(root.path, withModel({ ...fieldModel, limit: { context: 150_000, output: 8_000 } }))
      ?.model,
  ).toEqual({ providerID: "openai", id: "example-responses-model" });
  expect(
    configured(
      root.path,
      withModel({ ...pinnedModel, settings: { baseURL: "http://127.0.0.1:4242/v1" } }),
    )?.model,
  ).toEqual({ providerID: "openai", id: "example-responses-model" });
  expect(
    configured(root.path, {
      $schema: "https://opencode.ai/config.json",
      model: "azure/gpt-5",
      providers: {
        azure: { name: "Azure" },
        anthropic: { models: { "gpt-5": { name: "GPT", releaseDate: "2026-01-01" } } },
      },
    })?.model,
  ).toEqual({ providerID: "azure", id: "gpt-5" });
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
    id: "example-model",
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
    holder: "agent.model",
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
    holder: "steps[1].model",
    path: "steps[1].model.provider",
  });
  expect(rootModelProvider(stepped.trajectory)).toBeUndefined();

  const unlisted = documentOf({ name: "mai-code-2" }, { name: "probe-model" });
  // The request's spelled provider fills every record naming none with no search, a named one kept.
  expect(
    withProvider(unlisted, undefined, () => true, "openai").trajectory.trajectories.map(
      (entry) => entry.trajectory.agent.model,
    ),
  ).toEqual([
    { name: "mai-code-2", provider: "openai" },
    { name: "probe-model", provider: "openai" },
  ]);
  const own = documentOf({ name: "mai-code-2", provider: COPILOT_PROVIDER });
  expect(withProvider(own, undefined, () => true, "openai").trajectory).toEqual(own.trajectory);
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

// The plug-in declares the two identities the pins' families run under beside the launcher's own (`openai` and
// `github-copilot`); any entry the catalog or a configuration carries is launchable, and the dialect is its package's,
// a configured entry's read from the configuration under the user home given.
test("the plug-in's dialect is the entry's package's, the launcher's own entry where the run names none, a configured entry's under its user home", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  configured(root.path, {
    providers: {
      "example-gateway": { package: "@ai-sdk/anthropic" },
      "example-chat": { package: "@ai-sdk/openai-compatible" },
    },
  });

  expect(harness.dialect("gpt-6.3-astra")).toBe("anthropic");
  expect(harness.dialect("example-responses-model", "openai")).toBe("openai-responses");
  expect(harness.dialect("gemini-4-neon", COPILOT_PROVIDER)).toBe("openai-chat");
  expect(harness.dialect("example-unlisted-model", COPILOT_PROVIDER)).toBe("openai-responses");
  expect(harness.dialect("gpt-6.3-astra", COPILOT_PROVIDER)).toBe("openai-responses");
  expect(harness.dialect("example-model", "example-gateway", runStartUnder(root.path))).toBe(
    "anthropic",
  );
  expect(harness.dialect("example-model", "example-chat", runStartUnder(root.path))).toBe(
    "openai-chat",
  );
  expect(harness.dialect("gpt-6.3-astra", undefined, runStartUnder(root.path))).toBe("anthropic");
  expect(() => harness.dialect("example-model", "example-gateway")).toThrow(
    'no provider entry "example-gateway": no configuration names none',
  );
  expect(() => harness.dialect("gemini-4-neon", "google")).toThrow(
    "the google entry's package @opencode/ai/providers/google/interactions is not one the derive compiles through",
  );
});

// The identity whose profile serves a session: a catalog row its own, a configured entry the one speaking its
// package (the launcher's own for the anthropic package), read from the configuration under the target's user home
// for the request's model, else the root's; an entry no identity speaks is refused by the root provider's path, as
// the api refuses before any run. The rule the field's sessions fall under: each records the user's own entry, whose
// file names it with its base, its key, its headers and its windows, none of which the derive refused to read.
test("profileProvider names the identity serving the root's entry: a catalog row itself, a configured entry the identity speaking its package, none refused by path", () => {
  using root = tempRoot("verbatim-opencode-provider-");
  const target = { home: root.path, userHome: root.path, workspace: root.path, tree: root.path };
  configured(root.path, {
    providers: {
      "example-gateway": {
        package: "@ai-sdk/anthropic",
        settings: { baseURL: "https://gateway.example.com/v1", apiKey: "{env:EXAMPLE_KEY}" },
        headers: { "x-example-gateway": "1" },
        models: {
          "example-model": {
            headers: { "x-example-model": "1" },
            limit: { context: 150_000, output: 8_000 },
            settings: { baseURL: "https://gateway.example.com/models/v1" },
          },
        },
      },
      "example-chat": {
        package: "@ai-sdk/openai-compatible",
        models: { "gpt-image-2.5-flare": {} },
      },
      openai: { models: { "gpt-6.1-sol": { disabled: true } } },
    },
  });
  const under = (
    model: { readonly name?: string; readonly provider?: string } | undefined,
    asked?: string,
  ) => {
    const document = documentOf(model);
    const { root } = underProviders(document, target);
    if (root === undefined) throw new Error("the document lends its root no provider");

    return harness.profileProvider?.(
      root,
      target,
      asked === undefined ? own(document) : given(asked),
    );
  };

  expect(under({ name: "example-model", provider: "example-gateway" })).toBe(OWN_PROVIDER);
  expect(under({ name: "example-model", provider: OWN_PROVIDER })).toBe(OWN_PROVIDER);
  expect(under({ name: "example-responses-model", provider: "openai" })).toBe("openai");
  expect(under({ name: "claude-opus-5", provider: "example-gateway" }, "example-model")).toBe(
    OWN_PROVIDER,
  );
  expect(() => under({ name: "example-model", provider: "example-chat" })).toThrow(
    UnwritableDocumentError,
  );
  expect(() => under({ name: "example-model", provider: "example-chat" })).toThrow(
    `agent.model.provider: the example-chat entry is ${join(root.path, CONFIG_PATH)}'s alone and speaks ${PACKAGES.compatible} for example-model, which no profile identity speaks`,
  );
  // A string that is no reference tail is the name's refusal, not the provider's (it once was blamed on the provider);
  // a provider the reference's split would misread is its own field's; a model given for the request is named as
  // given, never as the document's field.
  expect(() => under({ name: "gpt-5.6#none#extra", provider: OWN_PROVIDER })).toThrow(
    'agent.model.name: "gpt-5.6#none#extra" is no model reference the harness reads: an id, then at most one #variant',
  );
  const slashed = documentOf({ name: "example-model", provider: "a#b" });
  expect(() => harness.profileProvider?.(rootOf(slashed), target, own(slashed))).toThrow(
    'agent.model.provider: "a#b" is no provider id the harness reads: one without / or #',
  );
  expect(() =>
    under({ name: "example-model", provider: OWN_PROVIDER }, "example-model#a#b"),
  ).toThrow(
    `the model "example-model#a#b" given for the request is no model reference the harness reads: <provider>/<id>[#variant], the provider before the first /, or <id>[#variant] alone under the session's provider`,
  );
  // The request's model spelled with its provider: the selection is the string past the provider, under the root
  // underProviders made of it, a selection the entry serves no request from, or an entry no identity speaks,
  // refused quoting the argument.
  const spelledUnder = (document: SessionDocument, asked: string) => {
    const { root: settled } = underProviders(document, target, given(asked));
    if (settled === undefined) throw new Error("the document lends its root no provider");

    return harness.profileProvider?.(settled, target, given(asked));
  };
  expect(spelledUnder(documentOf(undefined), "openai/gpt-6.3-astra")).toBe("openai");
  expect(
    spelledUnder(
      documentOf({ name: "claude-opus-5", provider: OWN_PROVIDER }),
      "openai/gpt-6.3-astra#high",
    ),
  ).toBe("openai");
  expect(spelledUnder(documentOf(undefined), "example-gateway/example-model")).toBe(OWN_PROVIDER);
  expect(() => spelledUnder(documentOf(undefined), "openai/text-embedding-3-small")).toThrow(
    'the model "openai/text-embedding-3-small" given for the request is no selection the openai entry serves: openai/text-embedding-3-small is typed embedding there, which no session\'s request takes',
  );
  expect(() => spelledUnder(documentOf(undefined), "example-chat/example-model")).toThrow(
    'the model "example-chat/example-model" given for the request resolves to no entry a request derives under: ' +
      `the example-chat entry is ${join(root.path, CONFIG_PATH)}'s alone and speaks ${PACKAGES.compatible} for example-model, which no profile identity speaks`,
  );
  // A model given for the request is the argument as given, one spelled as the document's own name included: the
  // caller's none reaches here as none, and the document's name stands in.
  expect(() =>
    under({ name: "gpt-5.6#none#extra", provider: OWN_PROVIDER }, "gpt-5.6#none#extra"),
  ).toThrow(
    'the model "gpt-5.6#none#extra" given for the request is no model reference the harness reads',
  );
  // A selection the entry serves no request from (a variant the row lacks, a model typed outside chat, one the
  // configuration disables) is the settled model's own spelling, refused by the same rule: the argument as given,
  // the document's name at its field, never the provider that names the entry; a served selection resolves.
  expect(under({ name: "claude-opus-5", provider: OWN_PROVIDER }, "claude-opus-5#high")).toBe(
    OWN_PROVIDER,
  );
  expect(() =>
    under({ name: "mai-code-2", provider: COPILOT_PROVIDER }, "mai-code-2#bogus"),
  ).toThrow(
    'the model "mai-code-2#bogus" given for the request is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus',
  );
  expect(() => under({ name: "mai-code-2#bogus", provider: COPILOT_PROVIDER })).toThrow(
    'agent.model.name: "mai-code-2#bogus" is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus',
  );
  expect(() =>
    under({ name: "gpt-6.3-astra", provider: "openai" }, "text-embedding-3-small"),
  ).toThrow(
    'the model "text-embedding-3-small" given for the request is no selection the openai entry serves: openai/text-embedding-3-small is typed embedding there, which no session\'s request takes',
  );
  expect(() => under({ name: "gpt-6.1-sol", provider: "openai" })).toThrow(
    'agent.model.name: "gpt-6.1-sol" is no selection the openai entry serves: openai/gpt-6.1-sol is disabled there, which no session\'s request takes',
  );
  // The entry's own fault keeps the provider's path whatever the selection: an entry that accepts the selection
  // whose profile identity's catalog row types the id outside chat (identityFor's probe) fails as the entry, for the
  // argument (a document fault, no usage error) and the document's name alike; the entry-package refusal above is
  // the control.
  const accepted = () =>
    under({ name: "example-model", provider: "example-chat" }, "text-embedding-3-small");
  expect(accepted).toThrow(UnwritableDocumentError);
  expect(accepted).toThrow(
    "agent.model.provider: openai/text-embedding-3-small is typed embedding there, which no session's request takes",
  );
  expect(() => under({ name: "gpt-image-2.5-flare", provider: "example-chat" })).toThrow(
    "agent.model.provider: openai/gpt-image-2.5-flare is typed image there, which no session's request takes",
  );
  // The document's name is refused at the field it came from, whichever record lent the provider: a step's name
  // under an agent naming the provider alone, the agent's name under a step lending the provider.
  const hello: Step = { source: "user", content: [{ type: "text", text: "Hi." }] };
  const reply = (model: ModelMetadata): Step => ({
    source: "agent",
    model,
    content: [{ type: "text", text: "Hello." }],
  });
  const stepNamed = documentOf({ provider: OWN_PROVIDER }, undefined, [
    hello,
    reply({ name: "claude-opus-5#bad#extra" }),
  ]);
  expect(() => harness.profileProvider?.(rootOf(stepNamed), target, own(stepNamed))).toThrow(
    'steps[1].model.name: "claude-opus-5#bad#extra" is no model reference the harness reads',
  );
  const agentNamed = documentOf({ name: "claude-opus-5#bad#extra" }, undefined, [
    hello,
    reply({ name: "example-model", provider: OWN_PROVIDER }),
  ]);
  expect(() => harness.profileProvider?.(rootOf(agentNamed), target, own(agentNamed))).toThrow(
    'agent.model.name: "claude-opus-5#bad#extra" is no model reference the harness reads',
  );
});

// The request settles its model on the document as given and drops the unsupported fields after, so the field that
// spelled the model can be gone by the time the provider is resolved; the resolution takes the settled model over
// the reduced document's name. Before this the reduced document named none, the resolution fell to the launcher's
// own entry, and the derive resolved the model to the copilot entry and refused the mismatch.
test("the provider resolution takes the request's settled model over the reduced document: a user step's model dropped with the unsupported fields still resolves its copilot entry, and the reduced document alone resolves none", () => {
  using root = tempRoot("verbatim-opencode-settled-");
  const target = { home: root.path, userHome: root.path, workspace: root.path, tree: root.path };
  const spelled = documentOf(undefined, undefined, [
    { source: "user", model: { name: "mai-code-2" }, content: [{ type: "text", text: "Hi." }] },
  ]);
  const settled = own(spelled);
  expect(settled).toEqual({
    source: "document",
    name: "mai-code-2",
    holder: "steps[0].model",
    path: "steps[0].model.name",
  });

  const reduced = reducedForProvider(harness, spelled, target, true);
  expect(reduced.document.trajectory.trajectories[0]?.steps[0]?.model).toBeUndefined();
  expect(sessionProvider(harness, reduced.document, target, settled)).toEqual({
    resolved: COPILOT_PROVIDER,
    provider: COPILOT_PROVIDER,
    model: "mai-code-2",
  });
  expect(sessionProvider(harness, reduced.document, target, undefined)).toEqual({
    resolved: undefined,
    provider: undefined,
    model: undefined,
  });
});

// A settled model is refused at the record the request settled it with, in the document's own coordinates, whatever
// is wrong with it (no reference, a variant the row lacks, no entry listing it): the reduction that dropped its
// field neither turns it into the caller's argument nor moves its path, while a refusal raised on the reduced
// document is still read back through the removals.
test("a settled model is refused at the record that spelled it through the reduction, a caller's as the argument, before any profile is read; the cases in their comments", () => {
  using root = tempRoot("verbatim-opencode-settled-refusal-");
  const target = { home: root.path, userHome: root.path, workspace: root.path, tree: root.path };
  configured(root.path, {
    providers: {
      [COPILOT_PROVIDER]: { models: { "gpt-6.2-astra": { disabled: true } } },
      "a/b": { models: { "only-here": {} } },
    },
  });
  const said = (model?: ModelMetadata): Step => ({
    source: "user",
    ...(model === undefined ? {} : { model }),
    content: [{ type: "text", text: "Hi." }],
  });
  const rules: Step = { source: "system", content: [{ type: "text", text: "Rules." }] };
  const replied = (model: ModelMetadata): Step => ({
    source: "agent",
    model,
    content: [{ type: "text", text: "Hello." }],
  });
  const resolution =
    (document: SessionDocument, drop = true, model = own(document)) =>
    () => {
      const reduced = reducedForProvider(harness, document, target, drop, model);

      return underCaller(document, reduced, () =>
        sessionProvider(harness, reduced.document, target, model),
      );
    };

  const dropped = documentOf(undefined, undefined, [said({ name: "a#b#c" })]);
  expect(resolution(dropped)).toThrow(UnwritableDocumentError);
  expect(resolution(dropped)).toThrow(
    'steps[0].model.name: "a#b#c" is no model reference the harness reads',
  );

  // The same document, its last user step naming the model behind a dropped system step, refused at that step's
  // name for whatever is wrong with the spelling (no reference, a variant the row lacks, a model the configuration
  // disables), never at the response that lent the provider (it once was, read back as steps[2].model.provider).
  const spelled = (name: string) =>
    documentOf(undefined, undefined, [
      rules,
      said(),
      replied({ name: "mai-code-2", provider: COPILOT_PROVIDER }),
      said({ name }),
    ]);
  const spellings = [
    ["a#b#c", '"a#b#c" is no model reference the harness reads'],
    [
      "mai-code-2#bogus",
      '"mai-code-2#bogus" is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus',
    ],
    [
      "gpt-6.2-astra",
      '"gpt-6.2-astra" is no selection the github-copilot entry serves: github-copilot/gpt-6.2-astra is disabled there, which no session\'s request takes',
    ],
  ] as const;
  for (const [name, why] of spellings) {
    expect(resolution(spelled(name))).toThrow(`steps[3].model.name: ${why}`);
  }

  // A settled name no entry lists is refused at its own record's provider, in the document's own coordinates: the
  // record the drop took the field off, not the agent the resolution puts the model on, and not moved by a
  // dropped step before it.
  const unserved = documentOf(undefined, undefined, [said({ name: "unknown-model-xyz" })]);
  expect(resolution(unserved)).toThrow(
    'steps[0].model.provider: no provider entry lists "unknown-model-xyz"; name the provider the session runs under',
  );
  const unservedShifted = documentOf(undefined, undefined, [
    rules,
    said({ name: "unknown-model-xyz" }),
  ]);
  expect(resolution(unservedShifted)).toThrow(
    'steps[1].model.provider: no provider entry lists "unknown-model-xyz"; name the provider the session runs under',
  );
  // The entries are searched by the bare id; the refusal spells the model as given, variant included.
  expect(
    resolution(documentOf(undefined, undefined, [said({ name: "unknown-model-xyz#high" })])),
  ).toThrow(
    'steps[0].model.provider: no provider entry lists "unknown-model-xyz#high"; name the provider the session runs under',
  );

  // Control: a provider the launcher cannot launch under is refused on the reduced document, at steps[1] there,
  // and read back to steps[2] (a provider that is no id is the walk's refusal, whole, before any reduction).
  const lent = documentOf(undefined, undefined, [
    rules,
    said(),
    replied({ name: "example-model", provider: "nope" }),
    said(),
  ]);
  expect(resolution(lent)).toThrow("steps[2].model.provider: opencode cannot launch under nope");

  // A root whose only model is a user step's, no agent model and no response lending a provider: the provider is
  // settled from that step's name and the selection validated under it, the field kept as dropped (it once
  // validated nothing with the field kept, and an unavailable variant went on to the profile read); the argument
  // beside such a step the same, as the argument.
  const stepVariant = documentOf(undefined, undefined, [said({ name: "mai-code-2#bogus" })]);
  for (const drop of [false, true]) {
    expect(resolution(stepVariant, drop)).toThrow(UnwritableDocumentError);
    expect(resolution(stepVariant, drop)).toThrow(
      'steps[0].model.name: "mai-code-2#bogus" is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus',
    );
  }
  const stepNamed = documentOf(undefined, undefined, [said({ name: "mai-code-2" })]);
  const argued = thrown(resolution(stepNamed, false, given("mai-code-2#bogus")));
  expect(argued).not.toBeInstanceOf(UnwritableDocumentError);
  expect(argued.message).toBe(
    'the model "mai-code-2#bogus" given for the request is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus',
  );

  // An identity the settled provider resolves to with no profile of its own is refused at that step's provider,
  // the record the input has, not moved by a dropped step before it (it once named agent.model.provider, the
  // record the resolution put the model on, which the input never had); the argument's is the argument's usage
  // error (it once was that document fault too). The document's own name holding a `/` is an id, the kitani
  // row's; the argument is the harness's reference, its first segment the provider, so the same text names the
  // google row's gemma-4-12b-it, and kitani's id is spelled under kitani.
  const identity = "google/gemma-4-12b-it";
  const noProfile = (under: string) =>
    `the session runs under ${under}, which opencode builds no profile under; the request has no shape to derive`;
  for (const drop of [false, true]) {
    expect(resolution(documentOf(undefined, undefined, [said({ name: identity })]), drop)).toThrow(
      `steps[0].model.provider: ${noProfile("kitani")}`,
    );
  }
  expect(resolution(documentOf(undefined, undefined, [rules, said({ name: identity })]))).toThrow(
    `steps[1].model.provider: ${noProfile("kitani")}`,
  );
  const claimed = thrown(
    resolution(documentOf(undefined, undefined, [said()]), true, given(identity)),
  );
  expect(claimed).not.toBeInstanceOf(UnwritableDocumentError);
  expect(claimed.message).toBe(
    `the model "google/gemma-4-12b-it" given for the request resolves to no entry a request derives under: ${noProfile("google")}`,
  );
  expect(
    thrown(
      resolution(documentOf(undefined, undefined, [said()]), true, given(`kitani/${identity}`)),
    ).message,
  ).toBe(
    `the model "kitani/google/gemma-4-12b-it" given for the request resolves to no entry a request derives under: ${noProfile("kitani")}`,
  );

  // A settled provider that is no provider id (an entry the configuration keys so) is refused at the step that
  // spelled the model, in the document's own coordinates, not read back through the dropped step before it (the
  // refusal once lost those coordinates and was read back to steps[2] on a two-step document).
  expect(
    resolution(documentOf(undefined, undefined, [rules, said({ name: "only-here" })])),
  ).toThrow(
    'steps[1].model.provider: "a/b" is no provider id the harness reads: one without / or #',
  );

  // A named model under the empty provider, the agent's own or an agent step's lending the root its provider:
  // without the drop, the store's refusal at that field, class and words, before any profile is read; with the
  // drop, the walk removes the field, the resolution fills it, and the settled variant is refused at its name.
  const emptied = documentOf({ name: "mai-code-2#bogus", provider: "" }, undefined, [said()]);
  const lending = documentOf(undefined, undefined, [
    said(),
    replied({ name: "mai-code-2", provider: "" }),
    said({ name: "mai-code-2#bogus" }),
  ]);
  const emptyField =
    "the store spells a provider by a word; an empty one is none, so the agent's stands";
  const variantUnserved =
    "is no selection the github-copilot entry serves: Variant unavailable for github-copilot/mai-code-2: bogus";
  const bogus = `"mai-code-2#bogus" ${variantUnserved}`;
  expect(resolution(emptied, false)).toThrow(UnsupportedFieldsError);
  expect(resolution(emptied, false)).toThrow(`agent.model.provider: ${emptyField}`);
  expect(resolution(emptied, true)).toThrow(`agent.model.name: ${bogus}`);
  expect(resolution(lending, false)).toThrow(UnsupportedFieldsError);
  expect(resolution(lending, false)).toThrow(`steps[1].model.provider: ${emptyField}`);
  expect(resolution(lending, true)).toThrow(`steps[2].model.name: ${bogus}`);

  // An agent model lacking its name, whatever else it carries: without the drop, the store's refusal at its record
  // before the settlement; with the drop, the record goes and the settled model is refused at the step that
  // spelled it, a caller's as the argument.
  const nameless = "the store spells a model by its name and provider; this one would have no name";
  for (const record of [{}, { name: "" }, { version: "1" }]) {
    const unnamed = documentOf(record, undefined, [said({ name: "mai-code-2#bogus" })]);
    expect(resolution(unnamed, false)).toThrow(UnsupportedFieldsError);
    expect(resolution(unnamed, false)).toThrow(`agent.model: ${nameless}`);
    expect(resolution(unnamed, true)).toThrow(UnwritableDocumentError);
    expect(resolution(unnamed, true)).toThrow(`steps[0].model.name: ${bogus}`);

    const bare = documentOf(record, undefined, [said()]);
    expect(resolution(bare, false, given("mai-code-2#bogus"))).toThrow(UnsupportedFieldsError);
    expect(resolution(bare, false, given("mai-code-2#bogus"))).toThrow(`agent.model: ${nameless}`);
    const dropped = thrown(resolution(bare, true, given("mai-code-2#bogus")));
    expect(dropped).not.toBeInstanceOf(UnwritableDocumentError);
    expect(dropped.message).toBe(
      `the model "mai-code-2#bogus" given for the request ${variantUnserved}`,
    );
  }

  // A caller's model no entry lists is the argument's usage error, never the document's fault at a field it
  // never had; the unknown-model-xyz refusals above are the document's own, at their records.
  const unlisted = thrown(
    resolution(documentOf(undefined, undefined, [said()]), true, given("unknown-model-xyz")),
  );
  expect(unlisted).not.toBeInstanceOf(UnwritableDocumentError);
  expect(unlisted.message).toBe(
    `the model "unknown-model-xyz" given for the request resolves to no entry a request derives under: no provider entry lists "unknown-model-xyz"; name the provider the session runs under ${PROVIDER_SPELLING}`,
  );
});
