// How many sandboxes a build drives at once under one fence, and the pool its leaves take permits from: one pool per
// fence for the process, sized at its first use by the build's asked concurrency or the fence's cap and shared by
// every build after; and the join of the leaves, every value in the tasks' order once all have settled.

import { availableParallelism } from "node:os";
import { Effect, identity, Result, Semaphore } from "effect";
import { clamp, memoize } from "es-toolkit";
import type { PickedFence } from "../../sandbox/fence/select/records.ts";
import { integerOf } from "../../shared/json.ts";
import type { Fence } from "../store/records.ts";

// The brand a checked concurrency carries, so the build takes no number the rule has not seen. The module's own,
// not effect's: the type ships in the package's declarations, which carry no type of a package the bundle inlines.
declare const CONCURRENCY_BRAND: unique symbol;

// Design constants for how many sandboxes this process drives at once under one fence: one per fence-weighted
// host thread, since a turn runs the harness and the recorder beside this process, and a container turn its
// runtime's client and shim too; at most MOST_SANDBOXES by default, a build's own concurrency taken as asked.
const THREADS_PER_SANDBOX: Readonly<Record<Fence, number>> = {
  none: 1,
  bwrap: 1,
  unshare: 1,
  container: 2,
};

/** The ceiling of a pool sized by default: one permit per fence-weighted thread, never more than this; a build's own concurrency is taken as asked. */
export const MOST_SANDBOXES = 8;

/** The variable naming the host threads this process may run sandboxes on, a whole number of 1 or more; unset, the host's own. The test launcher hands a run its share of the host under it, and a child the run spawns inherits it. */
export const THREADS_VARIABLE = "VERBATIM_THREADS";

/** How many sandboxes a build may run at once, checked once where a number enters through `concurrencyOf`: a whole number of 1 or more. */
export type Concurrency = number & { readonly [CONCURRENCY_BRAND]: true };

/** A concurrency the rule refuses; the CLI maps it to its own usage error beside the flag. */
export class ConcurrencyError extends Error {
  constructor(value: number) {
    super(`concurrency must be a whole number of 1 or more, not ${value}`);
    this.name = "ConcurrencyError";
  }
}

/** The values of `tasks` in their order, as `Promise.all` types them. */
type Settled<T extends readonly unknown[]> = { -readonly [P in keyof T]: Awaited<T[P]> };

/**
 * Every task's value in the tasks' order once every task has settled; a failure is thrown only then, and it is the
 * first in that order, whatever failed first by time. A sandbox leaf still running when its stage threw would have
 * its temp tree removed under it by the build's disposal stack, and the failure would be whichever leaf lost the race.
 *
 * @throws the first rejection in the tasks' order
 */
export async function settledInOrder<T extends readonly Promise<unknown>[] | []>(
  tasks: T,
): Promise<Settled<T>> {
  // `mode: "result"` has every task settle and keeps each outcome in the tasks' order; the default mode would fail
  // at the first failure by time and interrupt the rest.
  const outcomes = await Effect.runPromise(
    Effect.all(
      tasks.map((task) => Effect.tryPromise({ try: () => task, catch: identity })),
      { concurrency: "unbounded", mode: "result" },
    ),
  );

  return Result.getOrThrow(Result.all(outcomes)) as Settled<T>;
}

// The host threads this process may run sandboxes on: THREADS_VARIABLE where it stands, else the host's own.
function threadsOf(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env[THREADS_VARIABLE];
  if (raw === undefined) return availableParallelism();
  const count = integerOf(raw);
  if (count === undefined || count < 1) {
    throw new Error(
      `${THREADS_VARIABLE} must be a whole number of 1 or more, not ${JSON.stringify(raw)}`,
    );
  }

  return count;
}

/**
 * The default permits of a fence's pool, what a build asking none sizes it with at its first use: one per fence-weighted thread of the host threads the process may use (THREADS_VARIABLE in `env`, else the host's own), at least one, at most eight.
 *
 * @throws {Error} a variable value that is no whole number of 1 or more, naming both
 */
export function sandboxCap(
  fence: Fence,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  return clamp(Math.floor(threadsOf(env) / THREADS_PER_SANDBOX[fence]), 1, MOST_SANDBOXES);
}

/** The sandboxes a fence admits at once in this process: the semaphore and the permits it was made with. */
interface SandboxPool {
  readonly slots: Semaphore.Semaphore;
  readonly permits: number;
}

/** What a build's sandboxes run under: the picked fence, and the pool their permits come from. */
export interface BuildFence {
  readonly picked: PickedFence;
  readonly pool: SandboxPool;
}

/**
 * A concurrency as given, checked: a whole number of 1 or more.
 *
 * @throws {ConcurrencyError} anything else, naming the value
 */
export function concurrencyOf(value: number): Concurrency {
  if (!Number.isInteger(value) || value < 1) throw new ConcurrencyError(value);

  return value as Concurrency;
}

// The pool of each fence, made with the permits the first build under it in this process asked, or the fence's cap
// read then, and shared by every build after: a pool that stands reads the environment no more.
const sandboxPool = memoize(
  ({
    fence,
    asked,
  }: {
    readonly fence: Fence;
    readonly asked: Concurrency | undefined;
  }): SandboxPool => {
    const permits = asked ?? sandboxCap(fence);

    return { slots: Semaphore.makeUnsafe(permits), permits };
  },
  { getCacheKey: ({ fence }) => fence },
);

/** Forget the fence's pool, so the next build under it gives the fence a first use: for a test that sizes one. */
export function resetSandboxPool(fence: Fence): void {
  sandboxPool.cache.delete(fence);
}

/**
 * The pool is the fence's for the process, made with the permits the first build under it asked, or the fence's
 * cap; a build asking another size of a pool already made is refused, since keeping the pool in silence would
 * drift the bound it asked.
 */
export function fenceFor(picked: PickedFence, asked: Concurrency | undefined): BuildFence {
  const fence = picked.backend.name;
  const pool = sandboxPool({ fence, asked });
  if (asked !== undefined && pool.permits !== asked) {
    const held = `${pool.permits} permit${pool.permits === 1 ? "" : "s"}`;
    throw new Error(
      `concurrency ${asked} asked, the ${fence} fence's pool holds ${held} in this process`,
    );
  }

  return { picked, pool };
}

/**
 * A leaf (one sandbox opened, driven and read) runs under one permit of the pool, and holds no other while it does,
 * so no leaf waits on a permit a waiting leaf holds.
 */
export function underPermit<T>(pool: SandboxPool, leaf: () => Promise<T>): Promise<T> {
  return Effect.runPromise(
    pool.slots.withPermit(Effect.tryPromise({ try: leaf, catch: identity })),
  );
}
