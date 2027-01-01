// Codex's cut of a tool output to a token budget as the replay records it (`record_item_with_metadata`,
// core/src/context_manager/history.rs L911-921 at rust-v0.180.0, through `truncate_function_output_payload` in
// utils/output-truncation/src/lib.rs and the planner in utils/string/src/truncate.rs): a string body loses its
// middle to a notice, a list body is charged element by element. The token estimates are the listing's (four bytes
// a token over the UTF-8 bytes), so every count here is in bytes, and every cut lands on a character boundary.

import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { approximateTokens, BYTES_PER_TOKEN, textTokens } from "../request/listing.ts";

// The ellipsis around a removed middle's notice is U+2026, as Codex writes it (`plan_token_truncation`).
const ELLIPSIS = "\u2026";

const INPUT_TEXT = "input_text";

// A UTF-8 continuation byte is no character boundary; the end of the text is one.
function isBoundary(bytes: Buffer, index: number): boolean {
  return index >= bytes.length || ((bytes[index] as number) & 0xc0) !== 0x80;
}

// `str::floor_char_boundary`: the nearest boundary at or below `index`.
// truncate-utf8-bytes cuts a prefix alone, so the tail's ceil boundary below has no counterpart.
function floorBoundary(bytes: Buffer, index: number): number {
  let at = Math.min(index, bytes.length);
  while (!isBoundary(bytes, at)) at -= 1;

  return at;
}

// `str::ceil_char_boundary`: the nearest boundary at or above `index`.
function ceilBoundary(bytes: Buffer, index: number): number {
  let at = Math.min(index, bytes.length);
  while (!isBoundary(bytes, at)) at += 1;

  return at;
}

/**
 * `truncate_text` under a token policy (`plan_token_truncation` applied): the text whole within the budget's
 * bytes; over it, its head and tail at the budget split in half (the tail the larger half of an odd budget), the
 * head's end moved down and the tail's start up to a character boundary, and the notice naming the tokens the
 * budget left out between them.
 */
export function truncatedToTokens(text: string, tokens: number): string {
  const bytes = Buffer.from(text, "utf8");
  const budget = Number(BigInt(tokens) * BYTES_PER_TOKEN);
  if (bytes.length <= budget) return text;

  const left = Math.floor(budget / 2);
  const head = bytes.subarray(0, floorBoundary(bytes, left));
  const tail = bytes.subarray(ceilBoundary(bytes, bytes.length - (budget - left)));
  const removed = approximateTokens(BigInt(bytes.length - budget));

  return `${head.toString("utf8")}${ELLIPSIS}${removed} tokens truncated${ELLIPSIS}${tail.toString("utf8")}`;
}

/** Whether an element is an `input_text` with its text. */
function isInputText(part: JsonValue): part is JsonObject & { readonly text: string } {
  return isJsonObject(part) && part.type === INPUT_TEXT && typeof part.text === "string";
}

/** The text of an `input_text` element, none for any other element. */
export function inputText(part: JsonValue): string | undefined {
  return isInputText(part) ? part.text : undefined;
}

/**
 * `truncate_output_items` under a token policy over a list body: an empty text goes (an API slot with no content),
 * a text within what remains stays and is charged, the first over it is cut to what remains and closes the budget,
 * every later text is counted into one notice at the end, and every other element stays uncharged (the schema
 * admits no audio element, the one other kind Codex charges).
 */
export function truncatedOutputItems(items: readonly JsonValue[], tokens: number): JsonValue[] {
  const kept: JsonValue[] = [];
  let remaining = tokens;
  let omitted = 0;
  for (const item of items) {
    if (!isInputText(item)) {
      kept.push(item);
      continue;
    }

    const { text } = item;
    if (text === "") continue;
    if (remaining === 0) {
      omitted += 1;
      continue;
    }

    const cost = Number(textTokens(text));
    if (cost <= remaining) {
      remaining -= cost;
      kept.push(item);
      continue;
    }

    // The cut text is a fresh element of type and text alone, as `InputText` carries nothing else
    // (protocol/src/models.rs L2272-2280).
    kept.push({ type: INPUT_TEXT, text: truncatedToTokens(text, remaining) });
    remaining = 0;
  }
  if (omitted > 0) kept.push({ type: INPUT_TEXT, text: `[omitted ${omitted} text items ...]` });

  return kept;
}
