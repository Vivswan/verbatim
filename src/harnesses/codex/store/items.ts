// ATIF steps back into Responses API items as Codex stores and sends them. A step read from a rollout keeps each
// item whole; the builder renders the step's parts and actions and holds each against what the reader made of
// the kept item: unchanged since read, the kept bytes go back as they were; changed, every item keeps its keys
// and only what the ATIF names is replaced (a message's role and content, element by element: a kept element a
// part still reads back to goes back as it was, one edited in place keeps its keys under the new text or image,
// one of another kind renders from the ATIF alone; a reasoning's lists; a call's name, id, and arguments; an
// output's id and output); a fresh part or action comes from the profile's exemplar of its kind, under an id
// minted from the thread and the item's place, so the writer and the request derivation, and two writes of one
// document, hand back the same items, ids included.

import { isDeepStrictEqual } from "node:util";
import { omit, pick } from "es-toolkit";
import { v5 } from "uuid";
import type { Blobs } from "../../../atif/document/blobs.ts";
import type { Action, MediaPart, ReasoningPart, Step } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../../../shared/json.ts";
import { BASE_INSTRUCTIONS } from "../harness/blocks.ts";
import { spellingOf, withItemStatus } from "../harness/end-state.ts";
import {
  type ActionExtension,
  type CompactionExtension,
  type ContextLine,
  ITEM_KINDS,
  type KeptItem,
  type LineEnvelope,
  type MessageRole,
  OUTPUT_KIND_BY_PAIR,
  PASSTHROUGH_KEY,
  type PairKind,
  type ResponseItem,
  type StepExtension,
} from "../harness/records.ts";
import { keptItemsOf } from "../session/assignments.ts";
import {
  boundElements,
  type ItemSlot,
  injectedKinds,
  isCallKind,
  isMessagePart,
  type MessagePart,
  messageRole,
  messageStands,
  ownStopReason,
  type PlannedPart,
  planItems,
  TEXT_TYPE_BY_ROLE,
  unchangedPart,
} from "./plan.ts";
import {
  type ActionKind,
  actionIdField,
  actionKeysOf,
  actionRuleOf,
  blobDataUrl,
  callIdOf,
  declaredActionKeys,
  extensionOf,
  imageCarriage,
} from "./util.ts";

const ITEM_EXEMPLAR = "response_item";
// The content kind Codex stamps on the base item it persists (`context/base_instructions.rs`).
const BASE_FRAGMENT_KIND = "model.base_instructions";
const PARAGRAPH = "\n\n";
// The reader keeps summary and content inside the kept item (read.ts, reasoningPart) and derives the part's text
// from them; the builder strips all three from a kept item it re-renders so the part alone supplies them.
const REASONING_FIELDS: readonly string[] = ["summary", "content", "encrypted_content"];
// The prefix of an id minted for the output that answers through each pairing (`synthetic_output_id` spells the
// same three in normalize.rs).
const OUTPUT_ID_PREFIX: Readonly<Record<PairKind, string>> = {
  function: "fco",
  custom: "ctco",
  search: "tso",
};

/** The output that answers a call kind: its pairing, its item kind and the prefix of a minted output id. */
export interface OutputOfCall {
  readonly pair: PairKind;
  readonly kind: ResponseItem["type"];
  readonly prefix: string;
}

/** The call kinds ITEM_KINDS pairs with an output: the two tool calls, the local shell call (a function output) and the tool search (its own kind). */
export type PairedCallKind =
  "function_call" | "custom_tool_call" | "local_shell_call" | "tool_search_call";

/** The output each call kind is answered by, read off ITEM_KINDS (the kind's pairing) and OUTPUT_KIND_BY_PAIR; the writer mints fresh outputs by it and the replay pairs calls by it (resumed/replay.ts). */
export const OUTPUT_KIND_BY_CALL: Readonly<Record<PairedCallKind, OutputOfCall>> =
  Object.fromEntries(
    Object.entries(ITEM_KINDS).flatMap(([type, rule]) =>
      rule.side === "response" && rule.pairs !== undefined
        ? [
            [
              type,
              {
                pair: rule.pairs,
                kind: OUTPUT_KIND_BY_PAIR[rule.pairs],
                prefix: OUTPUT_ID_PREFIX[rule.pairs],
              },
            ],
          ]
        : [],
    ),
  ) as Readonly<Record<PairedCallKind, OutputOfCall>>;

