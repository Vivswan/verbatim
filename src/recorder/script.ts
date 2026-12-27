// The queue of scripted turns and the list of side calls. A call that arrives with the queue empty gets the done
// turn, so a harness that keeps calling after the script ends still finishes its turn, and the probe lists such
// calls as side calls in the profile.
import type { Recorded, ScriptedTurn } from "./records.ts";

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

/** The turns still to answer with, and every call that got no scripted turn. */
export class Script {
  readonly #queue: ScriptedTurn[];
  readonly #sideCalls: Recorded[] = [];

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

  /** Lists a call that got no scripted turn: the done answer, a side route, a refusal, an unknown path, or an unreadable body. */
  recordSideCall(call: Recorded): void {
    this.#sideCalls.push(call);
  }

  /** Every call that arrived when nothing was scripted for it, in arrival order. */
  get sideCalls(): readonly Recorded[] {
    return this.#sideCalls;
  }
}
