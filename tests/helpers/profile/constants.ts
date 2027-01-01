// The values the test files share. A full example profile build runs its fenced probes, the example spawned once
// per turn, beside the sibling tests of its file, of which the launcher admits at most the run's thread budget at
// once and never more than a default fence pool's ceiling (scripts/run_tests.ts). So each test's timeout covers its own
// build with at most that many siblings sharing the pool. The cap is a safety net over that: a build alone costs
// under a minute on the slowest CI runner seen, and a test waits on a pool's worth of builds at most. It is never a
// fact a test pins. It moves for a measured ceiling, never for load.
import { scaled } from "../host/constants.ts";

/** How long a test that runs one full example profile build may take, in milliseconds. */
export const BUILD_CAP = scaled(500_000);
