// The body is spelled by @opencode/ai 2.7.0's own request compiler, the one the harness runs, over the canonical
// messages render.ts builds, the profile's prompt and tools, and the live body's options; measured byte-equal to
// every fenced live request of the three families at 2.6.7 and, at 2.7.0, to the probe's under the probe name and
// one string per family. The compiler is reached as the package's changelog directs since 2.7.0 dropped its
// `testing` export: the request runs under a transport that keeps the body and ends the run, so nothing is sent
// and no network path exists. derive.ts hands the compile the live body it cloned and the messages it chose, and
// parses the body that comes back.

import { isDeepStrictEqual } from "node:util";
import { ProviderID, ToolDefinition } from "@opencode/ai";
import type { Model as AIModel } from "@opencode/ai/effect";
import { AI, ai } from "@opencode/ai/effect";
import { model as anthropicModel } from "@opencode/ai/providers/anthropic";
import { model as responsesModel } from "@opencode/ai/providers/openai/responses";
import { model as compatibleModel } from "@opencode/ai/providers/openai-compatible";
import { model as compatibleResponsesModel } from "@opencode/ai/providers/openai-compatible/responses";
import { mergeHeaders } from "@opencode/core/aisdk-native";
import type { Info as ModelInfo } from "@opencode/core/model";
import { SessionAffinity } from "@opencode/core/session/affinity";
import { Settings as ProviderSettings } from "@opencode/schema/provider";
import { Session } from "@opencode/schema/session";
import { SessionFork } from "@opencode/schema/session-fork";
import { getInUnsafe } from "@thi.ng/paths";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { HttpClient, HttpTraceContext, UrlParams } from "effect/http";
import { mapValues, omit } from "es-toolkit";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type {
  DialectName,
  Head,
  Message,
  Params,
  Request,
  SystemBlock,
} from "../../../request/records.ts";
import { fieldPath, isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { RECORD_KEYS } from "../../contract/walk/walk.ts";
import { COPILOT_PROVIDER, PACKAGES, type ProviderEntry } from "../harness/provider.ts";
import { refusal } from "../harness/records.ts";
import { sessionIdOf } from "../session/write.ts";
import type { Route } from "./layout.ts";
import type { Built } from "./render.ts";

// The headers 2.6.7 names a session in (measured under the probe name; session/model-request.ts): the session's own
// id in one, in three the session the provider's cache follows (session/affinity.ts), and the project's id in one;
// the derive fills each with the writer's own id, where the probe's head carries it. Under the github-copilot entry
// the integration's request hook adds a fourth carrying the same affinity (GithubCopilotPlugin, `X-Interaction-Id`).
const BETA_HEADER = "anthropic-beta";
const SESSION_HEADER = "x-opencode-session-id";
const AFFINITY_HEADERS = [
  "x-session-affinity",
  "x-session-id",
  "x-opencode-session",
  "x-interaction-id",
];
const PROJECT_HEADER = "x-opencode-project";
// The two headers the copilot plug-in's request hook sets from the body (plugin/provider/github-copilot.ts
// applyHeaders, requestMetadata): who initiated the step, escalated to `agent` by the body and never back, and
// whether the body carries an image.
const INITIATOR_HEADER = "x-initiator";
const VISION_HEADER = "copilot-vision-request";
const AGENT_INITIATOR = "agent";
const USER_INITIATOR = "user";
// The fork columns as session/info.ts reads them: the source a session id, the boundary JSON text, a null or empty
// one no fork; a column outside its grammar refuses the record by path.
const FORK_SOURCE_PATH = fieldPath(...RECORD_KEYS, "fork_session_id");
const NOT_SESSION_ID = "the column is no session id: one opening with ses";
const FORK_BOUNDARY_PATH = fieldPath(...RECORD_KEYS, "fork_boundary");
const NOT_BOUNDARY =
  "the column is no fork boundary: JSON null, or {type: before | through, messageID}";
const decodeSessionId = Schema.decodeUnknownOption(Session.ID);
const decodeBoundary = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(SessionFork.Boundary)),
);
const sessionId = Schema.decodeUnknownSync(Session.ID);
// The Responses body names the session in `prompt_cache_key`, as 2.7.0 spells its affinity (session/affinity.ts,
// model-request.ts): a child's parent, else the fork source's id where the session row keeps one, else the
// session's own, a `ses_` id of 64 lowercase hex digits without its prefix; the compiler cuts the key to its length
// (protocols/shared.ts).
const PROMPT_CACHE_KEY = "prompt_cache_key";
const AFFINITY_HEX = /^ses_[0-9a-f]{64}$/;
// The connection the compile builds a model on: a placeholder endpoint and key, which the body carries neither of;
// the base's `/v1` is the one the launch gives the anthropic entrypoint (the OpenAI ones carry their own).
const COMPILE_ENDPOINT = "http://127.0.0.1";
const COMPILE_KEY = "verbatim";
const COMPILE_SETTINGS = { baseURL: `${COMPILE_ENDPOINT}/v1`, apiKey: COMPILE_KEY };
// The entrypoints the derive compiles through, by the package a provider entry names: the catalog's anthropic and
// openai rows and the copilot route's three; a package outside them is unmeasured and refused by name.
const COMPILERS: Readonly<
  Record<string, (model: string, settings: CompileSettings) => LanguageModel>
