// The example's walk: what its file has no place for, by path, before anything is written. The file holds the
// document as the ATIF writer spells it, so the one field it cannot give back is a compaction's count.

import type { AtifTrajectory } from "../../../atif/document/records.ts";
import type { SessionWalk } from "../../contract/harness/harness.ts";
import { trajectoryKeys } from "../../contract/walk/paths.ts";
import { refuseField, type UnsupportedField } from "../../contract/walk/walk.ts";

const NO_COUNT = "the example's compaction holds what replaced the history, never a count";

/** Every field of the document the example's file has no place for: a compaction's `tokens_before`, by its path. */
export function unsupportedFields(document: AtifTrajectory): UnsupportedField[] {
  const out: UnsupportedField[] = [];
  for (const [index, record] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    for (const [position, step] of record.steps.entries()) {
      if (step.compaction?.tokens_before === undefined) continue;

      refuseField(out, [...at, "steps", position, "compaction", "tokens_before"], NO_COUNT);
    }
  }

  return out;
}

/** The store's walk: this plug-in's rules over the document alone. */
export const walk: SessionWalk = (document) => unsupportedFields(document.trajectory);
