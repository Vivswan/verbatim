// A measured effect replayed on a request for the user's own value. Every op finds its place by what stands there
// (a field's value, a text's first line, the lines around a run) and never by an index, since a user's request
// orders its tools and blocks as its placement does and not as the probe's did; a place that matches no item or
// several refuses, naming the list and the anchor, so a derived request is exact or off and never off by one item.

import { isEqual } from "es-toolkit";
import pointer from "json-pointer";
import type { ListEdit } from "../../../request/records.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import type {
  ItemAnchor,
  ItemOp,
  ItemSite,
  OpValue,
  Pointer,
  TextEdit,
  TextLine,
  TextSite,
  WireOp,
} from "./records.ts";

const LINE_BREAK = "\n";

/** An op whose place in the request could not be found exactly once; `at` is the pointer it names, `why` the reading. */
export class AnchorError extends Error {
  readonly at: string;
  readonly why: string;

  constructor(at: string, why: string) {
    super(`${at}: ${why}`);
    this.name = "AnchorError";
    this.at = at;
    this.why = why;
  }
}

// What stands at `at` under `root`, or nothing; the empty pointer is the root itself.
function leafAt(root: unknown, at: Pointer): unknown {
  if (at === "") return root;

  return pointer.has(root, at) ? pointer.get(root as JsonObject, at) : undefined;
}

// The count as a refusal spells it: `two items`, `3 items`; `twice`, `3 times`.
function counted(count: number): string {
  return count === 2 ? "two" : String(count);
}

function times(count: number): string {
  return count === 2 ? "twice" : `${count} times`;
}

// `value` for the user's `input`: the literal, or what the input holds at the pointer. A caller that writes it into
// the request clones it first: the literal is the profile's own, and a later op writing inside it would edit the
// profile in memory.
function resolved(value: OpValue, input: JsonValue): JsonValue {
  if (value.kind === "literal") return value.value;

  const held = leafAt(input, value.at);
  if (held === undefined) throw new AnchorError(value.at, "the setting's value has nothing there");

  return held as JsonValue;
}