/** Whether a call item's type is one ITEM_KINDS pairs with an output (OUTPUT_KIND_BY_CALL). */
export function isPairedCallKind(type: unknown): type is PairedCallKind {
  return typeof type === "string" && Object.hasOwn(OUTPUT_KIND_BY_CALL, type);
}

// The step's stop reason spelled on the last item it writes, where that item is a message or a call and the table
// spells the word (the walk refused it otherwise): an item that already reads as the word stands as built, its
// own status and reason with it (a reason the table does not map rides along under the word it reads as).
function withStopReason(
  step: Step,
  slots: readonly ItemSlot[],
  items: readonly BuiltItem[],
): BuiltItem[] {
  const slot = slots.at(-1);
  const last = items.at(-1);
  if (step.stop_reason === undefined || slot === undefined || last === undefined) return [...items];
  if (slot.kind !== "message" && slot.kind !== "call") return [...items];

  if (ownStopReason(step) === step.stop_reason) return [...items];

  const spelled = spellingOf(step.stop_reason, slot.kind === "call").item;
  if (spelled === undefined) return [...items];

  return [...items.slice(0, -1), { ...last, item: withItemStatus(last.item, spelled) }];
}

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

/** A step's items: the response's own, then its outputs (the calls' and a carried tool search output), in the plan's order. */
export interface StepItems {
  readonly items: readonly BuiltItem[];
  readonly outputs: readonly BuiltItem[];
}

/** What replaces the history at a compaction, and whether it was built anew or is the kept list as it was. */
export interface ReplacementHistory {
  readonly items: readonly JsonObject[];
  readonly rebuilt: boolean;
}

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

/**
 * The message rule of compaction retention: Codex keeps the person's messages and its own blocks past the base
 * instructions across a compaction, every item written with the user role (an earlier compaction's summary among
 * them) and a developer item whose every part is such a block, as the file reads it; never the base instructions
 * by this rule, whatever role they were given. `retainedAcross` adds what the window's route keeps beside them.
 */
export function messageKeptAcrossCompaction(step: Step): boolean {
  // An earlier compaction's summary is a user message in the context, and stays like one.
  if (step.compaction !== undefined) return true;

  const kinds = injectedKinds(step);
  if (kinds.includes(BASE_INSTRUCTIONS)) return false;

  const role = messageRole(step);
  if (role === "user") return true;

  return role === "developer" && kinds.length > 0 && kinds.every((kind) => kind !== undefined);
}

// Whether a step keeps the window's tools declaration: a kept `additional_tools` item, which the reader gives a bare step of the harness's.
function declaresTools(step: Step): boolean {
  return keptItemsOf(step).some((kept) => kept.item.type === "additional_tools");
}

/** Whether an item is the base fragment a lite window persists, as Codex tells it (`BaseInstructionsFragment::text_from_item`): a developer message of one text part whose passthrough names the one kind. */
export function isBaseFragmentItem(item: JsonObject): boolean {
  const passthrough = item[PASSTHROUGH_KEY];
  const [part, ...rest] = Array.isArray(item.content) ? item.content : [];

  return (
    item.type === "message" &&
    item.role === "developer" &&
    rest.length === 0 &&
    isJsonObject(part) &&
    part.type === "input_text" &&
    isJsonObject(passthrough) &&
    isDeepStrictEqual(passthrough.content_item_kinds, [BASE_FRAGMENT_KIND])
  );
}

// The base item a lite window persists: a kept item Codex tells as the base fragment; a seeded thread's header
// names no base text, so its fragment carries no mark and is told by the passthrough alone.
function isBaseFragment(step: Step): boolean {
  if (injectedKinds(step).includes(BASE_INSTRUCTIONS)) return true;

  return keptItemsOf(step).some((kept) => isBaseFragmentItem(kept.item));
}

/**
 * The steps a compaction carries forward: of the steps in the context before it (those since the last compaction,
 * and what that one carried forward), the ones Codex keeps; the writer, the derivation, and the placement check
 * take the active context from this one rule. A window holding the tools declaration (the Responses Lite route)
 * opens the next one with the declaration and the base item again, so both are kept there; a window without one
 * takes its base from the prefix Codex rebuilds, so the base step goes.
 */
