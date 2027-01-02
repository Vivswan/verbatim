// Claude Code's own cuts of a Bash result past its limits, as 2.1.358 records them (measured in the fence, GAPS
// `persisted-output`): a result over 30,000 bytes is saved to a file beside the session and its block keeps a
// note and a preview; an errored result is held to its first 30,000 bytes and, over 11,024 characters, loses its
// middle to a note. The harness counts the raw output in UTF-8 bytes and the stored text in string characters, so
// every constant here names its unit. Where the file goes is locate.ts's (toolResultsDir); the text forms are here.

import { createHash } from "node:crypto";
import { isJsonObject } from "../../../shared/json.ts";
import type { StoreRow } from "../harness/records.ts";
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

/** A block or a part with a text where it is one. */
interface TextLike {
  readonly type: string;
  readonly text?: unknown;
}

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

/** The harness's size note for a raw output of `bytes`: KB to one decimal, a trailing zero dropped, MB once the KB figure rounds to 1024. */
export function sizeNote(bytes: number): string {
  const kb = roundedTenth(bytes / KIB);
  if (kb < UNIT_TURN) return `${kb}KB`;

  return `${roundedTenth(bytes / (KIB * KIB))}MB`;
}

/** The preview of a persisted output: the trimmed text's first 2,000 characters, ended before the last line end among them where that sits past character 1,000. */
export function previewOf(output: string): string {
  const head = output.trim().slice(0, PREVIEW_CHARS);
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

/** The persisted file a recorded result row names: the harness's `toolUseResult.persistedOutputPath`, or the path inside the copy this writer keeps, which is the block's text. */
export function recordedPersistedPath(row: StoreRow | undefined): string | undefined {
  const copy = row?.toolUseResult;
  if (isJsonObject(copy)) {
    return typeof copy.persistedOutputPath === "string" ? copy.persistedOutputPath : undefined;
  }

  return typeof copy === "string" ? persistedPathOf(copy) : undefined;
}

/**
 * An errored result as the harness stores it once past a limit, as given within both: the output after the exit
 * line held to its first 30,000 bytes (a character cut in two read as U+FFFD, as the runtime decodes it) and
 * trimmed, then the whole, over 11,024 characters, its first and last 5,000 around the note counting the rest.
 */
export function erroredText(text: string): string {
  const exitLine = EXIT_LINE.exec(text)?.[0] ?? "";
  const output = Buffer.from(text.slice(exitLine.length), "utf8");
  if (output.length <= ERRORED_CAP_BYTES && text.length <= ERRORED_CUT_OVER_CHARS) return text;

  const held = `${exitLine}${output.subarray(0, ERRORED_CAP_BYTES).toString("utf8").trim()}`;
  if (held.length <= ERRORED_CUT_OVER_CHARS) return held;

  const removed = held.length - 2 * ERRORED_KEPT_CHARS;

  return `${held.slice(0, ERRORED_KEPT_CHARS)}\n\n... [${removed} characters truncated] ...\n\n${held.slice(-ERRORED_KEPT_CHARS)}`;
}

// A result of several parts is measured over its texts as a bare text is: one past the byte cap (the output after
// the exit line, for an errored one), or an errored one past the character threshold, has an unmeasured form.
function partsCut(parts: readonly TextLike[], errored: boolean): OutputCut {
  const text = parts.flatMap((part) => (typeof part.text === "string" ? [part.text] : [])).join("");
  const output = errored ? text.slice(EXIT_LINE.exec(text)?.[0].length ?? 0) : text;
  const past =
    Buffer.byteLength(output, "utf8") > PERSISTED_OVER_BYTES ||
    (errored && text.length > ERRORED_CUT_OVER_CHARS);

  return past ? { kind: "unmeasured", why: PARTS_PAST_LIMIT } : WHOLE;
}

/** The cut the store records for the result of `tool` with `content` (a bare text, or the blocks or parts of one), read off the result alone; a persisted cut carries the raw text the file holds. */
export function outputCutOf(
  tool: string,
  errored: boolean,
  content: string | readonly TextLike[],
): OutputCut {
  if (tool !== CUT_TOOL) return WHOLE;
  if (typeof content !== "string") return partsCut(content, errored);
  if (errored) return { kind: "errored", text: erroredText(content) };

  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes <= PERSISTED_OVER_BYTES) return WHOLE;

  return { kind: "persisted", text: content, note: sizeNote(bytes), preview: previewOf(content) };
}
