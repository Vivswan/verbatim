// The fixed text a harness puts around what the user and the tools said, read off the probe's requests: the first
// turn's message around the user's first text, the framing every tool result shares, and the prompt a compaction
// turn ends with.
import type { Message, Request, TextPart, ToolResultPart } from "../../request/records.ts";
import type { FirstTurnFraming, Gap, Wrapping } from "../store/records.ts";
import { occurrences, sharedEnds } from "./unstable.ts";

const UNVERIFIED_KIND = "wrapping";
const NO_FRAMING: FirstTurnFraming = {
  blocks_before: [],
  text: { prefix: "", suffix: "" },
  blocks_after: [],
};

/** The requests a wrapping is read from: the first turn's with the text the user sent, every turn's, the compaction's. */
export interface WrappingEvidence {
  readonly first: Request;
  readonly firstUserText: string;
  readonly all: readonly Request[];
  readonly compaction: Request | undefined;
}

/** A wrapping, the first turn's reading it holds (the framing, or why none), and the parts of it the evidence could not settle. */
export interface WrappingReading {
  readonly wrapping: Wrapping;
  readonly firstTurn: FirstTurnReading;
  readonly unverified: readonly Gap[];
}

/** The first turn's framing, or the reason none could be read. */
export type FirstTurnReading = { readonly framing: FirstTurnFraming } | { readonly note: string };

function textParts(message: Message | undefined): TextPart[] {
  return (message?.parts ?? []).filter((part): part is TextPart => part.type === "text");
}

// A result with no text part (an image alone) has no framing to read and is left out of the evidence.
function resultText(part: ToolResultPart): string | undefined {
  const texts = (part.parts ?? []).flatMap((item) => (item.type === "text" ? [item.text] : []));

  return texts.length === 0 ? undefined : texts.join("");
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

/**
 * The framing around the user's text in the first turn's message: the text before and after it inside its own
 * block (a harness that sends its request tag, the clock, and a settings change as one text with the user's) and
 * the blocks beside that block. It is read only where the text stands once among the messages' texts, since a
 * second occurrence leaves no one place to read it around; else the reason.
 */
export function firstTurnOf(request: Request, userText: string): FirstTurnReading {
  if (userText === "")
    return { note: "the first turn sent no user text to read the framing around" };

  const holders = (request.messages ?? []).flatMap((message) => {
    const parts = textParts(message);
    return parts.flatMap((part, at) =>
      occurrences(part.text, userText).map((offset) => ({ parts, at, offset })),
    );
  });
  const [holder] = holders;
  if (holder === undefined) {
    return { note: "the user's first text is in no text of the first turn's messages" };
  }
  if (holders.length > 1) {
    return {
      note: `the user's first text stands ${holders.length} times in the first turn's messages`,
    };
  }

  const { parts, at, offset } = holder;
  const text = parts[at]?.text ?? "";

  return {
    framing: {
      blocks_before: parts.slice(0, at),
      text: { prefix: text.slice(0, offset), suffix: text.slice(offset + userText.length) },
      blocks_after: parts.slice(at + 1),
    },
  };
}

/** Read the wrapping off the evidence; what the evidence lacks is empty and listed as unverified. */
export function wrappingOf(evidence: WrappingEvidence): WrappingReading {
  const unverified: Gap[] = [];
  const firstTurn = firstTurnOf(evidence.first, evidence.firstUserText);
  if ("note" in firstTurn) unverified.push({ kind: UNVERIFIED_KIND, note: firstTurn.note });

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
      first_turn: "framing" in firstTurn ? firstTurn.framing : NO_FRAMING,
      tool_result: results.length < 2 ? { prefix: "", suffix: "" } : sharedEnds(results),
      compaction_prompt: compactionPrompt,
    },
    firstTurn,
    unverified,
  };
}
