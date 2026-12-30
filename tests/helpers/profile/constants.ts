// The values the test files share. A full example profile build runs two probe runs and the writer's suite, the
// example spawned once per turn, beside the sibling tests of its file; its cap is a safety net sized far over that,
// never a fact a test pins.
import { scaled } from "../host/constants.ts";

/** How long a test that runs one full example profile build may take, in milliseconds. */
export const BUILD_CAP = scaled(300_000);
