// Derived against live, on the wire: both requests go through the plug-in's dialect, the live one from the bytes it
// sent, and the two bodies are diffed as JSON values, so a provider's spelling kept in an extra counts as much as a
// word of the prompt. The harness's own run-to-run variation is honored first, by where each piece sits: a system
// block, or a part of its content list, that differs from the live one only inside the prompt's unstable spans
// takes the live text before the render; a string leaf of the wire at a path the two probe runs showed vary (an id
// the harness mints at the turn, a wall clock stamped into a message) takes the live text when the two differ only
// in tokens the plug-in's grammar owns on both sides. What remains is the open gaps that turn derived off, and the
// diff a check prints, each leaf headed by the step it came from.
//
// The step is the alignment's: every message and system block of a request placed in the trajectory, by the origin
// a derive wrote on it, for a request read off the wire by the origin of the derived request's message it pairs
// with by sequence where a derived request is at hand (the one with its signature, side, part kinds, calls, and
// text; else the one that agrees in side, part kinds, and calls, wherever it sits when the calls are not empty and
// in its gap when they are, the closest in text first; a message a derived message of its side left over in the
// same gap stands against, by its call or its text, is placed by what it carries; one nothing stands against has
// no step; a system block pairs by its text alone, the same, else the closest in its gap with something in
// common), else by the action ids and the order (the steps the compactions replaced passed over: the range each
// names, else all before it); the one function the check and `--map` both read.

import { stepIdAt } from "../../atif/document/model.ts";
import type { CompactionInfo, Step, TrajectoryWithSteps } from "../../atif/document/records.ts";
import type { Harness as Plugin } from "../../harnesses/contract/records.ts";
import {
  callsOrigin,
  type Dialect,
  type Message,
  type Origin,
  type Request,
  type SystemBlock,
  type SystemOrigin,
  type WireSite,
} from "../../request/records.ts";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import type { Gap } from "../store/records.ts";
import { type DiffEntry, pathOf, renderDiff, structuralDiff } from "./diff.ts";
import { type Pair, pairBySequence, type Score } from "./pair.ts";
import {
  agrees,
  callIds,
  closeness,
  hasSignal,
  hasWords,
  isResults,
  messageSide,
  type Side,
  Signed,
  sameSignature,
} from "./signature.ts";
import type { FilledPrompt } from "./slots.ts";
import { matchesShape, type StableShape, stableShape, variations } from "./unstable.ts";

// What the two sides of the report are called.
const LABELS = { before: "derived", after: "live" } as const;

// How many leaf paths a gap's note lists before counting the rest.
const PATHS_SHOWN = 3;

// The spaces between a map row's path and its place.
const MAP_GUTTER = 2;

// The score of a claim by a call the trajectory holds: above every claim by text, which is at most 4, one and
// the rank of a text holding the reference's whole.
const HELD_CALL = 5;

// The compaction boundary ATIF names for one that keeps the steps before it.
const APPEND = "append";

// What `systemText` joins the system blocks with, so the prompt's offsets map onto the blocks.
const BLOCK_SEPARATOR = "\n\n";

// The extras key a dialect keeps a system block's content list under.
const CONTENT_KEY = "content";

// The gap kind of a refusal that names no key of the live body.
const BODY_KIND = "body";

// The key a dialect's refusal names, as its message spells it.
const REFUSED_KEY = /^request body: ([A-Za-z_][A-Za-z0-9_]*)\b/;

// An index in a printed path, which a leaf pattern spells as `*`; a pattern may open some indices and fix others.
const INDEX = /\[\d+\]/g;
const ANY_INDEX = "[*]";

// The Chat dialect joins a content list's texts into the block's text with this; the block is recognized by it.
const CONTENT_SEPARATOR = "\n\n";

/** What a comparison left: the differing wire leaves, the gap per top-level wire key, and the report. */
export interface Remainder {
  readonly entries: readonly DiffEntry[];
  readonly gaps: readonly Gap[];
  readonly report: string;
}

/**
 * Where each system block, each message, and each part with a place of its own came from in the trajectory, by
 * index; none where the alignment places it nowhere (the turn's text on a live request, a block no derive named,
 * a part its message's place covers).
 */
export interface Alignment {
  readonly system: readonly (SystemOrigin | undefined)[];
  readonly messages: readonly (Origin | undefined)[];
  readonly parts: readonly (readonly (Origin | undefined)[])[];
}

