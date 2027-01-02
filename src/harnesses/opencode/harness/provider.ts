// The provider entry a session's model runs under, as OpenCode 2.7.0 resolves it (packages/core/src/provider.ts,
// config/plugin/provider.ts, github-copilot/models.ts): the entry's package and the model's type and input
// modalities from the configuration's entry over the catalog's row, and under the github-copilot entry the route
// its plug-in gives each model when no live listing is at hand. The configuration is parsed and decoded as the
// vendor parses and decodes it; the catalog is the models.dev snapshot the installed @opencode/core carries, the
// one the binary falls back on where no fetched copy is at hand.

import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";
import { mergeHeaders, mergeOverlay, packageName, rewrite } from "@opencode/core/aisdk-native";
import { Plugin33 as ConfigProviderPlugin } from "@opencode/core/chunks/skill-r0djzgzk";
import { Service as ConfigService } from "@opencode/core/config";
import { routeFor } from "@opencode/core/github-copilot/models";
import { resolveTypeDefault, supportsText } from "@opencode/core/model";
import { withVariant } from "@opencode/core/model-resolver";
import type { Snapshot } from "@opencode/core/models-dev";
import { bundled } from "@opencode/core/models-dev/bundled";
import { builtinPackages } from "@opencode/core/provider";
import type { DeepMutable } from "@opencode/core/schema";
import { Selection } from "@opencode/schema/config/model";
import { Info as ConfiguredProvider } from "@opencode/schema/config/provider";
import { ID as ModelID, Info as ModelInfo, Ref, VariantID } from "@opencode/schema/model";
import { ID as ProviderID, Info as ProviderInfo } from "@opencode/schema/provider";
import { setIn } from "@thi.ng/paths";
import { Effect, Schema, Stream } from "effect";
import { attempt, isEqual, mapValues, omit, zip } from "es-toolkit";
// jsonc-parser by its bare name, for the checkout run under node (src/request/translate.ts says why).
import { type ParseError, parse as parseJsonc, printParseErrorCode } from "jsonc-parser";
import { modelNamed } from "../../../atif/document/model.ts";
import type { ModelMetadata } from "../../../atif/document/records.ts";
import { CONNECTION_HEADERS } from "../../../recorder/records.ts";
import { KEY_HEADERS } from "../../../request/records.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { errorCode, within } from "../../../shared/paths.ts";
import { isFileAt, type View } from "../../contract/placement/view.ts";
import type { HomeRoot, SessionDocument } from "../../contract/records/records.ts";
import { trajectoryKeys } from "../../contract/walk/paths.ts";
import { type ProjectConfiguration, substituted, type TokenView } from "../discovery/discovery.ts";
import {
  CONTEXT_LIMIT,
  isProviderId,
  type MessageModel,
  NO_PROVIDER_ID,
  notReference,
  OPENCODE_VERSION,
  OUTPUT_LIMIT,
  PROVIDER_SPELLING,
  referenceOf,
  refusal,
} from "./records.ts";

/** The provider entry a run names none under: the catalog's `anthropic` row, the entry every row of the page was measured under. */
export const OWN_PROVIDER = "anthropic";

/** The one entry whose plug-in routes each model itself (github-copilot/models.ts). */
export const COPILOT_PROVIDER = "github-copilot";

/**
 * The identities the plug-in builds profiles under, which a configured entry is served through by its package: the
 * launcher's own and the declared `openai`; `github-copilot`, declared too, never, since its plug-in's request hooks
 * add headers to its row's requests that an entry of another name does not send (provider.test.ts holds the list
 * to the declaration).
 */
export const PROFILE_IDENTITIES: readonly string[] = [OWN_PROVIDER, "openai"];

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

// The model type a session's request takes, the catalog's word for an unset one.
const CHAT = "chat";

// The input modality the copilot chat route drops.
const PDF = "pdf";

// The model the copilot plug-in disables on its row by a model transform of its own (GithubCopilotPlugin: `enabled =
// false` on github-copilot/gpt-5-chat-latest where the row holds it), which runs before the configuration's model
// transform, so a configured one comes back only under an explicit `disabled: false`.
const COPILOT_DISABLED_MODEL = "gpt-5-chat-latest";

/*
 * The library rule: the effective provider and model rows come from @opencode/core's own fold, the config provider
 * plug-in (config/plugin/provider.ts Plugin: overlayProvider, overlayFields, overlayVariants in its two transforms)
 * run over the user's configuration as the harness runs it, through editor stores with the provider and model
 * services' own creation and rewrite semantics (core provider.ts, model.ts); this module reads the package, the wire
 * id, the body, the headers, the display name, the modalities and the type off the folded row and re-implements
 * none of the fold; the plug-in is imported from the chunk that holds it, since its entrypoint's side-effect imports
 * reach the plug-in host's node hooks, which Bun lacks (chunks.d.ts). Project configuration is the package's own
 * discovery over the placement's view (discovery/discovery.ts projectConfigurations): a file it finds applies. What
 * the fold reads that no request feels, or that the derive cannot render, is the census below: a key outside it is
 * refused by name before the fold runs.
 */

/** The chunk of the installed @opencode/core holding the config provider plug-in, imported in the entrypoint's place (chunks.d.ts); provider.test.ts holds the name to the entrypoint's own import. */
export const CONFIG_PLUGIN_CHUNK = "skill-r0djzgzk";

/** The keys of an opencode.json read at each level: the file's, a provider entry's, its `settings`, a model's, its `capabilities`. */
interface ReadKeys {
  readonly file: readonly string[];
  readonly provider: readonly string[];
  readonly settings: readonly string[];
  readonly model: readonly string[];
  readonly capabilities: readonly string[];
}

/**
 * The keys of an opencode.json the derive renders, level by level: of the keys the vendor's fold reads off the file,
 * an entry, a model and its capabilities (and under `settings` the one key the vendor's rewrite lays in the body),
 * the ones whose effect reaches a derived request; provider.test.ts holds the list, with UNFELT_KEYS, to the fold's
 * own source, so a key the fold starts reading lands only with the lists. Any key outside the census and
 * UNFELT_KEYS is refused by name (refuseUnread), before the fold runs: the
 * harness lays every spelling it knows into its own keys with no diagnostic (config/normalize.ts: the legacy
 * `provider`, `agent` and `mode` maps, `small_model`, `disabled_providers`, `enabled_providers`, `policies`), so the
 * one rule over the keys present closes the class without naming each. A project file the harness's discovery finds
 * it reads after the launcher's pin and this plug-in not at all, so it may set `$schema` alone.
 */
export const CONFIG_READS: ReadKeys = {
  file: ["model", "providers"],
  provider: ["canonical", "package", "settings", "headers", "body", "models"],
  settings: ["extraBody"],
  model: [
    "type",
    "name",
    "modelID",
    "package",
    "settings",
    "headers",
    "body",
    "capabilities",
    "disabled",
    "limit",
  ],
  capabilities: ["input"],
};

