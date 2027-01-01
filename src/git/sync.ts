// The readings a synchronous derive takes from a promise-based library: the status and the log run on a worker
// thread this process starts once and waits on per call, so `deriveRequest` keeps its shape and nothing runs
// outside the process. The worker is the shipped script `git/worker`, beside the sandbox's own under dist/ or src/.
//
// The wait is the one node offers a thread that must block on another: a shared flag the worker raises when its
// answer is on the port, which `receiveMessageOnPort` then reads without the event loop. synckit does the same and
// is not used: it preloads its `register.cjs` into the worker by a path beside its own module, which the bundle does
// not ship, so the shipped worker would never start (the build's import census named the file it requires).

import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";
import { shippedScript } from "../sandbox/process/util.ts";
import type { GitConfiguration } from "./config.ts";
import type { HistoryOutcome } from "./history.ts";
import type { Repository } from "./repository.ts";
import type { StatusCommand, StatusOutcome } from "./status.ts";

/** The worker's script, named by its path under src/ without the extension, as the bundle ships it. */
export const GIT_WORKER_SCRIPT = "git/worker";

// How long the worker may take to report itself ready: a script that fails to load fails well inside it, and a
// wait past it names the worker rather than hanging the derive.
const START_WITHIN_MS = 60_000;
const IDLE = 0;

/** The readings the worker takes, each request with the outcome it answers: the short status for a user home, the last commits. */
export interface Readings {
  readonly status: {
    readonly request: {
      readonly kind: "status";
      readonly repository: Repository;
      readonly configuration: GitConfiguration;
      readonly userHome: string;
      readonly workspace: string;
      readonly command: StatusCommand;
    };
    readonly outcome: StatusOutcome;
  };
  readonly history: {
    readonly request: {
      readonly kind: "history";
      readonly repository: Repository;
      readonly configuration: GitConfiguration;
      readonly count: number;
    };
    readonly outcome: HistoryOutcome;
  };
}

/** One reading asked of the worker. */
export type WorkerRequest = Readings[keyof Readings]["request"];

/** What the worker answers a request of `kind` with. */
export type OutcomeOf<K extends keyof Readings> = Readings[K]["outcome"];

/** What the worker is handed at its start: its end of the channel and the flag it raises per answer. */
export interface WorkerHandles {
  readonly port: MessagePort;
  readonly flag: Int32Array;
}

/** What the worker posts back for a request of `kind`: the outcome, or the message of an error its reading threw. */
export type WorkerReply<K extends keyof Readings> =
  | { readonly outcome: OutcomeOf<K>; readonly failure?: never }
  | { readonly outcome?: never; readonly failure: string };

// The worker, started once per process: this side's port and the flag it waits on.
let bridge: WorkerHandles | undefined;

// The message on `port` once `flag` is raised, waited for up to `within` milliseconds where given.
function answered(port: MessagePort, flag: Int32Array, within?: number): unknown {
  const waited = Atomics.wait(flag, 0, IDLE, within);
  if (waited === "timed-out") return undefined;
  Atomics.store(flag, 0, IDLE);

  return receiveMessageOnPort(port)?.message;
}

// The worker started, its ready message awaited; neither the thread nor the port holds the process open.
function startedBridge(): WorkerHandles {
  const flag = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const { port1, port2 } = new MessageChannel();
  const handles: WorkerHandles = { port: port2, flag };
  const worker = new Worker(shippedScript(GIT_WORKER_SCRIPT), {
    workerData: handles,
    transferList: [port2],
  });
  worker.unref();
  port1.unref();
  if (answered(port1, flag, START_WITHIN_MS) === undefined) {
    throw new Error(`the git reader's worker did not start within ${START_WITHIN_MS / 1000} s`);
  }

  return { port: port1, flag };
}

// One reading, asked of the worker and waited for; the one cast is the port's, whose message comes untyped.
function read<K extends keyof Readings>(request: Readings[K]["request"]): OutcomeOf<K> {
  bridge ??= startedBridge();
  bridge.port.postMessage(request);
  const reply = answered(bridge.port, bridge.flag) as WorkerReply<K> | undefined;
  if (reply === undefined) throw new Error("the git reader's worker answered nothing");
  if (reply.failure !== undefined) throw new Error(reply.failure);

  return reply.outcome;
}

/** `shortStatus` (status.ts), read on the worker and waited for. */
export function shortStatusSync(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
  workspace: string,
  command: StatusCommand,
): StatusOutcome {
  return read<"status">({
    kind: "status",
    repository,
    configuration,
    userHome,
    workspace,
    command,
  });
}

/** `recentCommits` (history.ts), read on the worker and waited for. */
export function recentCommitsSync(
  repository: Repository,
  configuration: GitConfiguration,
  count: number,
): HistoryOutcome {
  return read<"history">({ kind: "history", repository, configuration, count });
}
