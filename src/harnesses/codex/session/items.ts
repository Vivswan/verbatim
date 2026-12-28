// ATIF steps back into Responses API items as Codex stores and sends them. A step read from a rollout keeps each
// item whole; the builder renders the step's parts and actions and holds each against what the reader made of
// the kept item: unchanged since read, the kept bytes go back as they were; changed, a message is rendered anew
// under its id (the status and passthrough that described its old content do not carry over; the kept element of
// an unchanged part goes back as it was), while a reasoning, a call, or an output keeps its keys and only what the
// ATIF names is replaced (a reasoning's lists, a call's name, id, and arguments, an output's id and output); a
// fresh part or action comes from the profile's exemplar of its kind, under an id minted from the thread and the
// item's place, so the writer and the request derivation, and two writes of one document, hand back the same
// items, ids included.

import { isDeepStrictEqual } from "node:util";
import { v5 } from "uuid";
import type { Blobs } from "../../../atif/blobs.ts";
import type {
  Action,
  ActionPart,
  ContentPart,
  DataPart,
  MediaPart,
  ReasoningPart,
  Step,
  TextPart,
} from "../../../atif/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import { compact } from "../../../request/dialects/util.ts";
import {
  type ActionExtension,
  type CompactionExtension,
  type ContextLine,
  type InjectedKind,
  type KeptItem,
  type LineEnvelope,
  type MessageRole,
  PASSTHROUGH_KEY,
  type PartExtension,
  type ResponseItem,
  type StepExtension,
} from "../records.ts";
import { extensionOf, imageSourceOf, injectedKinds, parsedObject } from "./util.ts";

const ITEM_EXEMPLAR = "response_item";
const PARAGRAPH = "\n\n";
const BASE_INSTRUCTIONS: InjectedKind = "base_instructions";
const TEXT_TYPE_BY_ROLE: Readonly<Record<MessageRole, string>> = {
  developer: "input_text",
  user: "input_text",
  assistant: "output_text",
};
const USER_ROLE_KINDS: ReadonlySet<InjectedKind> = new Set(["agents_md", "environment_context"]);
// The reader keeps summary and content inside the kept item (read.ts, reasoningPart) and derives the part's text
// from them; the builder strips all three from a kept item it re-renders so the part alone supplies them.
const REASONING_FIELDS: ReadonlySet<string> = new Set(["summary", "content", "encrypted_content"]);
const OUTPUT_KIND_BY_CALL = {
  function_call: { kind: "function_call_output", prefix: "fco" },
  custom_tool_call: { kind: "custom_tool_call_output", prefix: "ctco" },
} as const;
const TEXT_PART_TYPES: ReadonlySet<string> = new Set(["input_text", "output_text"]);

/**
 * One item built for a step: the item, its line's envelope when it is a kept item, that item's index, and for a
 * call or an output the action's own time, which names its line.
 */
export interface BuiltItem {
  readonly item: JsonObject;
  readonly line?: LineEnvelope;
  readonly kept?: number;
  readonly time?: string;
}

/**
 * A step's items: the response's own, then the outputs of the calls it made, and whether the kept items still
 * stand in their recorded order, so the writer may place them at their recorded ordinals.
 */
export interface StepItems {
  readonly items: readonly BuiltItem[];
  readonly outputs: readonly BuiltItem[];
  readonly retainedOrder: boolean;
}

/** What replaces the history at a compaction, and whether it was built anew or is the kept list as it was. */
export interface ReplacementHistory {
  readonly items: readonly JsonObject[];
  readonly rebuilt: boolean;
}

type MessagePart = TextPart | MediaPart;

type CallKind = keyof typeof OUTPUT_KIND_BY_CALL;

type TextParts = readonly { readonly type: string; readonly text: string }[];

/**
 * The profile's exemplar of one line kind, cloned.
 *
 * @throws {Error} the profile has no exemplar of that kind
 */
export function exemplarOf(profile: Profile, key: string): JsonObject {
  const exemplar = profile.exemplars[key];
  if (exemplar === undefined) {
    throw new Error(
      `the profile of ${profile.harness.name}@${profile.harness.version} has no exemplar "${key}"`,
    );
  }

  return structuredClone(exemplar);
}

