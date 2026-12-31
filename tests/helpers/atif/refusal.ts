// The one shape every refusal test asserts: the AtifError a call throws or a promise rejects with, and a failure
// when it does not.
import { AtifError } from "../../../src/atif/document/records.ts";

/**
 * Runs `run` and returns the AtifError it throws.
 *
 * @throws {Error} `run` returned, or threw something other than an AtifError
 */
export function refusal(run: () => unknown): AtifError {
  try {
    run();
  } catch (error) {
    if (error instanceof AtifError) return error;
    throw error;
  }

  throw new Error("accepted what must be refused");
}

/**
 * Awaits `run` and returns the AtifError it rejects with.
 *
 * @throws {Error} `run` resolved, or rejected with something other than an AtifError
 */
export async function rejection(run: Promise<unknown>): Promise<AtifError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof AtifError) return error;
    throw error;
  }

  throw new Error("accepted what must be refused");
}
