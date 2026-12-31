// The two directions of the contract's one read shape (records.ts SessionStream): a stream folded into the document
// in memory, for every operation that reads a session whole, and a document given back as the one-shot stream a
// plug-in that reads its files whole offers.

import { numberedAlike } from "../../../atif/document/model.ts";
import type {
  Step,
  StreamedTrajectory,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import type { SessionStore } from "../harness/harness.ts";
import type { SessionDocument, SessionStream, SessionTail } from "./records.ts";

/** A trajectory's steps drawn whole, with the header the stream gives back after them. */
interface Collected {
  readonly steps: Step[];
  readonly trajectory: Trajectory;
}

// The steps are drawn through `await using`, so a refusal mid-way returns the store's generator and what it holds
// open (a file) goes.
async function collected(steps: AsyncGenerator<Step, Trajectory>): Promise<Collected> {
  await using given = steps;
  const list: Step[] = [];
  let next = await given.next();
  while (!next.done) {
    list.push(next.value);
    next = await given.next();
  }

  return { steps: list, trajectory: next.value };
}

/** The document `stream` folds into: every trajectory's steps collected, the tail's meta, extensions, blobs, and versions. */
export async function sessionDocumentOf(stream: SessionStream): Promise<SessionDocument> {
  const trajectories: TrajectoryWithSteps[] = [];
  await using entries = stream.trajectories;
  let next = await entries.next();
  while (!next.done) {
    const streamed = next.value;
    const { steps, trajectory } = await collected(streamed.steps);
    numberedAlike(streamed, trajectory);
    trajectories.push({
      type: "trajectory",
      ...(streamed.session_id === undefined ? {} : { session_id: streamed.session_id }),
      trajectory_id: streamed.trajectory_id,
      trajectory,
      steps,
    });
    next = await entries.next();
  }

  const tail: SessionTail = next.value;

  return {
    trajectory: {
      meta: tail.meta,
      sessions: stream.sessions,
      trajectories,
      extensions: tail.extensions,
    },
    blobs: tail.blobs,
    ...(tail.writtenBy === undefined ? {} : { writtenBy: tail.writtenBy }),
  };
}

async function* given(entry: TrajectoryWithSteps): AsyncGenerator<Step, Trajectory> {
  yield* entry.steps;

  return entry.trajectory;
}

async function* trajectoriesOf(
  document: SessionDocument,
): AsyncGenerator<StreamedTrajectory, SessionTail> {
  for (const entry of document.trajectory.trajectories) {
    const { first_step_id } = entry.trajectory;
    yield {
      ...(entry.session_id === undefined ? {} : { session_id: entry.session_id }),
      trajectory_id: entry.trajectory_id,
      ...(first_step_id === undefined ? {} : { first_step_id }),
      steps: given(entry),
    };
  }

  return {
    meta: document.trajectory.meta,
    extensions: document.trajectory.extensions,
    blobs: document.blobs,
    ...(document.writtenBy === undefined ? {} : { writtenBy: document.writtenBy }),
  };
}

/** Whether a session an operation took is the stream or the document in memory. */
export function isSessionStream(
  session: SessionDocument | SessionStream,
): session is SessionStream {
  return "trajectories" in session;
}

/** The document as the one-shot stream a store that reads whole files offers: each trajectory in order, the tail from the document. */
export function streamOf(document: SessionDocument): SessionStream {
  return { sessions: document.trajectory.sessions, trajectories: trajectoriesOf(document) };
}

/** The store read of a plug-in that reads a session whole, as the contract's stream: the document, or nothing yet, given back through streamOf. */
export function streamingRead(
  read: (home: string, id: string) => Promise<SessionDocument | undefined>,
): SessionStore["read"] {
  return async (home, id) => {
    const document = await read(home, id);

    return document === undefined ? undefined : streamOf(document);
  };
}
