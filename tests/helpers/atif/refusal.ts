// The one shape every refusal test asserts: the AtifError a call throws, and a failure when it does not throw.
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
