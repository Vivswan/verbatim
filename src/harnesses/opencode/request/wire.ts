// The body is spelled by @opencode/ai 2.7.0's own request compiler, the one the harness runs, over the canonical
// messages render.ts builds, the profile's prompt and tools, and the live body's options; measured byte-equal to
// every fenced live request of the three families at 2.6.7 and, at 2.7.0, to the probe's under the probe name and
// one string per family. The compiler is reached as the package's changelog directs since 2.7.0 dropped its
// `testing` export: the request runs under a transport
// that keeps the body and ends the run, so nothing is sent and no network path exists. The compiled body is parsed
// back by the model's dialect into the neutral form, and each message is named by the built message it renders.

import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ToolDefinition } from "@opencode/ai";
import { AI, ai } from "@opencode/ai/effect";
import { model as anthropicModel } from "@opencode/ai/providers/anthropic";
import { model as responsesModel } from "@opencode/ai/providers/openai/responses";
import { model as compatibleModel } from "@opencode/ai/providers/openai-compatible";
import { SessionAffinity } from "@opencode/core/session/affinity";
import { Session } from "@opencode/schema/session";
import { SessionFork } from "@opencode/schema/session-fork";
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { mapValues } from "es-toolkit";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { DialectName, Head, Message, Request, SystemBlock } from "../../../request/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { fieldPath } from "../../contract/paths.ts";
import { RECORD_KEYS } from "../../contract/walk.ts";
import { refusal } from "../harness/records.ts";
import { sessionIdOf } from "../session/write.ts";
import type { Route } from "./layout.ts";
import type { Built } from "./render.ts";

// The fork columns as session/info.ts reads them: the source a session id, the boundary JSON text, a null or empty
// one no fork; a column outside its grammar refuses the record by path.
// The headers 2.6.7 names a session in (measured under the probe name; session/model-request.ts): the session's own
// id in one, in three the session the provider's cache follows (session/affinity.ts), and the project's id in one;
// the derive fills each with the writer's own id, where the probe's head carries it.
const SESSION_HEADER = "x-opencode-session-id";
const AFFINITY_HEADERS = ["x-session-affinity", "x-session-id", "x-opencode-session"];
const PROJECT_HEADER = "x-opencode-project";
// The two trace headers, minted afresh at every request as the harness mints them; the grammar above sets them aside.
const B3_HEADER = "b3";
const TRACEPARENT_HEADER = "traceparent";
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
// model-request.ts): the fork source's id where the session row keeps one, else the session's own, a `ses_` id of
// 64 hex digits without its prefix; the compiler cuts the key to its length (protocols/shared.ts).
const PROMPT_CACHE_KEY = "prompt_cache_key";
const AFFINITY_HEX = /^ses_[0-9a-f]{64}$/;
// The model the body is compiled for runs under the dialect's entrypoint (the launch's provider entry) with a
// placeholder endpoint, its origin with `/v1` as the launch gives every entry, and key, which the body carries neither of.
const COMPILE_ENDPOINT = "http://127.0.0.1";
const COMPILE_KEY = "verbatim";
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
  readonly request: Request;
  readonly body: JsonObject;
  readonly head: Head;
  readonly system: readonly SystemBlock[] | undefined;
  readonly prompt: readonly Message[];
}

/** The model the body is compiled for, as the dialect's entrypoint builds it. */
type LanguageModel = ReturnType<
  typeof anthropicModel | typeof responsesModel | typeof compatibleModel
>;

