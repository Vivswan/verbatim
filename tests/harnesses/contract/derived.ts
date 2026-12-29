// The rules every writer shares for the fields the ATIF layer derives: a header's `status` and `final_metrics`
// (DERIVED_HEADER) and a session record's `start_time`, `end_time`, and `final_metrics` (SESSION_DERIVED). hydrate,
// run on the document with the layer's own and derived fields taken off, says what the file would fill from the
// steps; a declared value equal to it passes (a time by its instant), and another is refused by its path. The
// document handed here is the one the writer's other refusals leave, since a dropped stop reason or step moves the
// derivation. This restates the contract's own setup on purpose, as the differentials' expectation of it; the
// spec's values are pinned by hand in tests/harnesses/contract/records.test.ts, which is where a wrong header
// choice would show.
import { isDeepStrictEqual } from "node:util";
import type {
  AtifTrajectory,
  Session,
  SessionRecord,
  Trajectory,
} from "../../../src/atif/document/records.ts";
import { compareTimestamps, isTimestamp } from "../../../src/atif/document/util.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2 } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import {
  DERIVED_HEADER,
  OWN_HEADER,
  SESSION_DERIVED,
  SESSION_STORE_FIELDS,
} from "../../../src/harnesses/contract/records.ts";
import { withoutKeys } from "../../../src/shared/json.ts";

const FILLED = [...OWN_HEADER, ...DERIVED_HEADER];

// The document as the file derives it from the steps and the lineage alone, every header's and every session
// record's derived fields taken off first.
function derivedFile(document: AtifTrajectory): AtifTrajectory {
  return hydrate({
    ...document,
    sessions: document.sessions.map((record) => ({
      ...record,
      session: withoutKeys(record.session, SESSION_DERIVED),
    })),
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      trajectory: withoutKeys(entry.trajectory, FILLED),
    })),
  });
}

// A declared value equal to the derived one: a time by its instant, anything else as given.
function alike(declared: unknown, derived: unknown): boolean {
  if (typeof declared === "string" && typeof derived === "string") {
    if (isTimestamp(declared) && isTimestamp(derived)) {
      return compareTimestamps(declared, derived) === 0;
    }
  }

  return isDeepStrictEqual(declared, derived);
}

/** The header the file would derive for the trajectory record with `id`, from the steps and the lineage alone. */
export function derivedOf(document: AtifTrajectory, id: string): Trajectory {
  const derived = derivedFile(document).trajectories.find(
    (entry) => entry.trajectory_id === id,
  )?.trajectory;
  if (derived === undefined) throw new Error(`no trajectory record ${id}`);

  return derived;
}

/** The session record at `index` as the file would derive it: the times and the rollup of the trajectories that name it. */
export function derivedSessionOf(document: AtifTrajectory, index: number): Session {
  const derived = derivedFile(document).sessions[index];
  if (derived === undefined) throw new Error(`no session record ${index}`);

  return derived.session;
}

/** The derived header fields `header` declares with another value than `derived` holds, each under `at`. */
export function derivedMismatches(header: Trajectory, derived: Trajectory, at: string): string[] {
  return DERIVED_HEADER.filter(
    (key) => header[key] !== undefined && !alike(header[key], derived[key]),
  ).map((key) => (at === "" ? key : `${at}.${key}`));
}

/** The derived session fields `record` declares with another value than `derived` holds, each as the walk spells it. */
export function sessionMismatches(
  record: SessionRecord,
  derived: Session,
  index: number,
): string[] {
  return SESSION_DERIVED.filter(
    (key) => record.session[key] !== undefined && !alike(record.session[key], derived[key]),
  ).map((key) => `sessions[${index}].session.${key}`);
}

/**
 * The session records as the shared by-path rule names them: every record past the first whole, and the first's
 * store fields (none of these writers carries one) by their paths.
 */
export function sessionFieldPaths(document: AtifTrajectory): string[] {
  return document.sessions.flatMap((record, index) =>
    index > 0
      ? [`sessions[${index}]`]
      : SESSION_STORE_FIELDS.filter((key) => record.session[key] !== undefined).map(
          (key) => `sessions[${index}].session.${key}`,
        ),
  );
}

/** A document as `to` reads it: written as a file by the ATIF layer and parsed back, its derivations filled. */
export function asWritten(document: AtifTrajectory): AtifTrajectory {
  return parseAtifV2(writeAtifV2(document)).document;
}