/** The plug-in's grammar of what varies run to run, the one judge of a difference inside an unstable leaf. */
export type SpanNamer = Pick<Plugin, "unstableSpan">;

/** The wire paths the two probe runs showed vary, exact or with `*` for an index, and the grammar that settles a difference inside one. */
export interface UnstableLeaves {
  readonly paths: readonly string[];
  readonly namer: SpanNamer;
}

/** A text part of a block's content list, as a dialect keeps it in the block's extras. */
interface TextItem extends JsonObject {
  readonly text: string;
}

// The shape of a derived piece that sits at prompt offset `at` (before the prompt's start when negative): the
// piece's own text, with the prompt's spans that overlap it, or are insertion points inside it or at an edge,
// mapped onto it. Whatever lies outside the prompt has no span and must match exactly.
function pieceShape(piece: string, at: number, prompt: FilledPrompt): StableShape {
  const end = at + piece.length;
  const unstable = prompt.unstable
    .filter(
      (span) =>
        (span.start < end && span.end > at) ||
        (span.start === span.end && span.start >= at && span.start <= end),
    )
    .map((span) => ({ start: Math.max(span.start, at) - at, end: Math.min(span.end, end) - at }));

  return stableShape({ text: piece, unstable });
}

// The live text stands in for the derived piece when the two differ only inside the spans.
function alignedPiece(derived: string, live: string, at: number, prompt: FilledPrompt): string {
  if (derived === live) return derived;

  return matchesShape(live, pieceShape(derived, at, prompt)) ? live : derived;
}

function textItems(block: SystemBlock): TextItem[] | undefined {
  const content = block.extras?.[CONTENT_KEY];
  if (!Array.isArray(content)) return undefined;

  const items = content.filter(
    (item): item is TextItem => isJsonObject(item) && typeof item.text === "string",
  );
  const joined = items.map((item) => item.text).join(CONTENT_SEPARATOR);

  return items.length === content.length && joined === block.text ? items : undefined;
}

// A block is aligned only against a live block spelled the same way: both plain, as one piece; both a content
// list of one length, item by item at each item's own offset, so the spelling survives. Spelled apart, the block
// stays as derived and the wire shows the difference.
function alignedBlock(
  derived: SystemBlock,
  live: SystemBlock,
  at: number,
  prompt: FilledPrompt,
): SystemBlock {
  const items = textItems(derived);
  const liveItems = textItems(live);
  if (items === undefined && liveItems === undefined) {
    return { ...derived, text: alignedPiece(derived.text, live.text, at, prompt) };
  }

  if (items === undefined || liveItems === undefined || items.length !== liveItems.length) {
    return derived;
  }

  let offset = at;
  const aligned = items.map((item, index) => {
    const text = alignedPiece(item.text, liveItems[index]?.text ?? item.text, offset, prompt);
    offset += item.text.length + CONTENT_SEPARATOR.length;
    return { ...item, text };
  });

  return {
    ...derived,
    text: aligned.map((item) => item.text).join(CONTENT_SEPARATOR),
    extras: { ...derived.extras, [CONTENT_KEY]: aligned },
  };
}

function alignedAt(
  blocks: readonly SystemBlock[],
  liveBlocks: readonly SystemBlock[],
  shift: number,
  prompt: FilledPrompt,
): SystemBlock[] {
  let offset = 0;

  return blocks.map((block, index) => {
    const aligned = alignedBlock(block, liveBlocks[index] ?? block, offset - shift, prompt);
    offset += block.text.length + BLOCK_SEPARATOR.length;
    return aligned;
  });
}

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) found.push(at);

  return found;
}

// The blocks sit in the derived joined text at known offsets, and the prompt sits in that text whole, at the start
// or after what the derive put before it. Where the prompt text occurs more than once, the occurrence is the one
// whose alignment gives the live system back; failing that, the first. Blocks outside the prompt, and a joined text
// that does not hold the prompt, are left as derived.
function alignedSystem(derived: Request, live: Request, prompt: FilledPrompt): Request {
  const blocks = derived.system ?? [];
  const liveBlocks = live.system ?? [];
  if (prompt.text === "" || blocks.length === 0 || blocks.length !== liveBlocks.length)
    return derived;

  const joinedText = (list: readonly SystemBlock[]): string =>
    list.map((block) => block.text).join(BLOCK_SEPARATOR);
  const attempts = occurrences(joinedText(blocks), prompt.text).map((shift) =>
    alignedAt(blocks, liveBlocks, shift, prompt),
  );
  const [first] = attempts;
  if (first === undefined) return derived;

  const liveText = joinedText(liveBlocks);
  const exact = attempts.find((system) => joinedText(system) === liveText);

  return { ...derived, system: exact ?? first };
}

