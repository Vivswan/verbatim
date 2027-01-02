// Claude Code's own cuts of a Bash result past its limits, as 2.1.358 records them (measured in the fence, GAPS
// `persisted-output`): a result over 30,000 bytes is saved to a file beside the session and its block keeps a
// note and a preview; an errored result is held to its first 30,000 bytes and, over 11,024 characters, loses its
// middle to a note. The harness counts the raw output in UTF-8 bytes and the stored text in UTF-16 units, a pair
// parted at a cut losing its lone half, so every constant here names its unit. Where the file goes is locate.ts's
// (toolResultsDir); the text forms are here.

import { createHash } from "node:crypto";
import type { Block } from "../harness/records.ts";
import { PARTS_PAST_LIMIT } from "../walk/reasons.ts";

/** The one tool whose results the harness cuts; a Read far past the limit rode whole, the other tools are unmeasured (the gaps row). */
export const CUT_TOOL = "Bash";

/** The raw byte count over which a result is persisted, stdout and stderr together. */
export const PERSISTED_OVER_BYTES = 30_000;

const PREVIEW_CHARS = 2_000;

// The preview ends before its last line end only where that line end sits past the midpoint.
const PREVIEW_LINE_END_PAST = 1_000;

const ERRORED_CAP_BYTES = 30_000;

const ERRORED_CUT_OVER_CHARS = 11_024;

const ERRORED_KEPT_CHARS = 5_000;

const KIB = 1024;

// The note turns from KB to MB where the rounded KB figure reaches this.
const UNIT_TURN = 1024;

// The file's name: nine base-36 characters opening with b, the harness's own draw (GAPS `persisted-name`).
const NAME_PREFIX = "b";

const NAME_DIGITS = 8;

// Forty bits of the call id's digest stay under 36^8, so the digits always fit.
const NAME_HEX_DIGITS = 10;

// An errored result opens with the exit line; the cap and the trim fall on the output after it.
const EXIT_LINE = /^Exit code \d+\n/;

const PERSISTED_TEXT =
  /^<persisted-output>\nOutput too large \([^)]*\)\. Full output saved to: (.+)\n\nPreview \(first 2KB\):\n[\s\S]*\n\.\.\.\n<\/persisted-output>$/;

// The UTF-16 units that open a surrogate pair.
const HIGH_SURROGATES = { from: 0xd800, to: 0xdbff };

// The UTF-16 units that close one.
const LOW_SURROGATES = { from: 0xdc00, to: 0xdfff };

/**
 * How the store records a Bash result's text: whole; persisted, with the raw text, the size note and the preview;
 * the errored form; or unmeasured, with why, which the walk refuses by path before a row is built.
 */
export type OutputCut =
  | { readonly kind: "whole" }
  | {
      readonly kind: "persisted";
      readonly text: string;
      readonly note: string;
      readonly preview: string;
    }
  | { readonly kind: "errored"; readonly text: string }
  | { readonly kind: "unmeasured"; readonly why: string };

const WHOLE: OutputCut = { kind: "whole" };

function roundedTenth(value: number): number {
  return Number(value.toFixed(1));
}

function within(unit: number, range: { readonly from: number; readonly to: number }): boolean {
  return unit >= range.from && unit <= range.to;
}

// A cut at a UTF-16 index inside a surrogate pair leaves a lone half at the edge, which the harness drops: the head
// its trailing high surrogate, the tail its leading low one (measured on a non-BMP text at every cut).
function wholeHead(text: string, units: number): string {
  const head = text.slice(0, units);

  return within(head.charCodeAt(head.length - 1), HIGH_SURROGATES) ? head.slice(0, -1) : head;
}

function wholeTail(text: string, units: number): string {
  const tail = text.slice(-units);

  return within(tail.charCodeAt(0), LOW_SURROGATES) ? tail.slice(1) : tail;
}

/** The harness's size note for a raw output of `bytes`: KB to one decimal, a trailing zero dropped, MB once the KB figure rounds to 1024. */
export function sizeNote(bytes: number): string {
  const kb = roundedTenth(bytes / KIB);
  if (kb < UNIT_TURN) return `${kb}KB`;

  return `${roundedTenth(bytes / (KIB * KIB))}MB`;
}

