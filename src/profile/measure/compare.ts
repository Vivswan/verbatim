// Derived against live, on the wire: both requests go through the plug-in's dialect, the live one from the bytes it
// sent, and the two are diffed as JSON values, each its head (the query, the headers) beside its body, so a
// provider's spelling kept in an extra, or a header the harness sends, counts as much as a word of the prompt. A
// leaf is named from the live request's root: `body.messages[2].content`, `headers.anthropic-beta`, `query`.
//
// The harness's own run-to-run variation is honored first, by where each piece sits. A system block, or a part of
// its content list, that differs from the live one only inside the prompt's unstable spans takes the live text
// before the render.
//
// A differing string leaf of the wire at a path the two probe runs showed vary (an id the harness mints at the
// turn, a wall clock stamped into a message), or at a leaf the plug-in's rules declare (a clock the two runs may
// agree on), is dropped from the diff when the two differ only in tokens the plug-in's grammar owns on both sides,
// a declared leaf's by its declaring rules alone; one at a path the plug-in declares the launcher's own (an
// entrypoint a headless run rewrites) is set aside by class and named in the report when the two differ inside
// that token alone.
//
// What remains is the open gaps that turn derived off, and the diff a check prints, each leaf headed by the step it
// came from.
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

import { isDeepStrictEqual } from "node:util";
import { isSubset, partition, takeWhile, zip } from "es-toolkit";
import { createMatrix, munkres } from "munkres";
import { stepIdAt } from "../../atif/document/model.ts";
import type { CompactionInfo, Step, TrajectoryWithSteps } from "../../atif/document/records.ts";
import type {
  LauncherOwned,
  LauncherOwnedKind,
  Owned,
} from "../../harnesses/contract/records/records.ts";
import { atOrUnder, valueAt } from "../../harnesses/contract/walk/paths.ts";
import {
  BLOCK_SEPARATOR,
  callsOrigin,
  type Dialect,
  type Head,
  type Message,
  type Origin,
  type Request,
  type ResultOrders,
  type SiteFinder,
  type SystemBlock,
  type SystemOrigin,
  type WireSite,
} from "../../request/records.ts";
import { atFoldSeam } from "../../request/util.ts";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import type { Gap, LiveRequest } from "../store/records.ts";
import { type DiffEntry, pathOf, renderDiff, structuralDiff } from "./diff.ts";
import { type Leaf, listLeaves } from "./lists.ts";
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
import {
  heldByStamps,
  leafCoverage,
  leafMatcher,
  leafText,
  matchesShape,
  occurrences,
  ownedKinds,
  ownedVariation,
  pieceShape,
  type SpanNamer,
  spanNamer,
  type UnstableLeaves,
  variations,
} from "./unstable.ts";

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

// The extras key a dialect keeps a system block's content list under.
const CONTENT_KEY = "content";

// The live request's own key for its body: a leaf under it is the body's, and its gap kind is the body's top-level
// key; a leaf beside it (the query, a header) is the head's, and its kind is that key.
const BODY = "body" satisfies keyof LiveRequest;

// The key a message keeps its blocks under, which a reorder reading walks.
const BLOCKS = "content";

// The report's line for a batch the live side holds in another order (GAPS `result-order`).
const REORDERED_LABEL = "reordered within one batch, the result-order reorder";

// The blank line a fold puts between a result's text and the piece it folds after it.
const SEAM = "\n\n";

// The key a dialect's refusal names, as its message spells it.
const REFUSED_KEY = /^request body: ([A-Za-z_][A-Za-z0-9_]*)\b/;

// The Chat dialect joins a content list's texts into the block's text with this; the block is recognized by it.
const CONTENT_SEPARATOR = "\n\n";

// What heads the launcher's own leaves in a report, the word of the `launcher-owned` row.
const LAUNCHER_OWNED_LABEL = "launcher-owned";

// What heads the report's line on the declared tools the live run offered none of.
const UNSERVED_LABEL = "unserved tools";

// The tool list's wire path, set aside whole with unserved tools, since one tool's place shifts every tool after it.
const TOOLS_PATH = "body.tools";