> = {
  [PACKAGES.anthropic]: (model, settings) => anthropicModel(model, settings),
  [PACKAGES.responses]: (model, settings) => responsesModel(model, settings),
  [PACKAGES.compatible]: (model, settings) => compatibleModel(model, settings),
  [PACKAGES.compatibleResponses]: (model, settings) => compatibleResponsesModel(model, settings),
};
// The compatibility words the resolver folds into a model's capabilities and takes out of its compatibility
// (model-resolver.ts CAPABILITY_KEYS), and the explicit cache targets per cache format (ANTHROPIC_TARGETS, QWEN_TARGETS).
const CAPABILITY_KEYS = [
  "supportsPromptCacheKey",
  "streamUsage",
  "supportsEffortUpdates",
  "supportsSystemUpdates",
  "supportsToolUpdates",
  "supportsThinkingBlockBinding",
  "cacheFormat",
] as const;
const ANTHROPIC_TARGETS = ["tools", "system", "messages"] as const;
const QWEN_TARGETS = ["system", "messages"] as const;
// The settings keys the harness reads for itself and keeps from an entrypoint (provider.ts nativeSettings); a row's
// other keys (its `provider` word) go through to the entrypoint, which reads them for the provider's quirks.
const OWN_SETTINGS_KEYS = Object.keys(ProviderSettings.schema.fields);
// The dialect that parses each language API the entrypoints speak, by the name @opencode/ai gives the API.
const API_DIALECTS: Readonly<Record<string, DialectName>> = {
  messages: "anthropic",
  responses: "openai-responses",
  "chat-completions": "openai-chat",
};
// The live body's keys the compiler sets from the request itself, and the lists it builds; every other key is an
// option the compiler must reproduce for the derived body to be the harness's own. The output limit is the derive's
// own (outputLimit), under the field each API spells it by.
const BODY_LISTS = new Set(["model", "messages", "input", "system", "instructions", "tools"]);
const OUTPUT_LIMIT_KEYS = new Set(["max_tokens", "max_output_tokens", "max_completion_tokens"]);
// The defect the compile's transport ends every run with, once the body is kept.
const CAPTURE_END = "the compile's transport keeps the request and ends the run; nothing is sent";
// The one live option the compiler takes from the request rather than the model: the Responses text verbosity.
const TEXT_OPTION = "text";
const VERBOSITY = "verbosity";

/**
 * A live body cloned for a turn kind: parsed by the model's dialect, its prompt regenerated for the placement in
 * the system blocks where the dialect carries one, else in the leading developer messages, as Responses does.
 */
export interface Cloned {
  /** Which live body it is: a user turn's, or the compaction's. */
  readonly kind: "user" | "compact";
  readonly request: Request;
  readonly body: JsonObject;
  readonly head: Head;
  readonly system: readonly SystemBlock[] | undefined;
  readonly prompt: readonly Message[];
  /** The prompt's texts as the marked body carries them, before the regeneration fills the placement's sections in. */
  readonly marked: readonly string[];
}

