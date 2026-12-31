// Every harness plug-in, in one list: the only file outside a harness folder that names a harness. Adding a harness
// is one import of the `harness` export of `src/harnesses/<name>/harness/harness.ts` and one entry here; removing it is
// deleting them.

import { harness as antigravity } from "../../antigravity/harness/harness.ts";
import { harness as claudeCode } from "../../claude-code/harness/harness.ts";
import { harness as codex } from "../../codex/harness/harness.ts";
import { harness as example } from "../../example/harness/harness.ts";
import { harness as opencode } from "../../opencode/harness/harness.ts";
import type { Harness } from "./harness.ts";

/** The plug-ins verbatim ships, each found by the CLI through its `name`. */
export const HARNESSES: readonly Harness[] = [example, claudeCode, codex, opencode, antigravity];

/**
 * The plug-in a harness name means.
 *
 * @throws {Error} no plug-in has the name
 */
export function harnessNamed(name: string): Harness {
  const harness = HARNESSES.find((candidate) => candidate.name === name);
  if (harness === undefined) {
    throw new Error(`unknown harness ${JSON.stringify(name)}; \`verbatim harnesses\` lists them`);
  }

  return harness;
}
