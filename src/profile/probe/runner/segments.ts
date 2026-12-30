// A probe suite's steps as the runner takes them: segments, each a user or compact turn with the model replies
// scripted for it until the next turn. Apart from the runner so the end-to-end tier's cross member, which picks one
// segment of a suite to run, reads a suite the one way.
import { takeWhile } from "es-toolkit";
import type { Turn } from "../../../harnesses/contract/records.ts";
import type { ModelStep, ProbeSuite } from "./records.ts";

/** One turn of a suite and the replies the recorder gives until the next turn. */
export interface Segment {
  readonly turn: Turn;
  readonly replies: ModelStep[];
}

/** The segments before the first compact step: what a probe runs under a provider whose compaction the recorder cannot answer. */
export function beforeCompaction(segments: readonly Segment[]): Segment[] {
  return takeWhile(segments, (segment) => segment.turn.type !== "compact");
}

/**
 * The suite's segments in order: a user or compact turn opens one, and each model step joins the last.
 *
 * @throws {Error} a model reply stands before any user turn, or a user turn scripts no reply
 */
export function segmentsOf(suite: ProbeSuite): Segment[] {
  const segments: Segment[] = [];

  for (const [index, step] of suite.steps.entries()) {
    if (step.type === "user" || step.type === "compact") {
      segments.push({ turn: step, replies: [] });
      continue;
    }

    const last = segments.at(-1);
    if (last === undefined) {
      throw new Error(`${suite.name}: step ${index + 1} is a model reply before any user turn`);
    }

    last.replies.push(step);
  }

  for (const [index, segment] of segments.entries()) {
    if (segment.turn.type === "user" && segment.replies.length === 0) {
      throw new Error(`${suite.name}: the user turn at segment ${index + 1} scripts no reply`);
    }
  }

  return segments;
}
