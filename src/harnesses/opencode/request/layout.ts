// The shape @opencode/ai 2.7.0's protocols give the canonical messages on the wire, read rule by rule from its
// sources (tool-history.ts for the results it supplies, protocols/anthropic-messages.ts, open-responses.ts,
// openai-responses.ts and openai-chat.ts for what each message becomes), so every wire message is named by the
// built message it comes from. The content is the compiler's; this is its shape alone, and a shape the compiled
// body does not match is a derive defect, named as such, never a guess from the text.

import { type Message as Canonical, Media } from "@opencode/ai";
import {
  callsOrigin,
  type DialectName,
  type Message,
  type Origin,
  type Part,
} from "../../../request/records.ts";
import { PACKAGES } from "../harness/provider.ts";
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
// A tool change in a replayed window lowers to items whose shape follows the whole request's tool list
// (openai-responses.ts toolChangeLowering, anthropic-messages.ts lowerToolsUpdate); no window the harness writes
// carries one, so the derive declines it by name.
const TOOL_CHANGE =
  "a replayed window carries a system message with a tool change, whose wire items this derive does not predict";
// The models whose Responses route rejects a pending commentary phase after a call (open-responses.ts servedByMeta).
const MUSE_ID = /(?:^|\/)muse-/i;
// A gpt id's major version (openai-responses.ts supportsEffortUpdates).
const GPT_VERSION = /(?:^|\/)gpt-(\d+)(?:\.\d+)?(?:-|$)/i;
// A claude id's family and version (protocols/utils/claude-model.ts claudeVersion).
const CLAUDE_VERSION =
  /(?:^|[./])claude-(?<family>[a-z]+)-(?<major>\d+)(?:[.-](?<minor>\d{1,2}))?(?:$|[-:@])/;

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
interface RouteModel {
  /** The model id as the request names it. */
  readonly id: string;

  /** The provider the entrypoint builds the model under. */
  readonly provider: string;

  /** The base URL the model is called at, empty where the entrypoint sets none. */
  readonly baseURL: string;

  /** The model entry's own word on whether a thinking block needs a signature, where it has one. */
  readonly requireSignature: boolean | undefined;

  /** The model entry's own word on whether it takes a system update natively, where it has one. */
  readonly systemUpdates: boolean | undefined;

  /** The @opencode/ai entrypoint the entry names, whose protocol decides what the entry leaves unsaid. */
  readonly entrypoint: string;

  /** The effort the live body asks of the model, the request's own, which the last effort note must match to replay. */
  readonly effort: string | undefined;

  /** Whether the model's own options switch effort notes off under the entrypoint before any capability is read: pro or persistent reasoning or context management under OpenAI's own Responses, thinking off under Messages. */
  readonly notesOff: boolean;

  /** The model entry's own word on whether it takes an effort note mid-conversation, where it has one. */
  readonly effortUpdates: boolean | undefined;
}

/** The part kinds the dialect's parser gives a wire message, in order; the shape the layout predicts and the compiled body must show. */
type Kind = Part["type"];

/**
 * One wire message as the layout predicts it: the built message's origin, the calls and results it holds, its
 * role, its parts' kinds, and the marks the placement rules read: a system update on the wire, which the dialect
 * reads as a user message, or an effort note, and whether a response ends with a provider-run call.
 */
interface Shaped {
  readonly origin: Origin;
  readonly calls: readonly string[];
  readonly role: Message["role"];
  readonly kinds: readonly Kind[];
  readonly tag?: "system" | "effort";
  readonly endsWithServerCall?: boolean;
}

/** A system message as the compilers read it (effort-updates.ts effortUpdate, tool-updates.ts toolsUpdate, shared.ts systemUpdateText): an effort note alone, a tool change, or a text update. */
type SystemUpdate =
  | { readonly kind: "effort"; readonly effort: unknown }
  | { readonly kind: "tools" }
  | { readonly kind: "text" };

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

function nativeOf(holder: CanonicalPart | Canonical, key: string): NativeOf {
  const native = "native" in holder ? holder.native?.[key] : undefined;

  return native === undefined ? undefined : (native as Record<string, unknown>);
}

function systemUpdateOf(message: Canonical): SystemUpdate {
  const [first] = message.content;
  if (message.content.length === 1 && first?.type === "effort") {
    return { kind: "effort", effort: first.effort };
  }
  if (message.role === "system" && message.tools !== undefined) return { kind: "tools" };

  return { kind: "text" };
}