/** The model the body is compiled for, as the entry's entrypoint builds it. */
export type LanguageModel = AIModel<"language">;
type Capabilities = NonNullable<LanguageModel["capabilities"]>;
type Compatibility = NonNullable<ModelInfo["compatibility"]>;

/** What an entrypoint builds a model under: the compile's endpoint and key, the row's own headers and body where it carries them, and under the index the row's other settings the harness passes on (its `provider` word). */
type CompileSettings = {
  readonly baseURL: string;
  readonly apiKey: string;
  readonly headers?: ModelInfo["headers"];
  readonly body?: ModelInfo["body"];
  readonly [setting: string]: unknown;
};

// The trace context the harness sends with every request, minted as effect's HTTP client mints it (HttpClient.ts):
// a request span under the fiber's current one, spelled by HttpTraceContext.toHeaders. A sampled span under a
// fresh parent is the measured pair, b3 ending in the parent's span id and traceparent in the flags 01; unstable.ts
// sets both aside.
function mintedTrace(): Record<string, string> {
  return Effect.runSync(
    Effect.gen(function* () {
      const turn = yield* Effect.makeSpan("turn");
      const request = yield* Effect.makeSpan("request", { parent: turn, sampled: true });

      return HttpTraceContext.toHeaders(request);
    }),
  );
}

// The session ids the harness names in a head: the session itself, and the one the provider's cache follows,
// `SessionAffinity.get` over the row as session/info.ts reads it (a fork where the record carries
// `fork_session_id` with a decoded `fork_boundary`); a parented root is refused before this.
interface SessionIds {
  readonly session: Session.ID;
  readonly affinity: Session.ID;
}

export function sessionIdsOf(root: TrajectoryWithSteps): SessionIds {
  const session = sessionId(sessionIdOf(root));
  const record = verbatimExtension("trajectory", root.trajectory)?.record;
  const source = forkSource(isJsonObject(record) ? record.fork_session_id : undefined);
  const boundary = forkBoundary(isJsonObject(record) ? record.fork_boundary : undefined);
  const fork = source !== null && boundary !== null ? { sessionID: source, boundary } : undefined;

  return {
    session,
    affinity: SessionAffinity.get({ id: session, ...(fork === undefined ? {} : { fork }) }),
  };
}

// The record's `fork_session_id` column as a session id: null where the column is null or empty, or the document
// carries no record.
function forkSource(column: unknown): Session.ID | null {
  if (column === undefined || column === null || column === "") return null;
  const decoded = decodeSessionId(column);
  if (Option.isNone(decoded)) throw refusal(FORK_SOURCE_PATH, NOT_SESSION_ID);

  return decoded.value;
}

// The record's `fork_boundary` column decoded as the harness decodes it: null where the column is null or the
// document carries no record.
function forkBoundary(column: unknown): SessionFork.Boundary | null {
  if (column === undefined || column === null) return null;
  const decoded = typeof column === "string" ? decodeBoundary(column) : Option.none();
  if (Option.isNone(decoded)) throw refusal(FORK_BOUNDARY_PATH, NOT_BOUNDARY);

  return decoded.value;
}

/** What the compile yields: the body as the package spelled it, the headers its transport set over the request, and the query it sent the request under (the path's own, as the protocol spells it by the model's provider). */
export interface Compiled {
  readonly body: JsonObject;
  readonly headers: Readonly<Record<string, string>>;
  readonly query: string;
}

/**
 * The compile's output as the head and the copilot plug-in's two hooks read it: with the entry it runs under, the API
 * the body is in, the kind of the body sent (a compaction's whichever turn opened it), and the headers the entry's
 * configuration lays (ProviderEntry.headers), which the head gains under their names.
 */
export interface CompiledRequest extends Compiled {
  readonly provider: string;
  readonly api: string;
  readonly kind: Cloned["kind"];
  readonly configured?: Readonly<Record<string, string>>;
}

// The betas follow the body the package compiled (anthropic-messages.ts requiredBetaHeaders: an effort note's
// output_config, a compaction, inline tools, fast mode, the thinking display), so where the head carries the header
// the compile's own value stands; a measured head carries the probe's betas, which a note the probe never sent
// would miss.
function withBetas(
  headers: Record<string, string>,
  request: CompiledRequest | undefined,
): Record<string, string> {
  const betas = request?.headers[BETA_HEADER];
  if (betas === undefined || headers[BETA_HEADER] === undefined) return headers;

  return { ...headers, [BETA_HEADER]: betas };
}

