// Two captured requests, the control's and one sent under a setting, read as the effect the setting had: the ops
// that take the control to the live request, each anchored by what it changes rather than where it sits, the
// setting's value templated wherever it stands, and the whole list replayed on the control before it is kept, so a
// stored effect rebuilds the live request byte for byte or is stored as unrenderable with its leaves. The cases of
// one key then read together: quiet throughout, one case per value, or one template every probed value met.
//
// An item is anchored in the innermost list the changed path crosses; the lists above it are addressed by position,
// since a message's place in an opening's history is the layout's own while a tool's or a block's place is not.

import { frequencies } from "@thi.ng/transducers";
import { diffLines } from "diff";
import { Array as Arr } from "effect";
import { isEqual } from "es-toolkit";
import pointer from "json-pointer";
import type { SettingsRejection } from "../../../harnesses/contract/harness/harness.ts";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  stringLeaves,
} from "../../../shared/json.ts";
import { type DiffEntry, pathOf, structuralDiff } from "../../measure/diff.ts";
import { leafCoverage } from "../../measure/unstable.ts";
import { AnchorError, applyOps } from "../read/apply.ts";
import {
  type EntryReading,
  type ItemAnchor,
  type ItemOp,
  type ItemSite,
  isFiniteDomain,
  type OpValue,
  type Pointer,
  pointerOf,
  type TextEdit,
  type TextLine,
  type TextSite,
  type ValueCase,
  type WireOp,
} from "../read/records.ts";

const LINE_BREAK = "\n";

// The fields that name an item, tried first where their values are strings unique in the list; a text line comes
// next, and any other field (`type` among them, which a one-item list makes unique and a later list may not) last.
const ANCHOR_FIELDS = ["name", "id"];

// The pointer inside a setting's value that names the whole value.
const WHOLE = pointerOf("");

/** How the items of one list are told apart: the anchor of any item of either list. */
type Anchoring = (item: unknown) => ItemAnchor;

// The pointer of a key path, every key a token.
function pointerAt(keys: readonly (string | number)[]): Pointer {
  return pointerOf(pointer.compile(keys.map(String)));
}

/** Whether a leaf's keys are one of the build's unstable patterns or sit under one: `leafCoverage`'s matcher. */
type Covered = (keys: readonly (string | number)[]) => boolean;

// The leaves `before` and `after` differ in, the covered ones left out.
function stableDiff(before: JsonObject, after: JsonObject, covered: Covered): DiffEntry[] {
  return structuralDiff(before, after).filter((entry) => !covered(entry.keys));
}

/** The printed paths of the leaves `before` and `after` differ in, the `unstable` patterns (an index as `*`) and what sits under them left out; none where the two agree. */
export function stableLeaves(
  before: JsonObject,
  after: JsonObject,
  unstable: readonly string[],
): readonly string[] {
  return stableDiff(before, after, leafCoverage(unstable)).map((entry) => entry.path);
}

// The string leaves of `item`, each with its pointer inside the item.
function stringLeavesOf(item: unknown): [Pointer, string][] {
  if (typeof item === "string") return [[WHOLE, item]];
  if (!isJsonObject(item) && !Array.isArray(item)) return [];

  return Object.entries(pointer.dict(item as Parameters<typeof pointer.dict>[0])).flatMap(
    ([at, value]) =>
      typeof value === "string" ? [[pointerOf(at), value] as [Pointer, string]] : [],
  );
}

// Whether every value is a string and no two are equal.
function uniqueStrings(values: readonly unknown[]): values is string[] {
  return (
    values.every((value) => typeof value === "string") && new Set(values).size === values.length
  );
}

// The text at `leaf` inside `item`, where one is.
function textAt(item: unknown, leaf: Pointer): string | undefined {
  const text = pointer.has(item, leaf) ? pointer.get(item as JsonObject, leaf) : undefined;

  return typeof text === "string" ? text : undefined;
}

