// The shape @opencode/ai 2.6.7's protocols give the canonical messages on the wire, read rule by rule from its
// sources (tool-history.ts for the results it supplies, protocols/anthropic-messages.ts, open-responses.ts,
// openai-responses.ts and openai-chat.ts for what each message becomes), so every wire message is named by the
// built message it comes from. The content is the compiler's; this is its shape alone, and a shape the compiled
// body does not match is a derive defect, named as such, never a guess from the text.

import type { Message as Canonical } from "@opencode/ai";
import {
  callsOrigin,
  type DialectName,
  type Message,
  type Origin,
  type Part,
} from "../../../request/records.ts";
import { isHostedItem, PERSISTENT_ITEMS } from "./hosted.ts";
import type { Built, Naming } from "./render.ts";

/** The result the compiler supplies for a call nothing answered (tool-history.ts MISSING_TOOL_RESULT). */
const MISSING_TOOL_RESULT = "Tool result missing";

// The phases a Responses text carries, by which consecutive texts group into one item (open-responses.ts
// MessagePhase).
const PHASES: ReadonlySet<string> = new Set(["commentary", "final_answer"]);

// The providers whose thinking blocks need no signature (anthropic-messages.ts requireThinkingSignature).
const UNSIGNED_PROVIDERS: ReadonlySet<string> = new Set([
  "kimi-for-coding",
  "moonshotai",
  "moonshotai-cn",
]);

// The hosts whose thinking blocks need no signature (anthropic-messages.ts requireThinkingSignature).
const UNSIGNED_HOSTS = [
  "api.kimi.com/coding",
  "api.moonshot.ai/anthropic",
  "api.moonshot.cn/anthropic",
];

/** What the protocols read off the model the body is compiled for and the request around it. */
export interface Route {
  /** The dialect the model's family speaks, which picks the protocol whose shape rules apply. */
  readonly dialect: DialectName;

  /** The key a part's native replay data sits under: the model's metadata key. */
  readonly key: string;

  /** The model as the entrypoint built it, what Messages judges a thinking signature's need by. */
  readonly model: RouteModel;

  /** Whether Responses leads the input with the prompt as a developer item: the joined system text is non-empty. */
  readonly prompt: boolean;
}

/** The model's fields the Messages protocol reads (anthropic-messages.ts requireThinkingSignature). */
export interface RouteModel {
  /** The model id as the request names it. */
  readonly id: string;

  /** The provider the entrypoint builds the model under. */
  readonly provider: string;

  /** The base URL the model is called at, empty where the entrypoint sets none. */
  readonly baseURL: string;

  /** The model entry's own word on whether a thinking block needs a signature, where it has one. */
  readonly requireSignature: boolean | undefined;
}

/** The part kinds the dialect's parser gives a wire message, in order; the shape the layout predicts and the compiled body must show. */
type Kind = Part["type"];

/** One wire message as the layout predicts it: the built message's origin, the calls and results it holds, its role, and its parts' kinds. */
interface Shaped {
  readonly origin: Origin;
  readonly calls: readonly string[];
  readonly role: Message["role"];
  readonly kinds: readonly Kind[];
}

/** A local call no later message answered yet: its tool and the naming of the response that made it. */
interface PendingCall {
  readonly name: string;
  readonly naming: Naming;
}

/** A run of a response's texts Responses groups into one message item: their item id and phase, and how many. */
interface TextRun {
  readonly id: string | undefined;
  readonly phase: string | null | undefined;
  count: number;
}

/** The items a response already emitted, which later parts merge into or drop: reasoning items by id, hosted items by id (open-responses.ts reasoningItems, hostedToolItems). */
interface Emitted {
  readonly reasoning: Set<string>;
  readonly hosted: Set<string>;
}

type CanonicalPart = Canonical["content"][number];
type NativeOf = Record<string, unknown> | undefined;

/** What a built message's wire messages are named by: the origin of a message holding `calls` and `others` other parts, by the built message's naming. */
function originOf(naming: Naming, calls: readonly string[], others: number): Origin {
  return "fixed" in naming ? naming.fixed : callsOrigin(naming.calls, calls, others);
}