// Effort notes replay only where the protocol takes them for the model (effort-updates.ts applyEffortUpdates,
// each protocol's supportsEffortUpdates) and while the last one asks what the request asks of its own, the effort
// the live body carries (resolveEffortUpdates); else every note is stripped before the lowering. A kept first note
// makes the compiler ask its previous effort of the request itself, which the options rule (wire.ts
// assertOptionsMeasured) refuses where the compiled options then differ from the live body's, before any shape is
// predicted.
function effortNotesKept(
  history: readonly Built[],
  supported: boolean,
  current: string | undefined,
): boolean {
  if (!supported) return false;

  const last = history.findLast(
    ({ message }) => message.role === "system" && systemUpdateOf(message).kind === "effort",
  );
  const update = last === undefined ? undefined : systemUpdateOf(last.message);

  return update === undefined || (update.kind === "effort" && update.effort === current);
}

// Whether Messages takes an effort note (anthropic-messages.ts supportsEffortUpdates): none with thinking off; else
// the entry's own word, else a claude opus of version 5 or later, or any claude from 5.1.
function takesEffortNotes(model: RouteModel): boolean {
  if (model.notesOff) return false;
  if (model.effortUpdates !== undefined) return model.effortUpdates;

  const match = CLAUDE_VERSION.exec(model.id.toLowerCase())?.groups;
  if (match === undefined) return false;

  const major = Number(match.major);
  const minor = Number(match.minor ?? 0);

  return (match.family === "opus" && major >= 5) || major > 5 || (major === 5 && minor >= 1);
}

// Whether Responses takes an effort note: none under OpenAI's own entrypoint with pro or persistent reasoning or
// context management (openai-responses.ts supportsEffortUpdates, before the entry's word; a pro row's body carries
// the mode); else the entry's own word, the one rule of a compatible host's protocol (open-responses.ts); under
// OpenAI's own entrypoint, else a gpt of version 6 or later.
function takesResponsesEffortNotes(model: RouteModel): boolean {
  if (model.notesOff) return false;
  if (model.effortUpdates !== undefined) return model.effortUpdates;
  if (model.entrypoint !== PACKAGES.responses) return false;
  const match = GPT_VERSION.exec(model.id);

  return match !== null && Number(match[1]) >= 6;
}

// Whether Messages takes a text update natively (anthropic-messages.ts supportsNativeSystemUpdates): the entry's
// own word, else a claude of version 5 or later, or an opus 4.8 or later; any other id, the probe name included, no.
function holdsSystemUpdates(model: RouteModel): boolean {
  if (model.systemUpdates !== undefined) return model.systemUpdates;

  const match = CLAUDE_VERSION.exec(model.id.toLowerCase())?.groups;
  if (match === undefined) return false;

  const major = Number(match.major);
  const minor = Number(match.minor ?? 0);

  return match.family === "opus" && major === 4 ? minor >= 8 : major >= 5;
}

// A text update appended to the user turn (anthropic-messages.ts appendToUserTurn): one more text block on the
// last wire message where that is a user message, one of results included, else a user message of the one block;
// a system update on the wire, which the dialect reads as a user message, is none.
function appendedToUserTurn(out: Shaped[], naming: Naming): void {
  const last = out.at(-1);
  if (last?.role === "user" && last.tag === undefined) {
    out[out.length - 1] = { ...last, kinds: [...last.kinds, "text"] };

    return;
  }
  out.push(shaped(naming, [], "user", ["text"]));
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
 * The history as the compiler normalizes it before any protocol lowers it (route/client.ts, in this order): a
 * running result's final result in its place (foldedResults), then the tool history made whole
 * (withSuppliedResults). The counts stay the history's own; the prediction reads shapes alone.
 */
function normalizedHistory(history: readonly Built[]): Built[] {
  return withSuppliedResults(foldedResults(history));
}

/** The running calls of a history and the first final result each got (async-tools.ts foldResults). */
interface RunningCalls {
  readonly running: Set<string>;
  readonly finals: Map<string, CanonicalPart & { type: "tool-result" }>;
}

function runningCalls(history: readonly Built[]): RunningCalls {
  const running = new Set<string>();
  const finals = new Map<string, CanonicalPart & { type: "tool-result" }>();
  for (const { message } of history) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.running === true) running.add(part.id);
      else if (running.has(part.id) && !finals.has(part.id)) finals.set(part.id, part);
    }
  }

  return { running, finals };
}