// The headers the entry's configuration lays, under the measured head: a name the head lacks is added with the
// value the compile's transport set under it, since the package lays the entry's headers under its own and the
// harness lays its per-request ones over them (ai route/client.ts prepareRequest, send.ts), so a configured name
// the measured head carries is unmeasured and refused by name. The names are the transport's, lowercase, as the
// recorder keeps them.
function withConfigured(
  headers: Record<string, string>,
  request: CompiledRequest | undefined,
): Record<string, string> {
  if (request?.configured === undefined) return headers;

  const { provider, configured } = request;
  const added = Object.keys(configured).map((key): [string, string] => {
    const name = key.toLowerCase();
    if (headers[name] !== undefined) {
      throw new Error(
        `the ${provider} entry sets the header ${name}, which the measured head carries; what the harness sends under the name is unmeasured; drop it or run --live`,
      );
    }
    const value = request.headers[name];
    if (value === undefined) {
      throw new Error(
        `the compile set no ${name} header under the ${provider} entry, whose configuration lays one`,
      );
    }

    return [name, value];
  });

  return { ...headers, ...Object.fromEntries(added) };
}

// The probe's head with the session's and the project's own ids where the harness names them, a trace context of
// this request's own where it sends one, the betas the compile asks (withBetas) and the headers the entry's
// configuration lays (withConfigured); any other header the probe's head lacks is never added, but for the two the
// copilot plug-in's hooks set from the request itself under its entry (copilotHeaders). The query is the compile's
// where one ran: the protocol spells it by the model's provider (anthropic-messages.ts path: `beta=true` under the
// `anthropic` row alone), so an entry of another name speaking the anthropic package sends none.

export function headOf(
  live: Head,
  ids: SessionIds,
  projectId: string,
  request?: CompiledRequest,
): Head {
  const filled: Record<string, string> = {
    [SESSION_HEADER]: ids.session,
    ...Object.fromEntries(AFFINITY_HEADERS.map((name) => [name, ids.affinity])),
    [PROJECT_HEADER]: projectId,
    ...mintedTrace(),
  };
  const headers = withConfigured(
    withBetas(
      mapValues(live.headers, (value, name) => filled[name] ?? value),
      request,
    ),
    request,
  );

  return {
    query: request?.query ?? live.query,
    headers: request?.provider === COPILOT_PROVIDER ? copilotHeaders(headers, request) : headers,
  };
}

// The copilot plug-in's two request-dependent headers over the head: `x-initiator` is agent where the model.request
// hook sets it (an interaction other than the agent loop: a compaction's request, the turn's own or the one a user
// turn past the ceiling opens with, which session/model-request.ts prepares as the compaction's either way) or
// where the body says so, else the head's own, user where it has none; the vision header is set where the body
// carries an image.
function copilotHeaders(
  headers: Record<string, string>,
  request: CompiledRequest,
): Record<string, string> {
  const metadata = requestMetadata(request.api, request.body);
  const initiator =
    metadata.agent || request.kind === "compact"
      ? AGENT_INITIATOR
      : (headers[INITIATOR_HEADER] ?? USER_INITIATOR);

  return {
    ...headers,
    [INITIATOR_HEADER]: initiator,
    ...(metadata.vision ? { [VISION_HEADER]: "true" } : {}),
  };
}