/** A wire message of `kinds` holding `calls`, its other parts counted by the difference unless given (a result's content items are the result's own). */
function shaped(
  naming: Naming,
  calls: readonly string[],
  role: Message["role"],
  kinds: readonly Kind[],
  others = kinds.length - calls.length,
): Shaped {
  return { origin: originOf(naming, calls, others), calls, role, kinds };
}

function nativeOf(part: CanonicalPart, key: string): NativeOf {
  const native = "native" in part ? part.native?.[key] : undefined;

  return native === undefined ? undefined : (native as Record<string, unknown>);
}

// A Responses item id the protocol keeps: an underscore after the first character and before the last
// (open-responses.ts itemID).
function itemIdOf(native: NativeOf): string | undefined {
  const id = native?.itemId;
  if (typeof id !== "string") return undefined;
  const separator = id.indexOf("_");

  return separator > 0 && separator < id.length - 1 ? id : undefined;
}

/**
 * The results the compiler supplies before any message that follows unanswered local calls, and at the end, one
 * tool message per gap holding every pending call (tool-history.ts normalizeToolHistory); each is named by the
 * calls' step.
 */
export function withSuppliedResults(history: readonly Built[]): Built[] {
  const out: Built[] = [];
  const pending = new Map<string, PendingCall>();
  for (const built of history) {
    if (built.message.role !== "tool") supplyResults(out, pending);
    out.push(built);
    trackCalls(built, pending);
  }
  supplyResults(out, pending);

  return out;
}

// The calls still pending after a message: a tool message answers the calls its results name, a response adds the
// local calls it makes.
function trackCalls(built: Built, pending: Map<string, PendingCall>): void {
  const { message, naming } = built;
  if (message.role === "tool") {
    for (const part of message.content) pending.delete(part.id);

    return;
  }
  if (message.role !== "assistant") return;
  for (const part of message.content) {
    if (part.type === "tool-call" && part.providerExecuted !== true) {
      pending.set(part.id, { name: part.name, naming });
    }
  }
}

// One tool message of the compiler's missing results for every pending call, pushed where it would stand.
function supplyResults(out: Built[], pending: Map<string, PendingCall>): void {
  const [first] = pending.values();
  if (first === undefined) return;
  out.push({
    message: {
      role: "tool",
      content: [...pending.entries()].map(([id, call]) => ({
        type: "tool-result" as const,
        id,
        name: call.name,
        result: { type: "error" as const, value: MISSING_TOOL_RESULT },
      })),
    } as Canonical,
    estimate: 0,
    naming: first.naming,
  });
  pending.clear();
}

// The ids of the calls and results a run of parts holds.
function callsIn(parts: readonly CanonicalPart[]): string[] {
  return parts.flatMap((part) =>
    part.type === "tool-call" || part.type === "tool-result" ? [part.id] : [],
  );
}

// A tool message's results as wire messages (Messages: one user message of tool_result blocks; Chat and
// Responses: one message per result), each kind a tool_result.
function resultsShaped(built: Built, each: boolean): Shaped[] {
  const results = built.message.content.filter((part) => part.type === "tool-result");
  if (each) {
    return results.map((part) => shaped(built.naming, [part.id], "user", ["tool_result"]));
  }

  return [
    shaped(
      built.naming,
      callsIn(results),
      "user",
      results.map(() => "tool_result" as const),
    ),
  ];
}

function userKinds(parts: readonly CanonicalPart[], blankTexts: boolean): Kind[] {
  return parts.flatMap((part): Kind[] => {
    if (part.type === "text") return blankTexts || part.text.trim() !== "" ? ["text"] : [];
    if (part.type !== "media") return [];

    return [part.media.source.mediaType?.startsWith("image/") ? "image" : "opaque"];
  });
}

// A person's message as one wire message, or nothing where it has no part the dialect sends.
function userShaped(built: Built, blankTexts: boolean): Shaped | undefined {
  const kinds = userKinds(built.message.content, blankTexts);

  return kinds.length === 0 ? undefined : shaped(built.naming, [], "user", kinds);
}

