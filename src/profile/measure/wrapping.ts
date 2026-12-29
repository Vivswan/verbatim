// The fixed text a harness puts around what the user and the tools said, read off the probe's requests: the blocks
// beside the user's first text, the framing every tool result shares, and the prompt a compaction turn ends with.
import type { Message, Request, TextPart, ToolResultPart } from "../../request/records.ts";
import type { Gap, ToolResultFraming, Wrapping } from "../store/records.ts";

const UNVERIFIED_KIND = "wrapping";

/** The requests a wrapping is read from: the first turn's with the text the user sent, every turn's, the compaction's. */
export interface WrappingEvidence {
  readonly first: Request;
  readonly firstUserText: string;
  readonly all: readonly Request[];
  readonly compaction: Request | undefined;
}

/** A wrapping and the parts of it the evidence could not settle. */
export interface WrappingReading {
  readonly wrapping: Wrapping;
  readonly unverified: readonly Gap[];
}

function textParts(message: Message | undefined): TextPart[] {
  return (message?.parts ?? []).filter((part): part is TextPart => part.type === "text");
}

// A result with no text part (an image alone) has no framing to read and is left out of the evidence.
function resultText(part: ToolResultPart): string | undefined {
  const inner = (part.parts ?? []).filter((item): item is TextPart => item.type === "text");

  return inner.length === 0 ? undefined : inner.map((item) => item.text).join("");
}

// One request's tool results, each under its call id.
function resultsOf(request: Request): [string, string][] {
  const results: [string, string][] = [];
  for (const message of request.messages ?? []) {
    for (const part of message.parts) {
      if (part.type !== "tool_result") continue;
      const text = resultText(part);
      if (text !== undefined) results.push([part.call_id, text]);
    }
  }

  return results;
}

// Later requests carry the earlier results in their history, so a result counts once, by its call id; and two
// results with one text show no framing apart from that text, so only distinct texts are evidence.
function toolResultTexts(requests: readonly Request[]): string[] {
  const byCall = new Map<string, string>();
  for (const [callId, text] of requests.flatMap(resultsOf)) {
    if (!byCall.has(callId)) byCall.set(callId, text);
  }

  return [...new Set(byCall.values())];
}

// Texts as code points, so a shared surrogate half is never split off as framing.
function commonPrefix(texts: readonly string[][]): string[] {
  const first = texts[0] ?? [];
  let length = 0;
  while (length < first.length && texts.every((text) => text[length] === first[length]))
    length += 1;

  return first.slice(0, length);
}

// A prefix and a suffix may not overlap inside the shortest result, or they would claim its content twice.
function framingOf(texts: readonly string[]): ToolResultFraming {
  const points = texts.map((text) => [...text]);
  const prefix = commonPrefix(points);
  const suffix = commonPrefix(points.map((text) => [...text].reverse())).reverse();
  const shortest = Math.min(...points.map((text) => text.length));
  const overlap = Math.max(0, prefix.length + suffix.length - shortest);

  return { prefix: prefix.join(""), suffix: suffix.slice(overlap).join("") };
}

// The message that holds the user's text as a block of its own, wherever the harness put it, and the text blocks
// around it in that message.
function firstTurnBlocks(request: Request, userText: string): [TextPart[], TextPart[]] | undefined {
  for (const message of request.messages ?? []) {
    const parts = textParts(message);
    const at = parts.findIndex((part) => part.text === userText);
    if (at !== -1) return [parts.slice(0, at), parts.slice(at + 1)];
  }

  return undefined;
}

/** Read the wrapping off the evidence; what the evidence lacks is empty and listed as unverified. */
export function wrappingOf(evidence: WrappingEvidence): WrappingReading {
  const unverified: Gap[] = [];
  const around = firstTurnBlocks(evidence.first, evidence.firstUserText);
  if (around === undefined) {
    unverified.push({
      kind: UNVERIFIED_KIND,
      note: "the user's first text is not a block of its own",
    });
  }

  const results = toolResultTexts(evidence.all);
  if (results.length < 2) {
    unverified.push({
      kind: UNVERIFIED_KIND,
      note: "fewer than two distinct tool results to read a framing from",
    });
  }

  const compactionPrompt = textParts(evidence.compaction?.messages?.at(-1))
    .map((part) => part.text)
    .join("");
  if (compactionPrompt === "") {
    unverified.push({
      kind: UNVERIFIED_KIND,
      note: "no compaction request with a text to read the prompt from",
    });
  }

  return {
    wrapping: {
      first_turn_prefix: around?.[0] ?? [],
      first_turn_suffix: around?.[1] ?? [],
      tool_result: results.length < 2 ? { prefix: "", suffix: "" } : framingOf(results),
      compaction_prompt: compactionPrompt,
    },
    unverified,
  };
}
