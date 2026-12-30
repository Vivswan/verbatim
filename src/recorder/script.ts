// The queue of scripted turns. A call that arrives with the queue empty gets the done turn, so a harness that keeps
// calling after the script ends still finishes its turn; the probe reads such calls back from the log as side calls.
import type { ScriptedTurn } from "./records.ts";

/** What an empty queue answers: plain text, an end-turn stop, and one token each way. */
export const DONE_TURN: ScriptedTurn = {
  text: "done",
  tool_calls: [],
  stop: "end_turn",
  usage: {
    input_tokens: 1,
    output_tokens: 1,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
  },
};

/** What a call gets from the queue. */
export interface NextTurn {
  /** The turn to answer with. */
  readonly turn: ScriptedTurn;

  /** False once the queue was empty and the turn is the done answer. */
  readonly scripted: boolean;
}

/** The turns still to answer with. */
export class Script {
  readonly #queue: ScriptedTurn[];

  constructor(turns: readonly ScriptedTurn[]) {
    this.#queue = [...turns];
  }

  /** The next turn, taken off the queue; the done turn once it is empty. */
  next(): NextTurn {
    const turn = this.#queue.shift();
    if (turn === undefined) return { turn: DONE_TURN, scripted: false };

    return { turn, scripted: true };
  }

  /** The turn the next call would get, left in place: what a token count reports. */
  peek(): ScriptedTurn {
    return this.#queue[0] ?? DONE_TURN;
  }
}