// Messages (anthropic-messages.ts lowerMessages): a person's message with its non-blank texts and media, skipped
// when empty; a response as one message, a blank text dropped, a reasoning row by the signature rule
// (anthropicReasoning), a local call a tool_use block, a provider-run call or result a server block; skipped when
// empty; results as tool_result blocks appended to a previous user message of tool_result blocks alone, else a
// user message of their own.
function anthropicLayout(history: readonly Built[], route: Route): Shaped[] {
  const out: Shaped[] = [];
  for (const built of history) {
    const { message } = built;
    if (message.role === "tool") {
      appendResults(out, built);
      continue;
    }
    const entry =
      message.role === "user" ? userShaped(built, false) : anthropicResponse(built, route);
    if (entry !== undefined) out.push(entry);
  }

  return out;
}

// Results under Messages: appended to a previous user message of tool_result blocks alone, which then holds every
// call of both and is named by their count, else a user message of their own.
function appendResults(out: Shaped[], built: Built): void {
  const previous = out.at(-1);
  const [entry] = resultsShaped(built, false);
  if (entry === undefined) return;
  if (previous?.role === "user" && previous.kinds.every((kind) => kind === "tool_result")) {
    out[out.length - 1] = shaped(built.naming, [...previous.calls, ...entry.calls], "user", [
      ...previous.kinds,
      ...entry.kinds,
    ]);

    return;
  }
  out.push(entry);
}

// A reasoning row's block under Messages (anthropic-messages.ts lowerMessages): redacted by its data where it has
// no signature; a thinking block with its signature where that is non-blank; with an empty one where the text is
// non-blank and the model needs no signature; else nothing.
function anthropicReasoning(part: CanonicalPart & { type: "reasoning" }, route: Route): Kind[] {
  const native = nativeOf(part, route.key);
  const signature = typeof native?.signature === "string" ? native.signature : undefined;
  if (signature === undefined && typeof native?.redactedData === "string") return ["opaque"];
  if (signature === undefined || signature.trim().length === 0) {
    const unsigned = part.text.trim().length > 0 && !signatureRequired(route.model, signature);

    return unsigned ? ["reasoning"] : [];
  }

  return ["reasoning"];
}

// Whether the model takes a thinking block only with its signature (anthropic-messages.ts
// requireThinkingSignature): the entry's own word where it has one; an empty signature this route streamed goes
// back; the kimi and moonshot, xiaomi mimo, qwen and minimax routes need none.
function signatureRequired(model: RouteModel, signature: string | undefined): boolean {
  if (model.requireSignature !== undefined) return model.requireSignature;
  if (signature === "") return false;
  const provider = model.provider.toLowerCase();
  const id = model.id.toLowerCase();
  const baseURL = model.baseURL.toLowerCase();
  if (UNSIGNED_PROVIDERS.has(provider) || id.startsWith("kimi-")) return false;
  if (UNSIGNED_HOSTS.some((host) => baseURL.includes(host))) return false;
  if (provider.includes("xiaomi") || id.includes("mimo") || baseURL.includes("xiaomimimo.com")) {
    return false;
  }

  return !(id.startsWith("qwen") || id.startsWith("minimax-"));
}

function anthropicResponse(built: Built, route: Route): Shaped | undefined {
  const { message, naming } = built;
  if (message.role !== "assistant") return undefined;
  const kinds = message.content.flatMap((part): Kind[] => {
    if (part.type === "text") return part.text.trim() === "" ? [] : ["text"];
    if (part.type === "reasoning") return anthropicReasoning(part, route);
    if (part.type === "tool-call") return [part.providerExecuted ? "opaque" : "tool_call"];

    return part.type === "tool-result" && part.providerExecuted ? ["opaque"] : [];
  });
  if (kinds.length === 0) return undefined;
  const calls = callsIn(
    message.content.filter((part) => part.type === "tool-call" && !part.providerExecuted),
  );

  return shaped(naming, calls, "assistant", kinds);
}

/** A text's item id and phase as Responses groups texts by them (open-responses.ts flushText): the native id where it has the item id grammar, the phase where it is one of the two words or null. */
function textGroup(part: CanonicalPart, key: string): Omit<TextRun, "count"> {
  const native = nativeOf(part, key);
  const phase = native?.phase;

  return {
    id: itemIdOf(native),
    phase: phase === null || (typeof phase === "string" && PHASES.has(phase)) ? phase : undefined,
  };
}

