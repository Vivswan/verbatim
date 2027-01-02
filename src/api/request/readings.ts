// What a harness's derive reads under a workspace and a user home, listed for a caller that lays placements there:
// one entry per path and kind it is read as, relative to its home. The list is the plug-in's own
// (src/harnesses/contract/placement/readings.ts), the same one the sandbox lays a live run from.
import { placementOf, readingsOf } from "../../harnesses/contract/placement/readings.ts";
import type { Reading } from "../../harnesses/contract/records/records.ts";
import { bindHarness, type ResolvedHarness } from "../profile/harnesses.ts";

/** What a listing of readings runs for: the settled harness, the workspace a request claims, and the user home it shares with other requests. */
export interface ReadingsOptions {
  readonly harness: ResolvedHarness;
  readonly workspace: string;
  readonly userHome: string;
}

/**
 * The paths `harness`'s derive reads for a request under `workspace` and `userHome`, each once per kind it is read
 * as (a file named in two roles is two entries): those under the
 * workspace and the user home relative to it (the harness home's own under the user home, where the plug-in keeps
 * it by default), and those elsewhere absolute (an ancestor's instruction files, a file a configuration names).
 * The two directories are resolved as a request resolves its roots, and a path the placement's own configuration
 * names is listed as that configuration stands.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} a directory is missing or sits inside a repository, or a configuration file names what the
 *   derive refuses, by the derive's own message
 */
export function readings(options: ReadingsOptions): readonly Reading[] {
  const { plugin } = bindHarness(options.harness);

  return readingsOf(plugin, placementOf(plugin, options));
}