/** A printed path with every index opened to `*`: the pattern a profile keeps for a varying leaf. */
export function leafPattern(path: string): string {
  return path.replaceAll(INDEX, ANY_INDEX);
}

/** Whether a printed path is the pattern, each index of the path its own or under a `*`. */
export function leafMatches(path: string, pattern: string): boolean {
  const source = RegExp.escape(pattern).replaceAll("\\[\\*\\]", "\\[\\d+\\]");

  return new RegExp(`^${source}$`).test(path);
}

// Whether every place the two texts disagree is a token the grammar owns on both sides.
function ownedThroughout(derived: string, live: string, namer: SpanNamer): boolean {
  return variations(derived, live).every(
    (pair) =>
      namer.unstableSpan({
        first: { text: derived, span: pair.first },
        second: { text: live, span: pair.second },
      }) !== undefined,
  );
}

// The live text stands in for a derived string leaf at a path the runs showed vary, when the two differ only in
// tokens the grammar owns on both sides; any other leaf, and any difference of shape, is left as derived and the
// wire shows it.
function alignedLeaves(
  derived: JsonValue,
  live: JsonValue | undefined,
  keys: readonly (string | number)[],
  leaves: readonly string[],
  namer: SpanNamer,
): JsonValue {
  if (typeof derived === "string" && typeof live === "string") {
    const path = pathOf(keys);
    if (derived === live || !leaves.some((pattern) => leafMatches(path, pattern))) return derived;

    return ownedThroughout(derived, live, namer) ? live : derived;
  }

  if (Array.isArray(derived) && Array.isArray(live)) {
    return derived.map((item, index) =>
      alignedLeaves(item, live[index], [...keys, index], leaves, namer),
    );
  }

  if (isJsonObject(derived) && isJsonObject(live)) {
    return Object.fromEntries(
      Object.entries(derived).map(([key, value]) => [
        key,
        alignedLeaves(value, live[key], [...keys, key], leaves, namer),
      ]),
    );
  }

  return derived;
}

// The dialect's two directions, each a refusal instead of a throw: this comparison decides derived_exact and prints
// `--check`, so a derive's output the dialect cannot place (a part with no place in a message) or cannot read back
// is a remainder, never an exception.
function rendered(request: Request, dialect: Dialect): JsonObject | string {
  try {
    return dialect.render(request);
  } catch (error) {
    return messageOf(error);
  }
}

// The derived request as the dialect sees it: parsed back from its own render, so its system has the block
// structure the live request has (one block where the dialect joins them) and its spelling is the wire's.
function parsed(wire: JsonObject, dialect: Dialect, harness: Request["harness"]): Request | string {
  try {
    return dialect.parse(wire, harness);
  } catch (error) {
    return messageOf(error);
  }
}

// A refusal that names one of the live body's own keys is reported on that key; any other is the body's.
function refusedKey(message: string, liveWire: JsonValue): string | undefined {
  const key = REFUSED_KEY.exec(message)?.[1];

  return key !== undefined && isJsonObject(liveWire) && key in liveWire ? key : undefined;
}

function valueAt(wire: JsonValue | undefined, key: string | undefined): JsonValue | undefined {
  if (key === undefined) return wire;

  return isJsonObject(wire) ? wire[key] : undefined;
}

// The derived side is the rendered wire, or nothing when the render itself was refused.
function refused(
  message: string,
  derivedWire: JsonObject | undefined,
  liveWire: JsonValue,
): Remainder {
  const key = refusedKey(message, liveWire);
  const entry: DiffEntry = {
    keys: key === undefined ? [] : [key],
    path: key ?? BODY_KIND,
    before: valueAt(derivedWire, key),
    after: valueAt(liveWire, key),
  };

  return {
    entries: [entry],
    gaps: [{ kind: key ?? BODY_KIND, note: `the dialect refused the derived request: ${message}` }],
    report: `${message}\n${renderDiff([entry], { labels: LABELS })}`,
  };
}

