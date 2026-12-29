// The neutral request: the one shape a model call takes between a provider's wire body and the rest of the tool.
// A dialect parses a body into it and renders it back without loss: a key the neutral form has no field for stays
// in the nearest record's `extras`, and render writes the extras first and the neutral fields over them, so a field
// a caller set wins over what the provider sent.

import type { JsonObject } from "../shared/json.ts";

/** Provider keys the neutral fields did not consume, written back under the rendered fields. */
export type Extras = JsonObject;

/** The harness that sent, or will send, the request; callers fill it, dialects leave it as given. */
export interface HarnessId {
  readonly name: string;
  readonly version: string;
}

/**
 * A text block. The provider's `type` key stays in extras because every provider also spells a lone text as a bare
 * string; a text part without extras renders in that bare form when it is the whole content.
 */
export interface TextPart {
  readonly type: "text";
  readonly text: string;
  readonly extras?: Extras;
}

/** The model's call of a tool, with its arguments as the object they encode. */
export interface ToolCallPart {
  readonly type: "tool_call";
  readonly id: string;
  readonly name: string;
  readonly arguments: JsonObject;
  readonly extras?: Extras;
}

/** The result handed back for one tool call; `parts` is absent where the provider's result carried no content. */
export interface ToolResultPart {
  readonly type: "tool_result";
  readonly call_id: string;
  readonly parts?: readonly ResultPart[];
  readonly is_error?: boolean;
  readonly extras?: Extras;
}

/** Where an image's bytes are: inline base64 with its media type, or a URL. */
export type ImageSource =
  | { readonly kind: "base64"; readonly media_type: string; readonly data: string }
  | { readonly kind: "url"; readonly url: string };

/** An image in a message or a tool result. */
export interface ImagePart {
  readonly type: "image";
  readonly source: ImageSource;
  readonly extras?: Extras;
}

/** The model's reasoning, with the provider's signature over it when it gave one. */
export interface ReasoningPart {
  readonly type: "reasoning";
  readonly text: string;
  readonly signature?: string;
  readonly extras?: Extras;
}

/**
 * A provider object the neutral vocabulary has no kind for, carried whole in its position. Where a provider's
 * message has more than one list, `slot` names the wire key of the list the part sat in; absent means the content.
 */
export interface OpaquePart {
  readonly type: "opaque";
  readonly body: JsonObject;
  readonly slot?: string;
}

/** The parts a tool result may hold. */
export type ResultPart = TextPart | ImagePart | OpaquePart;

/** The parts a message may hold. */
export type Part =
  TextPart | ToolCallPart | ToolResultPart | ImagePart | ReasoningPart | OpaquePart;

/** The two sides of a conversation; a provider's other roles ride in a message's extras. */
export type Role = "user" | "assistant";

/** One provider message or item; a turn is a run of same-role messages, which the dialects never merge. */
export interface Message {
  readonly role: Role;
  readonly parts: readonly Part[];
  readonly extras?: Extras;
}

/** One block of the system prompt; `systemText` joins them. */
export interface SystemBlock {
  readonly text: string;
  readonly extras?: Extras;
}

/** A tool the harness defines, with its JSON Schema parameters. */
export interface FunctionTool {
  readonly type: "function";
  readonly name: string;
  readonly description?: string;
  readonly parameters?: JsonObject;
  readonly extras?: Extras;
}

/** A provider-hosted tool the neutral form cannot name, carried whole in its position. */
export interface OpaqueTool {
  readonly type: "opaque";
  readonly body: JsonObject;
}

/** A tool in the request's tool list. */
export type Tool = FunctionTool | OpaqueTool;

/** The reasoning setting in the provider's own unit: an effort level, or a token budget. */
export interface ReasoningParams {
  readonly effort?: string;
  readonly budget_tokens?: number;
  readonly extras?: Extras;
}

/**
 * Sampling and transport settings; `stream` is the flag that asks for server-sent events.
 *
 * `temperature` belongs to the two OpenAI dialects. The Anthropic Messages API (version 2026-10-21) takes no sampling
 * parameters, so its dialect never sets this field and writes nothing from it. A `temperature`, `top_k`, or `top_p`
 * the body carried stays in `extras` and renders back unchanged.
 */
export interface Params {
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly stream?: boolean;
  readonly reasoning?: ReasoningParams;
  readonly extras?: Extras;
}

/**
 * One model call, in the shape every dialect parses into and renders from. Each list is absent where the provider's
 * body had no such key and empty where it had an empty one, so render writes back exactly what was there.
 */
export interface Request {
  readonly harness: HarnessId;
  readonly model: string;
  readonly system?: readonly SystemBlock[];
  readonly tools?: readonly Tool[];
  readonly messages?: readonly Message[];
  readonly params: Params;
}

/** Token counts in the trajectory format's names; input counts every input token, cached ones included. */
export interface Metrics {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  readonly cache_write_tokens: number;
  readonly reasoning_tokens: number;
}

/** A provider wire format by name: the stems of the dialect files beside this one, tied to their files by the map keyed on it. */
export type DialectName = "anthropic" | "openai-responses" | "openai-chat";

/** One provider wire format: its name, where its requests go, and both directions of the body and of usage. */
export interface Dialect<N extends DialectName = DialectName> {
  readonly name: N;
  readonly path: string;
  readonly contentType: string;
  parse(wire: unknown, harness: HarnessId): Request;
  render(request: Request): JsonObject;
  parseUsage(usage: unknown): Metrics;
  renderUsage(metrics: Metrics): JsonObject;
}

/** The record with `extras` attached only when there is something to carry, so equality ignores empty extras. */
export function withExtras<T extends object>(record: T, extras: Extras): T & { extras?: Extras } {
  if (Object.keys(extras).length === 0) return record;

  return { ...record, extras };
}

/** The system prompt as one text, blocks joined by a blank line; empty with no blocks. */
export function systemText(request: Request): string {
  return (request.system ?? []).map((block) => block.text).join("\n\n");
}