// A tool message's results once folded: a running call's first final result where its first running result
// stood, every later result of that call dropped, a call still running keeping its running result as an ordinary
// one.
function foldedContent(
  content: readonly (CanonicalPart & { type: "tool-result" })[],
  calls: RunningCalls,
  placed: Set<string>,
): (CanonicalPart & { type: "tool-result" })[] {
  return content.flatMap((part) => {
    if (!calls.running.has(part.id)) return [part];
    if (placed.has(part.id)) return [];
    placed.add(part.id);
    const { running: _, ...result } = calls.finals.get(part.id) ?? part;

    return [result];
  });
}

// A running result's final result in its place, as the compiler folds them for a route without async tools
// (async-tools.ts foldResults; the entrypoints here declare none): each tool message's results folded
// (foldedContent), a tool message left with no result dropped and the responses it separated joined into one.
function foldedResults(history: readonly Built[]): Built[] {
  const calls = runningCalls(history);
  if (calls.running.size === 0) return [...history];

  const placed = new Set<string>();
  const out: Built[] = [];
  let dropped = false;
  for (const built of history) {
    const { message } = built;
    const previous = out.at(-1);
    if (message.role !== "tool") {
      if (message.role === "assistant" && dropped && previous?.message.role === "assistant") {
        out[out.length - 1] = joined(previous, built);
      } else {
        out.push(built);
      }
      dropped = false;
      continue;
    }
    const content = foldedContent(message.content, calls, placed);
    dropped = content.length === 0;
    if (!dropped) out.push({ ...built, message: { ...message, content } as Canonical });
  }

  return out;
}

// Two responses as one: the first's naming, the counts summed.
function joined(first: Built, second: Built): Built {
  return {
    message: {
      ...first.message,
      content: [...first.message.content, ...second.message.content],
    } as Canonical,
    estimate: first.estimate + second.estimate,
    naming: first.naming,
  };
}

/**
 * The tool history made whole, as the compiler makes it before any protocol (tool-history.ts
 * normalizeToolHistory): before a person's message or a response that follows unanswered local calls, and at the
 * end, one tool message of the compiler's missing results for every pending call, named by the calls' step; a
 * system message between a call and its answer held until every pending call is answered; a tool message with no
 * result dropped. The texts the compiler rewrites (an empty result's note, a result's name taken from its call)
 * change no shape.
 */
function withSuppliedResults(history: readonly Built[]): Built[] {
  const out: Built[] = [];
  const pending = new Map<string, PendingCall>();
  const held: Built[] = [];
  const release = (): void => {
    if (pending.size === 0) out.push(...held.splice(0));
  };
  for (const built of history) {
    const { message } = built;
    if (message.role === "user" || message.role === "assistant") {
      supplyResults(out, pending);
      release();
    }
    if (message.role === "tool") {
      answered(out, built, pending);
      release();
      continue;
    }
    if (message.role === "system" && pending.size > 0) {
      held.push(built);
      continue;
    }
    out.push(built);
    trackCalls(built, pending);
  }
  supplyResults(out, pending);
  release();

  return out;
}

// A tool message where it stands, unless it holds no result; each local result answers its call.
function answered(out: Built[], built: Built, pending: Map<string, PendingCall>): void {
  const { message } = built;
  if (message.role !== "tool") return;
  if (message.content.length > 0) out.push(built);
  for (const part of message.content) {
    if (part.providerExecuted !== true) pending.delete(part.id);
  }
}