// One gap per top-level wire key, grouped on the key itself, so a key with a dot in it stays one key.
function gapsOf(entries: readonly DiffEntry[]): Gap[] {
  const byKind = new Map<string, string[]>();
  for (const entry of entries) {
    const kind = String(entry.keys[0] ?? "");
    const paths = byKind.get(kind) ?? [];
    paths.push(entry.path);
    byKind.set(kind, paths);
  }

  return [...byKind].map(([kind, paths]) => ({
    kind,
    note: `derived differs from live at ${paths.slice(0, PATHS_SHOWN).join(", ")}${
      paths.length > PATHS_SHOWN ? ` and ${paths.length - PATHS_SHOWN} more` : ""
    }`,
  }));
}

/** An origin as a report or a map prints it. */
export function printOrigin(origin: Origin | SystemOrigin | undefined): string {
  if (origin === undefined) return "no step";

  switch (origin.from) {
    case "step":
      return `step ${origin.step}`;
    case "part":
      return `step ${origin.step}, part ${origin.part}`;
    case "action":
      return `step ${origin.step}, action ${origin.action}`;
    case "turn":
      return "the turn";
    case "injected":
      return `injected ${origin.kind}`;
    case "prompt":
      return "the profile's prompt";
  }
}

/** One row per system block and per message, in the request's order, and one per part with a place of its own under its message; the places in one column. */
export function printMap(alignment: Alignment): string {
  const rows: [path: string, place: string][] = alignment.system.map((origin, index) => [
    `system[${index}]`,
    printOrigin(origin),
  ]);
  for (const [index, origin] of alignment.messages.entries()) {
    rows.push([`messages[${index}]`, printOrigin(origin)]);
    for (const [at, part] of (alignment.parts[index] ?? []).entries()) {
      if (part === undefined) continue;

      rows.push([`messages[${index}].parts[${at}]`, printOrigin(part)]);
    }
  }

  const width = Math.max(0, ...rows.map(([path]) => path.length)) + MAP_GUTTER;

  return rows.map(([path, place]) => `${path.padEnd(width)}${place}\n`).join("");
}

// The side a step's message is on: a user step and a compaction's summary are the user's, the model's reply the
// assistant's, a system step with content the harness's; a system step with nothing to send renders no message.
function sideOf(step: Step): Side | undefined {
  if (step.source === "agent") return "assistant";
  if (step.source === "user" || step.compaction?.summary !== undefined) return "user";

  return (step.content ?? []).length > 0 ? "harness" : undefined;
}

// Whether a step of one side can be what a message of the other renders: its own side, and for a message with the
// user's role a harness step too, since a harness sends some of its own blocks with that role.
function fits(step: Side | undefined, message: Side): boolean {
  return step === message || (message === "user" && step === "harness");
}

function indices(from: number, count: number): number[] {
  return Array.from({ length: count }, (_step, index) => from + index);
}

// The steps one compaction replaced, by its boundary and whatever its summary: an `append` compaction keeps every
// step before it; any other the range it names (its inclusive `step_id_start` to `step_id_end`), else every step
// before it. A range named by one end alone, not among the steps before the compaction, or inverted is the
// document's defect, whatever the boundary.
function replacedByOne(
  trajectory: TrajectoryWithSteps,
  at: number,
  compaction: CompactionInfo,
): number[] {
  const { step_id_start, step_id_end } = compaction;
  const keeps = compaction.boundary === APPEND;
  if (step_id_start === undefined && step_id_end === undefined) return keeps ? [] : indices(0, at);

  const first = stepIdAt(trajectory, 0);
  const sound =
    step_id_start !== undefined &&
    step_id_end !== undefined &&
    step_id_start >= first &&
    step_id_end >= step_id_start &&
    step_id_end < stepIdAt(trajectory, at);
  if (!sound) {
    throw new Error(
      `the compaction at step ${stepIdAt(trajectory, at)} names steps ${step_id_start ?? "none"} to ${step_id_end ?? "none"}, which are not a range before it`,
    );
  }

  return keeps ? [] : indices(step_id_start - first, step_id_end - step_id_start + 1);
}

// The steps every compaction replaced, which no message of the request renders.
function replacedBy(trajectory: TrajectoryWithSteps): ReadonlySet<number> {
  return new Set(
    trajectory.steps.flatMap((step, at) =>
      step.compaction === undefined ? [] : replacedByOne(trajectory, at, step.compaction),
    ),
  );
}