export function retainedAcross(since: readonly Step[]): Step[] {
  const incremental = since.some(declaresTools);

  return since.filter(
    (step) =>
      messageKeptAcrossCompaction(step) ||
      declaresTools(step) ||
      (incremental && isBaseFragment(step)),
  );
}

/**
 * A kept compaction's summary item (its history's last) while its text is still the step's summary: the builder
 * keeps it then, its id with it, and renders a fresh one otherwise; nothing for a fresh compaction.
 */
export function keptSummaryOf(compaction: Step): JsonObject | undefined {
  const kept = extensionOf<CompactionExtension>(compaction)?.compacted;
  const last = kept?.payload.replacement_history.at(-1) as JsonObject | undefined;
  const text = Array.isArray(last?.content) ? (last.content[0] as JsonObject)?.text : undefined;

  return last !== undefined && text === (compaction.compaction?.summary ?? "") ? last : undefined;
}

// By its blob when it names a digest (the walk refuses a URL beside one), else by the URL as given.
function imageUrl(part: MediaPart, blobs: Blobs): string {
  const carriage = imageCarriage(part.source);
  if (carriage.by !== "blob") return part.source.uri ?? "";

  const bytes = blobs.get(carriage.digest);
  if (bytes === undefined) {
    throw new Error(
      `image ${carriage.digest} has no bytes in the document, which the walk refuses before anything is built`,
    );
  }

  return blobDataUrl(part.source.media_type, bytes);
}

function renderPart(part: MessagePart, role: MessageRole, blobs: Blobs): JsonObject {
  if (part.type === "text") return { type: TEXT_TYPE_BY_ROLE[role], text: part.text };

  return { type: "input_image", image_url: imageUrl(part, blobs) };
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
    part.reasoning.signature === (item.encrypted_content ?? undefined)
  );
}

function reasoningFields(part: ReasoningPart): JsonObject {
  const text = part.reasoning.text ?? "";
  if (part.reasoning.summarized === true) return { summary: [{ type: "summary_text", text }] };

  return { summary: [], content: [{ type: "reasoning_text", text }] };
}

function reasoningItem(base: JsonObject, part: ReasoningPart): JsonObject {
  const kept = omit(base, REASONING_FIELDS);
  const signature: JsonObject =
    part.reasoning.signature === undefined ? {} : { encrypted_content: part.reasoning.signature };

  return { ...kept, ...reasoningFields(part), ...signature };
}

// A kept action object on the keys the reader reads (actionKeysOf), as the reader gives it back; none when the
// item carries no action.
function keptActionArguments(item: JsonObject, kind: ActionKind): JsonObject | undefined {
  const action = item.action;

  return isJsonObject(action)
    ? (pick(action, actionKeysOf(kind, action)) as JsonObject)
    : undefined;
}

// A kept call's arguments are unchanged while they read back to the action's: the input as it was, the action
// object on the keys the reader reads (a local shell call's exec, a web search's action, none for a web search
// without one), or the text as the reader parsed it (text that parses to no object read as none, so it stays
// verbatim under an edit elsewhere).
function unchangedArguments(action: Action, item: JsonObject): boolean {
  if (item.type === "custom_tool_call") return item.input === action.arguments?.input;
  if (item.type === "local_shell_call" || item.type === "web_search_call") {
    return isDeepStrictEqual(keptActionArguments(item, item.type), action.arguments);
  }

  return isDeepStrictEqual(parsedObject(String(item.arguments)) ?? {}, action.arguments ?? {});
}

// The name a kept call item reads back with: its own for a tool call, the Responses tool type (ITEM_KINDS) for a
// kind that names none (the walk holds such an action to that name).
function keptName(item: JsonObject): unknown {
  return actionRuleOf(item.type)?.actionName ?? item.name;
}

function unchangedCall(action: Action, item: JsonObject): boolean {
  return (
    keptName(item) === action.name &&
    callIdOf(item) === action.action_id &&
    unchangedArguments(action, item)
  );
}

// The action's id written into the field the reader read it from (actionIdField), the item's own id when it read
// none.
function withActionId(item: JsonObject, id: string): JsonObject {
  return { ...item, [actionIdField(item) ?? "id"]: id };
}

