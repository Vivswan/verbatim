// One signature per message, what tells it from another for the pairing by sequence: its side, the kinds of its
// parts in order, its call ids in order, and its canonical text; and how close a live text is to a reference text:
// holding the reference's whole token sequence, held whole by it, else the share of words the diff package's
// sequence diff finds in common.

import { createHash } from "node:crypto";
import { diffArrays } from "diff";
import type { ImageSource, Message, Part, ResultPart, Role } from "../../request/records.ts";

// The roles a provider gives the harness's own messages; the dialects keep them in the extras.
const HARNESS_ROLES: ReadonlySet<string> = new Set(["system", "developer"]);

// What separates the pieces of a canonical text.
const PIECE_SEPARATOR = "\n";

// A token of a text: a word, which starts on a letter, a digit, or an underscore in any script and goes on over
// letters, marks, digits, and underscores (a run of underscores alone is a word, as an identifier is); else one
// character that is not whitespace, on its own, so a text's own punctuation never merges with a wrapper's and an
// orphan mark never joins the word after it.
const TOKEN = /[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*|\S/gu;

// A word token, as against a punctuation or a mark on its own.
const WORD = /^[\p{L}\p{N}_]/u;

/** Whose message: the user's, the model's, or the harness's own (a system or developer message on the wire). */
export type Side = Role | "harness";

/** The kind of a part for pairing: a call and a result told apart whatever the provider's shape. */
export type PartKind = "text" | "image" | "reasoning" | "call" | "result" | "opaque";

/** What tells one message from another: its side, its parts' kinds in order, its call ids in order, and its canonical text. */
export interface Signature {
  readonly side: Side;
  readonly kinds: readonly PartKind[];
  readonly calls: readonly string[];
  readonly text: string;
}

/** A message with its signature, read once from the message itself and from nothing else. */
export class Signed {
  readonly message: Message;
  readonly #sign: Signature;

  constructor(message: Message) {
    this.message = message;
    this.#sign = {
      side: messageSide(message),
      kinds: message.parts.map(kindOf),
      calls: callIds(message),
      text: message.parts.flatMap(piecesOf).join(PIECE_SEPARATOR),
    };
  }

  get sign(): Signature {
    return this.#sign;
  }
}

/**
 * How close a live text is to a reference text, as the pairing ranks them: 3 where the live text holds the
 * reference's whole token sequence in order (a wrapper of it), 2 where the reference holds the live text's (a
 * fragment of it), else the share of the words of the one with fewer words found in common with the other, 0 to
 * 1, and 0 whenever either has no word; then the ratio of the word counts, fewer over more, which breaks a tie.
 */
export type Closeness = readonly [rank: number, ratio: number];

// The rank of a live text holding the reference's whole token sequence, and of one the reference holds whole: a
// wrapper above a fragment, both above any share of words.
const WRAPS = 3;
const FRAGMENT = 2;

/** Whose message this is: the harness's own by the wire role it kept, else by its role. */
export function messageSide(message: Message): Side {
  const kept = message.extras?.role;

  return typeof kept === "string" && HARNESS_ROLES.has(kept) ? "harness" : message.role;
}

// The call id a part carries: a call's, a result's, or the `call_id` of an item carried whole.
function callIdOf(part: Part): string | undefined {
  if (part.type === "tool_call") return part.id;
  if (part.type === "tool_result") return part.call_id;
  if (part.type === "opaque" && typeof part.body.call_id === "string") return part.body.call_id;

  return undefined;
}

/** The call ids a message carries, in its parts' order. */
export function callIds(message: Message): string[] {
  return message.parts.flatMap((part) => callIdOf(part) ?? []);
}

/** A result: a tool result, or an item carried whole that answers a call, carrying its `call_id` and an `output` as the Responses API's two output items do. */
export function isResult(part: Part): boolean {
  if (part.type === "tool_result") return true;

  return part.type === "opaque" && typeof part.body.call_id === "string" && "output" in part.body;
}