// A value spliced into a line: a string as it is, anything else as its JSON.
function spliced(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function lineOf(line: TextLine, input: JsonValue): string {
  if (line.kind === "literal") return line.text;

  return `${line.prefix}${spliced(resolved({ kind: "input", at: line.at }, input))}${line.suffix}`;
}

// The list at `list`, which must be an array.
function listAt(root: JsonObject, list: Pointer): unknown[] {
  const held = leafAt(root, list);
  if (!Array.isArray(held)) throw new AnchorError(list, "no list stands there");

  return held;
}

// Whether `item` is the one the anchor names.
function anchored(item: unknown, anchor: ItemAnchor, input: JsonValue): boolean {
  if (anchor.kind === "field") {
    const held = leafAt(item, pointer.compile([anchor.key]) as Pointer);

    return held !== undefined && isEqual(held, resolved(anchor.equals, input));
  }

  const text = leafAt(item, anchor.leaf);

  return typeof text === "string" && text.split(LINE_BREAK).includes(anchor.line);
}

// What a refusal calls the anchor.
function anchorWords(anchor: ItemAnchor): string {
  if (anchor.kind === "field") {
    // The user's own value is never spelled: a refusal names the key it came from.
    const equals =
      anchor.equals.kind === "input" ? "the setting's value" : JSON.stringify(anchor.equals.value);

    return `${anchor.key} equal to ${equals}`;
  }

  return `a text at ${anchor.leaf} holding the line ${JSON.stringify(anchor.line)}`;
}

// The index of the one item the anchor names in the list at `list`.
function indexOf(root: JsonObject, list: Pointer, anchor: ItemAnchor, input: JsonValue): number {
  const items = listAt(root, list);
  const matches = items.flatMap((item, index) => (anchored(item, anchor, input) ? [index] : []));
  const [index] = matches;
  if (index === undefined) throw new AnchorError(list, `no item has ${anchorWords(anchor)}`);
  if (matches.length > 1) {
    throw new AnchorError(list, `${counted(matches.length)} items have ${anchorWords(anchor)}`);
  }

  return index;
}

/** The index of the item `site` names in `root`'s list for `input`, or none where no item or several answer to the anchor or no list stands there: how two writes are told to meet by the item they resolve to. */
export function itemIndex(root: JsonObject, site: ItemSite, input: JsonValue): number | undefined {
  try {
    return indexOf(root, site.list, site.item, input);
  } catch (error) {
    if (error instanceof AnchorError) return undefined;

    throw error;
  }
}

function itemOf(
  root: JsonObject,
  site: ItemSite,
  input: JsonValue,
): { index: number; item: unknown } {
  const index = indexOf(root, site.list, site.item, input);

  return { index, item: listAt(root, site.list)[index] };
}

// Whether `lines` holds `run` starting at `start`.
function runAt(lines: readonly string[], run: readonly string[], start: number): boolean {
  return run.every((line, offset) => lines[start + offset] === line);
}

// `text` with one edit applied: the anchor and the removed run found once (at the start, for an empty anchor), the
// run replaced by the inserted lines.
function edited(text: string, edit: TextEdit, input: JsonValue, at: string): string {
  const lines = text.split(LINE_BREAK);
  const run = [...edit.anchor, ...edit.remove];
  const inserted = edit.insert.map((line) => lineOf(line, input));
  if (edit.anchor.length === 0) {
    if (!runAt(lines, run, 0)) {
      throw new AnchorError(at, `the lines ${JSON.stringify(run)} do not open the text`);
    }
    lines.splice(0, edit.remove.length, ...inserted);

    return lines.join(LINE_BREAK);
  }

  const starts = lines.flatMap((_line, start) => (runAt(lines, run, start) ? [start] : []));
  const [start] = starts;
  if (start === undefined) {
    throw new AnchorError(at, `the lines ${JSON.stringify(run)} stand nowhere in the text`);
  }
  if (starts.length > 1) {
    throw new AnchorError(
      at,
      `the lines ${JSON.stringify(run)} stand ${times(starts.length)} in the text`,
    );
  }
  lines.splice(start + edit.anchor.length, edit.remove.length, ...inserted);

  return lines.join(LINE_BREAK);
}

// The text at a site, edited; the site's text must be a string.
function editedAt(
  root: JsonObject,
  site: TextSite,
  edits: readonly TextEdit[],
  input: JsonValue,
): void {
  const holder = site.kind === "fixed" ? root : itemOf(root, site.site, input).item;
  const leaf = site.kind === "fixed" ? site.at : site.leaf;
  const named = site.kind === "fixed" ? site.at : site.site.list;
  const text = leafAt(holder, leaf);
  if (typeof text !== "string") throw new AnchorError(named, "no text stands there");

  pointer.set(
    holder as JsonObject,
    leaf,
    edits.reduce((current, edit) => edited(current, edit, input, named), text),
  );
}

// `at` under the item at `index` of `list`, as a refusal names it.
function itemPointer(list: Pointer, index: number, at: Pointer): string {
  return `${list}/${index}${at}`;
}

// An op inside the item a site names, tracked under the item's own pointer as a fixed one is (a message's content
// replaced whole is a list the origins follow, a part removed by its index a removal there).
function applyItemOp(
  root: JsonObject,
  site: ItemSite,
  op: ItemOp,
  input: JsonValue,
  edits: ListEdit[],
): void {
  const { index, item } = itemOf(root, site, input);
  const named = itemPointer(site.list, index, op.at) as Pointer;
  if (op.at === "") throw new AnchorError(named, "an item op names the whole item");
  if (op.kind === "set") {
    const value = structuredClone(resolved(op.value, input));
    pointer.set(item as JsonObject, op.at, value);
    edits.push({ list: named, kind: "replaced", length: lengthOf(value) });
    return;
  }

  if (!pointer.has(item, op.at)) throw new AnchorError(named, "no leaf stands there");
  trackRemoval(root, named, edits);
  pointer.remove(item as JsonObject, op.at);
}

// How many items a value set at a list's pointer counts for: a list's own length, none for nothing or null (the
// dialect reads a null system as absent), one for any other scalar.
function lengthOf(value: JsonValue | undefined): number {
  if (Array.isArray(value)) return value.length;

  return value === undefined || value === null ? 0 : 1;
}

// A removal at `at` under `root`, tracked: an item of a list by its index where a list stands above it, else the
// pointer replaced by nothing; the one rule for a fixed pointer and for one inside an item.
function trackRemoval(root: JsonObject, at: Pointer, edits: ListEdit[]): void {
  const tokens = pointer.parse(at);
  const list = pointer.compile(tokens.slice(0, -1)) as Pointer;
  const index = Number(tokens.at(-1));
  if (Array.isArray(leafAt(root, list)) && Number.isInteger(index)) {
    edits.push({ list, index, kind: "removed" });
  } else {
    edits.push({ list: at, kind: "replaced", length: 0 });
  }
}

// A set at a fixed pointer, tracked as the pointer replaced whole by what now stands there: a list's length, a
// scalar as one item (a string prompt is one block), so the origins of a list the dialect lays out follow it
// whether or not one stood; the origins pass over a pointer that is no such list.
function applySet(root: JsonObject, at: Pointer, value: JsonValue, edits: ListEdit[]): void {
  if (at === "") throw new AnchorError(at, "a set names the whole request");
  pointer.set(root, at, value);
  edits.push({ list: at, kind: "replaced", length: lengthOf(value) });
}

// A remove at a fixed pointer, tracked as `trackRemoval` reads it.
function applyRemove(root: JsonObject, at: Pointer, edits: ListEdit[]): void {
  if (!pointer.has(root, at)) throw new AnchorError(at, "no leaf stands there");
  trackRemoval(root, at, edits);
  pointer.remove(root, at);
}

function applyOp(root: JsonObject, op: WireOp, input: JsonValue, edits: ListEdit[]): void {
  switch (op.kind) {
    case "set":
      applySet(root, op.at, structuredClone(resolved(op.value, input)), edits);
      return;
    case "remove":
      applyRemove(root, op.at, edits);
      return;
    case "remove_item": {
      const { index } = itemOf(root, op.site, input);
      listAt(root, op.site.list).splice(index, 1);
      edits.push({ list: op.site.list, index, kind: "removed" });
      return;
    }
    case "insert_item": {
      const items = listAt(root, op.list);
      const at = op.after === null ? 0 : indexOf(root, op.list, op.after, input) + 1;
      items.splice(at, 0, structuredClone(op.item));
      edits.push({ list: op.list, index: at, kind: "inserted" });
      return;
    }
    case "patch_item":
      for (const itemOp of op.ops) applyItemOp(root, op.site, itemOp, input, edits);
      return;
    case "edit_text":
      editedAt(root, op.site, op.edits, input);
      return;
  }
}

/** A copy of the request with the ops applied, and where they removed or inserted a list item, in order. */
export interface Replayed {
  readonly request: JsonObject;
  readonly edits: readonly ListEdit[];
}

/**
 * A copy of `request` with `ops` applied in order for the user's setting `input`, the value an `input` op value or
 * line reads a pointer into, with the list items the ops removed or inserted, which a derive's origins follow.
 *
 * @throws {AnchorError} an op's place matches no item, several, or no leaf or text; or the input lacks a pointer an
 *   op reads
 */
export function applyOpsTracked(
  request: JsonObject,
  ops: readonly WireOp[],
  input: JsonValue,
): Replayed {
  const copy = structuredClone(request);
  const edits: ListEdit[] = [];
  for (const op of ops) applyOp(copy, op, input, edits);

  return { request: copy, edits };
}

/** As `applyOpsTracked`, the request alone. */
export function applyOps(
  request: JsonObject,
  ops: readonly WireOp[],
  input: JsonValue,
): JsonObject {
  return applyOpsTracked(request, ops, input).request;
}

/** `anchor` with the user's value read in: a field anchor equal to the input holds the value it resolves to, so two anchors compare by what they name. */
export function resolvedAnchor(anchor: ItemAnchor, input: JsonValue): ItemAnchor {
  if (anchor.kind !== "field" || anchor.equals.kind !== "input") return anchor;

  return { ...anchor, equals: { kind: "literal", value: resolved(anchor.equals, input) } };
}