// Whether a reasoning row renders a Responses item (open-responses.ts lowerReasoning): it needs native data under
// the key, and a summary or an encrypted content; its item id where the id has the grammar.
function reasoningRenders(
  part: CanonicalPart & { type: "reasoning" },
  key: string,
): string | undefined | false {
  const native = nativeOf(part, key);
  if (native === undefined) return false;
  const encrypted = native.reasoningEncryptedContent;
  if (part.text.length === 0 && !(typeof encrypted === "string" && encrypted !== "")) return false;

  return itemIdOf(native);
}

// Responses (open-responses.ts lowerMessages): the prompt one developer item; a person's message one item with
// its texts and media; a response laid out item by item: its texts grouped by item id and phase into message items,
// flushed at every other part, a reasoning row an item unless it lacks native data, has neither summary nor
// encrypted content, or merges into an earlier item of its id, a local call a function_call item, a provider-run
// call nothing, a provider-run result the provider's own item where it is one (hostedShaped), else a user message
// of its content; each result a function_call_output item.
function responsesLayout(history: readonly Built[], route: Route): Shaped[] {
  const out: Shaped[] = prompt(route);
  for (const built of history) {
    const { message } = built;
    if (message.role === "tool") {
      out.push(...resultsShaped(built, true));
      continue;
    }
    if (message.role === "user") {
      const entry = userShaped(built, true);
      if (entry !== undefined) out.push(entry);
      continue;
    }
    if (message.role === "assistant")
      out.push(...responseItems(message.content, built.naming, route.key));
  }

  return out;
}

// The leading developer item Responses carries the prompt as (open-responses.ts lowerConversation).
function prompt(route: Route): Shaped[] {
  return route.prompt
    ? [
        {
          origin: { from: "injected", kind: "system-prompt" },
          calls: [],
          role: "user",
          kinds: ["text"],
        },
      ]
    : [];
}

// The response's items in order: its texts grouped into message items, flushed at every other part.
function responseItems(content: readonly CanonicalPart[], naming: Naming, key: string): Shaped[] {
  const out: Shaped[] = [];
  const emitted: Emitted = { reasoning: new Set(), hosted: new Set() };
  let run: TextRun | undefined;
  const flush = (): void => {
    if (run !== undefined) {
      out.push(
        shaped(
          naming,
          [],
          "assistant",
          Array.from({ length: run.count }, () => "text" as const),
        ),
      );
    }
    run = undefined;
  };
  for (const part of content) {
    if (part.type === "text") {
      const { id, phase } = textGroup(part, key);
      if (run !== undefined && run.id === id && run.phase === phase) {
        run.count += 1;
      } else {
        flush();
        run = { id, phase, count: 1 };
      }
      continue;
    }
    flush();
    const entry = responseItem(part, naming, key, emitted);
    if (entry !== undefined) out.push(entry);
  }
  flush();

  return out;
}

// One item of a response that is no text: a reasoning item unless the protocol drops or merges it, a local call's
// function_call item, a provider-run result's own item or user message, a media a user message.
function responseItem(
  part: CanonicalPart,
  naming: Naming,
  key: string,
  emitted: Emitted,
): Shaped | undefined {
  if (part.type === "reasoning") {
    const id = reasoningRenders(part, key);
    if (id === false || (id !== undefined && emitted.reasoning.has(id))) return undefined;
    if (id !== undefined) emitted.reasoning.add(id);

    return shaped(naming, [], "assistant", ["reasoning"]);
  }
  if (part.type === "tool-call") {
    if (part.providerExecuted === true) return undefined;

    return shaped(naming, [part.id], "assistant", ["tool_call"]);
  }
  if (part.type === "tool-result" && part.providerExecuted === true) {
    return hostedShaped(part, naming, key, emitted.hosted);
  }
  if (part.type === "media") return shaped(naming, [], "user", userKinds([part], true));

  return undefined;
}