/** A message that is only results: what a tool answered, which ends the model's run. */
export function isResults(message: Message): boolean {
  return message.parts.length > 0 && message.parts.every(isResult);
}

function kindOf(part: Part): PartKind {
  if (part.type === "tool_call") return "call";
  if (part.type === "tool_result") return "result";
  if (part.type !== "opaque") return part.type;
  if (isResult(part)) return "result";

  return typeof part.body.call_id === "string" ? "call" : "opaque";
}

function imageText(source: ImageSource): string {
  if (source.kind === "url") return source.url;

  return createHash("sha256").update(source.data).digest("hex");
}

// The pieces a part gives the canonical text: a text or a reasoning text as it is, an image by its url or its
// data's digest, a result by its nested parts' pieces, an item carried whole by its type and id; a call none, its
// id being among the calls.
function piecesOf(part: Part | ResultPart): string[] {
  switch (part.type) {
    case "text":
    case "reasoning":
      return [part.text];
    case "image":
      return [imageText(part.source)];
    case "tool_result":
      return (part.parts ?? []).flatMap(piecesOf);
    case "opaque":
      return [
        [part.body.type, part.body.id]
          .filter((value): value is string => typeof value === "string")
          .join(" "),
      ];
    case "tool_call":
      return [];
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, at) => item === b[at]);
}

/** Whether two messages agree in side, part kinds, and calls: the same message of the conversation, whatever they say. */
export function agrees(a: Signature, b: Signature): boolean {
  return a.side === b.side && sameList(a.kinds, b.kinds) && sameList(a.calls, b.calls);
}

/** Whether two messages are one in signature: side, part kinds, calls, and text. */
export function sameSignature(a: Signature, b: Signature): boolean {
  return agrees(a, b) && a.text === b.text;
}

/** Whether a text holds a word token: what a text pairs or stands by, punctuation alone being nothing. */
export function hasWords(text: string): boolean {
  return tokensOf(text).some((token) => WORD.test(token));
}

/** Whether a message carries anything to pair or stand by: a call, or a canonical text with a word in it; an empty item, or one of punctuation alone, carries nothing. */
export function hasSignal(sign: Signature): boolean {
  return sign.calls.length > 0 || hasWords(sign.text);
}

function tokensOf(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

// Whether `few` appears whole and in order within `many`.
function contains(many: readonly string[], few: readonly string[]): boolean {
  for (let start = 0; start + few.length <= many.length; start++) {
    if (few.every((token, at) => token === many[start + at])) return true;
  }

  return false;
}

function wordCount(tokens: readonly string[]): number {
  return tokens.filter((token) => WORD.test(token)).length;
}

/**
 * How close `live` is to `reference`: a text with no word token, zero tokens included, shares nothing, equality
 * anchoring it alone; else the live text holding the reference's whole token sequence, punctuation included, in
 * order ranks first, the reference holding the live text's next, both above any share; else the share of the
 * words of the text with fewer words that the sequence diff of the tokens finds in common, never characters,
 * which match scattered; and the ratio of the word counts. Two empty texts rank as a wrapper at ratio 1.
 */
export function closeness(live: string, reference: string): Closeness {
  const mine = tokensOf(live);
  const theirs = tokensOf(reference);
  if (mine.length === 0 && theirs.length === 0) return [WRAPS, 1];

  const [few, many] = wordCount(mine) <= wordCount(theirs) ? [mine, theirs] : [theirs, mine];
  const words = wordCount(few);
  const ratio = words === 0 ? 0 : words / wordCount(many);
  if (words === 0) return [0, ratio];
  if (contains(mine, theirs)) return [WRAPS, ratio];
  if (contains(theirs, mine)) return [FRAGMENT, ratio];

  const common = diffArrays(few, many)
    .filter((change) => !change.added && !change.removed)
    .flatMap((change) => change.value)
    .filter((token) => WORD.test(token)).length;

  return [common / words, ratio];
}
