// The placement control is the fence's word on where the program stands: the reading is the cwd's real path, the
// identity of its directory, and what a marker under the temp root read, and it holds only when the path is the
// claim, the directory is the tree bound there by device and by inode, and the marker read as written. A reading
// that compared paths alone would pass a fence that made the claim an empty directory; one that compared the inode
// alone would pass a directory of another filesystem with the same number; one that read nothing would pass a fence
// whose run cannot read its own input.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parsePlacementReading,
  placementMismatch,
  readPlacement,
} from "../../../../src/sandbox/fence/control/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("the reading is this process's cwd, real, its directory's device and inode as decimal strings, and the marker's text", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-placement-test-"));
  const marker = join(scratch.path, "marker");
  writeFileSync(marker, "placed\n");
  const { dev, ino } = statSync(process.cwd(), { bigint: true });

  const reading = readPlacement(marker);

  expect(reading).toEqual({
    cwd: realpathSync(process.cwd()),
    dev: String(dev),
    ino: String(ino),
    marker: "placed\n",
  });
  expect(parsePlacementReading(JSON.parse(JSON.stringify(reading)))).toEqual(reading);

  // The marker is what the file holds, read each time; a missing one is the reader's failure, not a reading.
  const other = join(scratch.path, "other-marker");
  writeFileSync(other, "another\n");
  expect(readPlacement(other).marker).toBe("another\n");
  expect(() => readPlacement(join(scratch.path, "missing"))).toThrow();
});

test("a reading holds for the claim it names when its directory is the tree and the marker read as written; another path, another device, another inode, or another marker is named as the mismatch", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-placement-test-"));
  const other = join(scratch.path, "other");
  mkdirSync(other);
  const marker = join(scratch.path, "marker");
  writeFileSync(marker, "placed\n");
  const reading = readPlacement(marker);
  const here = realpathSync(process.cwd());
  const expected = { at: here, tree: process.cwd(), marker: "placed\n" };
  const elsewhere = join(here, "elsewhere");

  expect(placementMismatch(reading, expected)).toBeUndefined();
  expect(placementMismatch(reading, { ...expected, at: elsewhere })).toBe(
    `the program stood at ${here}, not at ${elsewhere}`,
  );
  expect(placementMismatch(reading, { ...expected, tree: other })).toBe(
    `the directory at ${here} was not the tree bound there`,
  );
  expect(placementMismatch({ ...reading, dev: "0" }, expected)).toBe(
    `the directory at ${here} was not the tree bound there`,
  );
  expect(placementMismatch({ ...reading, ino: "0" }, expected)).toBe(
    `the directory at ${here} was not the tree bound there`,
  );
  expect(placementMismatch(reading, { ...expected, marker: "other\n" })).toBe(
    "a file under the temp root did not read as written",
  );
});

test("what is not a reading parses to nothing", () => {
  expect(parsePlacementReading({ cwd: "/x", dev: 1, ino: "2", marker: "m" })).toBeUndefined();
  expect(parsePlacementReading("text")).toBeUndefined();
  expect(parsePlacementReading({ cwd: "/x", dev: "1", ino: "2" })).toBeUndefined();
});
