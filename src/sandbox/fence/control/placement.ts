// The placement control a fence passes before a run trusts it to show the laid tree at the claim: inside the
// fence, the cwd's real path is the claim, its directory is the tree bound there, by device and inode, which a
// bind shares with its source, and a file under the temp root reads as written, as the run's own input must. The
// script that runs it is place.ts: a module bundled into another script shares that script's import.meta.url, so
// an entry guard here would fire at the other script's import.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { Option, Schema } from "effect";
import { EXACT } from "./network.ts";

/** Where a program stands: its cwd's real path, the device and inode of that directory as decimal strings, and what the marker file read. */
export interface PlacementReading {
  readonly cwd: string;
  readonly dev: string;
  readonly ino: string;
  readonly marker: string;
}

// The reading as the control script's JSON spells it, decoded as every protocol record of the sandbox is (EXACT);
// private, as network.ts's schema is, so the published declarations carry no schema type.
const PlacementReadingSchema = Schema.Struct({
  cwd: Schema.String,
  dev: Schema.String,
  ino: Schema.String,
  marker: Schema.String,
}) satisfies Schema.Schema<PlacementReading>;
const decodePlacementReading = Schema.decodeUnknownOption(PlacementReadingSchema, EXACT);

/** The reading for this process, the marker at `markerPath` read. */
export function readPlacement(markerPath: string): PlacementReading {
  const { dev, ino } = statSync(".", { bigint: true });

  return {
    cwd: realpathSync("."),
    dev: String(dev),
    ino: String(ino),
    marker: readFileSync(markerPath, "utf8"),
  };
}

/** A reading as the script wrote it, exactly, or nothing for anything else. */
export function parsePlacementReading(value: unknown): PlacementReading | undefined {
  return Option.getOrUndefined(decodePlacementReading(value));
}

/** What the reading expects: the claim, the tree on this host, and the marker's text. */
export interface PlacementExpected {
  readonly at: string;
  readonly tree: string;
  readonly marker: string;
}

/** Why the reading does not say the program stood at the claim in the tree, reading the marker; nothing when it does. */
export function placementMismatch(
  reading: PlacementReading,
  expected: PlacementExpected,
): string | undefined {
  if (reading.cwd !== expected.at)
    return `the program stood at ${reading.cwd}, not at ${expected.at}`;

  const { dev, ino } = statSync(expected.tree, { bigint: true });
  if (reading.dev !== String(dev) || reading.ino !== String(ino)) {
    return `the directory at ${expected.at} was not the tree bound there`;
  }

  if (reading.marker !== expected.marker)
    return "a file under the temp root did not read as written";

  return undefined;
}
