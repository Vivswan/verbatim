// The provider entry a session's model runs under, as OpenCode 2.7.0 resolves it (packages/core/src/provider.ts,
// config/plugin/provider.ts, github-copilot/models.ts): the entry's package and the model's type and input
// modalities from the configuration's entry over the catalog's row, and under the github-copilot entry the route
// its plug-in gives each model when no live listing is at hand. The configuration is parsed and decoded as the
// vendor parses and decodes it; the catalog is the models.dev snapshot the installed @opencode/core carries, the
// one the binary falls back on where no fetched copy is at hand.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";
import { mergeOverlay, packageName, rewrite } from "@opencode/core/aisdk-native";
import type { Snapshot } from "@opencode/core/models-dev";
import { bundled } from "@opencode/core/models-dev/bundled";
import type { DeepMutable } from "@opencode/core/schema";
import { Selection } from "@opencode/schema/config/model";
import { Info as ConfiguredProvider } from "@opencode/schema/config/provider";
import { Capabilities, ID as ModelID, Info as ModelInfo, Ref } from "@opencode/schema/model";
import { ID as ProviderID, Info as ProviderInfo } from "@opencode/schema/provider";
import { Schema } from "effect";
import { isEqual } from "es-toolkit";
// The package's ESM build by its path: its `main` is a UMD file whose requires the node bundle cannot resolve.
import {
  type ParseError,
  parse as parseJsonc,
  printParseErrorCode,
} from "jsonc-parser/lib/esm/main.js";
import type { ModelMetadata } from "../../../atif/document/records.ts";
import { isFileSync, isPresent } from "../../../shared/fs.ts";
import { fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { trajectoryKeys } from "../../contract/walk/paths.ts";
import { CONTEXT_LIMIT, OPENCODE_VERSION, OUTPUT_LIMIT, refusal } from "./records.ts";

/** The provider entry a run names none under: the catalog's `anthropic` row, the entry every row of the page was measured under. */
export const OWN_PROVIDER = "anthropic";

/** The one entry whose plug-in routes each model itself (github-copilot/models.ts). */
export const COPILOT_PROVIDER = "github-copilot";

/** The harness's configuration under the user home, the file the launch names in `OPENCODE_CONFIG` too. */
export const CONFIG_PATH = join(".config", "opencode", "opencode.json");

/** The @opencode/ai entrypoints the entries name: the four the derive compiles through, and the bare openai one the copilot plug-in reads as an advertised Responses endpoint. */
export const PACKAGES = {
  anthropic: "@opencode/ai/providers/anthropic",
  openai: "@opencode/ai/providers/openai",
  responses: "@opencode/ai/providers/openai/responses",
  compatible: "@opencode/ai/providers/openai-compatible",
  compatibleResponses: "@opencode/ai/providers/openai-compatible/responses",
} as const;

// The scope every @opencode/ai provider entrypoint sits under.
const PACKAGE_SCOPE = "@opencode/ai/providers/";

// The legacy path the copilot route names its responses package by, aliased to the generated entrypoint as
// provider-packages.ts aliases it; that module loads every provider, so the one alias is spelled here and the test
// holds it to the vendor's.
const PACKAGE_ALIASES: Readonly<Record<string, string>> = {
  [`${PACKAGE_SCOPE}openai-compatible-responses`]: PACKAGES.compatibleResponses,
};

// The package the copilot route gives each endpoint (github-copilot/models.ts PACKAGES).
const COPILOT_ROUTE_PACKAGES: Readonly<Record<Endpoint, string>> = {
  messages: PACKAGES.anthropic,
  responses: PACKAGES.compatibleResponses,
  chat: PACKAGES.compatible,
  images: `${PACKAGE_SCOPE}openai-compatible/images`,
};

// The model type a session's request takes, the catalog's word for an unset one.
const CHAT = "chat";

// The input modality the copilot chat route drops.
const PDF = "pdf";

// The model the copilot plug-in disables on its row by a model transform of its own (GithubCopilotPlugin: `enabled =
// false` on github-copilot/gpt-5-chat-latest where the row holds it), which runs before the configuration's model
// transform, so a configured one comes back only under an explicit `disabled: false`.
const COPILOT_DISABLED_MODEL = "gpt-5-chat-latest";

// The files the harness reads as a project's configuration at the workspace root (config/discovery.ts names), after
// the launcher's pin, so an override there would stand in the live run alone.
const PROJECT_CONFIG_NAMES = ["opencode.json", "opencode.jsonc"];

/** The keys of an opencode.json read at each level: the file's, a provider entry's, its `settings`, a model's, its `capabilities`. */
interface ReadKeys {
  readonly file: readonly string[];
  readonly provider: readonly string[];
  readonly settings: readonly string[];
  readonly model: readonly string[];
  readonly capabilities: readonly string[];
}

/**
 * The keys of an opencode.json this plug-in reads, level by level: the census of every read in this module, which
 * provider.test.ts holds to the source through the typescript checker (every read off a binding or expression of the
 * parsed file, of ConfiguredEntry, of ConfiguredModel and of ConfiguredCapabilities; under `settings` the one key the
 * vendor's rewrite lays in the body), so a new read lands only with the list. Any key outside the census and
 * UNFELT_KEYS is refused by name (refuseUnread): the
 * harness lays every spelling it knows into its own keys with no diagnostic (config/normalize.ts: the legacy
 * `provider`, `agent` and `mode` maps, `small_model`, `disabled_providers`, `enabled_providers`, `policies`), so the
 * one rule over the keys present closes the class without naming each. A project file at the tree's root the harness
 * reads after the launcher's pin and this plug-in not at all, so it may set `$schema` alone.
 */
export const CONFIG_READS: ReadKeys = {
  file: ["model", "providers"],
  provider: ["canonical", "package", "settings", "body", "models"],
  settings: ["extraBody"],
  model: ["type", "modelID", "package", "settings", "body", "capabilities", "disabled"],
  capabilities: ["input"],
};

/**
 * The keys no request feels, read by nothing here and refused by nothing: the schema pointer, a display name, a
 * model's cost and release date, and its output modalities, which no request carries (the text check is the
 * catalog plug-in's, over the rows it registers).
 */
export const UNFELT_KEYS: ReadKeys = {
  file: ["$schema"],
  provider: ["name"],
  settings: [],
  model: ["name", "cost", "releaseDate"],
  capabilities: ["output"],
};

/** The read keys with the unfelt ones: what a file of the user's may set at each level. */
const READ_KEYS: ReadKeys = {
  file: [...CONFIG_READS.file, ...UNFELT_KEYS.file],
  provider: [...CONFIG_READS.provider, ...UNFELT_KEYS.provider],
  settings: [...CONFIG_READS.settings, ...UNFELT_KEYS.settings],
  model: [...CONFIG_READS.model, ...UNFELT_KEYS.model],
  capabilities: [...CONFIG_READS.capabilities, ...UNFELT_KEYS.capabilities],
};

/** What a project file may set: the unfelt file keys alone, since this plug-in reads nothing of it. */
const PROJECT_READ_KEYS: readonly string[] = UNFELT_KEYS.file;

/**
 * The launch's own pin, what `env` writes over the user home's file before a run (launch.ts config) beside the read
 * keys: the update and the share off, the agents the harness runs beside the session's (title, summary, compaction)
 * on the pinned selection, the one entry's base and its credential header naming the launch's key variable, and the
 * model's limits, the derive's window. The derive after a launch reads the file the harness does, so a file of this
 * shape, whole, is read as the launch laid it (pinnedFile): every key beyond the read ones is the derive's own constant.
 */
export const PIN = {
  update: "disable",
  share: "disabled",
  agents: ["title", "summary", "compaction"],
  keyVariable: "VERBATIM_API_KEY",
  limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
} as const;

/** What the launch's pin sets beside the read keys (launch.ts config): the update and the share, the agents, the entry's headers and its base, the model's limits. */
const PIN_KEYS: ReadKeys = {
  file: [...READ_KEYS.file, "update", "share", "agents"],
  provider: [...READ_KEYS.provider, "headers"],
  settings: [...READ_KEYS.settings, "baseURL"],
  model: [...READ_KEYS.model, "limit"],
  capabilities: READ_KEYS.capabilities,
};

// The rows the vendor's catalog plug-in leaves out before registering the snapshot (plugin/models-dev.ts snapshots):
// two deprecated aliases of rows the catalog carries under their own ids.
const UNREGISTERED_ROWS = new Set(["azure-cognitive-services", "google-vertex-anthropic"]);

/** The bedrock ids the catalog plug-in leaves out, served through inference profiles alone (plugin/models-dev.ts BEDROCK_PROFILE_ONLY_IDS); the test holds the list to the installed package's. */
export const BEDROCK_PROFILE_ONLY_IDS: ReadonlySet<string> = new Set([
  "amazon.nova-2-lite-v1:0",
  "anthropic.claude-fable-5",
  "anthropic.claude-fable-5-1",
  "anthropic.claude-haiku-4-5-20251001-v1:0",
  "anthropic.claude-haiku-5-5",
  "anthropic.claude-opus-4-1-20250805-v1:0",
  "anthropic.claude-opus-4-5-20251101-v1:0",
  "anthropic.claude-opus-4-7",
  "anthropic.claude-opus-4-8",
  "anthropic.claude-opus-5",
  "anthropic.claude-sonnet-4-5-20250929-v1:0",
  "anthropic.claude-sonnet-5",
  "anthropic.claude-sonnet-5-5",
  "deepseek.r1-v1:0",
  "meta.llama4-maverick-17b-instruct-v1:0",
  "meta.llama4-scout-17b-instruct-v1:0",
  "mistral.pixtral-large-2502-v1:0",
  "writer.palmyra-x4-v1:0",
  "writer.palmyra-x5-v1:0",
]);

// The row those ids sit on.
const BEDROCK_ROW = "amazon-bedrock";

// The vendor's decoders for the configuration's two shapes.
const decodeSelection = Schema.decodeUnknownSync(Selection);
const decodeProvider = Schema.decodeUnknownSync(ConfiguredProvider);

// The catalog decoded on its first read and kept for the process: ten megabytes of JSON, read once; the rows the
// plug-ins register, built from it once.
let catalog: ReadonlyMap<string, Snapshot> | undefined;
let registered: ReadonlyMap<string, Row> | undefined;
// The rows with a configuration laid over them, once per configuration read, since a document's steps resolve under
// one configuration many times.
const overlaidByConfiguration = new WeakMap<Configuration, ReadonlyMap<string, Row>>();

/** A configured provider entry as the vendor's schema decodes it (schema/config/provider.ts Info). */
type ConfiguredEntry = InstanceType<typeof ConfiguredProvider>;

/** What the wire reads of the harness's configuration: its path, its default model selection, and its provider entries. */
export interface Configuration {
  readonly path: string;
  readonly model?: { readonly providerID: string; readonly model: string };
  readonly providers: Readonly<Record<string, ConfiguredEntry>>;
}

/**
 * A provider entry as the launch writes it and the derive compiles through it. `id` is the entry's; `package` the
 * entrypoint it names for the model; `modelID` the id the entrypoint is handed (model-resolver.ts
 * `module.model(resolved.modelID ?? resolved.id)`); `input` the modalities the model takes under it; `body` the
 * record the transport merges over the request body (ai route/send.ts bodyWithOverlay), none where the model has none.
 */
export interface ProviderEntry {
  readonly id: string;
  readonly package: string;
  readonly modelID: string;
  readonly input: readonly string[];
  readonly body?: Readonly<Record<string, unknown>>;

  /**
   * The listing the fenced run resolves the model to: the provider's own registered row's, the default listing for a
   * model outside it (schema/model.ts Info.default), since the launch forwards the package, the wire id, the body and
   * the modalities alone and no `canonical`; the compile resolves it as the harness resolves a catalog model (wire.ts
   * languageModelOf).
   */
  readonly model: Listing;
}

type ConfiguredModel = NonNullable<ConfiguredEntry["models"]>[string];
type ConfiguredCapabilities = NonNullable<ConfiguredModel["capabilities"]>;
/** A row's model, the vendor's own record (schema/model.ts Info), as the catalog lists it or the fold leaves it. */
type Listing = Snapshot["models"][number];
/** A provider row as the fold reads and writes it: the vendor's provider record and its models by id (core provider.ts Definition). */
export interface Row {
  provider: DeepMutable<Snapshot["info"]>;
  readonly models: Map<string, Listing>;
}

/** The endpoint the copilot route serves a model on (github-copilot/models.ts Endpoint). */
type Endpoint = "messages" | "responses" | "chat" | "images";

/**
 * The catalog the installed package carries, decoded once as the vendor decodes it (models-dev.ts
 * decodeCompiledSnapshot: the gzip text, then the snapshot list as is), keyed by provider id. The vendor's decoder
 * is an asynchronous Effect, so this synchronous projection stands and the test holds it to that decoder.
 */
export function catalogRows(): ReadonlyMap<string, Snapshot> {
  if (catalog !== undefined) return catalog;

  const base = typeof bundled === "string" ? bundled : bundled.base;
  const parsed: unknown = JSON.parse(gunzipSync(Buffer.from(base, "base64")).toString());
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("the catalog @opencode/core carries is not a snapshot list");
  }

  catalog = new Map((parsed as readonly Snapshot[]).map((row) => [row.info.id, row]));

  return catalog;
}

