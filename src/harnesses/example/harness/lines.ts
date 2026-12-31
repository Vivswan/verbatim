// The versions the example reads: one line, the shipped script's, which a fetched launcher runs as well. The writer
// stamps `current` on every file it writes and the script the version it runs as, which the reader takes as the
// current line's where a launcher's version is above it; the behavior files declare their rules on `line`.

import { lineOf } from "../../contract/harness/behavior.ts";
import { EXAMPLE_VERSION } from "./records.ts";

/** The example's line; the floor is a literal, since a pin bump moves `current` and not what the reader still accepts. */
export const line = lineOf("1.0.0", EXAMPLE_VERSION);
