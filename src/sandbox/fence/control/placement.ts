// The placement control a fence passes before a run trusts it to show a workspace at the claim: inside the fence,
// the cwd's real path is the claim; a file the pick planted in the tree it shows there reads as planted, so the
// directory at the claim is that tree and not an empty one or another's; a file under the temp root reads as
// written, as the run's own input must; and a write at the claim (a file made, the planted one overwritten, a
// second planted one removed) lands as the plan says: in the tree it binds, or above the lower it layers and never
// in it, which the pick reads off the host's tree once the control has run, since an overlay's directory has a
// device of its own and no identity a stat inside could compare. The script that runs it is place.ts: a module
// bundled into another script shares that script's import.meta.url, so an entry guard here would fire at the
// other script's import.

import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
import type { PlanWorkspace } from "../select/records.ts";
import { EXACT } from "./network.ts";

/** The files the pick plants in the tree it shows at the claim, read and written there by the control, and the one the control makes. */
export const TREE_FILES = { shown: "shown", removed: "removed", written: "written" } as const;

/** What the planted `shown` file holds. */
export const SHOWN_TEXT = "shown\n";

/** What the planted `removed` file holds, which a layered lower must still hold whole after the control. */
export const REMOVED_TEXT = "removed\n";

/** What the control writes: into the file it makes, and over the planted `shown` file. */
export const WRITTEN_TEXT = "written\n";

/** Where a program stands: its cwd's real path, what the tree's planted file read there before the control wrote over it, and what the marker file read. */
export interface PlacementReading {
  readonly cwd: string;
  readonly shown: string;
  readonly marker: string;
}

// The reading as the control script's JSON spells it, decoded as every protocol record of the sandbox is (EXACT);
// private, as network.ts's schema is, so the published declarations carry no schema type.
const PlacementReadingSchema = Schema.Struct({
  cwd: Schema.String,
  shown: Schema.String,
  marker: Schema.String,
}) satisfies Schema.Schema<PlacementReading>;
const decodePlacementReading = Schema.decodeUnknownOption(PlacementReadingSchema, EXACT);

/**
 * The reading for this process, the marker at `markerPath` read, after the control's writes in the cwd: the
 * planted file read, a file made, the planted one overwritten, the second planted one removed.
 *
 * @throws {Error} a read or a write in the cwd failed, the step named by its path
 */
export function readPlacement(markerPath: string): PlacementReading {
  const shown = readFileSync(TREE_FILES.shown, "utf8");
  writeFileSync(TREE_FILES.written, WRITTEN_TEXT);
  writeFileSync(TREE_FILES.shown, WRITTEN_TEXT);
  unlinkSync(TREE_FILES.removed);

  return { cwd: realpathSync("."), shown, marker: readFileSync(markerPath, "utf8") };
}

/** A reading as the script wrote it, exactly, or nothing for anything else. */
export function parsePlacementReading(value: unknown): PlacementReading | undefined {
  return Option.getOrUndefined(decodePlacementReading(value));
}

/** What the reading expects: the claim, and the marker's text. */
export interface PlacementExpected {
  readonly at: string;
  readonly marker: string;
}

/** Why the reading does not say the program stood at the claim in the tree, reading the marker; nothing when it does. */
export function placementMismatch(
  reading: PlacementReading,
  expected: PlacementExpected,
): string | undefined {
  if (reading.cwd !== expected.at)
    return `the program stood at ${reading.cwd}, not at ${expected.at}`;

  if (reading.shown !== SHOWN_TEXT)
    return `the directory at ${expected.at} was not the tree shown there`;

  if (reading.marker !== expected.marker)
    return "a file under the temp root did not read as written";

  return undefined;
}

function textAt(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * Why the host's `tree` does not show the control's writes as a workspace shown `as` must: a bound tree holds the
 * file made and the overwrite and lacks the removed file; a layered lower holds none of it, the planted files as
 * planted. Nothing when it does.
 */
export function treeMismatch(tree: string, as: PlanWorkspace["kind"]): string | undefined {
  const written = textAt(join(tree, TREE_FILES.written));
  const shown = textAt(join(tree, TREE_FILES.shown));
  const removed = textAt(join(tree, TREE_FILES.removed));
  if (as === "bind") {
    const landed = written === WRITTEN_TEXT && shown === WRITTEN_TEXT && removed === undefined;

    return landed ? undefined : "a write at the claim did not land in the tree bound there";
  }

  const untouched = written === undefined && shown === SHOWN_TEXT && removed === REMOVED_TEXT;

  return untouched ? undefined : "a write at the claim reached the lower on this host";
}
