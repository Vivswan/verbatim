// What scripts/build_executable.ts stamps over this module in the single executable's main alone: a checkout and
// the npm package keep the empty value, and only the executable names the laid-out copy of its programs by it.

/** The digest of the programs the executable carries, naming their laid-out copy under the cache (layout.ts). */
export const PROGRAMS_DIGEST = "";

/** The executable's asset keys, each a path under the laid-out root: the manifest, the notices, and every program under dist/. */
export const PROGRAM_ASSETS: readonly string[] = [];