// For each item of one list, the first line of its text at `leaf` that no other item of that list holds; nothing
// where an item has no text there or no such line.
function uniqueLines(items: readonly unknown[], leaf: Pointer): Map<unknown, string> | undefined {
  const texts = items.map((item) => textAt(item, leaf));
  if (texts.some((text) => text === undefined)) return undefined;

  const lines = texts.map((text) => (text ?? "").split(LINE_BREAK));
  const found = new Map<unknown, string>();
  for (const [index, item] of items.entries()) {
    const own = (lines[index] ?? []).find((line) =>
      lines.every((other, at) => at === index || !other.includes(line)),
    );
    if (own === undefined) return undefined;
    found.set(item, own);
  }

  return found;
}

// How the items of one list are told apart, across both lists: a naming field whose string values are unique in
// each list; else a text leaf every item has, by a line unique to the item; else any other field unique in each;
// nothing where the items are scalars or share every field and line.
function anchorOf(
  before: readonly unknown[],
  after: readonly unknown[],
  frequency: (text: string) => number,
): Anchoring | undefined {
  const items = [...before, ...after];
  if (items.length === 0 || !items.every(isJsonObject)) return undefined;

  const shared = Object.keys(items[0] ?? {}).filter((key) => items.every((item) => key in item));
  const byField = (key: string): Anchoring | undefined => {
    const of = (list: readonly unknown[]) => list.map((item) => (item as JsonObject)[key]);
    if (!uniqueStrings(of(before)) || !uniqueStrings(of(after))) return undefined;

    return (item) => ({
      kind: "field",
      key,
      equals: { kind: "literal", value: (item as JsonObject)[key] as string },
    });
  };
  for (const key of ANCHOR_FIELDS.filter((key) => shared.includes(key))) {
    const anchoring = byField(key);
    if (anchoring !== undefined) return anchoring;
  }

  // The text leaf that tells the items apart, a block's content before its discriminator, which a one-item list
  // would make unique as well: a leaf whose text changed between an item and its counterpart first (the edited
  // content), then the text rarest across the two requests (a `type` word recurs on every block, a block's own words
  // once), then the longest.
  const changed = new Set<Pointer>(
    before.length === after.length
      ? before.flatMap((item, at) =>
          stringLeavesOf(item).flatMap(([leaf, text]) =>
            textAt(after[at], leaf) === text ? [] : [leaf],
          ),
        )
      : [],
  );
  const texts = stringLeavesOf(items[0]).toSorted(
    (a, b) =>
      Number(changed.has(b[0])) - Number(changed.has(a[0])) ||
      frequency(a[1]) - frequency(b[1]) ||
      b[1].length - a[1].length,
  );
  for (const [leaf] of texts) {
    const lines = uniqueLines(before, leaf);
    const after_ = uniqueLines(after, leaf);
    if (lines === undefined || after_ === undefined) continue;

    return (item) => ({ kind: "text", leaf, line: lines.get(item) ?? after_.get(item) ?? "" });
  }

  for (const key of shared.filter((key) => !ANCHOR_FIELDS.includes(key)).sort()) {
    const anchoring = byField(key);
    if (anchoring !== undefined) return anchoring;
  }

  return undefined;
}

// How two texts are compared line by line: a last line without a line break is the line it would be with one, so
// a one-line text that gained lines keeps its line as the anchor.
const LINE_DIFF = { ignoreNewlineAtEof: true } as const;

// The lines of one diff chunk, its trailing line break dropped.
function linesOf(chunk: string): string[] {
  return (chunk.endsWith(LINE_BREAK) ? chunk.slice(0, -1) : chunk).split(LINE_BREAK);
}

// The edits that take `before` to `after`, each anchored by the lines just before it as the text stands once the
// edits before it are applied (the unchanged lines and the inserted ones alike, since a replay applies the edits
// in order), `depth` of them at most (none at the text's start).
function textEdits(before: string, after: string, depth: number): TextEdit[] {
  const edits: TextEdit[] = [];
  let kept: string[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    if (removed.length === 0 && added.length === 0) return;

    edits.push({
      anchor: kept.slice(-depth),
      remove: removed,
      insert: added.map((text) => ({ kind: "literal", text })),
    });
    kept = [...kept, ...added];
    removed = [];
    added = [];
  };
  for (const change of diffLines(before, after, LINE_DIFF)) {
    const lines = linesOf(change.value);
    if (change.added) added = [...added, ...lines];
    else if (change.removed) removed = [...removed, ...lines];
    else {
      flush();
      kept = [...kept, ...lines];
    }
  }
  flush();

  return edits;
}

