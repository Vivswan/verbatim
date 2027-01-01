// The one plan of a rollout's body, a pure function of the steps and the kept context lines: the items each step
// writes (the kept item each part expresses, a call for every action no part names, the kept items no part
// expresses that stay, one empty message for a step with no item), the outputs of its calls, its usage record,
// where every line lands (a kept line at its ordinal while the step's lines keep their file order, a fresh one
// right after the cursor, which a kept line moves to itself and each kept step's turn tail moves past), the turn
// contexts opened, and the empty turns removed. The writer renders this plan line by line, the walk reads what the
// reader will make of it, and the differential compares against it, so no second model of the placement exists.

import { isDeepStrictEqual } from "node:util";
import { partition } from "es-toolkit";
import { unmarkedActions } from "../../../atif/document/model.ts";
import type {
  Action,
  ActionPart,
  ContentPart,
  MediaPart,
  ReasoningPart,
  Sha256Urn,
  Step,
  TextPart,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { compact } from "../../../request/util.ts";
import { isJsonObject, type JsonValue } from "../../../shared/json.ts";
import {
  BASE_INSTRUCTIONS,
  type BlockCandidate,
  blockEligible,
  blockKind,
} from "../harness/blocks.ts";
import { type ItemEnd, itemStatusOf, stopReasonOf } from "../harness/end-state.ts";
import type {
  ActionExtension,
  CallItem,
  CompactionExtension,
  ContextLine,
  InjectedKind,
  KeptItem,
  LineEnvelope,
  MessageRole,
  PartExtension,
  StepExtension,
} from "../harness/records.ts";
import {
  byPlace,
  compareKeys,
  firstKeptOrdinal,
  type Key,
  keptOrdinals,
  type PlacedLine,
  tailsOf,
} from "./ordinals.ts";
import {
  extensionOf,
  type ImageCarriage,
  imageSourceOf,
  isCallKind,
  kindOf,
  searchOutputReading,
} from "./util.ts";

export { isCallKind };

const USER_ROLE_KINDS: ReadonlySet<InjectedKind> = new Set(["agents_md", "environment_context"]);
const TEXT_PART_TYPES: ReadonlySet<string> = new Set(["input_text", "output_text"]);

/** The element type of a text rendered anew: a text's item type follows the role. */
type TextType = "input_text" | "output_text";

export const TEXT_TYPE_BY_ROLE: Readonly<Record<MessageRole, TextType>> = {
  developer: "input_text",
  user: "input_text",
  assistant: "output_text",
};

/** A message part: a text or an image. */
export type MessagePart = TextPart | MediaPart;

/**
 * How an admitted image is carried (imageCarriage): by its blob, with the bytes the document holds under the
 * digest, by a data URL, or by another URL.
 */
export type AdmittedCarriage =
  | Exclude<ImageCarriage, { readonly by: "blob" }>
  | { readonly by: "blob"; readonly digest: Sha256Urn; readonly bytes: Uint8Array };

/** An image the walk admitted, with its carriage; an image by digest the document holds no bytes for has none (walk/steps.ts, NO_BLOB). */
export interface AdmittedImage extends MediaPart {
  readonly type: "image";
  readonly carriage: AdmittedCarriage;
}

/** A message part the walk admitted: a text, or an image with its carriage. */
export type AdmittedMessagePart = TextPart | AdmittedImage;

/** A kept call item an admitted call renders from: its kind, its index among the step's kept items, and the item with its line. */
interface RetainedItem<K extends CallItem["type"]> {
  readonly kind: K;
  readonly index: number;
  readonly kept: KeptItem;
}

/** The kept call item behind an admitted call, by kind; a custom item's carries the one input string the walk held the call to (walk/steps.ts, NO_CUSTOM_INPUT). */
export type Retained =
  | RetainedItem<"function_call" | "local_shell_call">
  | (RetainedItem<"custom_tool_call"> & { readonly input: string })
  | RetainedItem<"web_search_call">;

/** A call whose output the walk admitted: text and image parts alone (walk/steps.ts, NO_OUTPUT_FORM). */
interface AnsweredCall extends Action {
  readonly output?: readonly AdmittedMessagePart[];
}

/** A call rendered from the profile's exemplar: no kept call item behind it. */
interface FreshCall extends AnsweredCall {
  readonly retained?: undefined;
}

/** A call rendered from a kept function_call or local_shell_call item. */
interface RetainedCall extends AnsweredCall {
  readonly retained: RetainedItem<"function_call" | "local_shell_call">;
}

/** A call rendered from a kept custom_tool_call item, its input one string. */
interface RetainedCustomCall extends AnsweredCall {
  readonly retained: RetainedItem<"custom_tool_call"> & { readonly input: string };
}

/** A call rendered from a kept web_search_call item, which no output item answers (walk/steps.ts, WEB_SEARCH_OUTPUT). */
interface RetainedWebSearch extends Action {
  readonly retained: RetainedItem<"web_search_call">;
  readonly output?: undefined;
}

/** An action as the walk admitted it, by the kept call item it renders from. */
export type AdmittedAction = FreshCall | RetainedCall | RetainedCustomCall | RetainedWebSearch;

/** The admitted calls an output item answers: every kind but a web search, with the output that answers it (the empty list an answer with no parts). */
export type AnsweringCall = Exclude<AdmittedAction, RetainedWebSearch> & {
  readonly output: readonly AdmittedMessagePart[];
};

/** Whether an output item answers the call: it has an output (a web search's is refused by path, walk/steps.ts WEB_SEARCH_OUTPUT). */
function answers(action: AdmittedAction): action is AnsweringCall {
  return action.output !== undefined;
}

/** An action marker with the action it names, which the walk resolved (walk/steps.ts, NO_ACTION). */
interface Marker<A extends Action = AdmittedAction> extends ActionPart {
  readonly action: A;
}

/** A content part the rollout has an item for, as the walk admits a step's content: a message part `M`, a reasoning part, or a marker carrying its action `A` (walk/steps.ts, NO_ITEM). */
export type ItemPart<
  A extends Action = AdmittedAction,
  M extends MessagePart = AdmittedMessagePart,
> = M | ReasoningPart | Marker<A>;

/**
 * A step as the walk admitted it: its content of item parts, its actions of `A`. The walk reads a step by plain
 * actions and images while a call rule is still open (session/assignments.ts), since the plan reads neither a
 * call's kept item nor an image's bytes; every reader after it takes the admitted ones.
 */
export interface AdmittedStep<
  A extends Action = AdmittedAction,
  M extends MessagePart = AdmittedMessagePart,
> extends Step {
  readonly content?: readonly ItemPart<A, M>[];
  readonly actions?: readonly A[];
}

/** The root trajectory with its steps as the walk admitted them. */
export interface AdmittedTrajectory extends TrajectoryWithSteps {
  readonly steps: readonly AdmittedStep[];
}

/** A message part as planned: the part, and the kept element it is written as, by its index in the kept message's content; none for a part rendered anew (messageElements). */
export interface PlannedPart<M extends MessagePart = AdmittedMessagePart> {
  readonly part: M;
  readonly element?: number;
}

/** A message of the step's role from a run of parts; none for a kept message no part expresses, kept under its id. */
interface MessageSlot<M extends MessagePart = AdmittedMessagePart> {
  readonly kind: "message";
  readonly role: MessageRole;
  readonly kept?: number;
  readonly parts: readonly PlannedPart<M>[];
}

/** A reasoning item, from the kept one its part names when one. */
interface ReasoningSlot {
  readonly kind: "reasoning";
  readonly kept?: number;
  readonly part: ReasoningPart;
}

/** A call, from the kept call item its action names when one. */
interface CallSlot<A extends Action> {
  readonly kind: "call";
  readonly kept?: number;
  readonly action: A;
}

/** A kept item written as read: a harness control, or a kind of the model's carried with no part. */
interface BareSlot {
  readonly kind: "bare";
  readonly kept: number;
  readonly reads: BareReading;
}

/** The output of a call among the step's items. */
interface OutputSlot {
  readonly kind: "output";
  readonly action: AnsweringCall;
}

/** One item a step writes, before rendering; `kept` is the kept item it renders from, when one. */
export type ItemSlot<
  A extends Action = AdmittedAction,
  M extends MessagePart = AdmittedMessagePart,
> = MessageSlot<M> | ReasoningSlot | CallSlot<A> | BareSlot | OutputSlot;

/**
 * What the reader makes of a kept item written as read: a `control` of the harness's (ITEM_KINDS) is a bare
 * step and closes the open response; an `answer` (a tool search output paired with its call, searchOutputReading)
 * ends the response as an output does and is placed among the outputs; a `carried` item of the model's is one
 * more item of the response.
 */
type BareReading = "control" | "answer" | "carried";

/**
 * A step's items: the response's own, then its outputs (the calls' outputs and the tool search outputs it
 * carries, kept ones in their file order, fresh ones after in the calls' order), and whether every kept line of
 * the step (its items, its usage record, its outputs) still stands in its file order, so the writer may place
 * them at their recorded ordinals.
 */
export interface StepPlan {
  readonly items: readonly ItemSlot[];
  readonly outputs: readonly ItemSlot[];
  readonly retainedOrder: boolean;
}

/** Where a planned line lands, and its rank among the lines planned, which settles equal keys. */
type Placed = PlacedLine;

/** One line of the body as planned: where it lands, and what it is; a `session_meta` is a segment's header, the file's first line. */
export type PlannedLine =
  | (Placed & { readonly kind: "session_meta"; readonly segment: number })
  | (Placed & { readonly kind: "context"; readonly index: number; readonly line: ContextLine })
  | (Placed & { readonly kind: "turn_context"; readonly step: number })
  | (Placed & { readonly kind: "item"; readonly step: number; readonly slot: ItemSlot })
  | (Placed & { readonly kind: "usage"; readonly step: number })
  | (Placed & { readonly kind: "compacted"; readonly step: number });

/** The planned body: every line in file order, the empty turns gone, and each step's lines in writing order. */
export interface Plan {
  readonly lines: readonly PlannedLine[];
  readonly byStep: readonly (readonly PlannedLine[])[];
}

/** The line a part is written on: its own item's, else the step's kept message's. */
function lineOf(step: Step, part: ContentPart): LineEnvelope | undefined {
  const items = extensionOf<StepExtension>(step)?.items ?? [];
  const own = keptIndexOf(part);
  const messageLine = items.find((kept) => kept.item.type === "message")?.line;

  return own === undefined ? messageLine : (items[own]?.line ?? messageLine);
}

/**
 * A part as the block admission (blockEligible) sees it by its text alone: the model's where the step is the
 * agent's, retained where its line (lineOf) retains a source, and its text whatever element the plan writes it as.
 */
export function textCandidate(step: Step, part: ContentPart): BlockCandidate {
  return {
    assistant: step.source === "agent",
    retained: lineOf(step, part)?.metadata?.retained_source !== undefined,
    text: part.type === "text" ? part.text : undefined,
  };
}

// The block kind of each content part by its text alone (blockKind): the base by the reader's mark where the
// admission admits the part (its text is free; a mark on a person's text or on the model's is no base, as the
// walk reads it, derivable in walk/steps.ts); none where the part is a person's text, or no longer the block it
// was read as. What the role of a step with no kept message is read from, whose fresh texts render under that
// role.
function kindsByText(step: Step): (InjectedKind | undefined)[] {
  return (step.content ?? []).map((part) => {
    const candidate = textCandidate(step, part);
    if (extensionOf<PartExtension>(part)?.injected?.kind === BASE_INSTRUCTIONS) {
      return blockEligible(candidate) ? BASE_INSTRUCTIONS : undefined;
    }

    return blockKind({ ...candidate, baseText: undefined });
  });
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
      kept.item.role === "user" && kept.line.metadata?.retained_source === undefined;

    return harnessUser ? "user" : "developer";
  }

  const kinds = kindsByText(step);

  return kinds.some((kind) => kind !== undefined && USER_ROLE_KINDS.has(kind))
    ? "user"
    : "developer";
}

