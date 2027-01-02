// The shape of one suite entry: a hand-authored trajectory and the user turn that follows it. A compaction request
// follows the turn in a build under a route that compacts locally, none under one that compacts remotely (the
// build's memberTurns). This suite exercises the session store and the request paths only; placement content (an
// AGENTS.md, a memory file, a skill) is the plug-in's, laid where that harness reads it by the plug-in's own suite
// files.
import type { AtifTrajectory } from "../../../atif/document/records.ts";
import type { UserTurn } from "../../../harnesses/contract/records/records.ts";

/** One trajectory of the fidelity budget. */
export interface SuiteTrajectory {
  readonly name: string;
  readonly trajectory: AtifTrajectory;
  readonly turn: UserTurn;
}

/** A plug-in's own suite members (`Harness.suite`) by name, each a trajectory and its turn; one name holds one member. */
export type SuiteMembers = Readonly<Record<string, Omit<SuiteTrajectory, "name">>>;