/**
 * What a live comparison sets aside as not drift: the profile's unstable leaves with the plug-in's grammar, the
 * plug-in's owned declaration, whose launcher entries the comparison reads, and, on a request check, the tools the
 * trajectory declares that the live run offered none of, which set the tool list aside.
 */
export interface SetAside {
  readonly unstable: UnstableLeaves;
  readonly owned: readonly Owned[];
  readonly unserved?: readonly string[];
}

/** One differing wire leaf the launcher's own run decided: its class, in the words of the `launcher-owned` row, and its path. */
export interface LauncherLeaf {
  readonly kind: LauncherOwnedKind;
  readonly path: string;
}

/**
 * What a live comparison leaves: the differing leaves after the set-asides and their gaps by kind, the leaves the
 * launcher's own run decided, and the report that prints them.
 */
export interface Remainder {
  /** The differing leaves left after the set-asides, as the diff gave them. */
  readonly entries: readonly DiffEntry[];

  /** One gap per wire kind those leaves fall under. */
  readonly gaps: readonly Gap[];

  /** The leaves the launcher's own run decided, by class. */
  readonly launcherOwned: readonly LauncherLeaf[];

  /** The rendered diff, the launcher-owned lines after it, then the unserved-tools line where a check set the tool list aside. */
  readonly report: string;
}

/** A check's remainder with the batches the live side held in another order set apart: the second comparison's remainder, each batch the derive composed in the live order and then matched named by its wire path. */
export interface Checked extends Remainder {
  readonly reordered: readonly string[];
}

