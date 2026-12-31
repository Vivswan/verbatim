// The end of an OpenCode response in ATIF's words, by the one table the reader, the walk, the writer, and the
// derive share: the assistant row's finish word (MESSAGE_FINISHES, the pinned package's FinishReason) is the step's
// stop reason and back, the response's calls telling `stop` apart (a response with calls stopped to call tools,
// whatever word the row holds). The word ATIF's schema lists stands where one fits, the store's own word otherwise,
// and the row under the step's record holds the store's exact word either way. The aborted row measured at 2.6.7
// carries no finish and the harness's own error, which the step's error carries; the harness's interruption path
// can also stamp a finish of error, which reads as errored.

import type { Step } from "../../../atif/document/records.ts";
import { MESSAGE_FINISHES } from "./records.ts";

/** The finish a stop reason is written with, or why none is: the table's reason as the walk names it, or the word the finish would read back as with the sentence spelled from it. */
export type Spelling =
  | { readonly kind: "finish"; readonly finish: string }
  | { readonly kind: "refused"; readonly refused: string }
  | {
      readonly kind: "readsBack";
      readonly readsBackAs: string;
      readonly sentence: (word: string) => string;
    };

interface StopReasonRow {
  readonly stop: string;
  readonly finish: string;
  /** The row holds on a response with calls (true), without (false), or either (absent). */
  readonly call?: boolean;
}

// The pairs the table maps, ATIF's word first, the writer's finish for a stop its first row's; `unknown` is its
// own word both ways.
const STOP_REASONS: readonly StopReasonRow[] = [
  { stop: "completed", finish: "stop", call: false },
  { stop: "tools", finish: "tool-calls" },
  { stop: "tools", finish: "stop", call: true },
  { stop: "max_tokens", finish: "length" },
  { stop: "refused", finish: "content-filter" },
  { stop: "errored", finish: "error" },
];

const FINISHES: readonly string[] = MESSAGE_FINISHES;

/** Whether a response stopped with calls: the step's actions, which its tool parts name. */
export function withCalls(step: Pick<Step, "actions">): boolean {
  return (step.actions?.length ?? 0) > 0;
}

// The stop reason a finish reads as on a response with calls or without: the table's, the finish itself off it.
function tableStop(finish: string, call: boolean): string {
  const row = STOP_REASONS.find(
    (candidate) => candidate.finish === finish && (candidate.call ?? call) === call,
  );

  return row === undefined ? finish : row.stop;
}

// Why a word the store cannot hold is refused: its finishes, each with the word it reads as on this response.
function storeFinishes(call: boolean): string {
  const finishes = FINISHES.map((finish) => `${finish} (read as ${tableStop(finish, call)})`);

  return `the store holds a finish of ${finishes.join(", ")}; another word would read back changed`;
}

/** The stop reason a row's finish reads as, on a response with calls or without; a finish off the table is its own word. */
export function stopReasonOf(finish: string | undefined, call: boolean): string | undefined {
  return finish === undefined ? undefined : tableStop(finish, call);
}

/**
 * How the writer spells `stop` on a response with calls or without: the table's finish, else the word itself where
 * it is a finish the store holds; refused where the store holds no finish for it, or where the finish would read
 * back as another word (`completed` on a response with calls).
 */
export function spellingOf(stop: string, call: boolean): Spelling {
  const finish = STOP_REASONS.find((candidate) => candidate.stop === stop)?.finish ?? stop;
  if (!FINISHES.includes(finish)) return { kind: "refused", refused: storeFinishes(call) };

  const back = tableStop(finish, call);
  if (back !== stop) {
    return {
      kind: "readsBack",
      readsBackAs: back,
      sentence: (word) =>
        `would read back as ${JSON.stringify(word)}: the finish ${JSON.stringify(finish)} reads as that`,
    };
  }

  return { kind: "finish", finish };
}
