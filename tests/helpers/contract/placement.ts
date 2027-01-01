// The placement every harness's store and request tests lay a session under: one directory as both homes, and the
// claimed workspace as the tree. A test whose point is a home apart from the user home, or a tree apart from the
// claimed workspace, spells its own.
import type { Placement } from "../../../src/harnesses/contract/records/records.ts";

/** The placement with `home` as the harness home and the user home, and `workspace` as the claimed workspace and the tree. */
export function placedAt(home: string, workspace: string): Placement {
  return { home, userHome: home, workspace, tree: workspace };
}
