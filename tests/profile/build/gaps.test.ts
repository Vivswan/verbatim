// The paths a writer refused are noted in document order, the root record first, each once and bare where it is
// the root's, so a settled row reads as the document does.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { inDocumentOrder } from "../../../src/profile/build/gaps.ts";
import { WITH_SUBAGENT } from "../../../src/profile/probe/suite/with-subagent.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("the dropped paths are noted in document order whatever order the writer named them: a record's header before its steps, an ancestor before what it holds, the root bare before a child under trajectories[k]", () => {
  const named = [
    "trajectories[1].steps[0].end_time",
    "steps[1].stop_reason",
    "steps[1].content[1]",
    "steps[1]",
    "agent.version",
    "steps[1].actions[0].canonical",
    "steps[0].end_time",
  ];

  expect(inDocumentOrder(WITH_SUBAGENT.trajectory, named)).toEqual([
    "agent.version",
    "steps[0].end_time",
    "steps[1]",
    "steps[1].content[1]",
    "steps[1].actions[0].canonical",
    "steps[1].stop_reason",
    "trajectories[1].steps[0].end_time",
  ]);
});

test("the root trajectory record is noted first when the document lists it after a child, a field spelled bare and under trajectories[k] is noted once and bare, and a path the document does not hold is refused by name", () => {
  const flipped: AtifTrajectory = {
    ...WITH_SUBAGENT.trajectory,
    trajectories: WITH_SUBAGENT.trajectory.trajectories.toReversed(),
  };
  const named = [
    "trajectories[0].steps[0].end_time",
    "trajectories[1].steps[1].stop_reason",
    "steps[1].stop_reason",
    "steps[0].end_time",
  ];

  expect(inDocumentOrder(flipped, named)).toEqual([
    "steps[0].end_time",
    "steps[1].stop_reason",
    "trajectories[0].steps[0].end_time",
  ]);
  expect(() => inDocumentOrder(flipped, ["steps[99].a"])).toThrow(
    "the document holds nothing at steps[99].a",
  );
});