// What the hook reads off a body (github-copilot.ts requestMetadata at v2.7.0): on Responses the last input item's
// role and an `input_image` in any item's content or output; on Chat the last message's role, a tool message
// before it (tool-result images move into a user message after the tool messages), and an `image_url` part; on
// Messages a last user message of tool results alone, and an `image` part, nested in a tool result or not.
function requestMetadata(api: string, body: JsonObject): { agent: boolean; vision: boolean } {
  const items = (value: unknown): JsonObject[] =>
    Array.isArray(value) ? value.filter(isJsonObject) : [];
  if (Array.isArray(body.input)) {
    const input = items(body.input);
    const last = input.at(-1);

    return {
      agent: last === undefined || last.role !== "user",
      vision: input.some((item) =>
        [item.content, item.output].some((parts) =>
          items(parts).some((part) => part.type === "input_image"),
        ),
      ),
    };
  }
  if (!Array.isArray(body.messages)) return { agent: false, vision: false };

  const messages = items(body.messages);
  const last = messages.at(-1);
  if (api === "chat-completions") {
    const previous = messages.at(-2);

    return {
      agent: last === undefined || last.role !== "user" || previous?.role === "tool",
      vision: messages.some((message) =>
        items(message.content).some((part) => part.type === "image_url"),
      ),
    };
  }

  const content = last === undefined ? [] : items(last.content);

  return {
    agent:
      last === undefined ||
      last.role !== "user" ||
      !content.some((part) => part.type !== "tool_result"),
    vision: messages.some((message) =>
      items(message.content).some(
        (part) =>
          part.type === "image" ||
          (part.type === "tool_result" &&
            items(part.content).some((nested) => nested.type === "image")),
      ),
    ),
  };
}

// The affinity as the harness hands it to the compiler for the cache key (session/model-request.ts): a `ses_` id
// of 64 hex digits goes without its prefix; the compiler cuts the key to 64 characters itself.
export function cacheAffinityOf(affinity: string): string {
  return AFFINITY_HEX.test(affinity) ? affinity.slice(4) : affinity;
}

// The row's compatibility folded into the entrypoint's capabilities as the harness's resolver folds it
// (model-resolver.ts capabilities): the cache format's targets and the prompt-cache affinity, the usage streaming,
// the effort-update and thinking-binding words under reasoning, the system and tool updates; a word present on the
// row lands even unset, as the resolver reads presence.
function foldedCapabilities(
  base: Capabilities | undefined,
  compatibility: Compatibility,
): Capabilities {
  const explicit =
    compatibility.cacheFormat === undefined
      ? {}
      : {
          explicit: {
            targets: compatibility.cacheFormat === "alibaba" ? QWEN_TARGETS : ANTHROPIC_TARGETS,
          },
        };
  const affinity =
    "supportsPromptCacheKey" in compatibility && base?.cache !== false
      ? { affinity: compatibility.supportsPromptCacheKey }
      : {};
  const reasoning = {
    ...("supportsEffortUpdates" in compatibility
      ? { updates: compatibility.supportsEffortUpdates }
      : {}),
    ...("supportsThinkingBlockBinding" in compatibility
      ? { blockBinding: compatibility.supportsThinkingBlockBinding }
      : {}),
  };
  const cache = base?.cache === false ? {} : base?.cache;

  return {
    ...base,
    ...(compatibility.cacheFormat !== undefined || "affinity" in affinity
      ? { cache: { ...cache, ...affinity, ...explicit } }
      : {}),
    ...("streamUsage" in compatibility ? { streamUsage: compatibility.streamUsage } : {}),
    ...(Object.keys(reasoning).length > 0
      ? { reasoning: { ...base?.reasoning, ...reasoning } }
      : {}),
    ...("supportsSystemUpdates" in compatibility
      ? { systemUpdates: compatibility.supportsSystemUpdates }
      : {}),
    ...("supportsToolUpdates" in compatibility
      ? { tools: { ...base?.tools, updates: compatibility.supportsToolUpdates } }
      : {}),
  };
}

// The model as the harness's resolver hands it to the compiler (model-resolver.ts resolveCatalogModel, then
// resolveModel with the `tool_updates` flag off, a release build's default): the provider the entry speaks as
// (`resolved.canonical ?? resolved.providerID`, which the protocols read), the row's compatibility folded into the
// entrypoint's capabilities, the row's freeform tools and temperature, the tool updates taken out again. The
// resolver's own module stays out of src: its import graph carries the harness's run-time package installer and
// the @parcel/watcher native addon, neither of which the Node 24 bundle runs; wire.test.ts holds this fold to it.
function resolvedModel(built: LanguageModel, row: ModelInfo, provider: string): LanguageModel {
  const { compatibility } = row;
  const base =
    compatibility === undefined
      ? built.capabilities
      : foldedCapabilities(built.capabilities, compatibility);
  const { updates: _, ...tools } = { ...base?.tools, freeform: row.capabilities.freeform ?? [] };

  return {
    ...built,
    provider: ProviderID.make(provider),
    capabilities: {
      ...base,
      tools,
      ...(row.capabilities.temperature === undefined
        ? {}
        : { temperature: row.capabilities.temperature }),
    },
    compatibility:
      compatibility === undefined
        ? built.compatibility
        : { ...built.compatibility, ...omit(compatibility, [...CAPABILITY_KEYS]) },
  };
}

