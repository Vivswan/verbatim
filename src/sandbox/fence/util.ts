// What the fence backends share: the PATH lookup each one's `absent` is, and the interpreter the host-side
// backends run a script with, which is whatever runs verbatim itself.

import which from "which";

/** The reason a backend whose tool is missing cannot be tried, or none when the tool is on PATH. */
export function toolAbsent(tool: string): string | undefined {
  return which.sync(tool, { nothrow: true }) === null ? `${tool} is not on PATH` : undefined;
}

/** The argv that runs a shipped script on this host: the interpreter running verbatim, bun or node. */
export function hostCommand(script: string, args: readonly string[]): readonly string[] {
  return [process.execPath, script, ...args];
}