/** A reasoning part or a marker: the item parts with an item of their own, where a message part joins a run. */
function hasOwnItem<A extends Action, M extends MessagePart>(
  part: ItemPart<A, M>,
): part is ReasoningPart | Marker<A> {
  return part.type === "reasoning" || part.type === "action";
}

/**
 * Whether a kept message goes back as read under a planned message slot: the slot keeps it under its role, and
 * every part is written as the element at its place, no element added or gone. Else the writer renders the
 * message anew: the kept item with its keys, the slot's role, and the content the parts bind or render.
 */
export function messageStands(
  own: KeptItem,
  slot: Extract<ItemSlot, { kind: "message" }>,
): boolean {
  const content = Array.isArray(own.item.content) ? own.item.content : [];

  return (
    own.item.role === slot.role &&
    content.length === slot.parts.length &&
    slot.parts.every(({ element }, i) => element === i)
  );
}

/** The kept item a slot renders from, when one. */
function keptOf(slot: ItemSlot<Action, MessagePart>): number | undefined {
  return slot.kind === "output" ? undefined : slot.kept;
}

/** The kept item a part names, when it names one. */
function keptIndexOf(part: ContentPart): number | undefined {
  return extensionOf<{ item?: number }>(part)?.item;
}

/**
 * Whether a kept element reads back to a part, so the element goes back as it was: a text element of either type
 * with the same text, or an image the reader would read to the same source (its bytes' digest and media type, or
 * its URL and media type).
 */
