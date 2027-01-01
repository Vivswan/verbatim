// The worker the sync bridge (sync.ts) starts: one reading per message, the status or the log of a repository,
// answered on the port with the outcome record alone and the shared flag raised, so a refusal crosses the thread as
// data and never as a thrown class. A ready message first, so the bridge knows the script loaded.

import { isMainThread, workerData } from "node:worker_threads";
import { messageOf } from "../shared/error.ts";
import { recentCommits } from "./history.ts";
import { shortStatus } from "./status.ts";
import type { Readings, WorkerHandles, WorkerReply, WorkerRequest } from "./sync.ts";

const ANSWERED = 1;

// The script is the bridge's thread alone: run as a program it has no port to answer on.
if (isMainThread) {
  process.stderr.write(
    "git/worker is the git reader's worker thread, started by the derive alone\n",
  );
  process.exit(1);
}

const { port, flag } = workerData as WorkerHandles;

// The reading a request asks for, its outcome the request's own kind's.
const READERS: {
  readonly [K in keyof Readings]: (
    request: Readings[K]["request"],
  ) => Promise<Readings[K]["outcome"]>;
} = {
  status: (request) =>
    shortStatus(
      request.repository,
      request.configuration,
      request.userHome,
      request.workspace,
      request.command,
    ),
  history: (request) => recentCommits(request.repository, request.configuration, request.count),
};

function readingOf<K extends keyof Readings>(
  request: Readings[K]["request"],
): Promise<Readings[K]["outcome"]> {
  const reader = READERS[request.kind as K];

  return reader(request);
}

// The reply posted, then the flag raised, in that order: the waiting thread reads the port once the flag says so.
function answer(reply: WorkerReply<keyof Readings> | { readonly ready: true }): void {
  port.postMessage(reply);
  Atomics.store(flag, 0, ANSWERED);
  Atomics.notify(flag, 0);
}

port.on("message", async (request: WorkerRequest) => {
  try {
    answer({ outcome: await readingOf(request) });
  } catch (error) {
    answer({ failure: messageOf(error) });
  }
});

// A failure outside a reading's own catch (a rejection the library leaves unhandled) still answers the waiting
// thread, which would otherwise wait on; the thread ends with the answer.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (error: unknown) => {
    answer({ failure: `the git reader's worker failed: ${messageOf(error)}` });
    process.exit(1);
  });
}

answer({ ready: true });
