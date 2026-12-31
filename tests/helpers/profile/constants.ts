// The values the test files share. A full example profile build runs two probe runs and the writer's suite, the
// example spawned once per turn, beside the sibling tests of its file; its cap is a safety net at one and a half
// times the longest build the CI runner has shown (276 s on a green run), never a fact a test pins, and it moves for
// a measured ceiling, never for load.
import { scaled } from "../host/constants.ts";

/** How long a test that runs one full example profile build may take, in milliseconds. */
export const BUILD_CAP = scaled(420_000);
