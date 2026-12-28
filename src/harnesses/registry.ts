// Every harness plug-in, in one list: the only file outside a harness folder that names a harness. Adding a harness
// is one import of the `harness` export of `src/harnesses/<name>/harness.ts` and one entry here; removing it is
// deleting them.

import { harness as antigravity } from "./antigravity/harness.ts";
import { harness as claudeCode } from "./claude-code/harness.ts";
import { harness as codex } from "./codex/harness.ts";
import { harness as example } from "./example/harness.ts";
import { harness as opencode } from "./opencode/harness.ts";
import type { Harness } from "./records.ts";

/** The plug-ins verbatim ships, each found by the CLI through its `name`. */
export const HARNESSES: readonly Harness[] = [example, claudeCode, codex, opencode, antigravity];