function exemplarItem(profile: Profile, key: string): JsonObject {
  const payload = exemplarOf(profile, `${ITEM_EXEMPLAR}.${key}`).payload;
  if (!isJsonObject(payload))
    throw new Error(`exemplar "${ITEM_EXEMPLAR}.${key}" has no payload object`);

  return payload;
}

// A message whose content the ATIF decides: the exemplar's shape for the role without the passthrough (an
// exemplar from a live rollout carries the one that described the exemplar's own content), under the given id.
function renderedMessage(
  profile: Profile,
  role: MessageRole,
  id: string,
  content: readonly JsonValue[],
): JsonObject {
  const { [PASSTHROUGH_KEY]: _passthrough, ...shape } = exemplarItem(profile, `message.${role}`);

  return { ...shape, id, content: [...content] };
}

function isMessagePart(part: ContentPart): part is MessagePart {
  return part.type === "text" || part.type === "image";
}

function isCallKind(type: unknown): type is CallKind {
  return type === "function_call" || type === "custom_tool_call";
}

function indexOf(part: ContentPart): number | undefined {
  return extensionOf<PartExtension>(part)?.item;
}

/**
 * The role the step's message items are written with: by source for the person's and the model's; a system
 * step's is the developer's, except a block the harness wrote with the user role (a kept user item without a
 * retained source, or fresh parts of a user-role block kind), which keeps that role.
 */
export function messageRole(step: Step): MessageRole {
  if (step.source === "agent") return "assistant";
  if (step.source === "user") return "user";

  const items = extensionOf<StepExtension>(step)?.items ?? [];
  const kept = items.find((own) => own.item.type === "message");
  if (kept !== undefined) {
    const harnessUser =
      kept.item.role === "user" && kept.line.metadata.retained_source === undefined;

    return harnessUser ? "user" : "developer";
  }

  const kinds = injectedKinds(step);

  return kinds.some((kind) => kind !== undefined && USER_ROLE_KINDS.has(kind))
    ? "user"
    : "developer";
}

/**
 * Codex keeps the person's messages and its own blocks past the base instructions across a compaction: every
 * item written with the user role (an earlier compaction's summary among them), and a developer item whose every
 * part is such a block, as the file reads it; never the base instructions, whatever role they were given, since
 * Codex sends its own.
 */
export function keptAcrossCompaction(step: Step): boolean {
  // An earlier compaction's summary is a user message in the context, and stays like one.
  if (step.compaction !== undefined) return true;

  const kinds = injectedKinds(step);
  if (kinds.includes(BASE_INSTRUCTIONS)) return false;

  const role = messageRole(step);
  if (role === "user") return true;

  return role === "developer" && kinds.length > 0 && kinds.every((kind) => kind !== undefined);
}

/**
 * The steps a compaction carries forward: of the steps in the context before it (those since the last compaction,
 * and what that one carried forward), the ones Codex keeps; the writer, the derivation, and the placement check
 * take the active context from this one rule.
 */
export function retainedAcross(since: readonly Step[]): Step[] {
  return since.filter(keptAcrossCompaction);
}

function imageUrl(part: MediaPart, blobs: Blobs): string {
  if (part.source.uri !== undefined) return part.source.uri;

  const bytes = part.source.digest === undefined ? undefined : blobs.get(part.source.digest);
  if (bytes === undefined) {
    throw new Error(
      `image ${part.source.digest ?? "without a digest or a uri"} has no bytes in the document`,
    );
  }

  return `data:${part.source.media_type};base64,${Buffer.from(bytes).toString("base64")}`;
}

function renderPart(part: MessagePart, role: MessageRole, blobs: Blobs): JsonObject {
  if (part.type === "text") return { type: TEXT_TYPE_BY_ROLE[role], text: part.text };

  return { type: "input_image", image_url: imageUrl(part, blobs) };
}

// A part is unchanged since read while a kept element reads back to it: the same text, or an image the reader
// would read to the same source (its bytes' digest and media type, or its URL and media type).
function unchangedPart(part: MessagePart, element: JsonValue | undefined): boolean {
  if (!isJsonObject(element)) return false;

  if (part.type === "text")
    return TEXT_PART_TYPES.has(String(element.type)) && element.text === part.text;

  if (element.type !== "input_image" || typeof element.image_url !== "string") return false;

  const { digest, uri, media_type } = part.source;

  return isDeepStrictEqual(imageSourceOf(element.image_url), compact({ digest, uri, media_type }));
}

