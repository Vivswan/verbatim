// The versions this plug-in reads: the floor, a literal a pin bump leaves where it is, through the verified line;
// no behavior decides by version yet, each to come a behavior file declaring its range on `line`. The writer and
// the derive serve `current`.

import { lineOf } from "../../contract/harness/behavior.ts";
import { CODEX_VERSION } from "./records.ts";

/** The line the plug-in reads; the floor is a literal, since a pin bump moves `current` and not what the reader still accepts. */
export const line = lineOf("0.179.0", CODEX_VERSION);