// Whether a leaf is a text, read by its lines and never set whole: a string on both sides with a line break on
// either (a one-line prompt that gained lines is one; a one-line word that changed, a model name, is not).
function isTextEdit(before: unknown, after: unknown): before is string {
  return (
    typeof before === "string" &&
    typeof after === "string" &&
    (before.includes(LINE_BREAK) || after.includes(LINE_BREAK))
  );
}

// A text edit op at `site`, or none where the two texts share no line: an edit that removes every line of the text
// replaces it whole, which no anchored edit says, and a set would say it over whatever a user's text holds.
function textOp(site: TextSite, before: string, after: string, depth: number): WireOp | undefined {
  const [first, ...rest] = textEdits(before, after, depth);
  if (first === undefined) return undefined;
  if (
    rest.length === 0 &&
    first.anchor.length === 0 &&
    first.remove.length === linesOf(before).length
  ) {
    return undefined;
  }

  return { kind: "edit_text", site, edits: [first, ...rest] };
}

// The leaves of an added value, each with its pointer under `at`: an object the control lacked is set leaf by leaf,
// so a value standing in one leaf templates on its own (a leaf set on replay creates its parents); an empty object,
// a list, or a scalar is one leaf.
function addedLeaves(at: Pointer, value: JsonValue): [Pointer, JsonValue][] {
  if (!isJsonObject(value) || Object.keys(value).length === 0) return [[at, value]];

  const descends = (held: unknown): boolean => isJsonObject(held) && Object.keys(held).length > 0;

  return Object.entries(pointer.dict(value as Parameters<typeof pointer.dict>[0], descends)).map(
    ([under, held]) => [pointerOf(`${at}${under}`), held as JsonValue],
  );
}

// One leaf set to a literal, per leaf of an added value.
function setsOf(at: Pointer, value: JsonValue): { kind: "set"; at: Pointer; value: OpValue }[] {
  return addedLeaves(at, value).map(([leaf, held]) => ({
    kind: "set",
    at: leaf,
    value: { kind: "literal", value: held },
  }));
}

// The ops of one entry whose keys cross no list: a leaf set, removed, or text-edited in place; none for a text
// replaced whole, which reads as unrenderable.
function fixedOps(entry: DiffEntry, depth: number): WireOp[] | undefined {
  const at = pointerAt(entry.keys);
  if (entry.after === undefined) return [{ kind: "remove", at }];
  if (isTextEdit(entry.before, entry.after)) {
    const op = textOp({ kind: "fixed", at }, entry.before, entry.after as string, depth);

    return op === undefined ? undefined : [op];
  }
  if (entry.before === undefined) return setsOf(at, entry.after as JsonValue);

  return [{ kind: "set", at, value: { kind: "literal", value: entry.after as JsonValue } }];
}

/** What the inference reads from: the two requests and how deep a text anchor reaches. */
interface Reading {
  readonly control: JsonObject;
  readonly live: JsonObject;
  readonly depth: number;
  /** The build's unstable leaves, which an item's diff leaves out as the top-level one does. */
  readonly covered: Covered;
  /** How often a text stands among the two requests' string leaves: a discriminator's word recurs, content once. */
  readonly frequency: (text: string) => number;
}