// The action object rendered anew: the kept one keeps its keys past every key the kind's variants declare (a key
// one variant declares never rides into another as an extra), and the arguments supply the rest (a web search
// with no arguments carries no action).
function renderedAction(
  base: JsonObject,
  kind: ActionKind,
  args: JsonObject | undefined,
): JsonObject {
  if (args === undefined) return {};

  const kept = isJsonObject(base.action) ? omit(base.action, declaredActionKeys(kind)) : {};

  return { action: { ...kept, ...args } };
}

function renderedArguments(base: JsonObject, action: Action): JsonObject {
  if (base.type === "local_shell_call" || base.type === "web_search_call") {
    return renderedAction(base, base.type, action.arguments);
  }
  if (base.type !== "custom_tool_call")
    return { arguments: JSON.stringify(action.arguments ?? {}) };

  const input = action.arguments?.input;
  if (typeof input !== "string") {
    throw new Error(
      `custom tool call "${action.action_id}" has no string input, which the walk refuses before anything is built`,
    );
  }

  return { input };
}

// The call item for an action: the kept item's keys, the id the action has, its name where the kind carries one,
// the arguments as kept while they read back to the action's, else rendered from them (a web search's action
// going when the arguments went); a fresh base renders them always.
function callItem(base: JsonObject, action: Action, fresh: boolean): JsonObject {
  const named = withActionId(base, action.action_id);
  const item = keptName(base) === base.name ? { ...named, name: action.name } : named;
  if (!fresh && unchangedArguments(action, base)) return item;

  const stripped = base.type === "web_search_call" ? omit(item, ["action"]) : item;

  return { ...stripped, ...renderedArguments(base, action) };
}

