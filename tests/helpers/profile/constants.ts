// The values the test files share. A full example profile build runs its fenced probes, the example spawned once
// per turn, beside the sibling tests of its file, which run at once. Each test's timeout includes the wait for a
// permit from the shared fence pool. The cap is a safety net at one and a half times the longest build the CI
// runner has shown, 334 s on a green run, rounded down from 501 s to 500 s; it is never a fact a test pins, and it
// moves for a measured ceiling, never for load.
import { scaled } from "../host/constants.ts";

/** How long a test that runs one full example profile build may take, in milliseconds. */
export const BUILD_CAP = scaled(500_000);