// The step index each action of the trajectory belongs to, by action id: built once per alignment, read by the
// walk and by the standing claims.
function actionSteps(trajectory: TrajectoryWithSteps): ReadonlyMap<string, number> {
  return new Map(
    trajectory.steps.flatMap((step, index) =>
      (step.actions ?? []).map((action): [string, number] => [action.action_id, index]),
    ),
  );
}

// What a message holding calls or results renders, by the one rule the derives name a message by.
function pinnedOrigin(message: Message, step: number): Origin {
  const calls = callIds(message);

  return callsOrigin(step, calls, message.parts.length - calls.length);
}

/**
 * The walk that places messages read off the wire, in order: the steps, the step each action belongs to, the
 * steps the compactions replaced and the steps taken, the cursor the order moves on from, and the agent step a
 * run of the model's messages is on.
 */
class Placer {
  readonly #trajectory: TrajectoryWithSteps;
  readonly #byAction: ReadonlyMap<string, number>;
  readonly #replaced: ReadonlySet<number>;
  readonly #taken = new Set<number>();
  #cursor = 0;
  #run: number | undefined;

  constructor(trajectory: TrajectoryWithSteps, actions: ReadonlyMap<string, number>) {
    this.#trajectory = trajectory;
    this.#byAction = actions;
    this.#replaced = replacedBy(trajectory);
  }

  // A message that names its origin is placed there, and moves the walk on as placing it live would. One that
  // names none is placed by what it carries: the step its calls or results name, else the next step that fits
  // its side in order, the replaced ones passed over; a run of the model's messages stays on one agent step until
  // a user message or a result ends it, a result whose call no step has ending it and taking nothing, and an item
  // with no content takes no step of its own. What no step is left for is placed nowhere.
  place(message: Message): Origin | undefined {
    const side = messageSide(message);
    this.#close(message, side);
    if (message.origin !== undefined) {
      if ("step" in message.origin) {
        this.#settle(message, side, message.origin.step - stepIdAt(this.#trajectory, 0));
      }

      return message.origin;
    }

    const [pinned] = callIds(message).flatMap((id) => this.#byAction.get(id) ?? []);
    if (pinned !== undefined) {
      this.#settle(message, side, pinned);

      return pinnedOrigin(message, stepIdAt(this.#trajectory, pinned));
    }
    if (isResults(message)) return undefined;
    if (side === "assistant" && this.#run !== undefined) return this.#stepOrigin(this.#run);
    if (side === "assistant" && message.parts.length === 0) return undefined;

    return this.#next(message, side);
  }

  // The cursor only moves on, so a call preserved from before a compaction never lets a later message take a
  // step before it.
  #take(index: number): void {
    this.#taken.add(index);
    this.#cursor = Math.max(this.#cursor, index);
  }

  #stepOrigin(index: number): Origin {
    return { from: "step", step: stepIdAt(this.#trajectory, index) };
  }

  // A message the reference holds nothing for takes no step and moves the walk nowhere, but ends the model's run
  // as a placed message of its kind would: one from another side, or one that is only results.
  pass(message: Message): undefined {
    this.#close(message, messageSide(message));

    return undefined;
  }

  // What ends the model's run, placed or passed over alike: a message from another side, or one that is only
  // results; its own message placed at a step opens or continues the run again (`#settle`).
  #close(message: Message, side: Side): void {
    if (side !== "assistant" || isResults(message)) this.#run = undefined;
  }

  // A message placed at a step moves the walk the same way whether its origin, its calls, or the order put it
  // there: the step taken, the cursor on it, and the model's run opened or continued there by its own message,
  // ended by its results.
  #settle(message: Message, side: Side, index: number): void {
    this.#take(index);
    this.#run = side === "assistant" && !isResults(message) ? index : undefined;
  }

  // The next step fitting the message's side that the order has not taken and no compaction replaced, from the
  // cursor on.
  #next(message: Message, side: Side): Origin | undefined {
    const next = this.#trajectory.steps.findIndex(
      (step, index) =>
        index >= this.#cursor &&
        !this.#taken.has(index) &&
        !this.#replaced.has(index) &&
        fits(sideOf(step), side),
    );
    if (next === -1) return undefined;

    this.#settle(message, side, next);

    return this.#stepOrigin(next);
  }
}

