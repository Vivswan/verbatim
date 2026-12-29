// The suite is the fidelity budget and every build writes it through a harness: a trajectory that stopped being
// valid ATIF, or that the writer and reader did not carry whole, would fail every build of every harness at once.
import { expect, test } from "bun:test";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../../src/atif/v2/write.ts";
import { SUITE_TRAJECTORIES } from "../../../../src/profile/probe/suite/trajectories.ts";

test.each(SUITE_TRAJECTORIES.map((entry) => [entry.name, entry] as const))(
  "%s writes as valid ATIF and reads back with every step of every trajectory",
  (_name, entry) => {
    const text = writeAtifV2(entry.trajectory);
    const { document, warnings } = parseAtifV2(text);

    expect(warnings).toEqual([]);
    expect(document.trajectories.map((trajectory) => trajectory.steps.length)).toEqual(
      entry.trajectory.trajectories.map((trajectory) => trajectory.steps.length),
    );
  },
);
