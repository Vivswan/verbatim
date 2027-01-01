// hydrate keeps the declared lineage of a trajectory whose parent chain never ends, and the ancestor walk would not
// return on one, so the cyclic set must hold every id on or above any cycle, not the first cycle's alone, and no id
// whose chain ends at a root or at a parent outside the file.
//
// The cycle the reader names is the first in file order, as the closed path from the id the chain re-enters.
import { expect, setDefaultTimeout, test } from "bun:test";
import { buildLineage } from "../../../src/atif/document/lineage.ts";
import type { TrajectoryWithSteps } from "../../../src/atif/document/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

/** Stepless trajectories in the order given, each under the parent named, or a root where none is. */
function under(parents: Readonly<Record<string, string | undefined>>): TrajectoryWithSteps[] {
  return Object.entries(parents).map(([id, parent]) => ({
    type: "trajectory",
    trajectory_id: id,
    trajectory: {
      agent: { name: "example-agent" },
      ...(parent === undefined ? {} : { parent_trajectory_id: parent }),
    },
    steps: [],
  }));
}

test("two cycles and the ids hung from them are cyclic; a root's line and a child of an outside parent are not, and the root's line resolves its chains", () => {
  const lineage = buildLineage(
    under({
      root: undefined,
      leaf: "root",
      a: "b",
      b: "a",
      c: "a",
      d: "e",
      e: "f",
      f: "d",
      g: "f",
      outsider: "elsewhere",
    }),
  );

  expect([...lineage.cyclic].sort()).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  expect(lineage.cycle).toEqual(["a", "b", "a"]);
  expect(Object.fromEntries(lineage.ancestors())).toEqual({ root: [], leaf: ["root"] });
});

test("the cycle named is the first in file order, as the closed path from the id the chain re-enters, not from the cycle's first id in the file", () => {
  const lineage = buildLineage(under({ root: undefined, c: "b", a: "b", b: "a" }));

  expect(lineage.cycle).toEqual(["b", "a", "b"]);
  expect(buildLineage(under({ root: undefined, leaf: "root" })).cycle).toBe(undefined);
});
