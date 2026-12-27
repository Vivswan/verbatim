// Every harness plug-in, in one list: the only file outside a harness folder that names a harness. Adding a harness
// is one import of the `harness` export of `src/harnesses/<name>/harness.ts` and one entry here; removing it is
// deleting them.

import type { Harness } from "./records.ts";

/** The plug-ins verbatim ships, each found by the CLI through its `name`. */
export const HARNESSES: readonly Harness[] = [];
