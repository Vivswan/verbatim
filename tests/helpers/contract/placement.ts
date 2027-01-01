// The placement every harness's store and request tests lay a session under: one directory as both homes, and the
// claimed workspace as the tree. A test whose point is a home apart from the user home, or a tree apart from the
// claimed workspace, spells its own.
import { join } from "node:path";
import { callerUser } from "../../../src/harnesses/contract/harness/launch.ts";
import type { Placement } from "../../../src/harnesses/contract/records/records.ts";
import { processZone } from "../../../src/profile/measure/slots.ts";
import { harnessEnvironment } from "../../../src/sandbox/process/environment.ts";

/** The placement with `home` as the harness home and the user home, and `workspace` as the claimed workspace and the tree. */
export function placedAt(home: string, workspace: string): Placement {
  return { home, userHome: home, workspace, tree: workspace };
}

/**
 * The environment a fenced run starts from, for a launcher test on this host: the fence's base for `userHome` and
 * `tempDir` with this process's account and zone, the launcher's own variables not yet laid over it
 * (sandbox/process/environment.ts harnessEnvironment).
 */
export function fenceStart(userHome: string, tempDir: string): Record<string, string> {
  return harnessEnvironment(
    process.env,
    { userHome, configDir: join(userHome, ".config"), tempDir },
    {},
    processZone(),
    callerUser(),
  );
}