function joined(parts: TextParts | undefined): string | undefined {
  return parts?.map((part) => part.text).join(PARAGRAPH);
}

function isTextParts(value: JsonValue | undefined): value is TextParts {
  return (
    Array.isArray(value) &&
    value.every((part) => isJsonObject(part) && typeof part.text === "string")
  );
}

// What the reader makes of a kept reasoning item: the text its content joins to, else its summary, a summary
// alone meaning summarized.
function unchangedReasoning(part: ReasoningPart, item: JsonObject): boolean {
  const summary = isTextParts(item.summary) ? item.summary : undefined;
  const content = isTextParts(item.content) ? item.content : undefined;
  const text = joined(content ?? summary) ?? "";
  const summarized = content === undefined ? true : undefined;

  return (
    part.reasoning.text === text &&
    part.reasoning.summarized === summarized &&
    part.reasoning.signature === item.encrypted_content
  );
}

function reasoningFields(part: ReasoningPart): JsonObject {
  const text = part.reasoning.text ?? "";
  if (part.reasoning.summarized === true) return { summary: [{ type: "summary_text", text }] };

  return { summary: [], content: [{ type: "reasoning_text", text }] };
}

function reasoningItem(base: JsonObject, part: ReasoningPart): JsonObject {
  const kept = Object.fromEntries(
    Object.entries(base).filter(([key]) => !REASONING_FIELDS.has(key)),
  );
  const signature: JsonObject =
    part.reasoning.signature === undefined ? {} : { encrypted_content: part.reasoning.signature };

  return { ...kept, ...reasoningFields(part), ...signature };
}

// A kept call's arguments are unchanged while they read back to the action's: the input as it was, or the text as
// the reader parsed it (text that parses to no object read as none, so it stays verbatim under an edit elsewhere).
function unchangedArguments(action: Action, item: JsonObject): boolean {
  if (item.type === "custom_tool_call") return item.input === action.arguments?.input;

  return isDeepStrictEqual(parsedObject(String(item.arguments)) ?? {}, action.arguments ?? {});
}

function unchangedCall(action: Action, item: JsonObject): boolean {
  return (
    item.name === action.name &&
    item.call_id === action.action_id &&
    unchangedArguments(action, item)
  );
}

function renderedArguments(base: JsonObject, action: Action): JsonObject {
  if (base.type === "custom_tool_call") return { input: String(action.arguments?.input ?? "") };

  return { arguments: JSON.stringify(action.arguments ?? {}) };
}

// The call item for an action: the kept item's keys, the name and id the action has, the arguments as kept while
// they read back to the action's, else rendered from them; a fresh base renders them always.
function callItem(base: JsonObject, action: Action, fresh: boolean): JsonObject {
  const item = { ...base, name: action.name, call_id: action.action_id };

  return fresh || !unchangedArguments(action, base)
    ? { ...item, ...renderedArguments(base, action) }
    : item;
}

function outputParts(action: Action): MessagePart[] {
  return (action.output ?? []).map((part) => {
    if (isMessagePart(part)) return part;

    throw new Error(
      `the output of call "${action.action_id}" holds a "${part.type}" part, which has no Codex form`,
    );
  });
}

// What the reader makes of a kept output, held against the action's output parts, element by element.
function unchangedOutput(action: Action, output: JsonValue | undefined): boolean {
  const parts = outputParts(action);
  if (typeof output === "string") {
    const [only] = parts;

    return parts.length === 1 && only?.type === "text" && only.text === output;
  }

  return (
    Array.isArray(output) &&
    output.length === parts.length &&
    parts.every((part, index) => unchangedPart(part, output[index]))
  );
}

// A one-text output is a text, as Codex writes a command's output; anything else is a list of parts.
function renderOutput(action: Action, blobs: Blobs): JsonValue {
  const parts = outputParts(action);
  const [only] = parts;
  if (parts.length === 1 && only?.type === "text") return only.text;

  return parts.map((part) => renderPart(part, "user", blobs));
}

// A kept history stands while every retained entry is still the item it was, whole; the summary last is built
// here with an id of its own, so it stands by content alone.
function sameHistory(kept: readonly ResponseItem[], rebuilt: readonly JsonObject[]): boolean {
  const last = kept.length - 1;

  return (
    kept.length === rebuilt.length &&
    kept.every((entry, index) => {
      const item = entry as unknown as JsonObject;
      const built = rebuilt[index];

      return index === last
        ? isDeepStrictEqual(item.content, built?.content)
        : isDeepStrictEqual(item, built);
    })
  );
}