export function unchangedPart(part: MessagePart, element: JsonValue | undefined): boolean {
  if (!isJsonObject(element)) return false;

  if (part.type === "text")
    return TEXT_PART_TYPES.has(String(element.type)) && element.text === part.text;

  if (element.type !== "input_image" || typeof element.image_url !== "string") return false;

  const { digest, uri, media_type } = part.source;
  const { bytes: _bytes, ...read } = imageSourceOf(element.image_url);

  return isDeepStrictEqual(read, compact({ digest, uri, media_type }));
}

/**
 * The parts of a kept list of elements (a message's content, an output's list), each with the kept element it is
 * written as: the element at the part's place where the part reads back to it, else the first element not yet
 * taken that reads back to the part; none for a part rendered anew (the list goes back as read when every part
 * binds its own place and no element is left).
 */
export function boundElements<M extends MessagePart>(
  elements: readonly JsonValue[],
  parts: readonly M[],
): PlannedPart<M>[] {
  // By position first: a part that reads back to the element at its place keeps it, so an element edited in place
  // among equals is the one edited, not its twin; by content after, among the elements left.
  const taken = new Set<number>();
  const inPlace = parts.map((part, i) => {
    if (!unchangedPart(part, elements[i])) return undefined;

    taken.add(i);

    return i;
  });

  return parts.map((part, i) => {
    const place = inPlace[i];
    if (place !== undefined) return { part, element: place };

    const at = elements.findIndex((element, e) => !taken.has(e) && unchangedPart(part, element));
    if (at === -1) return { part };

    taken.add(at);

    return { part, element: at };
  });
}

// The parts of a message as planned (boundElements) while the kept message has the message's role; every part
// renders anew once the role changed, since a text's element type follows the role.
function messageElements<M extends MessagePart>(
  own: KeptItem | undefined,
  parts: readonly M[],
  role: MessageRole,
): PlannedPart<M>[] {
  if (own === undefined || own.item.role !== role) return parts.map((part) => ({ part }));

  return boundElements(Array.isArray(own.item.content) ? own.item.content : [], parts);
}

// The element types a message slot's parts are written as: the kept element's where the plan keeps one, else
// the role's.
function elementTypes(slot: MessageSlot<MessagePart>, kept: readonly KeptItem[]): unknown[] {
  const own = slot.kept === undefined ? undefined : kept[slot.kept];
  const content = Array.isArray(own?.item.content) ? own.item.content : [];

  return slot.parts.map(({ element }) => {
    const kept = element === undefined ? undefined : content[element];

    return isJsonObject(kept) ? kept.type : TEXT_TYPE_BY_ROLE[slot.role];
  });
}

/** The kept message a part names, when it names one. */
function namedMessage(kept: readonly KeptItem[], part: MessagePart): number | undefined {
  const index = keptIndexOf(part);

  return index !== undefined && kept[index]?.item.type === "message" ? index : undefined;
}

/** A run of message parts split by the kept message each names; a fresh part joins the nearest kept part before it, else the one after it. */
interface MessageGroup<M extends MessagePart> {
  index?: number;
  readonly names: Set<number>;
  readonly parts: M[];
}

