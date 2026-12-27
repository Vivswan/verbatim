// The fidelity budget in one list: every trajectory a build writes through the plug-in, continues live, and
// derives. A feature none of these exercises is unverified, never assumed exact.
import { AFTER_COMPACTION } from "./after-compaction.ts";
import { FRESH } from "./fresh.ts";
import { LONG } from "./long.ts";
import type { SuiteTrajectory } from "./records.ts";
import { WITH_IMAGE } from "./with-image.ts";
import { WITH_SUBAGENT } from "./with-subagent.ts";

/** The suite, in the order a build runs it. */
export const SUITE_TRAJECTORIES: readonly SuiteTrajectory[] = [
  FRESH,
  LONG,
  AFTER_COMPACTION,
  WITH_IMAGE,
  WITH_SUBAGENT,
];