/** A message as the walk reads it: placed, by the origin it carries or by what it carries, or extra, one the reference holds nothing for, which has no step. */
type Reading =
  | { readonly kind: "placed"; readonly message: Message }
  | { readonly kind: "extra"; readonly message: Message };

function placedMessages(
  readings: readonly Reading[],
  trajectory: TrajectoryWithSteps,
  actions: ReadonlyMap<string, number>,
): (Origin | undefined)[] {
  const placer = new Placer(trajectory, actions);

  return readings.map((reading) =>
    reading.kind === "extra" ? placer.pass(reading.message) : placer.place(reading.message),
  );
}

// A live message read through the reference message it pairs with: its origin, and its parts' own where the two
// hold as many parts.
function referencedMessage(message: Message, named: Message): Message {
  const parts =
    named.parts.length === message.parts.length
      ? message.parts.map((part, at) => ({ ...part, origin: named.parts[at]?.origin }))
      : message.parts;

  return { ...message, origin: named.origin, parts };
}

// A text claim's score: one and the live text's closeness rank to the reference's, the token ratio breaking a tie.
function byText(live: Signed, named: Signed): Score {
  const [rank, ratio] = closeness(live.sign.text, named.sign.text);

  return [1 + rank, ratio];
}

// A call id is identity: a spare live message agreeing with a spare reference message in side, part kinds, and
// calls, at least one, is that message wherever each sits, the closest in text first.
function messageIdentity(live: Signed, named: Signed): Score | undefined {
  return agrees(live.sign, named.sign) && live.sign.calls.length > 0
    ? byText(live, named)
    : undefined;
}

// The affinity of a spare live message for a spare reference message of its gap: none unless the two agree in
// side, part kinds, and calls and the live one carries a signal (a call, or a canonical text with a word in it);
// among those (an exact match having anchored already), the closer text, so an edited message keeps its step over
// a block put in beside it.
function messageAffinity(live: Signed, named: Signed): Score | undefined {
  return agrees(live.sign, named.sign) && hasSignal(live.sign) ? byText(live, named) : undefined;
}

// How strongly a spare live message claims a reference message of its side left over in its gap: a call the
// trajectory holds above any text, the one claim a message that is only results makes (the walk then pins it by
// that call), then a canonical text with a word in it by its closeness; one with neither (an empty item, or
// punctuation alone) claims nothing.
function standing(
  live: Signed,
  named: Signed,
  actions: ReadonlyMap<string, number>,
): Score | undefined {
  if (live.sign.side !== named.sign.side) return undefined;
  if (live.sign.calls.some((id) => actions.has(id))) return [HELD_CALL];
  if (isResults(live.message) || !hasWords(live.sign.text)) return undefined;

  return byText(live, named);
}

// How the walk reads a paired message: through the reference message, its origin and its parts' own; a
// disagreeing one by what it carries; an extra one as having no step.
function readingOf(pair: Pair<Signed>): Reading {
  switch (pair.kind) {
    case "paired":
      return {
        kind: "placed",
        message: referencedMessage(pair.live.message, pair.reference.message),
      };
    case "disagreeing":
      return { kind: "placed", message: pair.live.message };
    case "extra":
      return { kind: "extra", message: pair.live.message };
  }
}

// How the walk reads each message: placed by what it carries without a reference; with one, placed through the
// reference message it pairs with by sequence (the one with its signature, else the one agreeing in side, part
// kinds, and calls, wherever it sits when the calls are not empty, else the most affine one left over in its gap,
// a signal required), placed by what it carries where a reference message of its side left over in the same gap
// stands against it (a held call, a result by such a call alone, else a text), and extra, which has no step, where
// nothing stands against it.
function readingsOf(
  request: Request,
  reference: Request | undefined,
  actions: ReadonlyMap<string, number>,
): Reading[] {
  const messages = request.messages ?? [];
  if (reference === undefined) return messages.map((message) => ({ kind: "placed", message }));

  const sign = (message: Message): Signed => new Signed(message);

  return pairBySequence((reference.messages ?? []).map(sign), messages.map(sign), {
    same: (named, live) => sameSignature(named.sign, live.sign),
    identity: messageIdentity,
    affinity: messageAffinity,
    stands: (live, named) => standing(live, named, actions),
  }).map(readingOf);
}