/**
 * The keys the derived request carries nothing of, read by nothing here and refused by nothing: the schema pointer,
 * a provider's display name, a model's cost and release date, and its output modalities, which no request carries
 * (the text check is the catalog plug-in's, over the rows it registers); and under `settings` the endpoint and the
 * key, which the launch lays as its own under the fence (the recorder's base, the key's variable) and no body or
 * head carries. A model's `name` is read: the identity block prints it.
 */
export const UNFELT_KEYS: ReadKeys = {
  file: ["$schema"],
  provider: ["name"],
  settings: ["baseURL", "apiKey"],
  model: ["cost", "releaseDate"],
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
 * The launch's own pin, what `env` writes over the user home's file before a run (launch.ts config) beside the user's
 * entries as written: the update and the share off, the agents the harness runs beside the session's (title, summary,
 * compaction) on the pinned selection, the run's entry's base and its credential header naming the launch's key
 * variable, and the pinned model's limits, the derive's window, where the run has one. The derive after a launch
 * reads the file the harness does, so a file of this shape is read as the launch laid it (pinnedFile): the three file
 * keys beyond the read ones are the launch's own, and the entries read as any configuration's (the credential
 * dropped as a key header).
 */
export const PIN = {
  update: "disable",
  share: "disabled",
  agents: ["title", "summary", "compaction"],
  keyVariable: "VERBATIM_API_KEY",
  limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
} as const;

/** What the launch's pin sets beside the read keys (launch.ts config): the update and the share, the agents. */
const PIN_KEYS: ReadKeys = {
  ...READ_KEYS,
  file: [...READ_KEYS.file, "update", "share", "agents"],
};

// The header names the launcher's credential takes under the fence (launch.ts config), which a configuration's
// header never stands in for: dropped from an entry's headers, whatever their case.
const KEY_HEADER_NAMES: ReadonlySet<string> = new Set(KEY_HEADERS);

// The connection fields the recorder keeps from no request (recorder/records.ts), so no measurement covers one a
// configuration lays: refused by name.
const CONNECTION_HEADER_NAMES: ReadonlySet<string> = new Set(CONNECTION_HEADERS);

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

// The configuration a read with none laid folds under: no file and no entries, while the request's model still
// enters the fold as the row the launch pins under its entry (withRow), so a read without a configuration lands
// where the fenced run does (a pinned gpt-5-chat-latest enabled over the copilot plug-in's disable among it).
const NO_CONFIGURATION: Configuration = { path: "no configuration", providers: {}, written: {} };

/** A configured provider entry as the vendor's schema decodes it (schema/config/provider.ts Info). */
type ConfiguredEntry = InstanceType<typeof ConfiguredProvider>;

/**
 * What the wire reads of the harness's configuration: its path, its default model selection, its provider entries
 * as the vendor's schema decodes them, and the same entries as read before the schema (`written`: the file's text,
 * its tokens substituted), which the launch copies into its own file.
 */
export interface Configuration {
  readonly path: string;
  readonly model?: MessageModel;
  readonly providers: Readonly<Record<string, ConfiguredEntry>>;
  readonly written: JsonObject;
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

  /** The model's display name as the fold leaves it (the configured row's, else the listing's, else the id), which the identity block prints on its Name line (plugin/identity.ts). */
  readonly name: string;

  /**
   * The row the entry's requests speak as where the configuration names one (`canonical`, the provider's over the
   * model's own, as the model service hands a model to the resolver): the provider id the resolver puts on the built
   * model (model-resolver.ts `resolved.canonical ?? resolved.providerID`), which the protocols read
   * (anthropic-messages.ts sends the `beta` query under `anthropic` alone); absent, the entry itself.
   */
  readonly canonical?: string;

  /**
   * The headers the configuration lays on the entry and on the model row beyond the listing's own, as the fold's
   * row carries them (a `canonical` source's copied among them, then core provider.ts `mergeHeaders(provider.headers,
   * model.headers)`, a later name replacing an earlier one whatever its case), the credential names (KEY_HEADERS)
   * left out: the launcher fills the key slot under the fence, and no measured head carries a key. Absent where the
   * configuration lays none; a listing's own headers (a speed alias's betas) stay on `model`, measured where a
   * profile stands.
   */
  readonly headers?: Readonly<Record<string, string>>;

  /**
   * The listing the fenced run resolves the model to: the fold's own, the configuration's entries laid over the
   * catalog as the harness lays them (overlaidRows); the compile resolves it as the harness resolves a model (wire.ts
   * languageModelOf).
   */
  readonly model: Listing;
}

/** A row's model, the vendor's own record (schema/model.ts Info), as the catalog lists it or the configuration fold leaves it. */
export type Listing = Snapshot["models"][number];
/** A provider row as the vendor's editor holds it: the provider record and its models by id (core provider.ts Definition). */
export interface Row {
  provider: DeepMutable<Snapshot["info"]>;
  models: Map<string, Listing>;
}

/**
 * A selection resolved on its entry's row (resolveSelection): the selection's id, the configuration with the row
 * laid (withRow), the row, and the id's listing with the variant applied (model-resolver.ts withVariant), the one
 * resolution the entry and identity steps read.
 */
export interface SelectedListing {
  readonly id: string;
  readonly laid: Configuration;
  readonly row: Row;
  readonly found: ModelInfo;
}

/**
 * What an entry makes of a selection (resolveSelection): the resolved listing, or why the selection runs under no
 * request, in the resolution's own words: no such entry (`missing`), or one the entry serves no request from
 * (`unserved`: typed outside chat, disabled, a variant the row lacks).
 */
export type Resolution =
  | { readonly kind: "selected"; readonly selected: SelectedListing }
  | { readonly kind: "missing"; readonly why: string }
  | { readonly kind: "unserved"; readonly why: string };

/** The endpoint a copilot listing's own package advertises to the plug-in's hook, handed to the vendor's route; none leaves the name to decide. */
type Advertised = Parameters<typeof routeFor>[1];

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