function outputParts(action: Action): MessagePart[] {
  return (action.output ?? []).map((part) => {
    if (isMessagePart(part)) return part;

    throw new Error(
      `the output of call "${action.action_id}" holds a "${part.type}" part, which has no Codex form and which the walk refuses before anything is built`,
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

// A kept output rendered anew: a kept list keeps its form, each part as the kept element it binds
// (boundElements), the rest rendered; a kept text, or none, renders as the parts say.
function renderedOutput(action: Action, kept: JsonValue | undefined, blobs: Blobs): JsonValue {
  if (!Array.isArray(kept)) return renderOutput(action, blobs);

  return renderedElements(kept, boundElements(kept, outputParts(action)), (part) =>
    renderPart(part, "user", blobs),
  );
}

// The elements of a kept list rendered anew: each part as the kept element it binds; a part no element binds
// renders, over the kept element at its place when no part binds that one (an element edited in place keeps its
// keys and takes the part's text or image); a kept element no part binds or stands in for goes with the part
// that went.
function renderedElements(
  kept: readonly JsonValue[],
  planned: readonly PlannedPart[],
  render: (part: MessagePart) => JsonObject,
): JsonObject[] {
  const bound = new Set(planned.flatMap(({ element }) => (element === undefined ? [] : [element])));

  return planned.map(({ part, element }, i) => {
    if (element !== undefined) return kept[element] as JsonObject;

    // An element edited in place keeps its keys under the part when it is of the part's kind; a replacement of
    // another kind is a new element, rendered from the ATIF alone.
    const old = kept[i];
    const inPlace = !bound.has(i) && isJsonObject(old) && sameKind(old, part) ? old : {};

    return { ...inPlace, ...render(part) };
  });
}

// Whether a kept element is of a part's kind: a text element (of either role) for a text, an image for an image.
function sameKind(element: JsonObject, part: MessagePart): boolean {
  return part.type === "text"
    ? element.type === "input_text" || element.type === "output_text"
    : element.type === "input_image";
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
   * The items of one step, rendered from the plan (planItems): a compaction's summary message (the item a later
   * history retains of it); otherwise the message, reasoning, and call items the step expresses, in part order,
   * then the outputs of its calls, in the plan's order.
   *
   * @throws {Error} a part has no Codex form, an image has no bytes, or the profile lacks an exemplar the step needs
   */
  items(step: Step): StepItems {
    const cached = this.#built.get(step);
    if (cached !== undefined) return cached;
    if (step.compaction !== undefined) {
      const summary = this.#summaryItem(step, step.compaction.summary ?? "");
      const built = { items: [{ item: summary }], outputs: [] };
      this.#built.set(step, built);

      return built;
    }

    const kept = extensionOf<StepExtension>(step)?.items ?? [];
    const plan = planItems(step);
    const items = withStopReason(
      step,
      plan.items,
      plan.items.map((slot) => this.#render(step, kept, slot)),
    );
    const outputs = plan.outputs.flatMap((slot) => {
      if (slot.kind === "bare") return [this.#render(step, kept, slot)];
      if (slot.kind !== "output") return [];

      const call = items[slot.call];
      if (call === undefined)
        throw new Error("the plan names a call slot the step's items have not");

      return [this.#outputItem(step, slot.action, call.item)];
    });
    const built = { items, outputs };
    this.#built.set(step, built);

    return built;
  }

  // One planned item rendered: a message from its parts under the kept message it names, a reasoning item, a
  // call, or a kept item written as read.
  #render(step: Step, kept: readonly KeptItem[], slot: ItemSlot): BuiltItem {
    if (slot.kind === "message") return this.#message(step, kept, slot);
    if (slot.kind === "reasoning") return this.#reasoning(step, kept, slot.part, slot.kept);
    if (slot.kind === "call") return this.#call(step, kept, slot.action, slot.kept);

    const own = kept[slot.kind === "bare" ? slot.kept : -1];
    if (own === undefined) throw new Error("the plan names a kept item the step has not");

    return { item: own.item, line: own.line, kept: slot.kind === "bare" ? slot.kept : undefined };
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
  // history), else a user message rendered from the summary like any fresh message, without the exemplar's
  // passthrough; one per compaction, so every history names the same.
  #summaryItem(compaction: Step, summary: string): JsonObject {
    const cached = this.#summaries.get(compaction);
    if (cached !== undefined) return cached;

    const built =
      keptSummaryOf(compaction) ??
      renderedMessage(this.#profile, "user", this.id("msg", compaction), [
        { type: "input_text", text: summary },
      ]);
    this.#summaries.set(compaction, built);

    return built;
  }

  // A kept message stands while its role is the slot's and every part is written as the element at its place
  // (the plan's parts). Changed, it is rendered anew under its id: each part as the kept element the plan gives
  // it, the rest rendered under the role.
  #message(
    step: Step,
    kept: readonly KeptItem[],
    slot: Extract<ItemSlot, { kind: "message" }>,
  ): BuiltItem {
    const { role, parts } = slot;
    const own = slot.kept === undefined ? undefined : kept[slot.kept];
    const render = (part: MessagePart) => renderPart(part, role, this.#blobs);
    if (own === undefined) {
      const id = this.id("msg", step);

      return {
        item: renderedMessage(
          this.#profile,
          role,
          id,
          parts.map(({ part }) => render(part)),
        ),
      };
    }

    if (messageStands(own, slot)) return { item: own.item, line: own.line, kept: slot.kept };

    // Rendered anew, the item keeps its keys (its status, its passthrough, whatever else it carried) and takes the
    // role and the content: each part as the kept element it binds, the rest rendered.
    const content = Array.isArray(own.item.content) ? own.item.content : [];
    const rendered = renderedElements(content, parts, render);
    const id = this.#keptId(step, own.item);

    return {
      item: { ...own.item, id, role, content: rendered },
      line: own.line,
      kept: slot.kept,
    };
  }

  // A kept item's id, or one minted for the step where the item carries none.
  #keptId(step: Step, item: KeptItem["item"]): string {
    return typeof item.id === "string" ? item.id : this.id("msg", step);
  }

  #reasoning(
    step: Step,
    kept: readonly KeptItem[],
    part: ReasoningPart,
    index: number | undefined,
  ): BuiltItem {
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

  #call(
    step: Step,
    kept: readonly KeptItem[],
    action: Action,
    index: number | undefined,
  ): BuiltItem {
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
    const kind = call.type;
    if (kind === "web_search_call") {
      throw new Error(
        `web search "${action.action_id}" has an output, which no item carries and which the walk refuses before anything is built`,
      );
    }

    const output = isPairedCallKind(kind)
      ? OUTPUT_KIND_BY_CALL[kind]
      : OUTPUT_KIND_BY_CALL.function_call;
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

    const rendered = sameOutput
      ? (own.item.output ?? "")
      : renderedOutput(action, own.item.output, this.#blobs);

    return {
      item: { ...own.item, call_id: action.action_id, output: rendered },
      line: own.line,
      time,
    };
  }
}
