// The rule every writer shares for a header field the ATIF layer derives (`status`, `final_metrics`): hydrate, run
// on the document with the layer's own header fields taken off, says what the file would fill from the steps; a
// declared value equal to it passes, and another is refused by its path. The document handed here is the one the
// writer's other refusals leave, since a dropped stop reason or step moves the derivation. This restates the
// contract's own setup on purpose, as the differentials' expectation of it; the spec's values are pinned by hand
// in tests/harnesses/contract/records.test.ts, which is where a wrong header choice would show.
import { isDeepStrictEqual } from "node:util";
import type { AtifTrajectory, Trajectory } from "../../../src/atif/document/records.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2 } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { DERIVED_HEADER, OWN_HEADER } from "../../../src/harnesses/contract/records.ts";

const FILLED: readonly string[] = [...OWN_HEADER, ...DERIVED_HEADER];

/** The header the file would derive for the trajectory record with `id`, from the steps and the lineage alone. */
export function derivedOf(document: AtifTrajectory, id: string): Trajectory {
  const bare = {
    ...document,
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      trajectory: Object.fromEntries(
        Object.entries(entry.trajectory).filter(([key]) => !FILLED.includes(key)),
      ) as unknown as Trajectory,
    })),
  };
  const derived = hydrate(bare).trajectories.find(
    (entry) => entry.trajectory_id === id,
  )?.trajectory;
  if (derived === undefined) throw new Error(`no trajectory record ${id}`);

  return derived;
}

/** The derived header fields `header` declares with another value than `derived` holds, each under `at`. */
export function derivedMismatches(header: Trajectory, derived: Trajectory, at: string): string[] {
  return DERIVED_HEADER.filter(
    (key) => header[key] !== undefined && !isDeepStrictEqual(header[key], derived[key]),
  ).map((key) => (at === "" ? key : `${at}.${key}`));
}

/** A document as `to` reads it: written as a file by the ATIF layer and parsed back, its derivations filled. */
export function asWritten(document: AtifTrajectory): AtifTrajectory {
  return parseAtifV2(writeAtifV2(document)).document;
}