function hasContentKind(item: JsonObject): boolean {
  return item.type === "message" || item.type === "reasoning" || isCallKind(item.type);
}

// Kept outputs in their file order, since tools finish in any order; fresh ones after them, in the calls' order.
function outputOrder(outputs: readonly BuiltItem[]): BuiltItem[] {
  const kept = outputs
    .filter((built) => built.line !== undefined)
    .toSorted((a, b) => (a.line?.ordinal ?? 0) - (b.line?.ordinal ?? 0));

  return [...kept, ...outputs.filter((built) => built.line === undefined)];
}

/** A run of message parts split by the kept message each names; a fresh part joins the nearest kept part before it, else the one after it. */
interface MessageGroup {
  index?: number;
  readonly names: Set<number>;
  readonly parts: MessagePart[];
}

/** The kept message a part names, when it names one. */
function namedMessage(kept: readonly KeptItem[], part: MessagePart): number | undefined {
  const index = indexOf(part);

  return index !== undefined && kept[index]?.item.type === "message" ? index : undefined;
}

// The model's parts split by the kept message each names; a person's or the harness's step is one message item,
// so its whole run is one group under the first kept message it names, whatever items its parts came from.
function messageGroups(
  kept: readonly KeptItem[],
  run: readonly MessagePart[],
  role: MessageRole,
): MessageGroup[] {
  const groups: MessageGroup[] = [];
  for (const part of run) {
    const named = namedMessage(kept, part);
    const last = groups.at(-1);
    const another = named !== undefined && last?.index !== undefined && last.index !== named;
    if (last === undefined || (role === "assistant" && another)) {
      groups.push({
        index: named,
        names: new Set(named === undefined ? [] : [named]),
        parts: [part],
      });
      continue;
    }

    if (named !== undefined) last.names.add(named);
    last.index ??= named;
    last.parts.push(part);
  }

  return groups;
}

/**
 * The thread items are built for: its id, the namespace of every minted id, its steps, which place them, and the
 * context lines its rollout kept beside the steps (a usage record no response claimed among them).
 */
export interface ThreadOfItems {
  readonly id: string;
  readonly steps: readonly Step[];
  readonly context: readonly ContextLine[];
}

// Every id a kept context line carries of a kind the builder mints: a usage record's response id, an event's item id.
function contextIds(context: readonly ContextLine[]): string[] {
  return context.flatMap((line) => {
    if (line.type === "token_usage_record") return [line.payload.response_id];

    const payload: unknown = line.type === "event_msg" ? line.payload : undefined;
    const item = isJsonObject(payload) ? payload.item : undefined;
    const id = isJsonObject(item) ? item.id : undefined;

    return typeof id === "string" ? [id] : [];
  });
}

// Every id the steps retain of a kind the builder mints: kept items and outputs, the entries of kept compaction
// histories, the response ids the steps and kept usage records name, and kept compactions' response ids.
function stepIds(steps: readonly Step[]): string[] {
  return steps.flatMap((step) => {
    const own = extensionOf<StepExtension>(step);
    const compacted = extensionOf<CompactionExtension>(step)?.compacted;
    const outputs = (step.actions ?? []).flatMap((action) => {
      const output = extensionOf<ActionExtension>(action)?.output;

      return output === undefined ? [] : [output.item];
    });
    const items = [
      ...(own?.items ?? []).map((kept) => kept.item),
      ...outputs,
      ...(compacted?.payload.replacement_history ?? []),
    ];
    const responses = [
      own?.usage?.payload.response_id,
      step.metrics?.response_id,
      compacted?.payload.compaction_response_id,
    ];

    return [...items.map((item) => (item as JsonObject).id), ...responses].flatMap((id) =>
      typeof id === "string" ? [id] : [],
    );
  });
}

// Every id the document retains of a kind the builder mints: what its kept context lines carry, and its steps'.
function retainedIds(thread: ThreadOfItems): string[] {
  return [...contextIds(thread.context), ...stepIds(thread.steps)];
}

/** Builds items for one run of the writer or the derivation, so both get the same items for the same steps. */
export class ItemBuilder {
  readonly #profile: Profile;
  readonly #blobs: Blobs;
  readonly #thread: ThreadOfItems;
  readonly #built = new Map<Step, StepItems>();
  readonly #summaries = new Map<Step, JsonObject>();
  readonly #minted = new Map<string, number>();
  readonly #taken: Set<string>;

