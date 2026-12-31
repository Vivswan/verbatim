// The versions this plug-in reads: 1.6.4 through the verified line, the tables and the proto closure unchanged
// since 1.6.4. The store carries no agy version stamp, so the reader stamps the verified version and no floor
// refuses; the writer and the derive serve `current`.

import { lineOf } from "../../contract/harness/behavior.ts";
import { STORE_VERSION } from "./records.ts";

/** The line the plug-in reads; the floor is a literal, since a pin bump moves `current` and not what the reader still accepts. */
export const line = lineOf("1.6.4", STORE_VERSION);