// The parse errors of a JSONC text, each named by its code at its offset.
function namedErrors(errors: readonly ParseError[]): string {
  return errors
    .map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`)
    .join(", ");
}

// The user configuration's text parsed as the harness parses a configuration (jsonc-parser, trailing commas
// allowed); a syntax error is refused naming `where` and the errors at their offsets, never read past (the harness
// drops such a file with a warning and runs on without it, config.ts parseInfo; a user configuration dropped is a run
// under none, which this plug-in does not stand for).
function parsedJsonc(where: string, text: string): unknown {
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) throw new Error(`${where} is not JSONC: ${namedErrors(errors)}`);

  return parsed;
}

/** The user home's configuration file as it stands on this host: its path and its text as written. */
interface ConfigurationFile {
  readonly path: string;
  readonly text: string;
}

// The user home's configuration file, read where it stands on this host, or nothing where it is absent.
function configurationFile(userHome: string): ConfigurationFile | undefined {
  const path = join(resolve(userHome), CONFIG_PATH);
  if (!isPresent(path)) return undefined;

  return { path, text: readFileSync(path, "utf8") };
}

/** The view a configuration's `{file:}` tokens read their files through: one view for every token, or the view of each token's family (`tokenViews`). */
export type TokenViews = View | ((index: number, resolved: string) => View);

// `file`'s text with its tokens substituted (discovery.ts substituted) under `environment`, each file token's file
// read through the view `through` gives it.
function substitutedText(
  file: ConfigurationFile,
  userHome: string,
  environment: Readonly<Record<string, string>>,
  through: TokenViews,
): string {
  const viewFor: TokenView = typeof through === "function" ? through : () => through;

  return substituted(resolve(userHome), file.path, file.text, environment, viewFor).text;
}

/**
 * The user home's configuration text with its `{env:}` and `{file:}` tokens substituted, as the harness substitutes
 * every configuration document before the parse, under `environment`, the one the fenced run starts from
 * (launch/environment.ts runEnvironmentOf), each file token's file read through the view `through` gives it;
 * nothing where the file is absent.
 */
export function substitutedConfiguration(
  userHome: string,
  environment: Readonly<Record<string, string>>,
  through: TokenViews,
): string | undefined {
  const file = configurationFile(userHome);

  return file === undefined ? undefined : substitutedText(file, userHome, environment, through);
}

/**
 * The harness's configuration under the user home, read as the launch writes it: JSONC at `CONFIG_PATH`, its
 * `{env:}` and `{file:}` tokens substituted first (`substitutedConfiguration`, each file token's file read through
 * the view `through` gives it), under `environment`, the one the fenced run starts from (launch/environment.ts
 * runEnvironmentOf); parsed as the vendor's loader parses it (jsonc-parser, a trailing comma allowed), held to the
 * keys this plug-in reads (READ_KEYS, or the launch's own pin whole), its `model` and `providers` then decoded by
 * the vendor's own schema (schema/config).
 *
 * @returns nothing where the file is absent
 * @throws {Error} the file is not a JSONC object; it sets a key the derive does not read, at any level, or an entry
 *   under a legacy id the harness renames, named; `model` or a provider entry fails the schema, named by path; the
 *   selection names a provider that is no row of the fold
 */
export function configurationOf(
  userHome: string,
  environment: Readonly<Record<string, string>>,
  through: TokenViews,
): Configuration | undefined {
  const file = configurationFile(userHome);
  if (file === undefined) return undefined;

  const { path, text } = file;
  const parsed = parsedJsonc(path, substitutedText(file, userHome, environment, through));
  if (!isJsonObject(parsed)) throw new Error(`${path} is not a JSONC object`);
  refuseUnread(path, parsed, pinnedFile(text));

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
      model = {
        providerID: selection.providerID,
        id: selection.model,
        ...(selection.variant === undefined ? {} : { variant: selection.variant }),
      };
    } catch (error) {
      throw new Error(`${path}: model: ${schemaWhy(error)}`);
    }
  }

  const configuration: Configuration = {
    path,
    ...(model === undefined ? {} : { model }),
    providers: Object.fromEntries(decoded),
    written: providers,
  };
  // The cache of this file's fold (overlaidRows) hangs off this object.
  // The selection's provider is a row the fold has (a configured entry or a registered catalog row): a legacy id the
  // harness renames (config/normalize.ts, `azure-cognitive-services` to `azure`) is none here, so it is refused by name.
  if (model !== undefined && !overlaidRows(configuration).has(model.providerID)) {
    throw new Error(
      `${path} sets model ${referenceOf(model.providerID, model.id)}, whose provider is no row the derive has: neither a configured entry nor a catalog row the harness registers`,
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

// Whether the file is the launch's own pin (PIN), read off the text as written, before the substitution fills its
// token: the keys the launch alone writes (the update and the share off, the three agents on the selection) and
// the selection's entry or its pinned row carrying a header that names the launch's key variable, which no file of
// the user's names. The launch writes its pin as JSON, so a text that is no JSONC as written (a token standing for
// a value, which the substitution fills) is no pin, never a refusal; the entries themselves are the user's as read
// (launch.ts config) and read as any configuration's.
function pinnedFile(text: string): boolean {
  const errors: ParseError[] = [];
  const written: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !isJsonObject(written)) return false;

  const selection = written.model;
  if (typeof selection !== "string") return false;

  // The selection as the vendor's parser reads a model reference; a text that is none is no pin.
  const [, reference] = attempt(() => Ref.parse(selection));
  const providers = isJsonObject(written.providers) ? written.providers : {};
  const entry = reference === null ? undefined : providers[reference.providerID];
  if (reference === null || !isJsonObject(entry)) return false;

  const models = isJsonObject(entry.models) ? entry.models : {};
  const row = models[reference.id];
  const headers = [entry.headers, isJsonObject(row) ? row.headers : undefined].flatMap((lines) =>
    isJsonObject(lines) ? Object.values(lines) : [],
  );
  const agents = isJsonObject(written.agents) ? written.agents : {};

  return (
    written.update === PIN.update &&
    written.share === PIN.share &&
    headers.some(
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
function refuseUnread(path: string, parsed: JsonObject, pinned: boolean): void {
  const read = pinned ? PIN_KEYS : READ_KEYS;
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

// The endpoint a copilot model's own package advertises to the plug-in's hook: an image model its images route,
// the anthropic package messages, the bare openai package responses, any other none.
function advertisedEndpoint(listing: Listing): Advertised {
  if (listing.type === "image") return "images";
  if (listing.package === PACKAGES.anthropic) return "messages";
  if (listing.package === PACKAGES.openai) return "responses";

  return undefined;
}

// A package specifier as the generated entrypoint it names: the vendor's own normalization (aisdk-native.ts
// packageName: the old scope moved, the `aisdk:` prefix dropped), then the one alias; none, or a specifier outside
// the native entrypoints, is refused by name (the fold rewrote an AI SDK module's name to its native entrypoint already).
function nativePackage(specifier: string | undefined, entry: string): string {
  const named = specifier === undefined ? undefined : packageName(specifier);
  const resolved = named === undefined ? undefined : (PACKAGE_ALIASES[named] ?? named);
  if (resolved === undefined || !resolved.startsWith(PACKAGE_SCOPE)) {
    throw new Error(
      `the ${entry} entry's package ${JSON.stringify(specifier)} is no @opencode/ai provider entrypoint; the wire follows one`,
    );
  }

  return resolved;
}