// A schema's refusal on one line, its path kept.
function schemaWhy(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ");
}

/**
 * The harness's configuration under the user home, read as the launch writes it: JSONC at `CONFIG_PATH`, parsed as
 * the vendor's loader parses it (jsonc-parser, a trailing comma allowed), held to the keys this plug-in reads
 * (READ_KEYS, or the launch's own pin whole), its `model` and `providers` then decoded by the vendor's own schema
 * (schema/config).
 *
 * @returns nothing where the file is absent
 * @throws {Error} the file is not a JSONC object; it sets a key the derive does not read, at any level, or an entry
 *   under a legacy id the harness renames, named; `model` or a provider entry fails the schema, named by path; the
 *   selection names a provider that is no row of the fold
 */
export function configurationOf(userHome: string): Configuration | undefined {
  if (userHome === "") return undefined;

  const path = join(userHome, CONFIG_PATH);
  if (!isPresent(path)) return undefined;

  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(readFileSync(path, "utf8"), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0) {
    const named = errors.map(
      (error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`,
    );
    throw new Error(`${path} is not JSONC: ${named.join(", ")}`);
  }
  if (!isJsonObject(parsed)) throw new Error(`${path} is not a JSONC object`);
  refuseUnread(path, parsed);

  // An absent `providers` is none.
  const providers = parsed.providers ?? {};
  if (!isJsonObject(providers)) throw new Error(`${path}: providers is not an object`);

  const decoded = Object.entries(providers).map(([id, entry]): [string, ConfiguredEntry] => {
    try {
      return [id, decodeProvider(entry)];
    } catch (error) {
      throw new Error(`${path}: providers.${id}: ${schemaWhy(error)}`);
    }
  });
  let model: Configuration["model"];
  if (parsed.model != null) {
    try {
      const selection = decodeSelection(parsed.model);
      model = { providerID: selection.providerID, model: selection.model };
    } catch (error) {
      throw new Error(`${path}: model: ${schemaWhy(error)}`);
    }
  }

  const configuration: Configuration = {
    path,
    ...(model === undefined ? {} : { model }),
    providers: Object.fromEntries(decoded),
  };
  // The selection's provider is a row the fold has (a configured entry or a registered catalog row): a legacy id the
  // harness renames (config/normalize.ts, `azure-cognitive-services` to `azure`) is none here, so it is refused by name.
  if (model !== undefined && !overlaidRows(configuration).has(model.providerID)) {
    throw new Error(
      `${path} sets model ${model.providerID}/${model.model}, whose provider is no row the derive has: neither a configured entry nor a catalog row the harness registers`,
    );
  }

  return configuration;
}

// The keys of `record` outside `read`, each under `prefix`; a key set to null is none, as the vendor's decoder reads it.
function unreadKeys(record: JsonObject, read: readonly string[], prefix: string): string[] {
  return Object.keys(record)
    .filter((key) => record[key] != null && !read.includes(key))
    .map((key) => `${prefix}${key}`);
}

// The keys under `record[key]` outside `read`, where it is an object.
function unreadUnder(
  record: JsonObject,
  key: string,
  read: readonly string[],
  prefix: string,
): string[] {
  const nested = record[key];

  return isJsonObject(nested) ? unreadKeys(nested, read, `${prefix}${key}.`) : [];
}

function unreadRefusal(file: string, keys: readonly string[]): Error {
  return new Error(`${file} sets ${keys.join(", ")}, which the derive does not read`);
}

// Whether the file is the launch's own pin (PIN), whole: the update and the share off, one entry under the
// selection's provider with its base alone under `settings`, holding the selection's model alone, no settings of its
// own, with the derive's limits or none (a field run pins no window), the three agents on the selection, and the
// entry's credential header naming the launch's key variable, which no file of the user's names.
function pinnedFile(parsed: JsonObject): boolean {
  const selection = typeof parsed.model === "string" ? parsed.model : undefined;
  const providers = isJsonObject(parsed.providers) ? parsed.providers : {};
  const [provider, ...more] = Object.keys(providers);
  const entry = provider === undefined ? undefined : providers[provider];
  if (
    selection === undefined ||
    provider === undefined ||
    more.length > 0 ||
    !isJsonObject(entry)
  ) {
    return false;
  }

  const prefix = `${provider}/`;
  const models = isJsonObject(entry.models) ? entry.models : {};
  const model = selection.startsWith(prefix) ? models[selection.slice(prefix.length)] : undefined;
  const headers = isJsonObject(entry.headers) ? entry.headers : {};
  const settings = isJsonObject(entry.settings) ? entry.settings : {};
  const agents = isJsonObject(parsed.agents) ? parsed.agents : {};

  return (
    parsed.update === PIN.update &&
    parsed.share === PIN.share &&
    isEqual(Object.keys(settings), ["baseURL"]) &&
    Object.keys(models).length === 1 &&
    isJsonObject(model) &&
    model.settings === undefined &&
    (model.limit === undefined || isEqual(model.limit, PIN.limit)) &&
    Object.values(headers).some(
      (value) => typeof value === "string" && value.includes(`{env:${PIN.keyVariable}}`),
    ) &&
    isEqual(Object.keys(agents).toSorted(), [...PIN.agents].toSorted()) &&
    Object.values(agents).every((agent) => isEqual(agent, { model: selection }))
  );
}

// The user home's file held to the keys it reads, level by level, before the vendor's decoder strips what it does
// not know: the file's own (READ_KEYS, or the launch's pin's where the file is the pin whole), each entry's and its
// settings', each model's and its settings' and capabilities'; an entry under a legacy id the harness renames
// (UNREGISTERED_ROWS, config/normalize.ts providerID) would land on another row than the fold's, so it is named too.
function refuseUnread(path: string, parsed: JsonObject): void {
  const read = pinnedFile(parsed) ? PIN_KEYS : READ_KEYS;
  const unread = unreadKeys(parsed, read.file, "");
  const providers = isJsonObject(parsed.providers) ? parsed.providers : {};
  for (const [id, entry] of Object.entries(providers)) {
    if (!isJsonObject(entry)) continue;

    const at = `providers.${id}`;
    if (UNREGISTERED_ROWS.has(id)) unread.push(`${at} (a row the harness renames)`);
    unread.push(...unreadKeys(entry, read.provider, `${at}.`));
    unread.push(...unreadUnder(entry, "settings", read.settings, `${at}.`));
    const models = isJsonObject(entry.models) ? entry.models : {};
    for (const [modelId, model] of Object.entries(models)) {
      if (!isJsonObject(model)) continue;

      const under = `${at}.models.${modelId}.`;
      unread.push(...unreadKeys(model, read.model, under));
      unread.push(...unreadUnder(model, "settings", read.settings, under));
      unread.push(...unreadUnder(model, "capabilities", read.capabilities, under));
    }
  }
  if (unread.length > 0) throw unreadRefusal(path, unread);
}

/**
 * The route the copilot integration gives a listed model whose own package advertises no endpoint
 * (github-copilot/models.ts fallbackEndpoint at v2.7.0), ported as spelled, the id as given. The vendor's
 * `routeFor` is the test's oracle, not an import: its module's graph makes the built CLI exit without output outside
 * node_modules (the build test).
 */
export function fallbackEndpoint(model: string): Endpoint {
  const gpt = /^gpt-(\d+)/.exec(model);
  if (gpt !== null && Number(gpt[1]) >= 5 && !model.startsWith("gpt-5-mini")) return "responses";
  if (model.startsWith("grok-") || model.startsWith("mai-code-")) return "responses";

  return CHAT;
}

// The endpoint a copilot model's own package advertises to the plug-in's hook: an image model its images route,
// the anthropic package messages, the bare openai package responses, any other none.
function advertisedEndpoint(listing: Listing): Endpoint | undefined {
  if (listing.type === "image") return "images";
  if (listing.package === PACKAGES.anthropic) return "messages";
  if (listing.package === PACKAGES.openai) return "responses";

  return undefined;
}

// A package specifier as the generated entrypoint it names: the vendor's own normalization (aisdk-native.ts
// packageName: the old scope moved, the `aisdk:` prefix dropped), then the one alias; a specifier outside the native
// entrypoints is refused by name (the fold rewrote an AI SDK module's name to its native entrypoint already).
function nativePackage(specifier: string, entry: string): string {
  const named = packageName(specifier);
  const resolved = PACKAGE_ALIASES[named] ?? named;
  if (!resolved.startsWith(PACKAGE_SCOPE)) {
    throw new Error(
      `the ${entry} entry's package ${JSON.stringify(specifier)} is no @opencode/ai provider entrypoint; the wire follows one`,
    );
  }

  return resolved;
}

// The vendor's helpers the fold reads, ported from core's model.ts: `@opencode/core/model` and `@opencode/core/provider`
// carry a module that imports `registerHooks` from node:module, which the bundle's run under bun lacks (tests/scripts/
// build), so the three small readings are spelled here and the test holds the fold to the vendor's rules.

// Whether a listing takes and gives text (model.ts supportsText): no modality listed, or one starting with `text`,
// on the input and on the output.
function supportsText(listing: Listing): boolean {
  const { input, output } = listing.capabilities;

  return (
    (input.length === 0 || input.some((modality) => modality.startsWith("text"))) &&
    (output.length === 0 || output.some((modality) => modality.startsWith("text")))
  );
}

// A configured model's capabilities over its listing's (model.ts mergeCapabilities): the input list replaced whole
// where the configuration names one, the defaults where the listing has none; the output list is the listing's,
// since no request feels a configured one (UNFELT_KEYS).
function mergedCapabilities(
  configured: ConfiguredCapabilities,
  base: Listing["capabilities"] | undefined,
): DeepMutable<Listing["capabilities"]> {
  const fallback = base ?? Capabilities.default();
  const freeform = base?.freeform?.slice();
  const temperature = base?.temperature;

  return {
    tools: fallback.tools,
    input: [...(configured.input ?? fallback.input)],
    output: [...fallback.output],
    ...(freeform === undefined ? {} : { freeform }),
    ...(temperature === undefined ? {} : { temperature }),
  };
}

// The package a chat model with none of its own resolves to (model.ts resolveTypeDefault for `chat`): the row's,
// else the openai-compatible entrypoint.
function chatDefault(row: Row): string {
  return row.provider.package || PACKAGES.compatible;
}

// The set the vendor's rewrite reads its native entrypoints from sits in the same module, so it is stood in for by
// the specifier's own name where that is a native entrypoint (every member of the vendor's set is one): a native
// name passes the rewrite as itself, a foreign one passes untranslated and the scope check refuses it.
function builtins(specifier: string | undefined): ReadonlySet<string> {
  const named = specifier === undefined ? undefined : packageName(specifier);

  return new Set(named?.startsWith(PACKAGE_SCOPE) ? [named] : []);
}

// The copilot plug-in's hook over its row's own models, which runs before the config plug-in (ProviderPlugins pre
// and post): the route by the endpoint the listing's package advertises, else by the wire id's name
// (`routeFor(model.modelID ?? model.id)`), the package of that route, and no pdf on a chat route.
function hooked(listing: Listing): Listing {
  const endpoint = advertisedEndpoint(listing) ?? fallbackEndpoint(listing.modelID);
  const { input } = listing.capabilities;

  return {
    ...listing,
    package: COPILOT_ROUTE_PACKAGES[endpoint],
    capabilities: {
      ...listing.capabilities,
      input: endpoint === CHAT ? input.filter((item) => item !== PDF) : input,
    },
  };
}

// Whether the catalog plug-in registers a row's listing (plugin/models-dev.ts snapshots): not deprecated, a chat
// listing with text in and out (the vendor's supportsText), and off bedrock's profile-only ids.
function registers(row: string, listing: Listing): boolean {
  if (listing.status === "deprecated") return false;
  if ((listing.type ?? CHAT) === CHAT && !supportsText(listing)) return false;

  return !(row === BEDROCK_ROW && BEDROCK_PROFILE_ONLY_IDS.has(listing.modelID));
}

/**
 * The rows as the plug-ins register them, before any configuration: the catalog less what the vendor's catalog
 * plug-in leaves out (plugin/models-dev.ts snapshots), each row's models a map built from its list (a repeated id
 * reads as its last listing, as core's provider.ts index builds it), the copilot row's models routed by their plug-in.
 */
export function registeredRows(): ReadonlyMap<string, Row> {
  if (registered !== undefined) return registered;

  const rows = new Map<string, Row>();
  for (const [id, snapshot] of catalogRows()) {
    if (UNREGISTERED_ROWS.has(id)) continue;

    const models = new Map<string, Listing>();
    for (const listing of snapshot.models.filter((candidate) => registers(id, candidate))) {
      models.set(listing.id, id === COPILOT_PROVIDER ? hooked(listing) : listing);
    }
    rows.set(id, { provider: structuredClone(snapshot.info), models });
  }
  copilotModelTransform(rows);
  registered = rows;

  return rows;
}

// The model a row has where it lists none (schema/model.ts Info.default): the id as its wire id, a chat model on the
// default capabilities, enabled.
function defaultListing(provider: string, model: string): Listing {
  return ModelInfo.default(ProviderID.make(provider), ModelID.make(model));
}

// A row the configuration alone defines starts empty (schema/provider.ts Info.empty).
function emptyRow(id: string): Row {
  return { provider: structuredClone(ProviderInfo.empty(ProviderID.make(id))), models: new Map() };
}

// The model as the vendor's editor leaves an update (core provider.ts): its ids reset to the row's and the key's,
// and an AI SDK package spelling, the model's or the row's, rewritten to the native entrypoint with its settings
// translated (aisdk-native.ts rewrite: `extraBody` lands in the body).
function updated(row: Row, id: string, modelId: string, model: DeepMutable<Listing>): Listing {
  model.id = ModelID.make(modelId);
  model.providerID = ProviderID.make(id);
  const specifier = model.package ?? row.provider.package;
  rewrite(model, {
    builtins: builtins(specifier),
    specifier,
    providerID: id,
    canonical: model.canonical ?? row.provider.canonical,
    modelID: model.modelID ?? modelId,
  });

  return model;
}

// One configured entry's row (config/plugin/provider.ts overlayProvider): the source's record copied where the
// canonical moved the row and the source stands, then the canonical, the package, the settings and the body laid
// over it; the row's package rewritten as the editor rewrites it.
function providerOver(
  row: Row,
  id: string,
  item: ConfiguredEntry,
  source: Row | undefined,
  changed: boolean,
  next: string | undefined,
): void {
  if (changed && source !== undefined && source !== row) {
    row.provider = { ...structuredClone(source.provider), id: row.provider.id };
  }
  if (next !== undefined) row.provider.canonical = ProviderID.make(next);
  if (item.package !== undefined) row.provider.package = item.package;
  if (item.settings !== undefined) {
    row.provider.settings = mergeOverlay(row.provider.settings, item.settings);
  }
  if (item.body !== undefined) row.provider.body = mergeOverlay(row.provider.body, item.body);
  rewrite(row.provider, {
    builtins: builtins(row.provider.package),
    specifier: row.provider.package,
    providerID: id,
    canonical: row.provider.canonical,
  });
}

// The inherit step of the provider transform (config/plugin/provider.ts): a configured model inheriting anew takes
// the source's listing under `config.modelID ?? id`, else under the id, over the row's own (Object.assign keeps
// what the base lacks), else the default model; its package cleared under an entry package.
function seeded(
  row: Row,
  id: string,
  modelId: string,
  base: Listing | undefined,
  item: ConfiguredEntry,
): Listing {
  const model = structuredClone(
    row.models.get(modelId) ?? defaultListing(id, modelId),
  ) as DeepMutable<Listing>;
  if (base !== undefined) Object.assign(model, structuredClone(base));
  if (item.package !== undefined) model.package = undefined;

  return updated(row, id, modelId, model);
}

// One configured model's fields over the row's model (config/plugin/provider.ts overlayFields), the ones the wire
// reads: the type, the wire id, the package, the settings and the body merged (mergeOverlay), the capabilities
// merged with the input list whole (mergeCapabilities), the enabled flag from `disabled`.
function fieldsOver(model: DeepMutable<Listing>, config: ConfiguredModel): void {
  if (config.type !== undefined) model.type = config.type;
  if (config.modelID !== undefined) model.modelID = config.modelID;
  if (config.package !== undefined) model.package = config.package;
  if (config.settings !== undefined) model.settings = mergeOverlay(model.settings, config.settings);
  if (config.body !== undefined) model.body = mergeOverlay(model.body, config.body);
  if (config.capabilities !== undefined) {
    model.capabilities = mergedCapabilities(config.capabilities, model.capabilities);
  }
  if (config.disabled !== undefined) model.enabled = !config.disabled;
}

// The provider transform for one entry: its row laid (providerOver) and its configured models seeded where they
// inherit anew (`inherit = changed || !current.models.has(id)`).
function providerTransform(rows: Map<string, Row>, id: string, item: ConfiguredEntry): void {
  const current = rows.get(id);
  const source = rows.get(item.canonical ?? current?.provider.canonical ?? id);
  const next =
    item.canonical === undefined ? undefined : (source?.provider.canonical ?? item.canonical);
  const changed = next !== undefined && next !== current?.provider.canonical;
  const row = current ?? emptyRow(id);
  providerOver(row, id, item, source, changed, next);
  for (const [modelId, config] of Object.entries(item.models ?? {})) {
    if (!changed && current?.models.has(modelId)) continue;

    const base = source?.models.get(config.modelID ?? modelId) ?? source?.models.get(modelId);
    row.models.set(modelId, seeded(row, id, modelId, base, item));
  }
  rows.set(id, row);
}

// The model transform for one entry: every configured model's fields over the seeded listing.
function modelTransform(rows: Map<string, Row>, id: string, item: ConfiguredEntry): void {
  const row = rows.get(id);
  if (row === undefined) return;

  for (const [modelId, config] of Object.entries(item.models ?? {})) {
    const model = structuredClone(
      row.models.get(modelId) ?? defaultListing(id, modelId),
    ) as DeepMutable<Listing>;
    fieldsOver(model, config);
    row.models.set(modelId, updated(row, id, modelId, model));
  }
}

// The copilot plug-in's own model transform (GithubCopilotPlugin, a transform after the provider plug-ins): the row's
// gpt-5-chat-latest disabled where the row holds it, the catalog's or a configured one alike.
function copilotModelTransform(rows: Map<string, Row>): void {
  const row = rows.get(COPILOT_PROVIDER);
  const model = row?.models.get(COPILOT_DISABLED_MODEL);
  if (row === undefined || model === undefined) return;

  row.models.set(COPILOT_DISABLED_MODEL, { ...structuredClone(model), enabled: false });
}

/**
 * The rows with the configuration laid over them in the config plug-in's two phases (config/plugin/provider.ts): the
 * provider transform first, every entry's row and inherited listings in the file's order, each reading the rows as
 * the entries before it left them (`inherit = changed || !current.models.has(id)`); then the model transform, every
 * configured model's fields, the copilot plug-in's own model transform between them. So a later entry's canonical
 * reads the rows as the first phase left them, before any model field landed: the order between entries is a phase
 * boundary, not the file's.
 */
function overlaidRows(configuration: Configuration | undefined): ReadonlyMap<string, Row> {
  if (configuration === undefined) return registeredRows();

  const laid = overlaidByConfiguration.get(configuration);
  if (laid !== undefined) return laid;

  const rows = new Map<string, Row>();
  for (const [id, row] of registeredRows()) {
    rows.set(id, { provider: structuredClone(row.provider), models: new Map(row.models) });
  }
  const entries = Object.entries(configuration.providers);
  for (const [id, item] of entries) providerTransform(rows, id, item);
  copilotModelTransform(rows);
  for (const [id, item] of entries) modelTransform(rows, id, item);
  overlaidByConfiguration.set(configuration, rows);

  return rows;
}

/**
 * Refuse a workspace tree whose project configuration sets any key but `$schema`: the harness loads the project's
 * `opencode.json` (or `.jsonc`) at the root of the tree it runs in after the launcher's pin (config/discovery.ts,
 * the config plug-in), while this plug-in reads nothing of it, so a key set there (a provider entry, a model, an
 * agent, an instruction file, a policy, a legacy spelling the harness lays into one of these) would stand in the live
 * run alone (READ_KEYS). `tree` is the directory the caller's workspace is laid in, never the cwd a session records.
 * A file that is not JSONC is the harness's own refusal at launch and is left to it.
 *
 * @throws {Error} the tree's project file sets a key but `$schema`, named
 */
export function refuseProjectOverrides(tree: string): void {
  if (tree === "") return;

  for (const name of PROJECT_CONFIG_NAMES) {
    const path = join(tree, name);
    if (!isFileSync(path)) continue;

    const parsed: unknown = parseJsonc(readFileSync(path, "utf8"), [], {
      allowTrailingComma: true,
    });
    if (!isJsonObject(parsed)) continue;

    const unread = unreadKeys(parsed, PROJECT_READ_KEYS, "");
    if (unread.length > 0) throw unreadRefusal(`the project ${name} at the tree's root`, unread);
  }
}

// A model no session's request takes: typed outside chat by the configuration or its listing (an embedding, an
// image model), or disabled by the configuration (model.ts, runner/model.ts leave it out).
function refuseUnserved(provider: string, model: string, found: Listing): void {
  const type = found.type ?? CHAT;
  if (type !== CHAT) {
    throw new Error(
      `${provider}/${model} is typed ${type} there, which no session's request takes`,
    );
  }
  if (!found.enabled) {
    throw new Error(`${provider}/${model} is disabled there, which no session's request takes`);
  }
}

/**
 * The entry `model` runs under `provider`, as OpenCode 2.7.0 resolves it: the rows the plug-ins register
 * (registeredRows), the configuration laid over them in the config plug-in's two phases (overlaidRows), then the
 * model's package, else the row's, else the type's default (model.ts resolveTypeDefault: openai-compatible for
 * chat, ported as chatDefault), the body the row's merged under the model's (model.ts). A model the row does not list starts from the
 * vendor's default model (schema/model.ts Info.default).
 *
 * @throws {Error} no entry of that id in the configuration nor the catalog, a model the catalog or the
 *   configuration types outside `chat` (an embedding, an image model) or disables, or a package that is no
 *   @opencode/ai entrypoint
 */
export function providerEntryOf(
  provider: string,
  model: string,
  configuration?: Configuration,
): ProviderEntry {
  const row = overlaidRows(configuration).get(provider);
  if (row === undefined) {
    const where = configuration === undefined ? "no configuration" : configuration.path;
    throw new Error(
      `no provider entry ${JSON.stringify(provider)}: ${where} names none and the catalog OpenCode ${OPENCODE_VERSION} carries has no such row`,
    );
  }

  const found = row.models.get(model) ?? defaultListing(provider, model);
  refuseUnserved(provider, model, found);
  const named = found.package ?? chatDefault(row);
  const body = mergeOverlay(row.provider.body, found.body);

  return {
    id: provider,
    package: nativePackage(named, provider),
    modelID: found.modelID,
    input: found.capabilities.input,
    ...(body === undefined ? {} : { body }),
    model: registeredRows().get(provider)?.models.get(model) ?? defaultListing(provider, model),
  };
}

/**
 * The provider a model runs under where a document names none: the configuration's default selection where it
 * names the id and serves it, else the one configured entry serving it as a chat model (configured on the entry
 * and not disabled, its type the configured one's, else its listing's), else the one catalog row serving it as one;
 * `holder` is the path of the model naming none.
 *
 * @throws {UnwritableDocumentError} no entry lists the id, or several do, each named
 */
export function providerFor(model: string, holder: string, configuration?: Configuration): string {
  // What a provider gives the model is the configured model's, else its listing's (providerEntryOf), in either
  // branch, so an entry the configuration types outside chat, or disables, is no candidate through the catalog
  // either, nor through the default selection.
  const entries = configuration?.providers ?? {};
  const rows = overlaidRows(configuration);
  // A row serves the model where it holds it enabled as a chat model: the default selection and a configured entry
  // count through the fold, a catalog row through its listing (Model.default needs an enabled model under a row).
  const serves = (provider: string): boolean => {
    const found = rows.get(provider)?.models.get(model);

    return found?.enabled === true && (found.type ?? CHAT) === CHAT;
  };
  const selected = configuration?.model;
  if (selected !== undefined && selected.model === model && serves(selected.providerID)) {
    return selected.providerID;
  }

  const configured = Object.keys(entries).filter(
    (id) => entries[id]?.models?.[model] !== undefined && serves(id),
  );
  const candidates =
    configured.length > 0
      ? configured
      : [...registeredRows().values()]
          .filter((row) => row.models.has(model) && serves(row.provider.id))
          .map((row) => row.provider.id);
  if (candidates.length === 1 && candidates[0] !== undefined) return candidates[0];

  throw refusal(
    `${holder}.provider`,
    candidates.length === 0
      ? `no provider entry lists ${JSON.stringify(model)}; name the provider the session runs under`
      : `${candidates.length} provider entries list ${JSON.stringify(model)} (${candidates.join(", ")}); name the one the session runs under`,
  );
}

/**
 * The document with every model under a provider: a trajectory's agent model names one, else takes the one
 * `providerFor` resolves for its name; where the agent names no model, each agent step's model does the same,
 * since nothing else could lend the step one. An empty name or an empty provider is left for the walk to refuse
 * by its path; a trajectory `reachable` leaves out is left as given. The document itself where no model needs one.
 *
 * @throws as `providerFor`
 */
export function withProvider(
  document: SessionDocument,
  configuration: Configuration | undefined,
  reachable: (index: number) => boolean = () => true,
): SessionDocument {
  const { trajectory } = document;
  let resolved = false;
  const needs = (model: ModelMetadata | undefined): model is ModelMetadata & { name: string } =>
    model?.name !== undefined && model.name !== "" && model.provider === undefined;
  const under = (model: ModelMetadata & { name: string }, holder: string) => ({
    ...model,
    provider: providerFor(model.name, holder, configuration),
  });
  const trajectories = trajectory.trajectories.map((entry, index) => {
    if (!reachable(index)) return entry;

    const keys = trajectoryKeys(trajectory, index);
    const { agent } = entry.trajectory;
    if (needs(agent.model)) {
      resolved = true;

      return {
        ...entry,
        trajectory: {
          ...entry.trajectory,
          agent: { ...agent, model: under(agent.model, fieldPath(...keys, "agent", "model")) },
        },
      };
    }
    if (agent.model !== undefined) return entry;

    const steps = entry.steps.map((step, at) => {
      if (step.source !== "agent" || !needs(step.model)) return step;

      resolved = true;

      return { ...step, model: under(step.model, fieldPath(...keys, "steps", at, "model")) };
    });

    return { ...entry, steps };
  });

  return resolved ? { ...document, trajectory: { ...trajectory, trajectories } } : document;
}

/**
 * The entry a request or a run goes under: `providerEntryOf` under the configuration, held to what the catalog's row
 * of the same name gives the model (its package, its wire id, its body), since a profile is built under the identity
 * with no configuration laid, so no profile stands under another, nor under an identity the catalog has no row for.
 *
 * @throws {Error} as `providerEntryOf`, the catalog has no row named `provider`, or the configuration gives the
 *   entry another package, another wire id or another body than that row does
 */
export function builtEntry(
  provider: string,
  model: string,
  configuration: Configuration | undefined,
): ProviderEntry {
  const entry = providerEntryOf(provider, model, configuration);
  if (!registeredRows().has(provider)) {
    throw new Error(
      `the ${provider} entry is ${configuration?.path ?? "the configuration"}'s alone; a build lays no configuration, so no profile stands under it`,
    );
  }
  const built = providerEntryOf(provider, model);
  if (entry.package !== built.package) {
    throw new Error(
      `${configuration?.path ?? "the configuration"} gives the ${provider} entry the package ${entry.package} for ${model}, ` +
        `while the profile was built under ${built.package}, the catalog's; a build lays no configuration, so no profile stands under that package`,
    );
  }
  if (entry.modelID !== built.modelID) {
    throw new Error(
      `${configuration?.path ?? "the configuration"} names ${model} ${entry.modelID} on the wire under the ${provider} entry, ` +
        `while the profile was built under ${built.modelID}, the catalog's; a build lays no configuration, so no profile stands under that id`,
    );
  }
  if (!isDeepStrictEqual(entry.body, built.body)) {
    throw new Error(
      `${configuration?.path ?? "the configuration"} overlays the request body of ${model} under the ${provider} entry, ` +
        `while the profile was built under the catalog's body; a build lays no configuration, so no profile stands under that body`,
    );
  }

  return entry;
}

/** The `<provider>/<model>[#variant]` a laid configuration pins as its `model`, read as the vendor reads a model reference (schema/model.ts Model.Ref.parse). */
export interface PinnedModel {
  readonly spelled: string;
  readonly providerID: string;
  readonly id: string;
}

/**
 * The model the configuration file at `file` pins, the one env() writes before a turn.
 *
 * @throws {Error} the file pins no model reference
 */
export function pinnedModel(file: string): PinnedModel {
  const { model } = JSON.parse(readFileSync(file, "utf8")) as { readonly model?: unknown };
  if (typeof model !== "string") {
    throw new Error(`${file} pins no <provider>/<model>; env() writes it before a turn`);
  }
  const reference = Ref.parse(model);

  return { spelled: model, providerID: reference.providerID, id: reference.id };
}

/** Whether the launcher can launch under `provider`: the catalog carries its row (the canonical one where the configuration names it), or the configuration names the entry. */
export function launchable(provider: string, configuration: Configuration | undefined): boolean {
  const configured = configuration?.providers[provider];
  if (configured !== undefined) return true;

  return registeredRows().has(provider);
}
