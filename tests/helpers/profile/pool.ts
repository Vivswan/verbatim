// The sandbox pool is the process's, one per fence, made at its first use; a test that sizes one forgets the fence's
// pool first, so the use is its own, and again when it ends, so the next build under that fence starts afresh.
import { resetSandboxPool } from "../../../src/profile/build/build.ts";
import type { Fence } from "../../../src/profile/store/records.ts";

/** The fence's pool forgotten now and again when the scope ends, failure included. */
export function freshPool(fence: Fence): Disposable {
  resetSandboxPool(fence);

  return { [Symbol.dispose]: () => resetSandboxPool(fence) };
}