// A list whose length changed, as item ops: items gone by their anchor, items added after the one before them in
// the live list, items both hold recursed into; nothing where no anchor tells the items apart.
function listOps(
  keys: readonly (string | number)[],
  before: readonly unknown[],
  after: readonly unknown[],
  reading: Reading,
): WireOp[] | undefined {
  const anchor = anchorOf(before, after, reading.frequency);
  if (anchor === undefined) return undefined;

  const list = pointerAt(keys);

  const ops: WireOp[] = [];
  for (const item of before) {
    if (!after.some((other) => isEqual(anchor(other), anchor(item)))) {
      ops.push({ kind: "remove_item", site: { list, item: anchor(item) } });
    }
  }
  for (const [index, item] of after.entries()) {
    const own = anchor(item);
    const was = before.findIndex((other) => isEqual(anchor(other), own));
    if (was === -1) {
      const previous = after[index - 1];
      ops.push({
        kind: "insert_item",
        list,
        after: previous === undefined ? null : anchor(previous),
        item: item as JsonValue,
      });
      continue;
    }

    const inner = itemOps(keys, was, anchor, before[was], item, reading);
    if (inner === undefined) return undefined;
    ops.push(...inner);
  }

  return ops;
}

// A leaf's change inside an item as its op: edits for a text, else a patch to fold into the item's patch list.
function leafOp(
  site: ItemSite,
  entry: DiffEntry,
  depth: number,
): { readonly op: WireOp } | { readonly patch: readonly [ItemOp, ...ItemOp[]] } | undefined {
  const at = pointerAt(entry.keys);
  if (isTextEdit(entry.before, entry.after)) {
    const op = textOp({ kind: "item", site, leaf: at }, entry.before, entry.after as string, depth);

    return op === undefined ? undefined : { op };
  }
  if (entry.after === undefined) return { patch: [{ kind: "remove", at }] };
  if (entry.before === undefined) {
    const [first, ...rest] = setsOf(at, entry.after as JsonValue);

    return first === undefined ? undefined : { patch: [first, ...rest] };
  }

  return {
    patch: [{ kind: "set", at, value: { kind: "literal", value: entry.after as JsonValue } }],
  };
}

// A change under an item that crosses or is a list, under the item's position: nothing where it cannot be anchored.
function nestedOps(
  entry: DiffEntry,
  keys: readonly (string | number)[],
  reading: Reading,
): WireOp[] | undefined {
  if (entry.keys.some((key) => typeof key === "number"))
    return entryOps({ ...entry, keys }, reading);
  if (Array.isArray(entry.before) && Array.isArray(entry.after)) {
    return listOps(keys, entry.before, entry.after, reading);
  }

  return undefined;
}

// The ops inside one item both lists hold, the item at `index` of the control's list at `keys`: its leaves'
// differences as item ops, a text leaf's as edits, a nested list's by recursion under the item's position; a leaf
// the build's unstable set covers is no part of the effect.
function itemOps(
  keys: readonly (string | number)[],
  index: number,
  anchor: Anchoring,
  before: unknown,
  after: unknown,
  reading: Reading,
): WireOp[] | undefined {
  const site: ItemSite = { list: pointerAt(keys), item: anchor(before) };
  const ops: WireOp[] = [];
  const patch: ItemOp[] = [];
  for (const entry of structuralDiff(before, after)) {
    const at = [...keys, index, ...entry.keys];
    if (reading.covered(at)) continue;

    const own = itemEntryOps(entry, at, site, reading);
    if (own === undefined) return undefined;
    ops.push(...own.ops);
    patch.push(...own.patch);
  }
  const [first, ...rest] = patch;
  if (first !== undefined) ops.unshift({ kind: "patch_item", site, ops: [first, ...rest] });

  return ops;
}

// One entry of an item's diff at `at`: the ops of a nested list or a text leaf, or the item patch ops it adds;
// nothing where a nested list cannot be anchored.
function itemEntryOps(
  entry: DiffEntry,
  at: readonly (string | number)[],
  site: ItemSite,
  reading: Reading,
): { ops: WireOp[]; patch: ItemOp[] } | undefined {
  const crosses =
    entry.keys.some((key) => typeof key === "number") ||
    (Array.isArray(entry.before) && Array.isArray(entry.after));
  if (crosses) {
    const inner = nestedOps(entry, at, reading);

    return inner === undefined ? undefined : { ops: inner, patch: [] };
  }

  const leaf = leafOp(site, entry, reading.depth);
  if (leaf === undefined) return { ops: [], patch: [] };

  return "op" in leaf ? { ops: [leaf.op], patch: [] } : { ops: [], patch: [...leaf.patch] };
}

