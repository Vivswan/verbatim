// How long a test of each slow kind may take under bun's per-test timeout, in milliseconds. Each cap is a safety net
// sized far over the seconds the work takes alone, never a fact a test pins. A file whose tests write a store, run
// the sandbox, or run more than one process through the CLI sets the cap as its default, the few in-memory tests
// beside them included; elsewhere an in-memory test keeps bun's default.

/** A test that writes a store, a round trip or a write alone, for every case of a fixture included. */
export const STORE_CAP = 60_000;

/** A test that runs the example harness as the sandbox's process. */
export const SANDBOX_CAP = 60_000;

/** A test that runs more than one process through the CLI: several CLIs, or one that probes every harness. */
export const CLI_CAP = 60_000;