  constructor(profile: Profile, blobs: Blobs, thread: ThreadOfItems) {
    this.#profile = profile;
    this.#blobs = blobs;
    this.#thread = thread;
    this.#taken = new Set(retainedIds(thread));
  }

  /**
   * An id for an item built from an exemplar: the v5 UUID, under the thread id, of the step's place, the kind,
   * and the count of that kind minted for the step so far, so the same item of the same document gets the same
   * id in every run; an id a retained item of the document already carries is passed over, so a step inserted
   * before a retained one never takes its id.
   */
  id(prefix: string, step: Step): string {
    const key = `${this.#thread.steps.indexOf(step)}:${prefix}`;
    for (;;) {
      const count = (this.#minted.get(key) ?? 0) + 1;
      this.#minted.set(key, count);
      const id = `${prefix}_${v5(`${key}:${count}`, this.#thread.id)}`;
      if (this.#taken.has(id)) continue;

      this.#taken.add(id);

      return id;
    }
  }

  /**
   * The items of one step: a compaction's summary message (the item a later history retains of it); otherwise
   * the message, reasoning, and call items the step expresses, in part order, then the outputs of its calls: the kept ones in their file order (tools finish in any order), fresh ones after them in
   * the calls' order; `retainedOrder` says whether every kept line of the step (its items, its usage record, its
   * outputs) still stands in its file order.
   *
   * @throws {Error} a part has no Codex form, an image has no bytes, or the profile lacks an exemplar the step needs
   */
  items(step: Step): StepItems {
    const cached = this.#built.get(step);
    if (cached !== undefined) return cached;
    if (step.compaction !== undefined) {
      const summary = this.#summaryItem(step, step.compaction.summary ?? "");
      const built = { items: [{ item: summary }], outputs: [], retainedOrder: true };
      this.#built.set(step, built);

      return built;
    }

    const kept = extensionOf<StepExtension>(step)?.items ?? [];
    const items = this.#rendered(step, kept, messageRole(step));
    const calls = items.filter((built) => isCallKind(built.item.type));
    const outputs = outputOrder(
      calls.flatMap((call) => {
        const action = (step.actions ?? []).find((own) => own.action_id === call.item.call_id);
        if (action?.output === undefined) return [];

        return [this.#outputItem(step, action, call.item)];
      }),
    );
    const usage = extensionOf<StepExtension>(step)?.usage?.line.ordinal;
    const ordinals = [
      ...items.flatMap((built) => (built.line === undefined ? [] : [built.line.ordinal])),
      ...(usage === undefined ? [] : [usage]),
      ...outputs.flatMap((built) => (built.line === undefined ? [] : [built.line.ordinal])),
    ];
    const retainedOrder = ordinals.every(
      (ordinal, position) => position === 0 || ordinal > (ordinals[position - 1] ?? -1),
    );
    const built = { items, outputs, retainedOrder };
    this.#built.set(step, built);

    return built;
  }

  /**
   * What a compaction step replaces the history with: the kept list while every retained entry is still the item
   * it was (sameHistory), else Codex's rule applied to the steps since the last compaction, the summary message
   * last.
   */
  history(compaction: Step, since: readonly Step[]): ReplacementHistory {
    const kept = extensionOf<CompactionExtension>(compaction)?.compacted;
    const summary = compaction.compaction?.summary ?? "";
    const prior = retainedAcross(since).flatMap((step) => this.items(step).items);
    const rebuilt = [...prior.map((built) => built.item), this.#summaryItem(compaction, summary)];
    if (kept !== undefined && sameHistory(kept.payload.replacement_history, rebuilt)) {
      return { items: kept.payload.replacement_history as unknown as JsonObject[], rebuilt: false };
    }

    return { items: rebuilt, rebuilt: true };
  }

  // A compaction's summary message: the kept one while its text stands (its identity then carries into a later
  // history), else a fresh user message with the summary; one per compaction, so every history names the same.
  #summaryItem(compaction: Step, summary: string): JsonObject {
    const cached = this.#summaries.get(compaction);
    if (cached !== undefined) return cached;

    const kept = extensionOf<CompactionExtension>(compaction)?.compacted;
    const last = kept?.payload.replacement_history.at(-1) as JsonObject | undefined;
    const keptText = Array.isArray(last?.content)
      ? (last.content[0] as JsonObject)?.text
      : undefined;
    const item = { ...exemplarItem(this.#profile, "message.user"), id: this.id("msg", compaction) };
    const built =
      last !== undefined && keptText === summary
        ? last
        : { ...item, content: [{ type: "input_text", text: summary }] };
    this.#summaries.set(compaction, built);

    return built;
  }

  // A kept message stands while its role is the step's and every part reads back to the element at its place.
  // Changed, it is rendered anew under its id: a part an element still reads back to takes that element (each
  // element once, at any place), the rest render; a role that changed renders every part, since a text's item
  // type follows the role.
  #message(
    step: Step,
    kept: readonly KeptItem[],
    index: number | undefined,
    parts: readonly MessagePart[],
    role: MessageRole,
  ): BuiltItem {
    const own = index === undefined ? undefined : kept[index];
    const render = (part: MessagePart) => renderPart(part, role, this.#blobs);
    if (own === undefined) {
      const id = this.id("msg", step);

      return { item: renderedMessage(this.#profile, role, id, parts.map(render)) };
    }

    const elements = Array.isArray(own.item.content) ? [...own.item.content] : [];
    const sameRole = own.item.role === role;
    const unchanged =
      sameRole &&
      elements.length === parts.length &&
      parts.every((part, i) => unchangedPart(part, elements[i]));
    if (unchanged) return { item: own.item, line: own.line, kept: index };

    const content = parts.map((part) => {
      const at = sameRole ? elements.findIndex((element) => unchangedPart(part, element)) : -1;
      if (at === -1) return render(part);

      const [element] = elements.splice(at, 1);

      return element as JsonObject;
    });
    const id = this.#keptId(step, own.item);

    return { item: renderedMessage(this.#profile, role, id, content), line: own.line, kept: index };
  }

  // A kept item's id, or one minted for the step where the item carries none.
  #keptId(step: Step, item: KeptItem["item"]): string {
    return typeof item.id === "string" ? item.id : this.id("msg", step);
  }

  #reasoning(step: Step, kept: readonly KeptItem[], part: ReasoningPart): BuiltItem {
    const index = indexOf(part);
    const own = index === undefined ? undefined : kept[index];
    if (own?.item.type !== "reasoning") {
      return {
        item: reasoningItem(
          { ...exemplarItem(this.#profile, "reasoning"), id: this.id("rs", step) },
          part,
        ),
      };
    }

    const item = unchangedReasoning(part, own.item) ? own.item : reasoningItem(own.item, part);

    return { item, line: own.line, kept: index };
  }

  #call(step: Step, kept: readonly KeptItem[], actionId: string): BuiltItem {
    const action = (step.actions ?? []).find((candidate) => candidate.action_id === actionId);
    if (action === undefined)
      throw new Error(`action part "${actionId}" names no action of its step`);

    const index = extensionOf<ActionExtension>(action)?.item;
    const own = index === undefined ? undefined : kept[index];
    const time = action.start_time;
    if (own === undefined || !isCallKind(own.item.type)) {
      const base = { ...exemplarItem(this.#profile, "function_call"), id: this.id("fc", step) };

      return { item: callItem(base, action, true), time };
    }

    const item = unchangedCall(action, own.item) ? own.item : callItem(own.item, action, false);

    return { item, line: own.line, kept: index, time };
  }

  // An output keeps its bytes while it reads back to the action's output parts, and its item while the call it
  // answers is still the action's; its line carries the action's end, when the action has one.
  #outputItem(step: Step, action: Action, call: JsonObject): BuiltItem {
    const own = extensionOf<ActionExtension>(action)?.output;
    const output = OUTPUT_KIND_BY_CALL[isCallKind(call.type) ? call.type : "function_call"];
    const time = action.end_time;
    if (own === undefined) {
      const base = {
        ...exemplarItem(this.#profile, output.kind),
        id: this.id(output.prefix, step),
      };

      return {
        item: { ...base, call_id: action.action_id, output: renderOutput(action, this.#blobs) },
        time,
      };
    }

    const sameOutput = unchangedOutput(action, own.item.output);
    if (sameOutput && own.item.call_id === action.action_id)
      return { item: own.item, line: own.line, time };

    const rendered = sameOutput ? (own.item.output ?? "") : renderOutput(action, this.#blobs);

    return {
      item: { ...own.item, call_id: action.action_id, output: rendered },
      line: own.line,
      time,
    };
  }

  // The step's items in part order: a run of message parts as the messages it names (each kept identity once),
  // a reasoning part as its item, an action part as its call; then a call for every action no part names; a
  // kept item no part expresses at its kept place; a step with no item at all as one empty message.
  #rendered(step: Step, kept: readonly KeptItem[], role: MessageRole): BuiltItem[] {
    const items: BuiltItem[] = [];
    const named = new Set<string>();
    const expressed = new Set<number>();
    let run: MessagePart[] = [];
    for (const part of step.content ?? []) {
      if (isMessagePart(part)) {
        run.push(part);
        continue;
      }

      items.push(...this.#messages(step, kept, run, role, expressed));
      run = [];
      items.push(this.#partItem(step, kept, part, named));
    }

    items.push(...this.#messages(step, kept, run, role, expressed));
    for (const action of step.actions ?? []) {
      if (!named.has(action.action_id)) items.push(this.#call(step, kept, action.action_id));
    }

    for (const built of items) if (built.kept !== undefined) expressed.add(built.kept);

    const all = this.#withUnexpressedItems(step, items, kept, expressed, role);
    if (all.length === 0 && step.compaction === undefined)
      all.push(this.#message(step, kept, undefined, [], role));

    return all;
  }

  // A kept item no part expresses keeps its place among the step's kept items, as #unexpressed has it.
  #withUnexpressedItems(
    step: Step,
    items: BuiltItem[],
    kept: readonly KeptItem[],
    expressed: ReadonlySet<number>,
    role: MessageRole,
  ): BuiltItem[] {
    const alone = items.length === 0;
    for (const [index, own] of kept.entries()) {
      const item = expressed.has(index)
        ? undefined
        : this.#unexpressed(step, own.item, role, alone);
      if (item === undefined) continue;

      const at = items.findIndex((built) => built.kept !== undefined && built.kept > index);
      items.splice(at === -1 ? items.length : at, 0, { item, line: own.line, kept: index });
    }

    return items;
  }

  // What a kept item no part expresses goes back as: a bare item (additional_tools) verbatim; a message that was
  // empty as read verbatim in the model's response (no part could express either; an empty message takes the
  // step's role); elsewhere a message without parts only when the step has no other item, rendered with no
  // content, since a step with items of its own has dropped it; nothing for a kind a part would have expressed.
  #unexpressed(
    step: Step,
    item: KeptItem["item"],
    role: MessageRole,
    alone: boolean,
  ): JsonObject | undefined {
    const message = item.type === "message";
    if (hasContentKind(item) !== message) return undefined;
    if (!message) return item;

    const empty = Array.isArray(item.content) && item.content.length === 0;
    // The model's response holds any number of items; a person's or the harness's step holds one.
    if (!alone && (!empty || role !== "assistant")) return undefined;
    if (empty && item.role === role) return item;

    return renderedMessage(this.#profile, role, this.#keptId(step, item), []);
  }

  // The messages of one run of message parts, each kept identity taken by the first group that names it; a group
  // naming none takes the first kept message no group has taken, so replaced content keeps the message's identity;
  // every kept message a group's parts came from is expressed by that group.
  #messages(
    step: Step,
    kept: readonly KeptItem[],
    run: readonly MessagePart[],
    role: MessageRole,
    expressed: Set<number>,
  ): BuiltItem[] {
    return messageGroups(kept, run, role).map((group) => {
      const named = group.index !== undefined && !expressed.has(group.index) ? group.index : -1;
      const index =
        named === -1
          ? kept.findIndex((own, i) => own.item.type === "message" && !expressed.has(i))
          : named;
      for (const name of group.names) expressed.add(name);
      if (index !== -1) expressed.add(index);

      return this.#message(step, kept, index === -1 ? undefined : index, group.parts, role);
    });
  }

  #partItem(
    step: Step,
    kept: readonly KeptItem[],
    part: ReasoningPart | ActionPart | DataPart,
    named: Set<string>,
  ): BuiltItem {
    if (part.type === "reasoning") return this.#reasoning(step, kept, part);
    if (part.type === "action") {
      named.add(part.action_id);

      return this.#call(step, kept, part.action_id);
    }

    throw new Error(`a "${part.type}" part has no Codex item`);
  }
}