/**
 * The model the body is compiled for, as the harness resolves a catalog model (model-resolver.ts
 * loadCatalogPackage, constructPackageModel): the entrypoint the entry's package names, the one the launch writes
 * into the provider entry, builds the entry's wire model (its `modelID`, the listing's or the configuration's, held
 * to the serving row's by builtEntry) under the compile's endpoint with the row's own settings, the entry's body (the
 * listing's under the configuration's, held the same way) and its headers under the configuration's (the harness's
 * own merge), and the row resolves over it (resolvedModel), so the protocols read the row's capabilities, an effort
 * note's replay among them.
 *
 * @throws {Error} the package is not one the derive compiles through
 */
export function languageModelOf(entry: ProviderEntry): LanguageModel {
  const compile = COMPILERS[entry.package];
  if (compile === undefined) {
    throw new Error(
      `the ${entry.id} entry's package ${entry.package} is not one the derive compiles through (${Object.keys(COMPILERS).join(", ")}); its request shape is unmeasured`,
    );
  }

  const row = entry.model;
  const built = compile(entry.modelID, {
    ...omit(row.settings ?? {}, OWN_SETTINGS_KEYS),
    ...COMPILE_SETTINGS,
    headers: mergeHeaders(row.headers, entry.headers),
    body: entry.body,
  });

  return resolvedModel(built, row, entry.canonical ?? entry.id);
}

/**
 * The dialect that parses what the model's entrypoint speaks, read off the API the entrypoint built it on.
 *
 * @throws {Error} the API is one no dialect here parses
 */
export function dialectOf(model: LanguageModel): DialectName {
  const dialect = API_DIALECTS[model.api.name];
  if (dialect === undefined) {
    throw new Error(`the entrypoint speaks ${model.api.name}, which no dialect here parses`);
  }

  return dialect;
}

// The key a model's protocol reads a part's native replay data by (session/model-request.ts): the API's own, else
// the provider's id.
export function metadataKeyOf(model: LanguageModel): string {
  return model.api.metadataKey ?? model.provider;
}

// The free-form field of a custom tool: the one string argument the history's calls of it carry, the field the
// model's text fills and a call replays as the item's input (openai-freeform.ts toRaw); `input` where nothing calls
// it, a name the tool's declaration alone never sends.
function freeformFieldOf(name: string, history: readonly Built[]): string {
  for (const built of history) {
    for (const part of built.message.content) {
      if (part.type !== "tool-call" || part.name !== name || !isJsonObject(part.input)) continue;

      const [field, ...rest] = Object.keys(part.input);
      if (field !== undefined && rest.length === 0 && typeof part.input[field] === "string") {
        return field;
      }
    }
  }

  return "input";
}

/** The schema the compiler declares a custom tool over: its one free-form string field, required (openai-freeform.ts resolve reads the field off it); the estimate counts the same schema (derive.ts toolText). */
export function freeformSchema(field: string): JsonObject {
  return { type: "object", properties: { [field]: { type: "string" } }, required: [field] };
}

// A custom tool's wire format back as the declaration the compiler sends it from (openai-freeform.ts grammar): a
// lark or regex grammar, or free text; any other format is unmeasured.
function freeformOf(name: string, format: JsonValue | undefined, field: string) {
  if (isJsonObject(format)) {
    if (format.type === "text") return { type: "text" as const, field };
    if (format.type === "grammar" && typeof format.definition === "string") {
      if (format.syntax === "lark")
        return { type: "lark" as const, grammar: format.definition, field };
      if (format.syntax === "regex") {
        return { type: "regex" as const, pattern: format.definition, field };
      }
    }
  }

  throw new Error(
    `the live request's custom tool ${name} carries the format ${JSON.stringify(format)}, which the derivation's compile has no declaration for`,
  );
}