// A system block takes the origin of the reference block it pairs with by sequence: the same text, else the
// closest one left over in its gap with something in common, nothing in common being no pair; one the reference
// holds nothing for names nothing.
function systemOrigins(
  request: Request,
  reference: Request | undefined,
): (SystemOrigin | undefined)[] {
  const system = request.system ?? [];
  if (reference === undefined) return system.map((block) => block.origin);

  return pairBySequence(reference.system ?? [], system, {
    same: (named, block) => named.text === block.text,
    affinity: (block, named) => {
      const [rank, ratio] = closeness(block.text, named.text);

      return rank === 0 ? undefined : [rank, ratio];
    },
  }).map((pair) => (pair.kind === "paired" ? pair.reference.origin : undefined));
}

/**
 * Where every system block and message of `request` came from in `trajectory`: the origin a derive wrote on it;
 * else, for a request read off the wire, the origin of the derived `reference`'s message it pairs with by sequence
 * (the one with its signature; else the one agreeing in side, part kinds, and calls, wherever it sits when the
 * calls are not empty and in its gap when they are, the closest in text first), the step its
 * calls and results name or the next of its side in order where a reference message of its side left over in the
 * same gap stands against it (a call the trajectory holds first, a result by such a call alone, then a text by its
 * closeness; an empty item claims nothing) and without a reference, and no step where nothing stands against it;
 * a system block by its text alone, the same, else the closest in its gap, nothing standing against a block.
 */
export function alignRequest(
  request: Request,
  trajectory: TrajectoryWithSteps,
  reference?: Request,
): Alignment {
  const actions = actionSteps(trajectory);
  const readings = readingsOf(request, reference, actions);

  return {
    system: systemOrigins(request, reference),
    messages: placedMessages(readings, trajectory, actions),
    parts: readings.map(({ message }) => message.parts.map((part) => part.origin)),
  };
}

// A placed origin's name; nothing for one placed nowhere, which a report header leaves bare.
function named(origin: Origin | SystemOrigin | undefined): string | undefined {
  return origin === undefined ? undefined : printOrigin(origin);
}

// What stands behind a site: a part's own place where it has one, else its message's; a system block's, or the
// one place every block shares where the wire joined them.
function placeAt(alignment: Alignment, site: WireSite): string | undefined {
  if (site.kind === "system") {
    if (site.block !== undefined) return named(alignment.system[site.block]);

    const shared = new Set(alignment.system.map(named));
    const [only] = shared;

    return shared.size === 1 ? only : undefined;
  }

  const part = site.part === undefined ? undefined : alignment.parts[site.message]?.[site.part];
  if (part !== undefined) return printOrigin(part);

  return named(alignment.messages[site.message]);
}

/**
 * Compare a filled derived request with the bytes the harness sent, on the wire.
 *
 * @param live - the live request as the recorder parsed it, and the body it parsed
 * @param unstable - the leaves the two runs showed vary, none where one run is all there is, and the grammar settling a difference inside one
 * @param alignment - where the derived request's blocks and messages came from, which heads each leaf of the report
 * @returns empty everywhere when they agree; a derived request the dialect refuses to render or to read back is one
 *   entry and one gap on the key the refusal names, else on the body
 * @throws {SyntaxError} the live body is not JSON
 */
export function compareRequests(
  derived: Request,
  live: { readonly request: Request; readonly body: string },
  prompt: FilledPrompt,
  dialect: Dialect,
  unstable: UnstableLeaves,
  alignment: Alignment,
): Remainder {
  const liveWire = JSON.parse(live.body) as JsonValue;
  const wire = rendered(derived, dialect);
  if (typeof wire === "string") return refused(wire, undefined, liveWire);

  const seen = parsed(wire, dialect, derived.harness);
  if (typeof seen === "string") return refused(seen, wire, liveWire);

  const system = rendered(alignedSystem(seen, live.request, prompt), dialect);
  if (typeof system === "string") return refused(system, wire, liveWire);

  const aligned = alignedLeaves(system, liveWire, [], unstable.paths, unstable.namer);
  const entries = structuralDiff(aligned, liveWire);
  const siteOf = dialect.sites(derived);
  const placeOf = (entry: DiffEntry): string | undefined => {
    const site = siteOf(entry.keys);

    return site === undefined ? undefined : placeAt(alignment, site);
  };

  return {
    entries,
    gaps: gapsOf(entries),
    report: renderDiff(entries, { labels: LABELS, placeOf }),
  };
}