// A comparison's remainder with the leaves it kept, each at its derived site and its live keys.
interface Compared {
  readonly remainder: Remainder;
  readonly kept: readonly Leaf[];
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

/** A text part of a block's content list, as a dialect keeps it in the block's extras. */
interface TextItem extends JsonObject {
  readonly text: string;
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

// The derived request as the dialect sees it: parsed back from its own render under its own head, so its system
// has the block structure the live request has (one block where the dialect joins them) and its spelling is the wire's.
function parsed(wire: JsonObject, dialect: Dialect, derived: Request): Request | string {
  try {
    return dialect.parse(wire, derived.harness, derived);
  } catch (error) {
    return messageOf(error);
  }
}

// A refusal that names one of the live body's own keys is reported on that key; any other is the body's.
function refusedKey(message: string, liveWire: JsonValue): string | undefined {
  const key = REFUSED_KEY.exec(message)?.[1];

  return key !== undefined && isJsonObject(liveWire) && key in liveWire ? key : undefined;
}

function memberOf(wire: JsonValue | undefined, key: string | undefined): JsonValue | undefined {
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
  const keys = key === undefined ? [BODY] : [BODY, key];
  const entry: DiffEntry = {
    keys,
    path: pathOf(keys),
    before: memberOf(derivedWire, key),
    after: memberOf(liveWire, key),
  };

  return {
    entries: [entry],
    gaps: [{ kind: wireKind(keys), note: `the dialect refused the derived request: ${message}` }],
    launcherOwned: [],
    report: `${message}\n${renderDiff([entry], { labels: LABELS })}`,
  };
}

/**
 * A leaf's kind: the body's top-level wire key, grouped on the key itself, so a key with a dot in it stays one key;
 * the body whole where a refusal named no key; the head's own key (`query`, `headers`) beside the body. The one
 * grouping a check's gaps and verify's drift share.
 */
export function wireKind(keys: readonly (string | number)[]): string {
  const [root, key] = keys;

  return String(root === BODY && key !== undefined ? key : (root ?? ""));
}

// Whether a leaf at a path a stamped rule declares is the derive's own: the derived text part under it carries
// stamps holding the live text's every difference; false at such a path otherwise, the grammar never asked there,
// since the writer that composed the part knows where its token stands and a copy quoted anywhere else carries no
// stamp. Nothing for a leaf at no stamped path.
function stampedOwnership(
  derived: Request,
  siteOf: SiteFinder,
  namer: SpanNamer,
): (leaf: Leaf) => boolean | undefined {
  const atStamped = leafMatcher(namer.unstableSpan.stampedLeaves);

  return (leaf) => {
    if (!atStamped(leaf.path)) return undefined;
    const [root, ...keys] = leaf.site ?? [];
    const site = root === BODY ? siteOf(keys) : undefined;
    const part =
      site?.kind === "message" && site.part !== undefined
        ? derived.messages?.[site.message]?.parts[site.part]
        : undefined;
    const before = leafText(leaf.before);
    const after = leafText(leaf.after);
    if (part?.type !== "text" || part.stamps === undefined || before !== part.text) return false;

    return (
      after !== undefined && heldByStamps(before, after, part.stamps, namer.unstableSpan.tokenOf)
    );
  };
}

// A live request's head and body as one wire value, which the diff walks; the head's leaves stand beside the body.
function wireOf(head: Head, body: JsonValue): JsonObject {
  return { query: head.query, headers: head.headers, [BODY]: body };
}

// A leaf's place in the note: its path, and the live side's beside it where that side holds it at another index.
function noted(leaf: Leaf): string {
  const live = pathOf(leaf.liveKeys);

  return live === leaf.path ? leaf.path : `${leaf.path} (live ${live})`;
}

// One gap per kind, the kinds in the order the leaves meet them.
function gapsOf(leaves: readonly Leaf[]): Gap[] {
  return [...Map.groupBy(leaves, (leaf) => wireKind(leaf.keys))].map(([kind, group]) => {
    const paths = group.map(noted);

    return {
      kind,
      note: `derived differs from live at ${paths.slice(0, PATHS_SHOWN).join(", ")}${
        paths.length > PATHS_SHOWN ? ` and ${paths.length - PATHS_SHOWN} more` : ""
      }`,
    };
  });
}

/** A differing leaf with the launcher's claims on it: none, or the classes whose token holds every difference. */
interface JudgedEntry<Leaf extends DiffEntry> {
  readonly entry: Leaf;
  readonly claimed: readonly LauncherLeaf[];
}

// A string leaf at a path a launcher-owned class declares, whose every difference is held on both sides by a token
// of the classes declared at that path, is theirs, under those classes in the declaration's order; any other
// difference, there or elsewhere, is left to the diff.
function launcherJudge(
  owned: readonly Owned[],
): <Leaf extends DiffEntry>(entry: Leaf) => JudgedEntry<Leaf> {
  const declared = owned.flatMap((entry) => (entry.owner === "launcher" ? [entry] : []));
  const classes = declared.map((rule) => ({ at: leafMatcher(rule.paths), rule }));

  return (entry) => {
    if (typeof entry.before !== "string" || typeof entry.after !== "string") {
      return { entry, claimed: [] };
    }

    const rules: LauncherOwned[] = classes.flatMap(({ at, rule }) =>
      at(entry.path) ? [rule] : [],
    );
    if (rules.length === 0) return { entry, claimed: [] };

    const kinds = ownedKinds(entry.before, entry.after, variations(entry.before, entry.after), {
      unstableSpan: spanNamer(rules),
    });
    const owning = rules.filter((rule) => kinds?.includes(rule.kind) === true);

    return { entry, claimed: owning.map((rule) => ({ kind: rule.kind, path: entry.path })) };
  };
}

// The report's one line on the declared tools the live run offered none of; none for none.
function unservedLines(names: readonly string[]): string[] {
  return names.length === 0
    ? []
    : [
        `${UNSERVED_LABEL}: ${names.join(", ")}; the live run offers none of these the trajectory declares, so ${TOOLS_PATH} stands aside and the derived list is the trajectory's`,
      ];
}

/** The launcher's own leaves as a report and a verify row list them, one line per class with its paths, `launcher-owned: entrypoint at body.metadata.user_id`; none for none. */
export function launcherOwnedLines(leaves: readonly LauncherLeaf[]): string[] {
  return [...Map.groupBy(leaves, (leaf) => leaf.kind)].map(
    ([kind, own]) =>
      `${LAUNCHER_OWNED_LABEL}: ${kind} at ${own.map((leaf) => leaf.path).join(", ")}`,
  );
}

/** The batches the live side holds in another order as a report and a verify row list them, one line per batch, `reordered within one batch, the result-order reorder: body.messages[2].content`; none for none. */
export function reorderedLines(batches: readonly string[]): string[] {
  return batches.map((path) => `${REORDERED_LABEL}: ${path}`);
}

// Lines as the report ends with them, each on its own: the launcher's, then the reordered batches'.
function printLines(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

/** An origin as a report or a map prints it. */
function printOrigin(origin: Origin | SystemOrigin | undefined): string {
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

// The label of the side that alone holds a list item (its last key an index); none for a key or a leaf both hold.
function onlyItemOn(entry: DiffEntry): string | undefined {
  if (typeof entry.keys.at(-1) !== "number") return undefined;
  if (entry.before === undefined) return LABELS.after;
  if (entry.after === undefined) return LABELS.before;

  return undefined;
}

// A block read at the seam a fold leaves (atFoldSeam), so an unfolded block pairs with a lifted one only read this
// way. A result's own content sits under the key a message keeps its blocks under.
function atSeam(block: unknown): unknown {
  if (!isJsonObject(block)) return block;

  const content = block[BLOCKS];

  return typeof content === "string" ? { ...block, [BLOCKS]: atFoldSeam(content) } : block;
}

// A block less the last `length` units of its content.
function liftedOff(block: JsonObject, length: number): JsonObject {
  const content = block[BLOCKS];
  if (typeof content !== "string" && !Array.isArray(content)) return block;

  return { ...block, [BLOCKS]: content.slice(0, content.length - length) };
}

// The units a content's end is read in: a string's UTF-16 units, what `slice` counts, or a list's items.
function unitsOf(content: unknown): readonly unknown[] | undefined {
  if (typeof content === "string") return content.split("");

  return Array.isArray(content) ? content : undefined;
}

// How many units two contents of one shape share at their ends.
function sharedEnd(mine: unknown, theirs: unknown): number {
  const [ends, otherEnds] = [unitsOf(mine), unitsOf(theirs)];
  if (ends === undefined || otherEnds === undefined || typeof mine !== typeof theirs) return 0;

  return takeWhile(zip(ends.toReversed(), otherEnds.toReversed()), ([unit, other]) =>
    isDeepStrictEqual(unit, other),
  ).length;
}

// Whether the last `length` units of a content are a folded piece: whole items of a list; of a string, the
// blank-line seam and text after it, so a tail of characters two changed results happen to share ("420" against
// "10"), or whitespace alone after a blank line, lifts nothing.
function isPiece(content: string | readonly unknown[], length: number): boolean {
  if (typeof content !== "string") return length >= 1;

  const start = content.length - length;

  return content.startsWith(SEAM, start) && /\S/.test(content.slice(start + SEAM.length));
}

// The lengths a piece lifted off `last` could have for the rest of the block to pair with one of the other
// side's blocks at its seam, each within what the two sides' last blocks share at their ends.
function pieceLengths(last: JsonObject, others: readonly unknown[], shared: number): number[] {
  const content = last[BLOCKS];
  if (typeof content !== "string" && !Array.isArray(content)) return [];

  const size = (block: unknown): number | undefined => {
    const own = isJsonObject(block) ? block[BLOCKS] : undefined;

    return typeof own === "string" || Array.isArray(own) ? own.length : undefined;
  };

  return others
    .map((other) => size(atSeam(other)))
    .filter((own): own is number => own !== undefined)
    .map((own) => content.length - own)
    .filter((length) => length <= shared && isPiece(content, length));
}

// Whether two lists hold the same elements under `same`, each as often, in any order: an assignment of the two
// lists in which `same` holds at every pair. `same` is directional (each side masked by its own run's placements)
// and one element may match several, so pairing the first match can strand a later element.
function samePermutation(
  mine: readonly unknown[],
  theirs: readonly unknown[],
  same: (mine: unknown, theirs: unknown) => boolean,
): boolean {
  const costs = createMatrix(mine, theirs, (item, other) => (same(item, other) ? 0 : 1));
  const pairs = munkres(costs);

  return pairs.length === mine.length && pairs.every(([row, column]) => costs[row]?.[column] === 0);
}

// Whether two block lists are one batch in another order with a piece folded onto each side's last block: the
// last blocks that differ end in the piece, and with it lifted off they pair with the other side's blocks, the
// unfolded block read at its seam, the lifted one as the fold left it, so a changed separator before the piece,
// or a fold that kept the result's whitespace at either end, stays a difference. The piece's length is read off
// the blocks it could pair with.
function liftedPermutation(
  mine: readonly unknown[],
  theirs: readonly unknown[],
  same: (mine: unknown, theirs: unknown) => boolean,
): boolean {
  const at = mine.findLastIndex((block, index) => !same(block, theirs[index]));
  const [lastMine, lastTheirs] = [mine[at], theirs[at]];
  if (!isJsonObject(lastMine) || !isJsonObject(lastTheirs)) return false;

  const shared = sharedEnd(lastMine[BLOCKS], lastTheirs[BLOCKS]);
  const rest = (list: readonly unknown[]): unknown[] => list.filter((_, index) => index !== at);
  const lengths = new Set([
    ...pieceLengths(lastMine, rest(theirs), shared),
    ...pieceLengths(lastTheirs, rest(mine), shared),
  ]);

  for (const length of lengths) {
    const liftedMine = liftedOff(lastMine, length);
    const liftedTheirs = liftedOff(lastTheirs, length);
    const lifted = new Set<unknown>([liftedMine, liftedTheirs]);
    const pairs = (block: unknown, other: unknown): boolean => {
      const liftedBlock = lifted.has(block);
      if (liftedBlock === lifted.has(other)) return same(block, other);

      return liftedBlock ? same(block, atSeam(other)) : same(atSeam(block), other);
    };
    if (samePermutation(mine.with(at, liftedMine), theirs.with(at, liftedTheirs), pairs)) {
      return true;
    }
  }

  return false;
}

/**
 * Whether the blocks of one message (the `content` list of an element of the body's own list) holding a differing
 * leaf at `keys`, read from the live request's root, hold the same elements under `same` on both sides, so their
 * order alone differs: two tool results of one turn land as they finish, and a compaction's reminders came back in
 * either order. A piece the harness folds after the batch's last block (a budget reminder after the last tool
 * result) rides with the batch: lifted off whichever block is last, the blocks pair as before. Every other list
 * (the body's own items, messages, tools and system blocks, a namespace's tools, a schema's required names) is
 * the request's order, which the derive reads, so a swap there is a difference; a head's leaf is never in a list.
 */
export function withinReordered(
  keys: readonly (string | number)[],
  mine: unknown,
  theirs: unknown,
  same: (mine: unknown, theirs: unknown) => boolean = isDeepStrictEqual,
): boolean {
  const [root, list, element, blocks, block] = keys;
  const inBlocks =
    root === BODY &&
    typeof list === "string" &&
    typeof element === "number" &&
    blocks === BLOCKS &&
    typeof block === "number";
  if (!inBlocks) return false;

  const path = [root, list, element, blocks];

  // Own properties alone (`valueAt`), as the diff walked them: `@thi.ng/paths` getInUnsafe follows inherited
  // ones, so a parsed `__proto__` key reads apart.
  const [blocksOfMine, blocksOfTheirs] = [valueAt(mine, path), valueAt(theirs, path)];
  if (
    !Array.isArray(blocksOfMine) ||
    !Array.isArray(blocksOfTheirs) ||
    blocksOfMine.length !== blocksOfTheirs.length
  ) {
    return false;
  }

  return (
    samePermutation(blocksOfMine, blocksOfTheirs, same) ||
    liftedPermutation(blocksOfMine, blocksOfTheirs, same)
  );
}

// The comparison with the leaves it kept after the set-asides, each at both sides' coordinates, which a check's
// reorder reading decides by (`checkedRequest`); `compareRequests` is its remainder alone.
function compared(
  derived: Request,
  live: { readonly request: Request; readonly body: string },
  prompt: FilledPrompt,
  dialect: Dialect,
  setAside: SetAside,
  alignment: Alignment,
): Compared {
  const liveWire = JSON.parse(live.body) as JsonValue;
  const wire = rendered(derived, dialect);
  if (typeof wire === "string") return { remainder: refused(wire, undefined, liveWire), kept: [] };

  const seen = parsed(wire, dialect, derived);
  if (typeof seen === "string") return { remainder: refused(seen, wire, liveWire), kept: [] };

  const system = rendered(alignedSystem(seen, live.request, prompt), dialect);
  if (typeof system === "string") return { remainder: refused(system, wire, liveWire), kept: [] };

  const [derivedSide, liveSide] = [wireOf(derived, system), wireOf(live.request, liveWire)];
  const leaves = listLeaves(structuralDiff(derivedSide, liveSide));
  const siteOf = dialect.sites(derived);
  const stamped = stampedOwnership(derived, siteOf, setAside.unstable.namer);
  const owned = ownedVariation(setAside.unstable, leaves);
  const unserved = setAside.unserved ?? [];
  const underTools = leafCoverage([TOOLS_PATH]);
  const judged = leaves
    .filter((leaf) => !(stamped(leaf) ?? owned(leaf)))
    .filter((leaf) => unserved.length === 0 || !underTools(leaf.keys))
    .map(launcherJudge(setAside.owned));
  const [theirs, ours] = partition(judged, ({ claimed }) => claimed.length > 0);
  const launcherOwned = theirs.flatMap(({ claimed }) => claimed);
  const kept = ours.map(({ entry }) => entry);
  // The entries keep the diff's own shape; the derived coordinates each leaf is placed at, and the live side's
  // own path to it, ride beside them.
  const placedEntries = kept.map(
    ({ site, liveKeys, ...entry }) => [entry, { site, liveKeys }] as const,
  );
  const entries = placedEntries.map(([entry]) => entry);
  const placingOf = new Map(placedEntries);
  // A head's leaf stands behind no step, nor does an item only the live list holds, which has no derived
  // coordinates; a body's leaf is placed by its derived coordinates, a key of the live side alone at the object
  // that holds it. An item one list alone holds says so after its place.
  const placeOf = (entry: DiffEntry): string | undefined => {
    const [root, ...keys] = placingOf.get(entry)?.site ?? [];
    const side = onlyItemOn(entry);
    const site = root === BODY ? siteOf(keys) : undefined;
    const place = site === undefined ? undefined : placeAt(alignment, site);
    const notes = [place, side === undefined ? undefined : `${side} only`];
    const shown = notes.filter((note): note is string => note !== undefined);

    return shown.length === 0 ? undefined : shown.join(", ");
  };

  // The live header names the live side's own path where an insertion before the leaf's item shifted it.
  const afterPathOf = (entry: DiffEntry): string | undefined => {
    const liveKeys = placingOf.get(entry)?.liveKeys;

    return liveKeys === undefined ? undefined : pathOf(liveKeys);
  };

  return {
    remainder: {
      entries,
      gaps: gapsOf(kept),
      launcherOwned,
      report: `${renderDiff(entries, { labels: LABELS, placeOf, afterPathOf })}${printLines([...launcherOwnedLines(launcherOwned), ...unservedLines(unserved)])}`,
    },
    kept,
  };
}

/**
 * Compare a filled derived request with what the harness sent, on the wire: its head as the recorder kept it, its
 * body as the bytes spell it.
 *
 * @param live - the live request as the recorder parsed it, head included, and the body it parsed
 * @param setAside - the profile's leaves the two runs showed vary with the grammar settling a difference inside one,
 *   the plug-in's owned declaration, whose launcher entries set a differing leaf aside by class, and the declared
 *   tools the live run offered none of, which set the tool list aside, named in one line of the report
 * @param alignment - where the derived request's blocks and messages came from, which heads each leaf of the report
 * @returns empty everywhere when they agree; a render or a read back the dialect refuses is one entry and one gap
 * @throws {SyntaxError} the live body is not JSON
 */
export function compareRequests(
  derived: Request,
  live: { readonly request: Request; readonly body: string },
  prompt: FilledPrompt,
  dialect: Dialect,
  setAside: SetAside,
  alignment: Alignment,
): Remainder {
  return compared(derived, live, prompt, dialect, setAside, alignment).remainder;
}

/** A message of two or more tool results the live request holds in another order: the derived message's block list and the live message's, each as keys under the wire record's `body`, and the live order of its call ids. */
interface ReorderCandidate {
  readonly batch: readonly (string | number)[];
  readonly liveBatch: readonly (string | number)[];
  readonly liveOrder: readonly string[];
}

// The call ids of a message's tool results, in order, where it holds two or more; none for any other message. The
// order is read from the results alone: a text block the harness sends after them (its loaded-tool text) compares
// as itself in the second comparison.
function resultIdsOf(message: Message): readonly string[] | undefined {
  const ids = message.parts.flatMap((part) => (part.type === "tool_result" ? [part.call_id] : []));

  return ids.length < 2 ? undefined : ids;
}

// The block list a leaf's derived site sits in, where that is a message's: `body.messages[i].content` as keys.
function batchOfSite(
  site: readonly (string | number)[] | undefined,
): (string | number)[] | undefined {
  const [root, list, element, blocks] = site ?? [];

  return root === BODY && list === "messages" && typeof element === "number" && blocks === BLOCKS
    ? [root, list, element, blocks]
    : undefined;
}

// The derived messages of tool results a live message holds in another order, by their call ids as one set each
// (isSubset both ways, the same count), among the batches the kept leaves differ under at their derived sites (a
// message the comparison found equal is no candidate).
function reorderCandidates(
  derived: Request,
  live: Request,
  kept: readonly Leaf[],
  siteOf: SiteFinder,
): ReorderCandidate[] {
  const liveBatches = (live.messages ?? []).flatMap((message, index) => {
    const ids = resultIdsOf(message);

    return ids === undefined ? [] : [{ ids, liveBatch: [BODY, "messages", index, BLOCKS] }];
  });
  const differing = new Map<number, (string | number)[]>();
  for (const leaf of kept) {
    const batch = batchOfSite(leaf.site);
    const site = batch === undefined ? undefined : siteOf(batch.slice(1));
    if (site?.kind === "message" && site.part === undefined && batch !== undefined) {
      differing.set(site.message, batch);
    }
  }

  return (derived.messages ?? []).flatMap((message, index) => {
    const ids = resultIdsOf(message);
    const batch = differing.get(index);
    if (ids === undefined || batch === undefined) return [];

    const found = liveBatches.find(
      ({ ids: order }) =>
        order.length === ids.length && isSubset(ids, order) && isSubset(order, ids),
    );
    if (found === undefined || isDeepStrictEqual(found.ids, ids)) return [];

    return [{ batch, liveBatch: found.liveBatch, liveOrder: found.ids }];
  });
}

// Whether a kept leaf sits under a candidate's batch: at its derived site, or, for an item only the live list holds
// (no derived site), at the live side's path under the live message's block list.
function underBatch({ batch, liveBatch }: ReorderCandidate): (leaf: Leaf) => boolean {
  return (leaf) =>
    leaf.site === undefined ? atOrUnder(leaf.liveKeys, liveBatch) : atOrUnder(leaf.site, batch);
}

/**
 * The derived request against the live one with the result-order reorder read by the composer itself: a derived
 * message of tool results the live request holds in another order (`reorderCandidates`) is derived once more
 * through `derive` with that order given, and the second comparison is the remainder, each such batch no kept leaf
 * sits under (`underBatch`) named by its wire path; with no candidate the one comparison stands.
 */
export async function checkedRequest(
  derive: (resultOrders: ResultOrders) => Request | Promise<Request>,
  live: { readonly request: Request; readonly body: string },
  prompt: FilledPrompt,
  dialect: Dialect,
  setAside: SetAside,
  alignOf: (derived: Request) => Alignment,
): Promise<Checked> {
  const first = await derive([]);
  const once = compared(first, live, prompt, dialect, setAside, alignOf(first));
  const candidates = reorderCandidates(first, live.request, once.kept, dialect.sites(first));
  if (candidates.length === 0) return { ...once.remainder, reordered: [] };

  const again = await derive(candidates.map((candidate) => candidate.liveOrder));
  const twice = compared(again, live, prompt, dialect, setAside, alignOf(again));
  const reordered = candidates
    .filter((candidate) => !twice.kept.some(underBatch(candidate)))
    .map(({ batch }) => pathOf(batch));

  return {
    ...twice.remainder,
    reordered,
    report: `${twice.remainder.report}${printLines(reorderedLines(reordered))}`,
  };
}
