// Derived against live, on the wire: both requests go through the plug-in's dialect, the live one from the bytes it
// sent, and the two bodies are diffed as JSON values, so a provider's spelling kept in an extra counts as much as a
// word of the prompt. The harness's own run-to-run variation is honored first, by where each piece sits: a system
// block, or a part of its content list, that differs from the live one only inside the prompt's unstable spans
// takes the live text before the render, and so does a message text part that differs only inside the spans the
// two probe runs showed vary in it (a wall clock stamped into the turn). What remains is the open gaps that turn
// derived off, and the diff a check prints.
import { isJsonObject, type JsonObject, type JsonValue } from "../json.ts";
import type { Dialect, Message, Request, SystemBlock } from "../request/records.ts";
import { type DiffEntry, renderDiff, structuralDiff } from "./diff.ts";
import type { Gap, Span } from "./records.ts";
import type { FilledPrompt } from "./slots.ts";
import { matchesShape, type StableShape, stableShape } from "./unstable.ts";

const OPTIONS = { labels: { before: "derived", after: "live" } } as const;
const PATHS_SHOWN = 3;
const BLOCK_SEPARATOR = "\n\n";
const CONTENT_KEY = "content";
const BODY_KIND = "body";
const REFUSED_KEY = /^request body: ([A-Za-z_][A-Za-z0-9_]*)\b/;

// The Chat dialect joins a content list's texts into the block's text with this; the block is recognized by it.
const CONTENT_SEPARATOR = "\n\n";

/** What a comparison left: the differing wire leaves, the gap per top-level wire key, and the report. */
export interface Remainder {
  readonly entries: readonly DiffEntry[];
  readonly gaps: readonly Gap[];
  readonly report: string;
}

/**
 * The spans of one live message text part that vary run to run, by the message's and the part's index in the
 * live request; the spans are offsets in the live text.
 */
export interface UnstablePart {
  readonly message: number;
  readonly part: number;
  readonly unstable: readonly Span[];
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

// The live text stands in for the derived part when the derived text is the live one with anything inside the
// spans the runs showed vary; a part that is not text on both sides, or a message the derived request lacks, is
// left as derived and the wire shows the difference.
function alignedPart(message: Message, live: Message, entry: UnstablePart): Message {
  const part = message.parts[entry.part];
  const livePart = live.parts[entry.part];
  if (part?.type !== "text" || livePart?.type !== "text" || part.text === livePart.text) {
    return message;
  }

  const shape = stableShape({ text: livePart.text, unstable: entry.unstable });
  if (!matchesShape(part.text, shape)) return message;

  const parts = message.parts.map((each, index) =>
    index === entry.part ? { ...each, text: livePart.text } : each,
  );

  return { ...message, parts };
}

function alignedMessages(derived: Request, live: Request, parts: readonly UnstablePart[]): Request {
  if (parts.length === 0) return derived;

  const messages = [...(derived.messages ?? [])];
  for (const entry of parts) {
    const message = messages[entry.message];
    const liveMessage = live.messages?.[entry.message];
    if (message === undefined || liveMessage === undefined) continue;

    messages[entry.message] = alignedPart(message, liveMessage, entry);
  }

  return { ...derived, messages };
}

// The dialect's two directions, each a refusal instead of a throw: this comparison decides derived_exact and prints
// `--check`, so a derive's output the dialect cannot place (a part with no place in a message) or cannot read back
// is a remainder, never an exception.
function rendered(request: Request, dialect: Dialect): JsonObject | string {
  try {
    return dialect.render(request);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// The derived request as the dialect sees it: parsed back from its own render, so its system has the block
// structure the live request has (one block where the dialect joins them) and its spelling is the wire's.
function parsed(wire: JsonObject, dialect: Dialect, harness: Request["harness"]): Request | string {
  try {
    return dialect.parse(wire, harness);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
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
    report: `${message}\n${renderDiff([entry], OPTIONS)}`,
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

/**
 * Compare a filled derived request with the bytes the harness sent, on the wire.
 *
 * @param live - the live request as the recorder parsed it, and the body it parsed
 * @param parts - the message text parts the two probe runs showed vary, with their spans; none where one run is
 *   all there is
 * @returns empty everywhere when they agree; a derived request the dialect refuses to render or to read back is one
 *   entry and one gap on the key the refusal names, else on the body
 * @throws {SyntaxError} the live body is not JSON
 */
export function compareRequests(
  derived: Request,
  live: { readonly request: Request; readonly body: string },
  prompt: FilledPrompt,
  dialect: Dialect,
  parts: readonly UnstablePart[],
): Remainder {
  const liveWire = JSON.parse(live.body) as JsonValue;
  const wire = rendered(derived, dialect);
  if (typeof wire === "string") return refused(wire, undefined, liveWire);

  const seen = parsed(wire, dialect, derived.harness);
  if (typeof seen === "string") return refused(seen, wire, liveWire);

  const aligned = rendered(
    alignedMessages(alignedSystem(seen, live.request, prompt), live.request, parts),
    dialect,
  );
  if (typeof aligned === "string") return refused(aligned, wire, liveWire);

  const entries = structuralDiff(aligned, liveWire);

  return { entries, gaps: gapsOf(entries), report: renderDiff(entries, OPTIONS) };
}