// A provider-run result on Responses (open-responses.ts lowerMessages): the provider's own item where the result's
// JSON is a hosted item (hosted.ts) with the result's item id, once per id in a response and never one of the
// persistent items while persistent reasoning is off; else a user message of the result's content items.
function hostedShaped(
  part: CanonicalPart & { type: "tool-result" },
  naming: Naming,
  key: string,
  hosted: Set<string>,
): Shaped | undefined {
  const id = itemIdOf(nativeOf(part, key));
  const item =
    part.result.type === "json" && isHostedItem(part.result.value) ? part.result.value : undefined;
  if (id !== undefined && item?.id === id) {
    if (hosted.has(id)) return undefined;
    hosted.add(id);

    return PERSISTENT_ITEMS.has(item.type)
      ? undefined
      : shaped(naming, [part.id], "assistant", ["opaque"]);
  }
  const kinds: Kind[] =
    part.result.type === "content"
      ? part.result.value.map((entry) => (entry.type === "text" ? "text" : "image"))
      : ["text"];

  return shaped(naming, [part.id], "user", kinds, 0);
}

// Chat (openai-chat.ts lowerMessages): the prompt the system message, outside the messages; a person's message one
// message, its texts one string where nothing else is beside them; a response dropped when every part is reasoning
// or a blank text, else one message whose texts join into one string (none when the join is empty beside calls)
// and whose calls are its tool calls; each result one tool message.
function chatLayout(history: readonly Built[]): Shaped[] {
  const out: Shaped[] = [];
  for (const built of history) {
    const { message } = built;
    if (message.role === "tool") {
      out.push(...resultsShaped(built, true));
      continue;
    }
    const entry = message.role === "user" ? chatUser(built) : chatResponse(built);
    if (entry !== undefined) out.push(entry);
  }

  return out;
}

// A person's message under Chat: its texts one string where nothing else is beside them.
function chatUser(built: Built): Shaped | undefined {
  const parts = userKinds(built.message.content, true);
  if (parts.length === 0) return undefined;
  const kinds: Kind[] = parts.every((kind) => kind === "text") ? ["text"] : parts;

  return shaped(built.naming, [], "user", kinds);
}

// A response under Chat: dropped when every part is reasoning or a blank text, else one message whose texts join
// into one string (none when the join is empty beside calls) and whose calls are its tool calls.
function chatResponse(built: Built): Shaped | undefined {
  const { message, naming } = built;
  if (message.role !== "assistant") return undefined;
  const blank = (part: CanonicalPart) =>
    part.type === "reasoning" || (part.type === "text" && part.text.trim() === "");
  if (message.content.every(blank)) return undefined;
  const joined = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
  const calls = callsIn(message.content.filter((part) => part.type === "tool-call"));
  const kinds: Kind[] = [
    ...(joined === "" && calls.length > 0 ? [] : ["text" as const]),
    ...calls.map(() => "tool_call" as const),
  ];

  return shaped(naming, calls, "assistant", kinds);
}

function shapedBy(route: Route, history: readonly Built[]): Shaped[] {
  switch (route.dialect) {
    case "anthropic":
      return anthropicLayout(history, route);
    case "openai-responses":
      return responsesLayout(history, route);
    case "openai-chat":
      return chatLayout(history);
  }
}

/**
 * The origins of the compiled body's messages, by the shape the route's dialect gives the built messages.
 *
 * @throws {Error} the compiled body's messages do not have the predicted shape: a derive's defect, named with both
 */
export function layoutOrigins(
  route: Route,
  history: readonly Built[],
  parsed: readonly Message[],
): Origin[] {
  const predicted = shapedBy(route, withSuppliedResults(history));
  const actual = parsed.map(
    (message) => `${message.role}:${message.parts.map((part) => part.type).join("+")}`,
  );
  const expected = predicted.map((entry) => `${entry.role}:${entry.kinds.join("+")}`);
  if (actual.join(" ") !== expected.join(" ")) {
    throw new Error(
      `the compiled request's shape is not the one the derive predicts for its messages; compiled [${actual.join(", ")}], predicted [${expected.join(", ")}]`,
    );
  }

  return predicted.map((entry) => entry.origin);
}