// The tools as the compiler takes them: the live body's, a function with its schema, or a custom tool (sent with a
// format in place of parameters, as the compiler sends a tool declaring `freeform` to a model listed with the
// format) with its format back as that declaration over a schema of its one free-form field; a tool of another
// shape is unmeasured.
function toolsOf(live: Cloned, history: readonly Built[]): ToolDefinition[] {
  return (live.request.tools ?? []).map((tool) => {
    if (tool.type === "function") {
      return ToolDefinition.make({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.parameters ?? {},
      });
    }

    const { name, description, format } = tool.body;
    if (tool.body.type !== "custom" || typeof name !== "string") {
      throw new Error(
        `the live request carries a tool of type ${JSON.stringify(tool.body.type)}, which the derivation's compile has no definition for`,
      );
    }

    const field = freeformFieldOf(name, history);
    return ToolDefinition.make({
      name,
      description: typeof description === "string" ? description : "",
      inputSchema: freeformSchema(field),
      freeform: freeformOf(name, format, field),
    });
  });
}

// The prompt's texts as a body carries them: its system blocks, or its leading developer messages under Responses;
// the compiler is handed the regenerated prompt's, the deny refusals judge the marked body's.
export function systemOf(body: Pick<Cloned, "system" | "prompt">): string[] {
  return [...(body.system ?? []).map((block) => block.text), ...textsOf(body.prompt)];
}

// The texts of the given messages' text parts, in order.
function textsOf(messages: readonly Message[]): string[] {
  return messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
  );
}

/** The one request the compile's transport received: its body as the package serialized it, its headers, and the query of the URL it went to. */
interface CapturedRequest {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly query: string;
}

interface Captured {
  request?: CapturedRequest;
}

// The transport the compile runs under: it keeps the first request's body, headers and query and ends the run as a
// defect the compile reads, so no request is ever answered or sent. The body arrives as the bytes the package
// serialized; the headers as its transport prepared them, the betas the body asks for among them; the query as the
// URL carries it, the request's parameters (effect's own field) joined to it.
function capturingTransport(captured: Captured): Layer.Layer<HttpClient.HttpClient> {
  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      const { body } = request;
      if (body._tag !== "Uint8Array") {
        return Effect.die(
          new Error(
            `the compile's transport received a ${body._tag} body; the compiler serializes a request as bytes`,
          ),
        );
      }

      captured.request = {
        body: new TextDecoder().decode(body.body),
        headers: Object.fromEntries(Object.entries(request.headers)),
        query: [new URL(request.url).search.slice(1), UrlParams.toString(request.urlParams)]
          .filter((part) => part !== "")
          .join("&"),
      };

      return Effect.die(new Error(CAPTURE_END));
    }),
  );
}

/**
 * The body as 2.7.0's own compiler spells it for the model: the profile's prompt as the system parts (the live
 * system blocks, or the leading developer messages under Responses), the built messages, the live tools and
 * output limit, the session's affinity, and the Responses text verbosity where the live body carries one. The
 * package runs the request under the capturing transport, synchronously, and the body is what reached it.
 *
 * @throws {Error} the compiler refused the request before any body reached the transport, with its own message;
 *   the live body carries an option the compiler did not reproduce, or the compiler set one the live body lacks:
 *   that option is unmeasured
 */
export function compile(
  live: Cloned,
  model: LanguageModel,
  history: readonly Built[],
  affinity: string,
  maxTokens: number | undefined,
): Compiled {
  const system = systemOf(live).map((text) => ({ type: "text" as const, text }));
  const { params } = live.request;
  const text = params.extras?.[TEXT_OPTION];
  const verbosity = isJsonObject(text) ? text[VERBOSITY] : undefined;
  const captured: Captured = {};
  const exit = Effect.runSyncExit(
    ai
      .generate({
        model,
        system,
        messages: history.map((built) => built.message),
        tools: toolsOf(live, history),
        ...(maxTokens === undefined ? {} : { maxTokens }),
        affinity,
        ...(typeof verbosity === "string" ? { native: { textVerbosity: verbosity } } : {}),
      })
      .pipe(Effect.provide(AI.layerWith(capturingTransport(captured)))),
  );
  if (captured.request === undefined) {
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);

    throw new Error("the compile ran to its end with no request reaching the transport");
  }

  const body = JSON.parse(captured.request.body) as JsonObject;
  assertOptionsMeasured(live.body, body);

  return { body, headers: captured.request.headers, query: captured.request.query };
}