// The ops of one entry: at a fixed pointer where its keys cross no list; a list whose length changed, by its
// items' anchors; else inside the item of the innermost list the keys cross, that item anchored.
function entryOps(entry: DiffEntry, reading: Reading): WireOp[] | undefined {
  const last = entry.keys.findLastIndex((key) => typeof key === "number");
  if (last === -1) {
    if (Array.isArray(entry.before) && Array.isArray(entry.after)) {
      return listOps(entry.keys, entry.before, entry.after, reading);
    }

    return fixedOps(entry, reading.depth);
  }

  const above = entry.keys.slice(0, last);
  const list = pointerAt(above);
  const index = entry.keys[last] as number;
  const before = pointer.has(reading.control, list)
    ? pointer.get(reading.control, list)
    : undefined;
  const after = pointer.has(reading.live, list) ? pointer.get(reading.live, list) : undefined;
  if (!Array.isArray(before) || !Array.isArray(after)) return undefined;

  const anchor = anchorOf(before, after, reading.frequency);
  const item = before[index];
  const other = after[index];
  if (anchor === undefined || item === undefined || other === undefined) return undefined;

  return itemOps(above, index, anchor, item, other, reading);
}

// One op list for the diff: entries under one list item fold into that item's ops once.
function opsOf(entries: readonly DiffEntry[], reading: Reading): WireOp[] | undefined {
  const ops: WireOp[] = [];
  for (const entry of entries) {
    const own = entryOps(entry, reading);
    if (own === undefined) return undefined;
    for (const op of own) {
      if (!ops.some((kept) => isEqual(kept, op))) ops.push(op);
    }
  }

  return ops;
}

// The pointers inside `value` at which a string stands, the whole value first.
function stringsIn(value: JsonValue): [Pointer, string][] {
  if (typeof value === "string") return [[WHOLE, value]];
  if (!isJsonObject(value)) return [];

  return Object.entries(value).flatMap(([key, field]) =>
    typeof field === "string"
      ? [[pointerOf(pointer.compile([key])), field] as [Pointer, string]]
      : [],
  );
}

// `literal` as an input where it equals the value or one of its string fields.
function templatedValue(literal: OpValue, value: JsonValue): OpValue {
  if (literal.kind === "input") return literal;
  if (isEqual(literal.value, value)) return { kind: "input", at: WHOLE };
  for (const [at, text] of stringsIn(value)) {
    if (text !== "" && literal.value === text) return { kind: "input", at };
  }

  return literal;
}

// A line as an input line where the value, or one of its string fields, stands in it once.
function templatedLine(line: TextLine, value: JsonValue): TextLine {
  if (line.kind === "input") return line;
  for (const [at, text] of stringsIn(value)) {
    if (text === "") continue;
    const start = line.text.indexOf(text);
    if (start === -1 || start !== line.text.lastIndexOf(text)) continue;

    return {
      kind: "input",
      at,
      prefix: line.text.slice(0, start),
      suffix: line.text.slice(start + text.length),
    };
  }

  return line;
}

function templatedAnchor(anchor: ItemAnchor, value: JsonValue): ItemAnchor {
  return anchor.kind === "field"
    ? { ...anchor, equals: templatedValue(anchor.equals, value) }
    : anchor;
}

// `op` with the setting's value as an input wherever it stands.
function templated(op: WireOp, value: JsonValue): WireOp {
  switch (op.kind) {
    case "set":
      return { ...op, value: templatedValue(op.value, value) };
    case "remove":
    case "insert_item":
      return op;
    case "remove_item":
      return { ...op, site: { ...op.site, item: templatedAnchor(op.site.item, value) } };
    case "patch_item":
      return {
        ...op,
        ops: Arr.map(op.ops, (inner) =>
          inner.kind === "set" ? { ...inner, value: templatedValue(inner.value, value) } : inner,
        ),
      };
    case "edit_text":
      return {
        ...op,
        edits: Arr.map(op.edits, (edit) => ({
          ...edit,
          insert: edit.insert.map((line) => templatedLine(line, value)),
        })),
      };
  }
}

