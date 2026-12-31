// How long a test of each slow kind may take under bun's per-test timeout, in milliseconds. Each cap is a safety net
// sized far over the seconds the work takes alone, never a fact a test pins. A file whose tests write a store, run
// the sandbox, or launch several CLI processes sets the cap as its default, the few in-memory tests beside them
// included; elsewhere an in-memory test keeps bun's default.
//
// VERBATIM_TEST_CAP_SCALE multiplies every cap that goes through `scaled`, here and in the test files importing it,
// and scripts/run_tests.ts raises bun's default by it too, reading the variable once and handing the resolved scale
// to the test process. The defaults never move for load, and CI never sets it. The preload imports this module, so
// an invalid value refuses the whole run before any file's tests. The caps follow the function that scales them.
import { Config, Effect, Schema } from "effect";

/** The variable CONTRIBUTING.md names for a loaded machine's run; the launcher hands the resolved scale down under it. */
export const SCALE_VARIABLE = "VERBATIM_TEST_CAP_SCALE";

/** What every cap is multiplied by: the variable decoded as a positive finite number, 1 when unset or empty. */
export const CAP_SCALE = Effect.runSync(
  Config.schema(Schema.FiniteFromString.check(Schema.isGreaterThan(0)), SCALE_VARIABLE).pipe(
    Config.withDefault(1),
    Effect.mapError((error) => {
      const value = JSON.stringify(process.env[SCALE_VARIABLE]);
      return new Error(
        `${SCALE_VARIABLE} multiplies every test cap and must be a positive number, not ${value}`,
        { cause: error },
      );
    }),
  ),
);

/** `ms` under the scale as a whole number of milliseconds, never under 1: bun reads a zero as no timeout at all. */
export function scaled(ms: number): number {
  return Math.max(1, Math.round(ms * CAP_SCALE));
}

/** A test that writes a store, reads one, or both, for every case of a fixture included. */
export const STORE_CAP = scaled(60_000);

/** A test that runs the example harness as the sandbox's process. */
export const SANDBOX_CAP = scaled(60_000);

/** A test that launches the CLI: several processes at once, two in sequence, or one that probes every harness. */
export const CLI_CAP = scaled(60_000);