// The top-level options of the live body and the compiled body, the lists, the output limit and the session's own
// key aside, must be the same keys with the same values, nested ones included: an option the model's entry does
// not reproduce, or sets differently, is unmeasured and refused by name.
function assertOptionsMeasured(live: JsonObject, compiled: JsonObject): void {
  const optionKeys = (record: JsonObject) =>
    Object.keys(record).filter(
      (key) => !BODY_LISTS.has(key) && !OUTPUT_LIMIT_KEYS.has(key) && key !== PROMPT_CACHE_KEY,
    );
  const expected = optionKeys(live);
  const got = optionKeys(compiled);
  const missing = expected.filter((key) => !got.includes(key));
  const extra = got.filter((key) => !expected.includes(key));
  const differing = expected.filter(
    (key) => got.includes(key) && !isDeepStrictEqual(live[key], compiled[key]),
  );
  if (missing.length === 0 && extra.length === 0 && differing.length === 0) return;

  throw new Error(
    `the live request's options and the compiled body's differ: the live body carries ${JSON.stringify(missing)} the compile did not set, ` +
      `the compile set ${JSON.stringify(extra)} the live body lacks, and ${JSON.stringify(differing)} differ in value; ` +
      "an option the model's entry does not reproduce is unmeasured",
  );
}

// The request options that switch effort notes off under the entrypoint before any capability is read, carried by
// the row's body and native options, each protocol's its own: under OpenAI's own Responses, context management and
// persistent or pro reasoning (openai-responses.ts supportsEffortUpdates); under Messages, thinking disabled or
// between tools (anthropic-messages.ts isThinkingOff); a compatible host's protocols read the capability alone.
function notesOff(entrypoint: string, model: LanguageModel): boolean {
  const native: unknown = model.options?.native;
  if (entrypoint === PACKAGES.anthropic) {
    const thinking = isJsonObject(native) ? native.thinking : undefined;

    return (
      isJsonObject(thinking) && (thinking.type === "disabled" || thinking.type === "between_tools")
    );
  }
  if (entrypoint !== PACKAGES.responses) return false;
  const body: unknown = model.options?.http?.body;
  const reasoning = isJsonObject(body) ? body.reasoning : undefined;
  const experimental = isJsonObject(native) ? native.experimental : undefined;

  return (
    (isJsonObject(native) && native.contextManagement !== undefined) ||
    (isJsonObject(experimental) && experimental.persistentReasoning !== undefined) ||
    (isJsonObject(native) && native.reasoningMode === "pro") ||
    (isJsonObject(reasoning) && reasoning.mode === "pro")
  );
}

// The effort the live body asks of the model, the request's own (effort-updates.ts resolveEffortUpdates weighs the
// last note against it): the neutral reasoning effort the OpenAI dialects parse, Messages' `output_config.effort`
// among its extras; none where the body carries none.
function liveEffort(dialect: DialectName, params: Params): string | undefined {
  const value =
    dialect === "anthropic"
      ? getInUnsafe(params.extras, ["output_config", "effort"])
      : params.reasoning?.effort;

  return typeof value === "string" ? value : undefined;
}

/**
 * What the protocols read off the compile: the dialect, the model's metadata key, the model as the entry resolves
 * it with the effort the live body asks, and whether Responses leads with the prompt as a developer item, which it
 * does while the joined system text is non-empty (open-responses.ts lowerConversation).
 */
export function routeOf(
  dialect: DialectName,
  model: LanguageModel,
  entry: ProviderEntry,
  key: string,
  live: Cloned,
): Route {
  return {
    dialect,
    key,
    model: {
      id: model.id,
      provider: model.provider,
      baseURL: model.api.baseURL ?? "",
      requireSignature: model.compatibility?.requireSignature,
      systemUpdates: model.capabilities?.systemUpdates,
      effortUpdates: model.capabilities?.reasoning?.updates,
      entrypoint: entry.package,
      effort: liveEffort(dialect, live.request.params),
      notesOff: notesOff(entry.package, model),
    },
    prompt: dialect === "openai-responses" && systemOf(live).join("\n") !== "",
  };
}
