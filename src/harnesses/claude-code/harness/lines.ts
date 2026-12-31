// The versions this plug-in reads: the floor, a literal a pin bump leaves where it is, through the verified line;
// the reader takes rows of any version and holds them to the verified shapes, so no behavior decides by version
// yet. The writer and the derive serve `current`.

import { lineOf } from "../../contract/harness/behavior.ts";
import { STORE_VERSION } from "./records.ts";

/** The line the plug-in reads; the floor is a literal, since a pin bump moves `current` and not what the reader still accepts. */
export const line = lineOf("2.1.353", STORE_VERSION);