/** The preview of a persisted output: the trimmed text's first 2,000 units, a parted pair's lone half dropped, ended before the last line end among them where that sits past unit 1,000. */
export function previewOf(output: string): string {
  const head = wholeHead(output.trim(), PREVIEW_CHARS);
  const lineEnd = head.lastIndexOf("\n");

  return lineEnd > PREVIEW_LINE_END_PAST ? head.slice(0, lineEnd) : head;
}

/** The block text of a persisted output: its size note, the file's path as the harness names it, and the preview. */
export function persistedText(note: string, path: string, preview: string): string {
  return `<persisted-output>\nOutput too large (${note}). Full output saved to: ${path}\n\nPreview (first 2KB):\n${preview}\n...\n</persisted-output>`;
}

/** The file a persisted block names, when `text` is one. */
export function persistedPathOf(text: string): string | undefined {
  return PERSISTED_TEXT.exec(text)?.[1];
}

/**
 * The name the writer gives the persisted file of the call `callId`, in the harness's shape and fixed by the id,
 * so the derive names the file the writer laid; a subagent's call, whose id is unique in its own trajectory alone,
 * takes that trajectory's id `agentId` into the name, since every file goes under the session's one folder.
 */
export function persistedName(callId: string, agentId?: string): string {
  const digest = createHash("sha256")
    .update(agentId === undefined ? callId : `${agentId}\n${callId}`)
    .digest("hex");
  const digits = Number.parseInt(digest.slice(0, NAME_HEX_DIGITS), 16).toString(36);

  return `${NAME_PREFIX}${digits.padStart(NAME_DIGITS, "0")}`;
}

/** The persisted file a recorded result block names, where the record kept its text (read.ts withoutResultContent); none for a fresh result or a block of another text. */
export function recordedPersistedPath(block: Block | undefined): string | undefined {
  return typeof block?.content === "string" ? persistedPathOf(block.content) : undefined;
}

/**
 * An errored result as the harness stores it once past a limit, as given within both: the output after the exit
 * line held to its first 30,000 bytes (a character cut in two read as U+FFFD, as the runtime decodes it) and
 * trimmed, then the whole, over 11,024 units, its first and last 5,000 (a parted pair's lone half dropped) around
 * the note counting the units between them.
 */
export function erroredText(text: string): string {
  const exitLine = EXIT_LINE.exec(text)?.[0] ?? "";
  const output = Buffer.from(text.slice(exitLine.length), "utf8");
  if (output.length <= ERRORED_CAP_BYTES && text.length <= ERRORED_CUT_OVER_CHARS) return text;

  const held = `${exitLine}${output.subarray(0, ERRORED_CAP_BYTES).toString("utf8").trim()}`;
  if (held.length <= ERRORED_CUT_OVER_CHARS) return held;

  const head = wholeHead(held, ERRORED_KEPT_CHARS);
  const tail = wholeTail(held, ERRORED_KEPT_CHARS);
  const removed = held.length - head.length - tail.length;

  return `${head}\n\n... [${removed} characters truncated] ...\n\n${tail}`;
}

// A result of several blocks is measured over their texts as a bare text is: one past the byte cap (the output
// after the exit line, for an errored one), or an errored one past the character threshold, has an unmeasured form.
function blocksCut(blocks: readonly Block[], errored: boolean): OutputCut {
  const text = blocks
    .flatMap((block) => (typeof block.text === "string" ? [block.text] : []))
    .join("");
  const output = errored ? text.slice(EXIT_LINE.exec(text)?.[0].length ?? 0) : text;
  const past =
    Buffer.byteLength(output, "utf8") > PERSISTED_OVER_BYTES ||
    (errored && text.length > ERRORED_CUT_OVER_CHARS);

  return past ? { kind: "unmeasured", why: PARTS_PAST_LIMIT } : WHOLE;
}

/** The cut the store records for the result of `tool` with `content` as the rows hold it (a bare text, or blocks; session/admitted.ts AdmittedContent), read off the result alone; a persisted cut carries the raw text the file holds. */
export function outputCutOf(
  tool: string,
  errored: boolean,
  content: string | readonly Block[],
): OutputCut {
  if (tool !== CUT_TOOL) return WHOLE;
  if (typeof content !== "string") return blocksCut(content, errored);
  if (errored) return { kind: "errored", text: erroredText(content) };

  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= PERSISTED_OVER_BYTES) return WHOLE;

  return { kind: "persisted", text: content, note: sizeNote(bytes), preview: previewOf(content) };
}