// The local calls a response makes, each pending until a result names it.
function trackCalls(built: Built, pending: Map<string, PendingCall>): void {
  const { message, naming } = built;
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

/** The kind a dialect's parser gives a media part on the wire. */
type MediaKind = (part: CanonicalPart & { type: "media" }) => Kind;

// A media under Responses and Chat (open-responses.ts and openai-chat.ts lowerMedia): an image an image part, read
// by its kind (Media.kindOf), anything else a file, video or audio part the dialect reads as opaque.
const inputMediaKind: MediaKind = (part) => (part.media.kind === "image" ? "image" : "opaque");

// A media under Messages (anthropic-messages.ts lowerMedia): an image an image block, read by its kind, unless its
// native data names a provider file, whose file source the dialect reads as opaque; a video, a pdf and a text a
// block the dialect reads as opaque.
function anthropicMediaKind(route: Route): MediaKind {
  return (part) => {
    const fileId = nativeOf(part, route.key)?.file_id;
    const referenced = typeof fileId === "string" && fileId !== "";

    return part.media.kind === "image" && !referenced ? "image" : "opaque";
  };
}

function userKinds(
  parts: readonly CanonicalPart[],
  blankTexts: boolean,
  mediaKind: MediaKind,
): Kind[] {
  return parts.flatMap((part): Kind[] => {
    if (part.type === "text") return blankTexts || part.text.trim() !== "" ? ["text"] : [];

    return part.type === "media" ? [mediaKind(part)] : [];
  });
}

// A person's message as one wire message, or nothing where it has no part the dialect sends.
function userShaped(built: Built, blankTexts: boolean, mediaKind: MediaKind): Shaped | undefined {
  const kinds = userKinds(built.message.content, blankTexts, mediaKind);

  return kinds.length === 0 ? undefined : shaped(built.naming, [], "user", kinds);
}

// Messages (anthropic-messages.ts lowerMessages): a person's message with its non-blank texts and media, skipped
// when empty; a response as one message, a blank text dropped, a reasoning row by the signature rule
// (anthropicReasoning), a local call a tool_use block, a provider-run call or result a server block; skipped when
// empty; results as tool_result blocks appended to a previous user message of tool_result blocks alone, else a
// user message of their own.
function anthropicLayout(history: readonly Built[], route: Route): Shaped[] {
  const out: Shaped[] = [];
  const held: Built[] = [];
  const effortKept = effortNotesKept(history, takesEffortNotes(route.model), route.model.effort);
  const holding = holdsSystemUpdates(route.model);
  // Held text updates go out before the next response and at the end (releaseHeld): as a system message of their
  // texts after a person's message or a response ending in a provider-run call (acceptsNativeSystemAfter), else
  // appended to the user turn.
  const release = (): void => {
    const last = out.findLast((entry) => entry.tag !== "system");
    const native =
      last?.role === "user" || (last?.role === "assistant" && last.endsWithServerCall === true);
    for (const update of held.splice(0)) {
      const texts = Array.from({ length: update.message.content.length }, () => "text" as const);
      if (native) out.push({ ...shaped(update.naming, [], "user", texts), tag: "system" });
      else appendedToUserTurn(out, update.naming);
    }
  };
  for (const built of history) {
    const { message } = built;
    if (message.role === "system") {
      anthropicSystem(out, held, built, { effortKept, holding });
      continue;
    }
    if (message.role === "tool") {
      appendResults(out, built);
      continue;
    }
    if (message.role === "user") {
      const entry = userShaped(built, false, anthropicMediaKind(route));
      if (entry !== undefined) out.push(entry);
      continue;
    }
    const entry = anthropicResponse(built, route);
    if (entry !== undefined) {
      release();
      out.push(entry);
    }
  }
  release();

  return out;
}

// A system message under Messages (anthropic-messages.ts lowerMessages): an effort note a system message of no
// blocks, where notes replay at all; a tool change declined; a text update held where the model takes one
// natively, else appended to the user turn where it stands.
function anthropicSystem(
  out: Shaped[],
  held: Built[],
  built: Built,
  rules: { readonly effortKept: boolean; readonly holding: boolean },
): void {
  const update = systemUpdateOf(built.message);
  if (update.kind === "tools") throw new Error(TOOL_CHANGE);
  if (update.kind === "effort") {
    if (rules.effortKept) out.push({ ...shaped(built.naming, [], "user", []), tag: "system" });

    return;
  }
  if (rules.holding) held.push(built);
  else appendedToUserTurn(out, built.naming);
}

// Results under Messages: appended to a previous user message of tool_result blocks alone, which then holds every
// call of both and is named by their count, else a user message of their own; a system update on the wire, an
// effort note of no blocks included, is no user message (anthropic-messages.ts lowerMessages).
function appendResults(out: Shaped[], built: Built): void {
  const previous = out.at(-1);
  const [entry] = resultsShaped(built, false);
  if (entry === undefined) return;
  const results =
    previous?.role === "user" &&
    previous.tag === undefined &&
    previous.kinds.length > 0 &&
    previous.kinds.every((kind) => kind === "tool_result");
  if (previous !== undefined && results) {
    out[out.length - 1] = shaped(built.naming, [...previous.calls, ...entry.calls], "user", [
      ...previous.kinds,
      ...entry.kinds,
    ]);

    return;
  }
  out.push(entry);
}

// A reasoning row's block under Messages (anthropic-messages.ts lowerMessages): redacted by its data where it has
// no signature; a thinking block with its signature, the part's own encrypted one before the native one, where
// that is non-blank; with an empty one where the text is non-blank and the model needs no signature; else nothing.
function anthropicReasoning(part: CanonicalPart & { type: "reasoning" }, route: Route): Kind[] {
  const native = nativeOf(part, route.key);
  const signature =
    part.encrypted ?? (typeof native?.signature === "string" ? native.signature : undefined);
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

// A response part's blocks under Messages: a non-blank text, a reasoning row by the signature rule, a local call a
// tool_use block, a provider-run call or result and a provider compaction's own part a block the dialect reads as
// opaque, anything else nothing.
function anthropicPartKinds(part: CanonicalPart, route: Route): Kind[] {
  switch (part.type) {
    case "text":
      return part.text.trim() === "" ? [] : ["text"];
    case "reasoning":
      return anthropicReasoning(part, route);
    case "tool-call":
      return [part.providerExecuted ? "opaque" : "tool_call"];
    case "tool-result":
      return part.providerExecuted ? ["opaque"] : [];
    case "compaction":
      return ["opaque"];
    default:
      return [];
  }
}

function anthropicResponse(built: Built, route: Route): Shaped | undefined {
  const { message, naming } = built;
  if (message.role !== "assistant") return undefined;
  // Whether the response ends in a provider-run call is read off its last block on the wire
  // (acceptsNativeSystemAfter), so a part that lowers to nothing, a blank text or an unsigned reasoning row, is
  // passed over.
  const emitted = message.content.filter((part) => anthropicPartKinds(part, route).length > 0);
  const kinds = emitted.flatMap((part) => anthropicPartKinds(part, route));
  if (kinds.length === 0) return undefined;
  const calls = callsIn(
    message.content.filter((part) => part.type === "tool-call" && !part.providerExecuted),
  );
  const tail = emitted.at(-1);

  return {
    ...shaped(naming, calls, "assistant", kinds),
    endsWithServerCall: tail?.type === "tool-call" && tail.providerExecuted === true,
  };
}

// A phase word as Responses reads one (open-responses.ts messagePhase): one of the two words, or null.
function phaseOf(value: unknown): string | null | undefined {
  return value === null || (typeof value === "string" && PHASES.has(value)) ? value : undefined;
}

/** What a response's own native data gives every text of it (open-responses.ts lowerMessages, decodeMessageMetadata): the item id and phase a part without its own falls back to. */
interface Inherited {
  readonly id: string | undefined;
  readonly phase: string | null | undefined;
  readonly rejectsCommentary: boolean;
}

function inheritedOf(message: Canonical, route: Route): Inherited {
  const native = nativeOf(message, route.key);
  const id = native?.itemId;

  return {
    id: typeof id === "string" ? id : undefined,
    phase: phaseOf(native?.phase),
    rejectsCommentary: route.model.provider === "meta" || MUSE_ID.test(route.model.id),
  };
}

/**
 * A text's item id and phase as Responses groups texts by them (open-responses.ts flushText): the part's native
 * id where it has the item id grammar, else the response's own; the part's phase where it is one of the two words
 * or null, else the response's; a commentary phase after a call dropped where the route rejects a pending one.
 */
function textGroup(
  part: CanonicalPart,
  key: string,
  inherited: Inherited,
  calledTool: boolean,
): Omit<TextRun, "count"> {
  const native = nativeOf(part, key);
  const own = phaseOf(native?.phase);
  const declared = own === undefined ? inherited.phase : own;
  const phase =
    calledTool && declared === "commentary" && inherited.rejectsCommentary ? undefined : declared;

  return { id: itemIdOf(native) ?? inherited.id, phase };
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
  const effortKept = effortNotesKept(
    history,
    takesResponsesEffortNotes(route.model),
    route.model.effort,
  );
  for (const built of history) {
    const { message } = built;
    if (message.role === "system") {
      responsesSystem(out, built, effortKept);
      continue;
    }
    if (message.role === "tool") {
      out.push(...resultsShaped(built, true));
      continue;
    }
    if (message.role === "user") {
      const entry = userShaped(built, true, inputMediaKind);
      if (entry !== undefined) out.push(entry);
      continue;
    }
    if (message.role === "assistant") out.push(...responseItems(message, built.naming, route));
  }

  return out;
}

// A system message under Responses (open-responses.ts lowerMessages): an effort note a configuration_update item,
// which the dialect reads as an opaque assistant item, where notes replay at all, a newer note replacing its
// predecessor, which the API rejects beside it; a tool change declined; a text update a developer item of its
// joined texts, which the dialect reads as a user text.
function responsesSystem(out: Shaped[], built: Built, effortKept: boolean): void {
  const update = systemUpdateOf(built.message);
  if (update.kind === "tools") throw new Error(TOOL_CHANGE);
  if (update.kind === "effort") {
    if (!effortKept) return;
    if (out.at(-1)?.tag === "effort") out.pop();
    out.push({ ...shaped(built.naming, [], "assistant", ["opaque"]), tag: "effort" });

    return;
  }
  out.push(shaped(built.naming, [], "user", ["text"]));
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

// The response's items in order: its texts grouped into message items, flushed at every other part; a local call
// marks the texts after it as called.
function responseItems(message: Canonical, naming: Naming, route: Route): Shaped[] {
  const { key } = route;
  const { content } = message;
  const inherited = inheritedOf(message, route);
  const out: Shaped[] = [];
  const emitted: Emitted = { reasoning: new Set(), hosted: new Set() };
  let run: TextRun | undefined;
  let calledTool = false;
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
      const { id, phase } = textGroup(part, key, inherited, calledTool);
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
    if (part.type === "tool-call" && part.providerExecuted !== true) calledTool = true;
  }
  flush();

  return out;
}

// One item of a response that is no text: a reasoning item unless the protocol drops or merges it, a local call's
// function_call item, a provider-run result's own item or user message, a media a user message, a provider
// compaction's own part its encrypted compaction item, which the dialect reads as opaque.
function responseItem(
  part: CanonicalPart,
  naming: Naming,
  key: string,
  emitted: Emitted,
): Shaped | undefined {
  if (part.type === "compaction") return shaped(naming, [], "assistant", ["opaque"]);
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
  if (part.type === "media") return shaped(naming, [], "user", [inputMediaKind(part)]);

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
  // Each content item as Responses lowers it (open-responses.ts lowerToolResultContentItem): a text an input
  // text, a file the asset it names (Media.fromToolFile), an image an input image and any other an input file or
  // video the dialect reads as opaque.
  const kinds: Kind[] =
    part.result.type === "content"
      ? part.result.value.map((entry) => (entry.type === "text" ? "text" : inputFileKind(entry)))
      : ["text"];

  return shaped(naming, [part.id], "user", kinds, 0);
}

/** The files Chat hoists out of tool results, waiting for the user message that carries them (openai-chat.ts pendingAttachments), and the naming of the tool message they came from. */
interface Hoisted {
  readonly kinds: Kind[];
  naming: Naming | undefined;
}

// The files inside a result as Chat hoists them (openai-chat.ts lowerToolMessages, each the asset it names,
// Media.fromToolFile): an image an image part, any other a part the dialect reads as opaque, each but a pdf
// preceded by a text of its name where it has one.
function hoistedKinds(part: CanonicalPart & { type: "tool-result" }): Kind[] {
  if (part.result.type !== "content") return [];

  return part.result.value.flatMap((item): Kind[] => {
    if (item.type !== "file") return [];
    const media = Media.fromToolFile(item);
    const pdf = media.mediaType.toLowerCase() === "application/pdf";
    const named = item.name !== undefined && item.name !== "" && !pdf;

    return [...(named ? ["text" as const] : []), inputFileKind(item)];
  });
}

// The kind a tool file's asset takes as an input item (Media.fromToolFile): an image an image, any other opaque.
function inputFileKind(item: { readonly uri: string; readonly mime: string }): Kind {
  return Media.fromToolFile(item).kind === "image" ? "image" : "opaque";
}

function flushHoisted(out: Shaped[], hoisted: Hoisted): void {
  if (hoisted.kinds.length === 0 || hoisted.naming === undefined) return;
  out.push(shaped(hoisted.naming, [], "user", hoisted.kinds.splice(0)));
}

// Chat (openai-chat.ts lowerMessages): the prompt the system message, outside the messages; a person's message one
// message, its texts one string where nothing else is beside them; a response dropped when every part is reasoning
// or a blank text, else one message whose texts join into one string (none when the join is empty beside calls)
// and whose calls are its tool calls; each result one tool message, the files inside its content hoisted into a
// user message of their own before the next message the protocol sends that is no tool's (flushAttachments).
function chatLayout(history: readonly Built[], route: Route): Shaped[] {
  const out: Shaped[] = [];
  const hoisted: Hoisted = { kinds: [], naming: undefined };
  for (const built of history) {
    const { message } = built;
    if (message.role === "system") {
      chatSystem(out, built, route, hoisted);
      continue;
    }
    if (message.role === "tool") {
      out.push(...resultsShaped(built, true));
      const files = message.content.flatMap(hoistedKinds);
      if (files.length > 0) {
        hoisted.kinds.push(...files);
        hoisted.naming = built.naming;
      }
      continue;
    }
    // A response the protocol drops is passed over before any flush, so hoisted files wait across it.
    const entry = message.role === "user" ? chatUser(built) : chatResponse(built);
    if (entry === undefined) continue;
    flushHoisted(out, hoisted);
    out.push(entry);
  }
  flushHoisted(out, hoisted);

  return out;
}

// A system message under Chat (openai-chat.ts lowerMessages): an effort note nothing, since no Chat route replays
// one (applyEffortUpdates strips them); a tool change declined; a text update a system message of its own, after
// the hoisted files, where the entry takes one natively; else wrapped as user text: one user message with the
// hoisted files where some wait, else folded into a last user string, so one text still, one more block on a last
// user array, else a user message of its own; a tool message on the wire is no user message.
function chatSystem(out: Shaped[], built: Built, route: Route, hoisted: Hoisted): void {
  const update = systemUpdateOf(built.message);
  if (update.kind === "tools") throw new Error(TOOL_CHANGE);
  if (update.kind === "effort") return;
  if (route.model.systemUpdates === true) {
    flushHoisted(out, hoisted);
    out.push({ ...shaped(built.naming, [], "user", ["text"]), tag: "system" });

    return;
  }
  if (hoisted.kinds.length > 0) {
    out.push(shaped(built.naming, [], "user", [...hoisted.kinds.splice(0), "text"]));

    return;
  }
  const last = out.at(-1);
  const user =
    last?.role === "user" &&
    last.tag === undefined &&
    !last.kinds.every((kind) => kind === "tool_result");
  if (last !== undefined && user) {
    const string = last.kinds.length === 1 && last.kinds[0] === "text";
    if (!string) out[out.length - 1] = { ...last, kinds: [...last.kinds, "text"] };

    return;
  }
  out.push(shaped(built.naming, [], "user", ["text"]));
}

// A person's message under Chat (openai-chat.ts lowerUserMessage): one string, so one text, where every part is a
// text, an empty content included; else its parts.
function chatUser(built: Built): Shaped {
  const parts = userKinds(built.message.content, true, inputMediaKind);
  const kinds: Kind[] = parts.every((kind) => kind === "text") ? ["text"] : parts;

  return shaped(built.naming, [], "user", kinds);
}

// A response under Chat (openai-chat.ts lowerMessages, lowerAssistantMessage): dropped when every part is
// reasoning or a blank text, else one message whose text parts, an empty one included, join into one string, none
// where it has no text part beside its calls, and whose calls are its tool calls.
function chatResponse(built: Built): Shaped | undefined {
  const { message, naming } = built;
  if (message.role !== "assistant") return undefined;
  const blank = (part: CanonicalPart) =>
    part.type === "reasoning" || (part.type === "text" && part.text.trim() === "");
  if (message.content.every(blank)) return undefined;
  const texts = message.content.filter((part) => part.type === "text").length;
  const calls = callsIn(message.content.filter((part) => part.type === "tool-call"));
  const kinds: Kind[] = [
    ...(texts === 0 && calls.length > 0 ? [] : ["text" as const]),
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
      return chatLayout(history, route);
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
  const predicted = shapedBy(route, normalizedHistory(history));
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