// The model's parts split by the kept message each names; a person's or the harness's step is one message item,
// so its whole run is one group under the first kept message it names, whatever items its parts came from.
function messageGroups<M extends MessagePart>(
  kept: readonly KeptItem[],
  run: readonly M[],
  role: MessageRole,
): MessageGroup<M>[] {
  const groups: MessageGroup<M>[] = [];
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

// The messages of one run of message parts, each kept identity taken by the first group that names it; a group
// naming none takes the first kept message no group has taken, so replaced content keeps the message's identity;
// every kept message a group's parts came from is expressed by that group.
function messageSlots<M extends MessagePart>(
  kept: readonly KeptItem[],
  run: readonly M[],
  role: MessageRole,
  expressed: Set<number>,
): MessageSlot<M>[] {
  return messageGroups(kept, run, role).map((group) => {
    const named = group.index !== undefined && !expressed.has(group.index) ? group.index : -1;
    const index =
      named === -1
        ? kept.findIndex((own, i) => own.item.type === "message" && !expressed.has(i))
        : named;
    for (const name of group.names) expressed.add(name);
    if (index !== -1) expressed.add(index);

    const own = index === -1 ? undefined : kept[index];

    return {
      kind: "message",
      role,
      kept: own === undefined ? undefined : index,
      parts: messageElements(own, group.parts, role),
    };
  });
}

// A call renders from the kept call item its action names, else afresh.
function callSlot<A extends Action>(kept: readonly KeptItem[], action: A): CallSlot<A> {
  const index = extensionOf<ActionExtension>(action)?.item;
  const own = index === undefined ? undefined : kept[index];

  return own !== undefined && isCallKind(own.item.type)
    ? { kind: "call", kept: index, action }
    : { kind: "call", action };
}

// A reasoning part renders from the kept reasoning item it names, else afresh; a marker is its action's call.
function partSlot<A extends Action>(
  kept: readonly KeptItem[],
  part: ReasoningPart | Marker<A>,
): ReasoningSlot | CallSlot<A> {
  if (part.type === "action") return callSlot(kept, part.action);

  const index = keptIndexOf(part);

  return index !== undefined && kept[index]?.item.type === "reasoning"
    ? { kind: "reasoning", kept: index, part }
    : { kind: "reasoning", part };
}

// What a kept item no part expresses goes back as: a bare item (a harness control, or a kind of the model's the
// reader carries with no part) as read; a message that was empty as read in the model's response (no part could
// express either), or a message when the step writes no other item, under its id with no content; nothing for a
// kind a part would have expressed.
function unexpressedSlot(
  index: number,
  kept: readonly KeptItem[],
  role: MessageRole,
  alone: boolean,
): MessageSlot<never> | BareSlot | undefined {
  const own = kept[index] as KeptItem;
  const { type } = own.item;
  const message = type === "message";
  const content = message || type === "reasoning" || isCallKind(type);
  if (content !== message) return undefined;
  if (!message) return { kind: "bare", kept: index, reads: bareReadingOf(kept, index) };

  const empty = Array.isArray(own.item.content) && own.item.content.length === 0;
  if (!alone && (!empty || role !== "assistant")) return undefined;

  return { kind: "message", role, kept: index, parts: [] };
}

// What the reader makes of a kept item written as read (BareReading).
function bareReadingOf(kept: readonly KeptItem[], index: number): BareReading {
  if (kindOf(kept[index]?.item.type)?.side === "control") return "control";

  const own = kept[index];

  return own !== undefined && searchOutputReading(own.item, kept.slice(0, index)) === "paired"
    ? "answer"
    : "carried";
}

// A kept item no part expresses keeps its place among the step's kept items.
function withUnexpressed<A extends Action, M extends MessagePart>(
  items: ItemSlot<A, M>[],
  kept: readonly KeptItem[],
  role: MessageRole,
  expressed: ReadonlySet<number>,
): ItemSlot<A, M>[] {
  const alone = items.length === 0;
  for (const index of kept.keys()) {
    const slot = expressed.has(index) ? undefined : unexpressedSlot(index, kept, role, alone);
    if (slot === undefined) continue;

    const at = items.findIndex((built) => {
      const named = keptOf(built);

      return named !== undefined && named > index;
    });
    items.splice(at === -1 ? items.length : at, 0, slot);
  }

  return items;
}

/** The kept line a slot renders from, when it renders from one: its kept item's, or its output record's. */
function slotLine(step: Step, slot: ItemSlot<Action, MessagePart>): LineEnvelope | undefined {
  if (slot.kind === "output") return extensionOf<ActionExtension>(slot.action)?.output?.line;

  const kept = extensionOf<StepExtension>(step)?.items ?? [];

  return slot.kept === undefined ? undefined : kept[slot.kept]?.line;
}

/** The time a slot's line carries of its own: a call its action's start, an output its action's end. */
export function slotTime(slot: ItemSlot<Action, MessagePart>): string | undefined {
  if (slot.kind === "call") return slot.action.start_time;

  return slot.kind === "output" ? slot.action.end_time : undefined;
}

// Whether a bare slot is the output of a tool search the harness ran (an `answer`), which Codex writes after
// the response's usage record as it writes a call's output, so it is placed among the outputs; a provider's
// inline search output keeps its place among the items.
function isCarriedOutput(slot: ItemSlot<Action, MessagePart>): boolean {
  return slot.kind === "bare" && slot.reads === "answer";
}

// The outputs of a step: its answered calls' (each the output of a call among the items, so the output answers
// the item the plan renders for its action, never a kept item that happens to carry its id) and the tool search
// outputs it carries, the kept ones in their file order (tools finish in any order), fresh ones after them in
// the calls' order.
function outputSlots(
  step: Step,
  items: readonly ItemSlot[],
  carried: readonly ItemSlot[],
): ItemSlot[] {
  const answered = items.flatMap((slot): ItemSlot[] =>
    slot.kind === "call" && answers(slot.action) ? [{ kind: "output", action: slot.action }] : [],
  );
  const ordinalOf = (slot: ItemSlot) => slotLine(step, slot)?.ordinal;
  const kept = [...answered, ...carried]
    .filter((slot) => ordinalOf(slot) !== undefined)
    .toSorted((a, b) => (ordinalOf(a) as number) - (ordinalOf(b) as number));

  return [...kept, ...answered.filter((slot) => ordinalOf(slot) === undefined)];
}

// Whether every kept line of the step (its items, its usage record, its outputs) still stands in its file order.
function retainedOrderOf(
  step: Step,
  items: readonly ItemSlot<Action, MessagePart>[],
  outputs: readonly ItemSlot<Action, MessagePart>[],
): boolean {
  const usage = extensionOf<StepExtension>(step)?.usage?.line.ordinal;
  const ordinals = [
    ...items.flatMap((slot) => slotLine(step, slot)?.ordinal ?? []),
    ...(usage === undefined ? [] : [usage]),
    ...outputs.flatMap((slot) => slotLine(step, slot)?.ordinal ?? []),
  ];

  return ordinals.every(
    (ordinal, position) => position === 0 || ordinal > (ordinals[position - 1] ?? -1),
  );
}

// A step's content with every call named, as the reader gives it back (markedContent in atif/document/model.ts):
// the parts as given, then a marker for each action no part names (unmarkedActions), each carrying its action.
function itemContent<A extends Action, M extends MessagePart>(
  step: AdmittedStep<A, M>,
): ItemPart<A, M>[] {
  const appended = unmarkedActions(step).map(
    (action): Marker<A> => ({ type: "action", action_id: action.action_id, action }),
  );

  return [...(step.content ?? []), ...appended];
}

// The items the step's parts express, in part order, a call for every action no part names after them
// (itemContent), with the kept items they express.
function expressedSlots<A extends Action, M extends MessagePart>(
  step: AdmittedStep<A, M>,
  kept: readonly KeptItem[],
  role: MessageRole,
): { readonly items: ItemSlot<A, M>[]; readonly expressed: Set<number> } {
  const items: ItemSlot<A, M>[] = [];
  const expressed = new Set<number>();
  let run: M[] = [];
  for (const part of itemContent(step)) {
    if (!hasOwnItem(part)) {
      run.push(part);
      continue;
    }

    items.push(...messageSlots(kept, run, role, expressed));
    run = [];
    items.push(partSlot(kept, part));
  }
  items.push(...messageSlots(kept, run, role, expressed));
  for (const slot of items) {
    const index = keptOf(slot);
    if (index !== undefined) expressed.add(index);
  }

  return { items, expressed };
}

/** A step's items before its outputs: the items in order, and the tool search outputs it carries, set apart. */
export interface StepSlots<
  A extends Action = AdmittedAction,
  M extends MessagePart = AdmittedMessagePart,
> {
  readonly items: ItemSlot<A, M>[];
  readonly carried: ItemSlot<A, M>[];
}

/**
 * The items of one step that is no compaction, in part order: a run of message parts as the messages it names
 * (each kept identity once), a reasoning part as its item, a marker as its call, a call no part names after them
 * (itemContent); a kept item no part expresses at its kept place; a step with no item at all as one empty
 * message. The tool search outputs it carries are set apart (`carried`), placed among the outputs by planItems.
 */
export function planSlots<A extends Action, M extends MessagePart>(
  step: AdmittedStep<A, M>,
): StepSlots<A, M> {
  const kept = extensionOf<StepExtension>(step)?.items ?? [];
  const role = messageRole(step);
  const { items, expressed } = expressedSlots(step, kept, role);
  const [carried, all] = partition(withUnexpressed(items, kept, role, expressed), isCarriedOutput);
  if (all.length === 0) all.push({ kind: "message", role, parts: [] });

  return { items: all, carried };
}

/**
 * The items of one step that is no compaction (planSlots), then the outputs of its answered calls and the tool
 * search outputs it carries, and whether its kept lines keep their file order.
 */
export function planItems(step: AdmittedStep): StepPlan {
  const { items, carried } = planSlots(step);
  const outputs = outputSlots(step, items, carried);

  return { items, outputs, retainedOrder: retainedOrderOf(step, items, outputs) };
}

/**
 * The text parts of a step the writer writes as input_text elements, which alone the reader reads a block or the
 * base from: a kept input_text element the part goes back as, or a text rendered anew under the person's or the
 * harness's role; a kept output_text element goes back as it is, and a text the model's role renders is one.
 */
export function inputTexts(step: AdmittedStep<Action, MessagePart>): ReadonlySet<ContentPart> {
  const kept = extensionOf<StepExtension>(step)?.items ?? [];
  const inputs = new Set<ContentPart>();
  for (const slot of planSlots(step).items) {
    if (slot.kind !== "message") continue;

    const types = elementTypes(slot, kept);
    for (const [i, { part }] of slot.parts.entries()) {
      if (part.type === "text" && types[i] === "input_text") inputs.add(part);
    }
  }

  return inputs;
}

/**
 * The block kind of each content part as the reader will read it back: kindsByText where the text is written as
 * an input_text element (inputTexts), none for a text written as an output_text, which the reader reads as a
 * text whatever it says. Compaction retention and the request derivation read the blocks from this.
 */
export function injectedKinds(
  step: AdmittedStep<Action, MessagePart>,
): (InjectedKind | undefined)[] {
  const inputs = inputTexts(step);
  const kinds = kindsByText(step);

  return (step.content ?? []).map((part, i) =>
    part.type === "text" && !inputs.has(part) ? undefined : kinds[i],
  );
}

/** The writer's cursor: a kept line lands at its ordinal, a fresh one right after the cursor, which both move. */
class Cursor {
  #key: Key = { major: 0, minor: 0 };

  put(ordinal: number | undefined): Key {
    const key: Key =
      ordinal === undefined
        ? { major: this.#key.major, minor: this.#key.minor + 1 }
        : { major: ordinal, minor: 0 };
    if (compareKeys(key, this.#key) > 0) this.#key = key;

    return key;
  }

  major(): number {
    return this.#key.major;
  }

  /** Move past the kept ordinal `key`, never back. */
  after(key: number): void {
    if (key > this.#key.major) this.#key = { major: key, minor: 0 };
  }

  rewind(): void {
    this.#key = { major: 0, minor: 0 };
  }
}

// The planner's state over the steps: the cursor, the rank of the next line, and whether a turn was opened.
class Planner {
  readonly #cursor = new Cursor();
  readonly #steps: readonly AdmittedStep[];
  readonly #tails: readonly number[];
  readonly #maxKept: number;
  readonly #firstKeptTurn: number | undefined;
  #order = 0;
  #turnPlaced = false;

  constructor(
    steps: readonly AdmittedStep[],
    context: readonly ContextLine[],
    headers: readonly number[],
  ) {
    this.#steps = steps;
    this.#maxKept = Math.max(
      0,
      ...context.map((line) => line.ordinal),
      ...steps.flatMap(keptOrdinals),
      ...headers,
    );
    const turnContexts = context.flatMap((line) =>
      line.type === "turn_context" ? [line.ordinal] : [],
    );
    this.#firstKeptTurn = turnContexts.length === 0 ? undefined : Math.min(...turnContexts);
    this.#tails = tailsOf(steps, turnContexts, this.#maxKept);
  }

  /**
   * The lines before the body: the first header at 0, each later segment's header at its kept ordinal (not a
   * turn's boundary, so a fresh step after a segment's last step lands after the next header, in the successor),
   * then the kept context lines at their ordinals.
   */
  head(context: readonly ContextLine[], headers: readonly number[]): PlannedLine[] {
    const lines: PlannedLine[] = [this.#placed(0, { kind: "session_meta", segment: 0 })];
    for (const [index, ordinal] of headers.entries()) {
      lines.push(this.#placed(ordinal, { kind: "session_meta", segment: index + 1 }));
    }
    for (const [index, line] of context.entries()) {
      lines.push(this.#placed(line.ordinal, { kind: "context", index, line }));
    }
    this.#cursor.rewind();

    return lines;
  }

  /** One step's lines, in writing order. */
  step(position: number): PlannedLine[] {
    const step = this.#steps[position] as AdmittedStep;
    const moved = this.#displaced(step);
    const lines =
      step.compaction === undefined
        ? this.#response(step, position, moved)
        : [this.#compacted(step, position, moved)];
    if (firstKeptOrdinal(step) !== undefined && !moved) {
      this.#cursor.after(this.#tails[position] ?? this.#maxKept);
    }

    return lines;
  }

  // A kept step is displaced when the cursor passed its first kept line (the cursor is never behind a line
  // placed): the trajectory moved it before a kept step that preceded it in the file, gave it the ordinal of one,
  // put a fresh step before it, or an earlier step's kept lines reach past its own; its kept ordinals would put
  // its lines before lines already placed, or its fresh turn after its own lines, so it is placed by the cursor,
  // like a fresh step.
  #displaced(step: Step): boolean {
    const first = firstKeptOrdinal(step);

    return first !== undefined && this.#cursor.major() >= first;
  }

  #placed<T extends object>(ordinal: number | undefined, line: T): T & Placed {
    return { ...line, key: this.#cursor.put(ordinal), order: this.#order++ };
  }

  #inTurn(): boolean {
    return (
      this.#turnPlaced ||
      (this.#firstKeptTurn !== undefined && this.#cursor.major() >= this.#firstKeptTurn)
    );
  }

  #compacted(step: Step, position: number, moved: boolean): PlannedLine {
    const kept = extensionOf<CompactionExtension>(step)?.compacted;
    const ordinal = kept === undefined || moved ? undefined : kept.line.ordinal;

    return this.#placed(ordinal, { kind: "compacted", step: position });
  }

  // A kept step in its file order anchors at its first kept line before anything is decided from the cursor, so
  // a fresh line it gained lands inside its own turn and its kept turn context counts as its own. A turn starts
  // at a fresh user step (at every user step when the file kept no turn context), and before an agent step
  // outside every turn when it is fresh or writes a usage record, so no usage record sits outside a turn.
  #response(step: AdmittedStep, position: number, moved: boolean): PlannedLine[] {
    const items = planItems(step);
    const fresh = extensionOf<StepExtension>(step)?.items === undefined;
    const agent = step.source === "agent";
    const first = firstKeptOrdinal(step);
    if (first !== undefined && !moved) this.#cursor.after(first - 1);

    const lines: PlannedLine[] = [];
    const starts = step.source === "user" && (fresh || this.#firstKeptTurn === undefined);
    const outside = agent && !this.#inTurn() && (fresh || step.metrics !== undefined);
    if (starts || outside) {
      lines.push(this.#placed(undefined, { kind: "turn_context", step: position }));
      this.#turnPlaced = true;
    }

    const retained = items.retainedOrder && !moved;
    const item = (slot: ItemSlot): PlannedLine =>
      this.#placed(retained ? slotLine(step, slot)?.ordinal : undefined, {
        kind: "item",
        step: position,
        slot,
      });
    lines.push(...items.items.map(item));
    if (agent && step.metrics !== undefined) {
      const kept = extensionOf<StepExtension>(step)?.usage?.line.ordinal;
      lines.push(this.#placed(retained ? kept : undefined, { kind: "usage", step: position }));
    }
    lines.push(...items.outputs.map(item));

    return lines;
  }
}

// Whether the line at `index` follows a compacted line, world lines alone between them: the turn context a
// compaction writes after its line.
function afterCompaction(sorted: readonly PlannedLine[], index: number): boolean {
  for (let at = index - 1; at >= 0; at -= 1) {
    const before = sorted[at];
    if (before?.kind === "context" && before.line.type === "world_state") continue;

    return before?.kind === "compacted";
  }

  return false;
}

// A turn is its items: a turn context that no item follows before the next turn context, or the end of the file,
// opened a turn whose steps the trajectory removed, and goes with them. The turn context a compaction writes after
// its line is the compaction's, not a turn's opening, and stays: a post-turn compaction's is the completed turn's
// again, the next turn's context right behind it (GAPS `compaction-usage`).
function withoutEmptyTurns(sorted: readonly PlannedLine[]): PlannedLine[] {
  return sorted.filter((line, index) => {
    if (!isTurnContextLine(line) || afterCompaction(sorted, index)) return true;

    const rest = sorted.slice(index + 1);
    const next = rest.findIndex(isTurnContextLine);

    return (next === -1 ? rest : rest.slice(0, next)).some((later) => later.kind === "item");
  });
}

// The plan's context lines under the indexes `origin` gives them.
function withIndexes(plan: Plan, origin: readonly number[]): Plan {
  const mapped = new Map(
    plan.lines.map((line) => [
      line,
      line.kind === "context" ? { ...line, index: origin[line.index] ?? line.index } : line,
    ]),
  );

  return {
    lines: plan.lines.map((line) => mapped.get(line) ?? line),
    byStep: plan.byStep.map((own) => own.map((line) => mapped.get(line) ?? line)),
  };
}

// One reading of the plan over the context lines given, the empty turns gone.
function planOnce(
  steps: readonly AdmittedStep[],
  context: readonly ContextLine[],
  headers: readonly number[],
): Plan {
  const planner = new Planner(steps, context, headers);
  const lines = planner.head(context, headers);
  const byStep: PlannedLine[][] = [];
  for (const position of steps.keys()) {
    const own = planner.step(position);
    byStep.push(own);
    lines.push(...own);
  }
  const sorted = lines.toSorted(byPlace);
  const kept = new Set(withoutEmptyTurns(sorted));

  return {
    lines: sorted.filter((line) => kept.has(line)),
    byStep: byStep.map((own) => own.filter((line) => kept.has(line))),
  };
}

/**
 * The plan of the body for `steps` beside the kept `context` lines: session_meta first, the context lines at
 * their ordinals, then each step in order. A kept step in its file order anchors just before its first kept line
 * and afterwards moves the cursor past its turn's tail; a displaced kept step (one a line of a step before it
 * reached, see the planner) lands by the cursor like a fresh one. A step's lines are its items, its usage record
 * when it counts, then its outputs, each at its kept ordinal while the step keeps its file order, else after the
 * cursor. The lines sort by key, a context line before a step's line at one ordinal, and the empty turns go; the
 * plan is then read again without the turn contexts it removed, until none goes. A context line's `index` is its
 * place as given; `headers` are a lineage's later headers' kept ordinals, each a kept line opening its segment.
 */
export function planLines(
  steps: readonly AdmittedStep[],
  context: readonly ContextLine[],
  headers: readonly number[] = [],
): Plan {
  let kept = context.map((line, index) => ({ line, index }));
  for (;;) {
    const plan = planOnce(
      steps,
      kept.map(({ line }) => line),
      headers,
    );
    const placed = new Set(
      plan.lines.flatMap((line) => (line.kind === "context" ? [line.index] : [])),
    );
    if (placed.size === kept.length) {
      return withIndexes(
        plan,
        kept.map(({ index }) => index),
      );
    }

    kept = kept.filter((_entry, i) => placed.has(i));
  }
}

/** The reader's open response: whether an output or a usage record has arrived for it. */
interface OpenResponse {
  answered: boolean;
  counted: boolean;
}

// What one planned item does to the reader's open response: an output, or a bare item read as an answer,
// answers it; a message of the person's or the harness's, or a bare control of the harness's, closes it; any other
// item (a carried item of the model's among them) opens a new response after an output or a usage record.
function afterItem(open: OpenResponse | undefined, slot: ItemSlot): OpenResponse | undefined {
  const answers = slot.kind === "output" || (slot.kind === "bare" && slot.reads === "answer");
  if (answers) {
    if (open !== undefined) open.answered = true;

    return open;
  }
  const closes =
    (slot.kind === "bare" && slot.reads === "control") ||
    (slot.kind === "message" && slot.role !== "assistant");
  if (closes) return undefined;

  return open === undefined || open.answered || open.counted
    ? { answered: false, counted: false }
    : open;
}

// Whether a usage line, the step's own or a kept context line, is given to the open response: yes while it has
// none. The step's own record then counts the response; a kept context line that is given is one the walk drops,
// so it counts nothing, and the next kept line is judged against the same response.
function usageTaken(open: OpenResponse | undefined, line: PlannedLine): boolean {
  const usage =
    line.kind === "usage" || (line.kind === "context" && line.line.type === "token_usage_record");
  if (!usage || open === undefined || open.counted) return false;
  if (line.kind === "usage") open.counted = true;

  return true;
}

/**
 * The kept context usage lines the reader would give to a response: it gives a usage line to the response open
 * when the line arrives while that response has none; a compacted line closes the open response.
 */
export function attachedUsageLines(plan: Plan): number[] {
  let open: OpenResponse | undefined;
  const attached: number[] = [];
  for (const line of plan.lines) {
    if (line.kind === "compacted") open = undefined;
    else if (line.kind === "item") open = afterItem(open, line.slot);
    else if (usageTaken(open, line) && line.kind === "context") attached.push(line.index);
  }

  return attached;
}

/** Whether a planned line is a turn context, kept or opened. */
export function isTurnContextLine(line: PlannedLine): boolean {
  return (
    line.kind === "turn_context" || (line.kind === "context" && line.line.type === "turn_context")
  );
}

/** Whether the plan writes a turn context, kept or opened, once the empty turns are gone. */
export function writesTurnContext(plan: Pick<Plan, "lines">): boolean {
  return plan.lines.some(isTurnContextLine);
}

/**
 * Where a planned line's time comes from: the step's own start or end, a call's own time (its action by id, since
 * the step's place on the document is the admission's to know), a kept line's own timestamp (which the step's
 * record holds), or the write instant.
 */
type TimeOrigin =
  | { readonly kind: "step"; readonly field: "start_time" | "end_time" }
  | {
      readonly kind: "action";
      readonly action_id: string;
      readonly field: "start_time" | "end_time";
    }
  | { readonly kind: "kept" }
  | { readonly kind: "now" };

/** One candidate for a planned line's time, and where it comes from. */
export interface TimeSource {
  readonly time: string;
  readonly from: TimeOrigin;
}

// The candidates for one planned line's time (an item, the usage record, or the compacted line), in the writer's
// order: a call its action's start and an output its action's end; otherwise the step's start on its first line
// and its end on its last; a kept line keeps its own timestamp while no time names it, which is what reading it
// gave; what is left falls to the step's start, then to the write instant, which closes every list.
function timeCandidates(
  step: Step,
  slots: readonly PlannedLine[],
  index: number,
  now: string,
): TimeSource[] {
  const slot = slots[index];
  const last = slots.length - 1;
  const named = slot?.kind === "item" ? namedTimeOf(slot.slot) : undefined;
  const start = fieldTime(step, "start_time");
  const end = fieldTime(step, "end_time");
  const keptTime = slot === undefined ? undefined : keptTimeOf(step, slot);
  const kept: TimeSource | undefined =
    keptTime === undefined ? undefined : { time: keptTime, from: { kind: "kept" } };
  let order: readonly (TimeSource | undefined)[];
  if (index === 0 && index === last) order = [named, start, end, kept];
  else if (index === 0) order = [named, start, kept];
  else if (index === last) order = [named, end, kept, start];
  else order = [named, kept, start];

  return [
    ...order.filter((source): source is TimeSource => source !== undefined),
    { time: now, from: { kind: "now" } },
  ];
}

// One timestamp per line of a step: the first candidate of each (timeCandidates).
function slotTimes(step: Step, slots: readonly PlannedLine[], now: string): string[] {
  return slots.map((_slot, index) => timeCandidates(step, slots, index, now)[0]?.time ?? now);
}

// The step's start or end as a time source, where it names one.
function fieldTime(step: Step, field: "start_time" | "end_time"): TimeSource | undefined {
  const time = step[field];

  return time === undefined ? undefined : { time, from: { kind: "step", field } };
}

// The time a slot's line carries of its own, and where it comes from: a call its action's start, an output its
// action's end, the action named by its id.
function namedTimeOf(slot: ItemSlot): TimeSource | undefined {
  const time = slotTime(slot);
  if (time === undefined || (slot.kind !== "call" && slot.kind !== "output")) return undefined;

  return {
    time,
    from: {
      kind: "action",
      action_id: slot.action.action_id,
      field: slot.kind === "call" ? "start_time" : "end_time",
    },
  };
}

/** The candidates for a step's first line's time in the writer's order (its first planned line's, turn context aside), which name the file where the step is the thread's first: the first that stands names it. */
export function startCandidates(
  step: Step,
  lines: readonly PlannedLine[],
  now: string,
): TimeSource[] {
  const slots = lines.filter((line) => line.kind !== "turn_context");

  return timeCandidates(step, slots, 0, now);
}

// The timestamp a planned line keeps from the file it was read from: an item's own line, the step's usage record,
// or its compacted line; none for a fresh line.
function keptTimeOf(step: Step, slot: PlannedLine): string | undefined {
  if (slot.kind === "item") return slotLine(step, slot.slot)?.timestamp;
  if (slot.kind === "compacted") {
    return extensionOf<CompactionExtension>(step)?.compacted?.line.timestamp;
  }

  return extensionOf<StepExtension>(step)?.usage?.line.timestamp;
}

// How the step's last item ends it, and the kept item it renders from when one: a message's or a call's status is
// the stop reason's source, a reasoning item's or a bare item's never is.
function lastItemEnd(step: AdmittedStep): {
  readonly end: ItemEnd;
  readonly kept: KeptItem | undefined;
} {
  const last = planItems(step).items.at(-1);
  if (last?.kind !== "message" && last?.kind !== "call") return { end: "none", kept: undefined };

  const kept =
    last.kept === undefined ? undefined : extensionOf<StepExtension>(step)?.items[last.kept];

  return { end: last.kind, kept };
}

/**
 * The stop reason a response's last item reads as on its own, apart from what the step names: a kept item's status
 * through the end-state table; a fresh message's `completed` and a fresh call's `tools`, the exemplar's status being
 * a done item's; none under an item of another kind, or on a step that is no response.
 */
export function ownStopReason(step: AdmittedStep): string | undefined {
  if (step.source !== "agent" || step.compaction !== undefined) return undefined;

  const { end, kept } = lastItemEnd(step);
  if (end === "none") return undefined;
  if (kept === undefined) return end === "call" ? "tools" : "completed";

  return stopReasonOf(itemStatusOf(kept.item), end);
}

/** The thread's start the writer puts in session_meta, which the file reads back as the trajectory's: the trajectory's own, else the projected first step's (its first line's time), else now. */
export function trajectoryStart(
  trajectory: Trajectory,
  first: Step | undefined,
  now: string,
): string {
  return trajectory.start_time ?? first?.start_time ?? now;
}

/** What the writer lays a step as, and what the file then reads back: its lines' times, and the step with those times on its start, its end and its calls and its stop reason as given, else its last item's own. */
export interface Projected {
  readonly times: readonly string[];
  readonly step: Step;
}

/**
 * The one projection of a step the writer and the admission share: the writer times the step's lines by it, and
 * the admission derives the file's status and rollups from the step it gives back, so no field of the read-back
 * is derived twice. `lines` are the step's planned lines; `now` stands in where no time names a line.
 */
export function projected(
  step: AdmittedStep,
  lines: readonly PlannedLine[],
  now: string,
): Projected {
  const slots = lines.filter((line) => line.kind !== "turn_context");
  const times = slotTimes(step, slots, now);
  const calls = new Map<string, { start?: string; end?: string }>();
  slots.forEach((line, index) => {
    if (line.kind !== "item" || (line.slot.kind !== "call" && line.slot.kind !== "output")) return;

    const id = line.slot.action.action_id;
    const own = calls.get(id) ?? {};
    calls.set(
      id,
      line.slot.kind === "call" ? { ...own, start: times[index] } : { ...own, end: times[index] },
    );
  });
  const actions = step.actions?.map((action) =>
    compact({
      ...action,
      start_time: calls.get(action.action_id)?.start ?? action.start_time,
      end_time: calls.get(action.action_id)?.end,
    }),
  );

  return {
    times,
    step: compact({
      ...step,
      start_time: times[0] ?? step.start_time,
      end_time: times.at(-1) ?? step.end_time,
      actions,
      stop_reason:
        step.source === "agent" ? (step.stop_reason ?? ownStopReason(step)) : step.stop_reason,
    }),
  };
}