// The copilot plug-in's hook over its row's own models, which runs before the config plug-in (ProviderPlugins pre
// and post): the vendor's route for the wire id under the endpoint the listing's package advertises, as the hook
// hands it (`routeFor(model.modelID ?? model.id, advertised, url)`), the package of that route, and no pdf on a chat
// route. The route's base URL, and the headers an image route adds, are the connection's, which the launch lays as
// its own (`settings`).
function hooked(listing: Listing): Listing {
  const route = routeFor(listing.modelID, advertisedEndpoint(listing), "");
  const { input } = listing.capabilities;

  return {
    ...listing,
    package: route.package,
    capabilities: {
      ...listing.capabilities,
      input: route.endpoint === CHAT ? input.filter((item) => item !== PDF) : input,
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

// The copilot plug-in's own model transform (GithubCopilotPlugin, registered before the config plug-in's, so it runs
// between the fold's provider phase and its model phase): the row's gpt-5-chat-latest disabled where the row holds it.
function copilotModelTransform(rows: Map<string, Row>): void {
  const row = rows.get(COPILOT_PROVIDER);
  const model = row?.models.get(COPILOT_DISABLED_MODEL);
  if (row === undefined || model === undefined) return;

  row.models.set(COPILOT_DISABLED_MODEL, { ...structuredClone(model), enabled: false });
}

type PluginContext = Parameters<typeof ConfigProviderPlugin.effect>[0];
type ProviderEditor = Parameters<Parameters<PluginContext["provider"]["transform"]>[0]>[0];
type ModelEditor = Parameters<Parameters<PluginContext["model"]["transform"]>[0]>[0];

// The provider service's editor over `rows` (core provider.ts, the records editor the config plug-in's provider
// transform writes through): a missing entry starts empty (schema/provider.ts Info.empty), a missing model from the
// default listing, and every update is rewritten as the editor rewrites it (aisdk-native rewrite: an AI SDK spelling
// to its native entrypoint, `extraBody` into the body); `add` replaces a record with its models indexed by id, the
// last listing of an id standing. The fold itself is the vendor's; this is the store it edits.
function providerEditorOver(rows: Map<string, Row>): ProviderEditor {
  const entry = (id: string): Row => {
    const current = rows.get(id);
    if (current !== undefined) return current;

    const added = emptyRow(id);
    rows.set(id, added);

    return added;
  };
  const editor = {
    list: () => [...rows.values()],
    get: (id: string) => rows.get(id),
    add: (input: { info: Row["provider"]; models: readonly Listing[] }) => {
      rows.set(input.info.id, {
        provider: structuredClone(input.info),
        models: new Map(
          input.models.map((model) => [
            model.id,
            model.providerID === input.info.id ? model : { ...model, providerID: input.info.id },
          ]),
        ),
      });
    },
    update: (id: string, update: (provider: Row["provider"]) => void) => {
      const row = entry(id);
      update(row.provider);
      row.provider.id = ProviderID.make(id);
      rewrite(row.provider, {
        builtins: builtinPackages,
        specifier: row.provider.package,
        providerID: id,
        canonical: row.provider.canonical,
      });
    },
    remove: (id: string) => {
      rows.delete(id);
    },
    models: {
      set: (id: string, models: readonly Listing[]) => {
        entry(id).models = new Map(models.map((model) => [model.id, model]));
      },
      update: (
        providerID: string,
        modelID: string,
        update: (model: DeepMutable<Listing>) => void,
      ) => {
        const row = entry(providerID);
        const model = structuredClone(
          row.models.get(modelID) ?? defaultListing(providerID, modelID),
        ) as DeepMutable<Listing>;
        update(model);
        rewriteModel(row, model, providerID, modelID);
      },
      remove: (providerID: string, modelID: string) => {
        rows.get(providerID)?.models.delete(modelID);
      },
    },
  };

  return editor as unknown as ProviderEditor;
}

// A model the editors wrote: its ids set and the record rewritten as both editors rewrite one (core provider.ts and
// model.ts alike), then stored on its row.
function rewriteModel(
  row: Row,
  model: DeepMutable<Listing>,
  providerID: string,
  modelID: string,
): void {
  model.id = ModelID.make(modelID);
  model.providerID = ProviderID.make(providerID);
  rewrite(model, {
    builtins: builtinPackages,
    specifier: model.package ?? row.provider.package,
    providerID,
    canonical: model.canonical ?? row.provider.canonical,
    modelID: model.modelID ?? modelID,
  });
  row.models.set(modelID, model);
}

// The model service's editor over `rows` (core model.ts, the editor the config plug-in's model transform writes
// through): a read hands out a copy the row keeps, an update of a model no row lists starts from the default
// listing, none creates a provider, and the provider records are the rows as the provider phase left them.
function modelEditorOver(rows: Map<string, Row>): ModelEditor {
  const draft = (providerID: string, modelID: string): DeepMutable<Listing> | undefined => {
    const row = rows.get(providerID);
    const current = row?.models.get(modelID);
    if (row === undefined || current === undefined) return undefined;

    const copy = structuredClone(current) as DeepMutable<Listing>;
    row.models.set(modelID, copy);

    return copy;
  };
  const editor = {
    list: (providerID?: string) =>
      (providerID === undefined ? [...rows.keys()] : [providerID]).flatMap((id) =>
        [...(rows.get(id)?.models.keys() ?? [])].flatMap((modelID) => draft(id, modelID) ?? []),
      ),
    get: draft,
    update: (
      providerID: string,
      modelID: string,
      update: (model: DeepMutable<Listing>) => void,
    ) => {
      const row = rows.get(providerID);
      if (row === undefined) return;

      const model =
        draft(providerID, modelID) ??
        (structuredClone(defaultListing(providerID, modelID)) as DeepMutable<Listing>);
      update(model);
      rewriteModel(row, model, providerID, modelID);
    },
    remove: (providerID: string, modelID: string) => {
      rows.get(providerID)?.models.delete(modelID);
    },
    default: { get: () => undefined, set: () => undefined },
    provider: { list: () => [...rows.values()], get: (providerID: string) => rows.get(providerID) },
  };

  return editor as unknown as ModelEditor;
}

/**
 * The configuration laid over `rows` by the vendor's own fold: the config provider plug-in (config/plugin/provider.ts
 * Plugin) run to completion under a plug-in context answering this one file, the configuration service handing it
 * the file as its one document entry, no event stream, and its two transforms run as they are registered and in
 * the harness's order: the provider phase over the provider editor, the copilot plug-in's own model transform
 * (registered before this plug-in's), then the model phase over the model editor. Its integration transform edits
 * the connection store alone and is not run.
 */
function foldConfiguration(rows: Map<string, Row>, configuration: Configuration): void {
  const entries = [{ type: "document", info: { providers: configuration.providers } }];
  const service = {
    entries: () => Effect.succeed(entries),
  } as unknown as typeof ConfigService.Service;
  const context = {
    event: { subscribe: () => Effect.succeed(Stream.empty) },
    integration: { reload: () => Effect.void, transform: () => Effect.void },
    provider: {
      reload: () => Effect.void,
      transform: (run: (editor: ProviderEditor) => void) =>
        Effect.sync(() => run(providerEditorOver(rows))),
    },
    model: {
      transform: (run: (editor: ModelEditor) => void) =>
        Effect.sync(() => {
          copilotModelTransform(rows);
          run(modelEditorOver(rows));
        }),
    },
  } as unknown as PluginContext;
  Effect.runSync(
    Effect.scoped(ConfigProviderPlugin.effect(context)).pipe(
      Effect.provideService(ConfigService, service),
    ),
  );
}

/**
 * The rows with the configuration laid over them by the vendor's own fold (foldConfiguration), the rows the plug-ins
 * register as its start; the rows alone where no configuration is laid. Cached per configuration read.
 */
function overlaidRows(configuration: Configuration | undefined): ReadonlyMap<string, Row> {
  if (configuration === undefined) return registeredRows();

  const laid = overlaidByConfiguration.get(configuration);
  if (laid !== undefined) return laid;

  const rows = new Map<string, Row>();
  for (const [id, row] of registeredRows()) {
    rows.set(id, { provider: structuredClone(row.provider), models: new Map(row.models) });
  }
  foldConfiguration(rows, configuration);
  overlaidByConfiguration.set(configuration, rows);

  return rows;
}

// A variant of a configuration the derive folds beside the file's own, decoded from the file's own spelling
// (`written`): the request's model as a row of its entry (withRow), or every header key left out (withoutHeaders).
//
// A variant lives for the one read that makes it and is cached nowhere: its fold (overlaidRows) hangs off it and
// goes with it. NO_CONFIGURATION lives as long as the module, so anything kept under it is kept for the process.
function variantOf(
  configuration: Configuration,
  written: (providers: JsonObject) => JsonObject,
): Configuration {
  const providers = written(structuredClone(configuration.written));

  return {
    ...configuration,
    providers: mapValues(providers, (item) => decodeProvider(item)),
    written: providers,
  };
}

/**
 * A model row as the launch pins it (launch.ts config): the row itself, enabled where it says nothing of `disabled`,
 * since the run is for this model and a plug-in's own transform may disable the row's listing (the copilot plug-in's
 * gpt-5-chat-latest), which the configuration's `disabled: false` re-enables (config/plugin/provider.ts); a row
 * disabling itself stays so, refused before any pin is written.
 */
export function pinnedRow(row: JsonObject): JsonObject {
  return { ...row, ...(row.disabled === undefined ? { disabled: false } : {}) };
}

// The configuration with the model `id` as a row of the entry `provider`, as the launch pins it (pinnedRow, the row
// under the bare id): under the file's entry where it names one, under a bare entry where the provider is a catalog
// row the file leaves alone; the file itself where the row already says of `disabled` what the pin would (a provider
// with neither is no entry, which the read refuses).
function withRow(configuration: Configuration, provider: string, id: string): Configuration {
  const written = configuration.written[provider];
  if (!isJsonObject(written) && !registeredRows().has(provider)) return configuration;

  const item = isJsonObject(written) ? written : {};

  const models = isJsonObject(item.models) ? item.models : {};
  const row = models[id];
  if (row !== undefined && (!isJsonObject(row) || row.disabled !== undefined)) return configuration;

  return variantOf(configuration, (providers) => ({
    ...providers,
    [provider]: {
      ...item,
      models: { ...models, [id]: pinnedRow(isJsonObject(row) ? row : {}) },
    },
  }));
}

// The configuration with every `headers` key left out, on entries and rows alike; one that lays none is its own
// baseline, so its fold is read once.
function withoutHeaders(configuration: Configuration): Configuration {
  const laysNone = Object.values(configuration.written).every(
    (item) =>
      !isJsonObject(item) ||
      (item.headers === undefined &&
        Object.values(isJsonObject(item.models) ? item.models : {}).every(
          (row) => !isJsonObject(row) || row.headers === undefined,
        )),
  );
  if (laysNone) return configuration;

  const withoutRowHeaders = (models: JsonObject): JsonObject =>
    mapValues(models, (row) => (isJsonObject(row) ? omit(row, ["headers"]) : row));

  return variantOf(configuration, (providers) =>
    mapValues(providers, (item) => {
      if (!isJsonObject(item)) return item;

      const rest = omit(item, ["headers"]);

      return isJsonObject(rest.models) ? { ...rest, models: withoutRowHeaders(rest.models) } : rest;
    }),
  );
}

// The headers a row's model carries on the wire as the model service merges them (core provider.ts index:
// `mergeHeaders(provider.headers, model.headers)`).
function effectiveHeaders(row: Row, model: string): Readonly<Record<string, string>> | undefined {
  const found = row.models.get(model);

  return mergeHeaders(row.provider.headers, found?.headers);
}

// The headers the configuration lays on `model` under `provider` beyond the listing's own: the fold's effective
// headers less the fold's over the same configuration without its header keys (a `canonical` source's configured
// headers, copied onto the alias with its record, count; a listing's own, a speed alias's betas, do not), the
// credential names left out since the launch fills that slot under the fence; a connection field the recorder keeps
// from no request is refused by name, since no measurement covers it.
function configuredHeaders(
  configuration: Configuration,
  provider: string,
  model: string,
): Readonly<Record<string, string>> | undefined {
  const row = overlaidRows(configuration).get(provider);
  const baseline = overlaidRows(withoutHeaders(configuration)).get(provider);
  const effective = row === undefined ? undefined : effectiveHeaders(row, model);
  if (effective === undefined) return undefined;

  const own = new Map(
    Object.entries(baseline === undefined ? {} : (effectiveHeaders(baseline, model) ?? {})).map(
      ([name, value]) => [name.toLowerCase(), value],
    ),
  );
  const where = `${configuration.path}: providers.${provider}`;
  const configured = Object.entries(effective).filter(
    ([name, value]) => own.get(name.toLowerCase()) !== value,
  );
  const kept = configured.filter(([name]) => !KEY_HEADER_NAMES.has(name.toLowerCase()));
  const framing = kept.filter(([name]) => CONNECTION_HEADER_NAMES.has(name.toLowerCase()));
  if (framing.length > 0) {
    throw new Error(
      `${where} sets the header ${framing.map(([name]) => name).join(", ")}, a connection field the recorder keeps from no request, so no measurement covers it; drop it`,
    );
  }

  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** A project configuration file the harness drops as malformed (config.ts parseInfo): its path as the harness sees it, and its syntax errors at their offsets (which the harness's own warning leaves out). */
export interface DroppedConfiguration {
  readonly path: string;
  readonly errors: string;
}

/**
 * Refuse a project configuration file setting any key but `$schema`: the harness loads the files its own discovery
 * finds over the tree it runs in (config/discovery.ts: the working directory's `opencode.json` or `.jsonc`, its
 * `.opencode` directory's, and every directory's above it, the user home's own roots left out), after the launcher's
 * pin, while this plug-in reads nothing of them, so a key set there (a provider entry, a model, an agent, an
 * instruction file, a policy, a legacy spelling the harness lays into one of these) would stand in the live run
 * alone (READ_KEYS). `files` are that discovery's over the placement's view (discovery.ts projectConfigurations),
 * each named as the harness sees it, their tokens substituted as the harness substitutes them before the parse. A
 * file that is not JSONC the harness drops with a warning in its log and runs on without (config.ts parseInfo), so
 * it is dropped here the same and reported in the return, the file with its syntax errors at their offsets, where
 * the harness's warning names the file alone (`rejected malformed JSON or JSONC document`); the plug-in's
 * `placementNotices` says each to the caller, the derive having no channel of its own.
 *
 * @returns the files dropped as malformed, in the discovery's order
 * @throws {Error} a project file sets a key but `$schema`, named with its path
 */
export function refuseProjectOverrides(
  files: readonly ProjectConfiguration[],
): readonly DroppedConfiguration[] {
  const dropped: DroppedConfiguration[] = [];
  for (const file of files) {
    const errors: ParseError[] = [];
    const parsed: unknown = parseJsonc(file.text, errors, { allowTrailingComma: true });
    if (errors.length > 0) {
      dropped.push({ path: file.path, errors: namedErrors(errors) });
      continue;
    }
    if (!isJsonObject(parsed)) continue;

    const unread = unreadKeys(parsed, PROJECT_READ_KEYS, "");
    if (unread.length > 0) throw unreadRefusal(`the project configuration ${file.path}`, unread);
  }

  return dropped;
}

// Whether a listing is one the harness's model list offers a session: an enabled chat model (model.ts).
function servesChat(found: Listing | undefined): boolean {
  return found?.enabled === true && (found.type ?? CHAT) === CHAT;
}

/**
 * The listing the harness's model list serves `id` under `provider` by, for a run pinned on `pin` (runner/model.ts
 * select reads the list for a stored reference): the fold of the catalog and the configuration with the pin's own
 * row enabled, as the launch pins it, where it lists the id as an enabled chat model; none otherwise. A stored
 * reference off the pin is judged through no pin of its own, since the launch makes none for it.
 */
export function storedListing(
  provider: string,
  id: string,
  configuration: Configuration | undefined,
  pin: MessageModel,
): Listing | undefined {
  const laid = withRow(configuration ?? NO_CONFIGURATION, pin.providerID, pin.id);
  const found = overlaidRows(laid).get(provider)?.models.get(id);

  return servesChat(found) ? found : undefined;
}

/** The resolver's refusal of `variant` on `listing` (model-resolver.ts withVariant), in its own words; none where the row lists it or the name reads as none. */
export function unlistedVariant(listing: Listing, variant: string): string | undefined {
  try {
    Effect.runSync(withVariant(listing, VariantID.make(variant)));

    return undefined;
  } catch (error) {
    return messageOf(error);
  }
}

/**
 * What `provider`'s entry makes of `selection` (selectionOf), resolved once: the row's listing with the variant
 * applied, which the entry and identity steps read, or why the selection runs under no request, in the resolution's
 * own words: no such entry in the configuration or the catalog; a model typed outside chat by the configuration or
 * its listing (an embedding, an image model) or one the configuration disables (model.ts, runner/model.ts leave it
 * out); a variant the row lacks (model-resolver.ts withVariant merges its settings, headers and body over the
 * listing's, `default` naming none, and fails the harness before any request).
 */
export function resolveSelection(
  provider: string,
  selection: MessageModel,
  configuration?: Configuration,
): Resolution {
  const { id, variant } = selection;
  const laid = withRow(configuration ?? NO_CONFIGURATION, provider, id);
  const row = overlaidRows(laid).get(provider);
  if (row === undefined) {
    const where = configuration === undefined ? "no configuration" : configuration.path;

    return {
      kind: "missing",
      why: `no provider entry ${JSON.stringify(provider)}: ${where} names none and the catalog OpenCode ${OPENCODE_VERSION} carries has no such row`,
    };
  }

  const listed = row.models.get(id) ?? defaultListing(provider, id);
  const type = listed.type ?? CHAT;
  if (type !== CHAT) {
    return {
      kind: "unserved",
      why: `${provider}/${id} is typed ${type} there, which no session's request takes`,
    };
  }

  if (!listed.enabled) {
    return {
      kind: "unserved",
      why: `${provider}/${id} is disabled there, which no session's request takes`,
    };
  }

  try {
    const found = Effect.runSync(
      withVariant(listed, variant === undefined ? undefined : VariantID.make(variant)),
    );

    return { kind: "selected", selected: { id, laid, row, found } };
  } catch (error) {
    return { kind: "unserved", why: messageOf(error) };
  }
}

// The entry a resolved selection runs under. A listing with no package of its own takes the row's default for its
// type, as the model service reads it (model.ts resolveTypeDefault: for a chat model the row's package, else the
// openai-compatible entrypoint); the row the requests speak as is the provider's `canonical` over the model's own,
// as the model service hands a model to the resolver (model.ts).
function entryOf(provider: string, selected: SelectedListing): ProviderEntry {
  const { id, laid, row, found } = selected;
  const named =
    found.package ??
    resolveTypeDefault(
      ProviderID.make(provider),
      row.provider,
      row.models.values(),
      found.type ?? CHAT,
    ).package;
  const body = mergeOverlay(row.provider.body, found.body);
  const canonical = row.provider.canonical ?? found.canonical;
  const headers = configuredHeaders(laid, provider, id);

  return {
    id: provider,
    package: nativePackage(named, provider),
    modelID: found.modelID,
    input: found.capabilities.input,
    name: found.name,
    ...(body === undefined ? {} : { body }),
    ...(canonical === undefined ? {} : { canonical }),
    ...(headers === undefined ? {} : { headers }),
    model: found,
  };
}

/**
 * A model string as a selection spells it past its entry, `<id>[#variant]`, read as the harness reads a model
 * reference (schema/model.ts Ref.parse): the id keys the row, the variant is applied from that row's `variants`
 * (providerEntryOf), and the derive compares every stored model to it.
 *
 * @throws {Error} the model is no reference tail, in the vendor's words
 */
export function selectionOf(provider: string, model: string): MessageModel {
  return Ref.parse(referenceOf(provider, model));
}

/**
 * The entry `model` runs under `provider`: the enabled chat listing of the bare id's row with the selection's variant
 * applied, with its package, wire id, modalities, name, body, canonical row and configured headers, each resolved as
 * OpenCode 2.7.0 resolves it (selectionOf, registeredRows, overlaidRows, withRow, withVariant, resolveTypeDefault,
 * configuredHeaders). A model no row lists starts from the vendor's default model (schema/model.ts Info.default).
 *
 * @throws {Error} the model is no reference tail (schema/model.ts Ref.parse), no entry of that id in the
 *   configuration nor the catalog, a model the catalog or the configuration types outside `chat` (an embedding, an
 *   image model) or the configuration's own row disables, a variant the row lacks (the resolver's own refusal), or
 *   a package that is no @opencode/ai entrypoint
 */
export function providerEntryOf(
  provider: string,
  model: string,
  configuration?: Configuration,
): ProviderEntry {
  const resolution = resolveSelection(provider, selectionOf(provider, model), configuration);
  if (resolution.kind !== "selected") throw new Error(resolution.why);

  return entryOf(provider, resolution.selected);
}

/** The homes a fenced run's user home's configuration reads under, as the sandbox lays them, and the environment a run under them starts from (launch/placement.ts fencedStart). */
export interface FencedStart {
  readonly userHome: string;
  readonly home: string;
  readonly environment: Readonly<Record<string, string>>;
}

/**
 * One `{file:}` token of the user home's configuration, in text order (a token on a comment line, which the package
 * leaves, is none): the file it names on this host (`host`, as the package resolves it under the user home and the
 * environment), and where the fenced run reads it, by where the fenced run's package resolves the same token under
 * the homes the sandbox lays and the environment a run under them starts from. `stationary`: at its host spelling
 * (an absolute path, or one through a variable both runs hold equal), which the fenced run reads as spelled, so the
 * derive reads it through the placement's view and the launch binds what that read reached. `laid`: under a laid
 * home, at `path` of `root` (`~`, a relative name, `{env:HOME}`, a home-rooted XDG variable), where the placement
 * lays the host's file, which the derive reads through the home view. `unlaid`: at `fenced`, under no home the
 * fence lays (a home-relative spelling climbing out of the home), which the derive refuses where the host file
 * stands and substitutes the empty string where none does, as the fenced run reads none there.
 */
export type Reference =
  | { readonly host: string; readonly kind: "stationary" }
  | { readonly host: string; readonly kind: "laid"; readonly root: HomeRoot; readonly path: string }
  | { readonly host: string; readonly kind: "unlaid"; readonly fenced: string };

/** Whether a regular file stands at `path` of the view, links followed; a lookup the kernel fails is none. */
export function fileStands(view: View, path: string): boolean {
  try {
    return isFileAt(view, path);
  } catch (cause) {
    if (errorCode(cause) === undefined) throw cause;

    return false;
  }
}

// One token's reference from where the two runs resolve it: the laid user home before the harness home, which the
// default layout puts under it.
function tokenReference(host: string, fenced: string, start: FencedStart): Reference {
  if (fenced === host) return { host, kind: "stationary" };
  for (const root of ["userHome", "home"] as const) {
    if (within(start[root], fenced)) {
      return { host, kind: "laid", root, path: relative(start[root], fenced) };
    }
  }

  return { host, kind: "unlaid", fenced };
}

/**
 * The `{file:}` tokens of the user home's configuration (`Reference`), one per token in text order, as the package's
 * own collector names them (config/variable.ts `references`) in two runs over the file's text, no file read: under
 * this host's user home and `environment`, the one the fenced run starts from, and under the homes the sandbox lays
 * with the environment a run under them starts from (`start`). None where the configuration is absent.
 */
export function configurationReferences(
  userHome: string,
  environment: Readonly<Record<string, string>>,
  start: FencedStart,
): readonly Reference[] {
  const file = configurationFile(userHome);
  if (file === undefined) return [];

  const none = (): undefined => undefined;
  const { references: host } = substituted(
    resolve(userHome),
    file.path,
    file.text,
    environment,
    none,
  );
  const { references: fenced } = substituted(
    start.userHome,
    join(start.userHome, CONFIG_PATH),
    file.text,
    start.environment,
    none,
  );
  if (fenced.length !== host.length) {
    throw new Error(
      `the package named ${host.length} file tokens in ${file.path} on this host and ${fenced.length} under the fenced home`,
    );
  }

  return zip(host, fenced).map(([here, there]) => tokenReference(here, there, start));
}

/**
 * The views the configuration's `{file:}` tokens read their files through, token by token (`configurationOf`): a
 * token the fenced run reads under a laid home, or under none, reads the home's file through `homes`, the home
 * view, which the fence lays from this host's home wherever the home stands (inside the claim included); a
 * stationary one reads through `view`, the placement's, the tree where the claim covers its path and this host
 * elsewhere, where the read is declared for the launch to bind. The package's token must be the one of
 * `references` at its index, else this derive is at fault.
 */
export function tokenViews(
  references: readonly Reference[],
  view: View,
  homes: View,
): (index: number, resolved: string) => View {
  return (index, resolved) => {
    const reference = references[index];
    if (reference === undefined || reference.host !== resolved) {
      throw new Error(
        `the package resolved file token ${index} to ${resolved}, where the collection named ${reference?.host ?? "no token"}`,
      );
    }

    return reference.kind === "stationary" ? view : homes;
  };
}

/**
 * What the entries make of a model string naming no provider (resolveProvider): the one entry serving it; why no
 * one does, in the resolution's own words (no entry lists the id, several do, each named, or the one entry is
 * keyed by a string that is no provider id); or a string that is no reference tail, which names no id to search by.
 */
export type ProviderResolution =
  | { readonly kind: "resolved"; readonly provider: string }
  | { readonly kind: "unresolved"; readonly why: string }
  | { readonly kind: "noReference" };

/**
 * The provider a model string runs under where a document names none (ProviderResolution): the configuration's
 * default selection where it names the id and serves it, else the one configured entry serving it as a chat model
 * (configured on the entry and not disabled, its type the configured one's, else its listing's), else the one
 * catalog row serving it as one.
 */
export function resolveProvider(model: string, configuration?: Configuration): ProviderResolution {
  // The row a selection keys is the bare id's under any entry (selectionOf), the one the candidates are searched by.
  const [, selection] = attempt(() => selectionOf(OWN_PROVIDER, model));
  if (selection === null) return { kind: "noReference" };

  const { id } = selection;
  // What a provider gives the model is the configured model's, else its listing's (providerEntryOf), in either
  // branch, so an entry the configuration types outside chat, or disables, is no candidate through the catalog
  // either, nor through the default selection.
  const entries = configuration?.providers ?? {};
  const rows = overlaidRows(configuration);
  // A row serves the model where it holds it enabled as a chat model: the default selection and a configured entry
  // count through the fold, a catalog row through its listing (Model.default needs an enabled model under a row).
  const serves = (provider: string): boolean => servesChat(rows.get(provider)?.models.get(id));
  const selected = configuration?.model;
  if (selected !== undefined && selected.id === id && serves(selected.providerID)) {
    return { kind: "resolved", provider: selected.providerID };
  }

  const configured = Object.keys(entries).filter(
    (entry) => entries[entry]?.models?.[id] !== undefined && serves(entry),
  );
  const candidates =
    configured.length > 0
      ? configured
      : [...registeredRows().values()]
          .filter((row) => row.models.has(id) && serves(row.provider.id))
          .map((row) => row.provider.id);
  if (candidates.length === 1 && candidates[0] !== undefined) {
    // An entry the configuration keys by a string that is no provider id serves nothing: the selection schema
    // refuses it before any request, so it never enters the resolved document.
    return isProviderId(candidates[0])
      ? { kind: "resolved", provider: candidates[0] }
      : { kind: "unresolved", why: `${JSON.stringify(candidates[0])} ${NO_PROVIDER_ID}` };
  }

  return {
    kind: "unresolved",
    why:
      candidates.length === 0
        ? `no provider entry lists ${JSON.stringify(model)}; name the provider the session runs under ${PROVIDER_SPELLING}`
        : `${candidates.length} provider entries list ${JSON.stringify(model)} (${candidates.join(", ")}); name the one the session runs under ${PROVIDER_SPELLING}`,
  };
}

/**
 * The provider a model record naming none runs under (resolveProvider), its failing outcomes refused at the record
 * `holder`'s fields on this document.
 *
 * @throws {UnwritableDocumentError} `noReference` at the record's `name`; `unresolved`, in the resolution's words,
 *   at its `provider`
 */
export function providerFor(model: string, holder: string, configuration?: Configuration): string {
  const resolution = resolveProvider(model, configuration);
  if (resolution.kind === "noReference") throw notReference(holder, model);
  if (resolution.kind === "unresolved") throw refusal(`${holder}.provider`, resolution.why);

  return resolution.provider;
}

/**
 * The document with every model under a provider: a trajectory's agent model names one, else takes `named`, the
 * provider the request's spelling names (the session runs under it, so its rows do), else the one `providerFor`
 * resolves for its name; where the agent names no model, each agent step's model does the same, since nothing
 * else could lend the step one. An empty name or an empty provider is left for the walk to refuse by its path; a
 * trajectory `reachable` leaves out is left as given. The document itself where no model needs one.
 *
 * @throws as `providerFor`
 */
export function withProvider(
  document: SessionDocument,
  configuration: Configuration | undefined,
  reachable: (index: number) => boolean = () => true,
  named?: string,
): SessionDocument {
  const { trajectory } = document;
  let resolved = false;
  const needs = (model: ModelMetadata | undefined): model is ModelMetadata & { name: string } =>
    model !== undefined && modelNamed(model.name) !== undefined && model.provider === undefined;
  const trajectories = trajectory.trajectories.map((entry, index) => {
    if (!reachable(index)) return entry;

    const keys = trajectoryKeys(trajectory, index);
    const { agent } = entry.trajectory;
    if (needs(agent.model)) {
      resolved = true;
      const holder = fieldPath(...keys, "agent", "model");
      const provider = named ?? providerFor(agent.model.name, holder, configuration);
      const filled = setIn(entry, ["trajectory", "agent", "model", "provider"], provider);

      return filled;
    }
    if (agent.model !== undefined) return entry;

    const steps = entry.steps.map((step, at) => {
      if (step.source !== "agent" || !needs(step.model)) return step;

      resolved = true;
      const holder = fieldPath(...keys, "steps", at, "model");
      const filled = setIn(
        step,
        ["model", "provider"],
        named ?? providerFor(step.model.name, holder, configuration),
      );

      return filled;
    });

    return { ...entry, steps };
  });

  return resolved ? setIn(document, ["trajectory", "trajectories"], trajectories) : document;
}

/** The entry a request or a run goes under, the identity whose profile serves it (servedUnder), and that identity's own resolution of the model (`built`), the one the profile was measured under. */
export interface ServedEntry {
  readonly entry: ProviderEntry;
  readonly under: string;
  readonly built: ProviderEntry;
}

// The identity whose profile serves `entry` (resolved for `model` under `provider`): a catalog row's own name; for
// an entry the configuration alone defines, the profile identity whose catalog route for the model is the entry's
// package, since the package picks the wire and the row's measured head stands for an entry of another name. The
// routes are read under the bare id: an identity whose row lacks the model has no variant of it either, and would
// refuse the selection's before the identity speaking the package is reached.
function identityFor(provider: string, model: string, entry: ProviderEntry, where: string): string {
  if (registeredRows().has(provider)) return provider;

  const routeOf = (identity: string): string => providerEntryOf(identity, entry.model.id).package;
  const speaking = PROFILE_IDENTITIES.find((identity) => routeOf(identity) === entry.package);
  if (speaking !== undefined) return speaking;

  const routes = PROFILE_IDENTITIES.map((identity) => `${identity} (${routeOf(identity)})`);
  throw new Error(
    `the ${provider} entry is ${where}'s alone and speaks ${entry.package} for ${model}, which no profile identity speaks (${routes.join(", ")}); a configured entry is served through the catalog row of its package`,
  );
}

/**
 * The identity whose profile serves the selection `model` spells under `provider`, resolved as `selected`
 * (resolveSelection): a catalog row itself; a configured entry the profile identity (PROFILE_IDENTITIES) whose
 * catalog route for the model is the entry's package.
 *
 * @throws {Error} the entry's package is no @opencode/ai entrypoint; it speaks a package no profile identity speaks;
 *   an identity's own resolution of the model fails as identityFor probes it through providerEntryOf (its catalog
 *   row types the id outside chat)
 */
export function servedUnder(
  provider: string,
  model: string,
  selected: SelectedListing,
  configuration: Configuration | undefined,
): string {
  const entry = entryOf(provider, selected);

  return identityFor(provider, model, entry, configuration?.path ?? "the configuration");
}

/**
 * The entry a request or a run goes under: `providerEntryOf` under the configuration, held to what the catalog's row
 * of the identity serving it (servedUnder) gives the model (its package, its wire id, its body), since a profile is
 * built under that identity with no configuration laid, so no profile stands under another package, id or body;
 * the row's own resolution is the pinned one (withRow), a model a plug-in disables on the row enabled there as the
 * build's pin enables it. The package and the wire id are held under the bare id, the body under the selection.
 *
 * @throws {Error} as `providerEntryOf` (a malformed reference, no such entry, a model the entry serves no request
 *   from, a variant the row lacks) and as `servedUnder`, or the configuration gives the entry another package,
 *   another wire id or another body than the serving row does
 */
export function builtEntry(
  provider: string,
  model: string,
  configuration: Configuration | undefined,
): ServedEntry {
  const entry = providerEntryOf(provider, model, configuration);
  const where = configuration?.path ?? "the configuration";
  const under = identityFor(provider, model, entry, where);
  // The serving row is read under the bare id first: a package or a wire id the configuration moved off the row is
  // refused before the row's variants are asked, which the row's own listing of an alias id would lack.
  const row = providerEntryOf(under, entry.model.id);
  if (entry.package !== row.package) {
    throw new Error(
      `${where} gives the ${provider} entry the package ${entry.package} for ${model}, ` +
        `while the profile was built under ${row.package}, the catalog's; a build lays no configuration, so no profile stands under that package`,
    );
  }
  if (entry.modelID !== row.modelID) {
    throw new Error(
      `${where} names ${model} ${entry.modelID} on the wire under the ${provider} entry, ` +
        `while the profile was built under ${row.modelID}, the catalog's; a build lays no configuration, so no profile stands under that id`,
    );
  }

  const built = providerEntryOf(under, model);
  if (!isDeepStrictEqual(entry.body, built.body)) {
    throw new Error(
      `${where} overlays the request body of ${model} under the ${provider} entry, ` +
        `while the profile was built under the catalog's body; a build lays no configuration, so no profile stands under that body`,
    );
  }

  return { entry, under, built };
}

/** The `<provider>/<model>[#variant]` a laid configuration pins as its `model`, read as the vendor reads a model reference (schema/model.ts Ref.parse) beside the text itself; the variant as spelled, `default` naming none (namedVariant). */
export interface PinnedModel extends MessageModel {
  readonly spelled: string;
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

  return { spelled: model, ...Ref.parse(model) };
}

/** Whether the launcher can launch under `provider`: the catalog carries its row (the canonical one where the configuration names it), or the configuration names the entry. */
export function launchable(provider: string, configuration: Configuration | undefined): boolean {
  const configured = configuration?.providers[provider];
  if (configured !== undefined) return true;

  return registeredRows().has(provider);
}