// A trace context as the harness mints one per request: the trace, the span, and B3's parent span, each random.
// 2.6.7 spells the pair through effect's HttpTraceContext.toHeaders, which takes a tracer's Span and appends the
// parent span to b3 only when that Span has one; the measured form carries the parent on every request, and no
// Span built from minted ids has one, so the two forms are spelled here as measured.
function mintedTrace(): { readonly b3: string; readonly traceparent: string } {
  const trace = randomBytes(16).toString("hex");
  const span = randomBytes(8).toString("hex");
  const parent = randomBytes(8).toString("hex");

  return { b3: `${trace}-${span}-1-${parent}`, traceparent: `00-${trace}-${span}-01` };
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

// The probe's head with the session's and the project's own ids where the harness names them, and a trace context
// of this request's own where it sends one; a header the probe's head lacks is never added.
export function headOf(live: Head, ids: SessionIds, projectId: string): Head {
  const trace = mintedTrace();
  const filled: Record<string, string> = {
    [SESSION_HEADER]: ids.session,
    ...Object.fromEntries(AFFINITY_HEADERS.map((name) => [name, ids.affinity])),
    [PROJECT_HEADER]: projectId,
    [B3_HEADER]: trace.b3,
    [TRACEPARENT_HEADER]: trace.traceparent,
  };

  return {
    query: live.query,
    headers: mapValues(live.headers, (value, name) => filled[name] ?? value),
  };
}

// The affinity as the harness hands it to the compiler for the cache key (session/model-request.ts): a `ses_` id
// of 64 hex digits goes without its prefix; the compiler cuts the key to 64 characters itself.
export function cacheAffinityOf(affinity: string): string {
  return AFFINITY_HEX.test(affinity) ? affinity.slice(4) : affinity;
}

// The model the body is compiled for: the dialect's entrypoint, the one the launch names in the provider entry.
export function languageModelOf(dialect: DialectName, model: string): LanguageModel {
  const settings = { baseURL: `${COMPILE_ENDPOINT}/v1`, apiKey: COMPILE_KEY };
  switch (dialect) {
    case "anthropic":
      return anthropicModel(model, settings);
    case "openai-responses":
      return responsesModel(model, settings);
    case "openai-chat":
      return compatibleModel(model, settings);
  }
}

// The key a model's protocol reads a part's native replay data by (session/model-request.ts): the API's own, else
// the provider's id.
export function metadataKeyOf(model: LanguageModel): string {
  return model.api.metadataKey ?? model.provider;
}

// The tools as the compiler takes them: the live body's, each a function with its schema; a tool of another shape
// is unmeasured.
function toolsOf(live: Cloned): ToolDefinition[] {
  return (live.request.tools ?? []).map((tool) => {
    if (tool.type !== "function") {
      throw new Error(
        `the live request carries a tool of type ${JSON.stringify(tool.type)}, which the derivation's compile has no definition for`,
      );
    }

    return ToolDefinition.make({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.parameters ?? {},
    });
  });
}

// The system texts the compiler is handed: the live system blocks, or the leading developer messages under
// Responses, the regenerated prompt in either.
export function systemOf(live: Cloned): string[] {
  return [...(live.system ?? []).map((block) => block.text), ...promptTexts(live)];
}

// The regenerated prompt's texts where the dialect carries it as leading developer messages.
function promptTexts(live: Cloned): string[] {
  return live.prompt.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
  );
}

/** What the compile's transport received: the request's serialized body, once one reached it. */
interface Captured {
  body?: string;
}

// The transport the compile runs under: it keeps the first request's body and ends the run as a defect the compile
// reads, so no request is ever answered or sent. The body arrives as the bytes the package serialized.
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

      captured.body = new TextDecoder().decode(body.body);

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
): JsonObject {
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
        tools: toolsOf(live),
        ...(maxTokens === undefined ? {} : { maxTokens }),
        affinity,
        ...(typeof verbosity === "string" ? { native: { textVerbosity: verbosity } } : {}),
      })
      .pipe(Effect.provide(AI.layerWith(capturingTransport(captured)))),
  );
  if (captured.body === undefined) {
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);

    throw new Error("the compile ran to its end with no request reaching the transport");
  }

  const body = JSON.parse(captured.body) as JsonObject;
  assertOptionsMeasured(live.body, body);

  return body;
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

// What the protocols read off the compile: the dialect, the model's metadata key, the model as the entrypoint built
// it, and whether Responses leads with the prompt as a developer item, which it does while the joined system text is
// non-empty (open-responses.ts lowerConversation).
export function routeOf(
  dialect: DialectName,
  model: LanguageModel,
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
    },
    prompt: dialect === "openai-responses" && systemOf(live).join("\n") !== "",
  };
}