// Whether the ops take the control to the live request up to the unstable leaves.
function rebuilds(
  ops: readonly WireOp[],
  value: JsonValue,
  control: JsonObject,
  live: JsonObject,
  unstable: readonly string[],
): boolean {
  try {
    return stableDiff(applyOps(control, ops, value), live, leafCoverage(unstable)).length === 0;
  } catch (error) {
    if (error instanceof AnchorError) return false;
    throw error;
  }
}

// The most lines any string inside `value` spans: the anchors a text edit may need, wherever the text sits in an
// entry (a list that changed length carries its items' texts whole).
function linesWithin(value: unknown): number {
  if (value === undefined) return 1;

  return Math.max(
    1,
    ...stringLeaves(value as JsonValue).map((text) => text.split(LINE_BREAK).length),
  );
}

/**
 * What one probed `value` did: the plug-in's `report` of the binary's own refusal where it gave one; else quiet
 * where `live` equals `control` up to `unstable`; else the templated ops that rebuild `live` from `control`, the
 * text anchors deepened until they do; else unrenderable with the leaves that differ.
 */
export function caseOf(
  value: JsonValue,
  control: JsonObject,
  live: JsonObject,
  unstable: readonly string[],
  report?: SettingsRejection,
): ValueCase {
  if (report !== undefined) return { value, ...report };

  const covered = leafCoverage(unstable);
  const entries = stableDiff(control, live, covered);
  if (entries.length === 0) return { value, kind: "quiet" };

  const counts = frequencies([...stringLeaves(control), ...stringLeaves(live)]);
  const frequency = (text: string): number => counts.get(text) ?? 0;

  const leaves = entries.map((entry) => pathOf(entry.keys));
  const deepest = Math.max(...entries.map((entry) => linesWithin(entry.before)));
  for (let depth = 1; depth <= deepest; depth += 1) {
    const ops = opsOf(entries, { control, live, depth, covered, frequency })?.map((op) =>
      templated(op, value),
    );
    if (ops === undefined) break;

    const [first, ...rest] = ops;
    if (first !== undefined && rebuilds(ops, value, control, live, unstable)) {
      return { value, kind: "effect", ops: [first, ...rest] };
    }
  }

  const [first, ...rest] = leaves;

  return { value, kind: "unrenderable", leaves: [first ?? pathOf([]), ...rest] };
}

/**
 * The cases of one key read together under its `schema`: quiet where every case is; one case per value where the
 * domain is finite (an enum, a const, a boolean) or the templated ops disagree; else parametric where two or more
 * effect cases share one templated op list, every other case kept as an exception at its value.
 */
export function readingOf(cases: readonly ValueCase[], schema: JsonObject): EntryReading {
  const [first, ...rest] = cases;
  if (first === undefined) throw new Error("a key reads from one case at least");
  if (cases.every((one) => one.kind === "quiet")) {
    return { kind: "quiet", probed: [first.value, ...rest.map((one) => one.value)] };
  }

  const effects = cases.flatMap((one) => (one.kind === "effect" ? [one] : []));
  const byOps = frequencies((one: (typeof effects)[number]) => JSON.stringify(one.ops), effects);
  const shared = effects.find((one) => (byOps.get(JSON.stringify(one.ops)) ?? 0) >= 2)?.ops;
  if (isFiniteDomain(schema) || shared === undefined)
    return { kind: "by_value", cases: [first, ...rest] };

  const verified = effects.filter((one) => isEqual(one.ops, shared)).map((one) => one.value);
  const [a, b, ...more] = verified;
  if (a === undefined || b === undefined) return { kind: "by_value", cases: [first, ...rest] };

  return {
    kind: "parametric",
    ops: shared,
    verified: [a, b, ...more],
    except: cases.filter((one) => !(one.kind === "effect" && isEqual(one.ops, shared))),
  };
}
