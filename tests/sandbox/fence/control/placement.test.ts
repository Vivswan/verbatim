// The placement control is the fence's word on where the program stands and how a write there lands: the reading
// is the cwd's real path, what the planted file in the tree shown at the claim read, and what a marker under the
// temp root read, and it holds only when the path is the claim, the planted file read as planted, and the marker as
// written; the control's writes (a file made, the planted one overwritten, a second planted one removed) must then
// show on the host's tree as the plan says, in a bound tree and never in a layered lower. A reading that compared
// paths alone would pass a fence that made the claim an empty directory; one that compared the tree's identity would
// fail every overlay, whose directory has a device of its own; one that read nothing would pass a fence whose run
// cannot read its own input; a tree not read back after the control would pass a fence that bound a caller's
// directory writable.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parsePlacementReading,
  placementMismatch,
  REMOVED_TEXT,
  readPlacement,
  SHOWN_TEXT,
  TREE_FILES,
  treeMismatch,
  WRITTEN_TEXT,
} from "../../../../src/sandbox/fence/control/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// A tree planted as the pick plants it: the shown file and the one the control removes.
function planted(dir: string): void {
  writeFileSync(join(dir, TREE_FILES.shown), SHOWN_TEXT);
  writeFileSync(join(dir, TREE_FILES.removed), REMOVED_TEXT);
}

// `readPlacement` reads and writes in the cwd, so each case moves there and back.
function readIn(dir: string, marker: string): ReturnType<typeof readPlacement> {
  const here = process.cwd();
  process.chdir(dir);
  try {
    return readPlacement(marker);
  } finally {
    process.chdir(here);
  }
}

test("the reading is this process's cwd, real, the planted file's text, and the marker's text, after the control wrote a file, overwrote the planted one, and removed the other", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-placement-test-"));
  const tree = join(scratch.path, "tree");
  mkdirSync(tree);
  planted(tree);
  const marker = join(scratch.path, "marker");
  writeFileSync(marker, "placed\n");

  const reading = readIn(tree, marker);

  expect(reading).toEqual({ cwd: realpathSync(tree), shown: SHOWN_TEXT, marker: "placed\n" });
  expect(parsePlacementReading(JSON.parse(JSON.stringify(reading)))).toEqual(reading);
  expect(readdirSync(tree).sort()).toEqual([TREE_FILES.shown, TREE_FILES.written]);
  expect(readFileSync(join(tree, TREE_FILES.shown), "utf8")).toBe(WRITTEN_TEXT);
  expect(readFileSync(join(tree, TREE_FILES.written), "utf8")).toBe(WRITTEN_TEXT);

  // The marker is what the file holds, read each time; a missing one, or a missing planted file, is the reader's
  // failure, not a reading; the tree is planted again before each read, since the control consumes it.
  planted(tree);
  const other = join(scratch.path, "other-marker");
  writeFileSync(other, "another\n");
  expect(readIn(tree, other).marker).toBe("another\n");
  planted(tree);
  expect(() => readIn(tree, join(scratch.path, "missing"))).toThrow(/missing/);
  expect(() => readIn(scratch.path, marker)).toThrow(new RegExp(TREE_FILES.shown));
});

test("a reading holds for the claim it names when the planted file read as planted and the marker as written; another path, another text at the claim, or another marker is named as the mismatch", () => {
  const reading = { cwd: "/home/example/project", shown: SHOWN_TEXT, marker: "placed\n" };
  const expected = { at: "/home/example/project", marker: "placed\n" };

  expect(placementMismatch(reading, expected)).toBeUndefined();
  expect(placementMismatch(reading, { ...expected, at: "/home/example/other" })).toBe(
    "the program stood at /home/example/project, not at /home/example/other",
  );
  expect(placementMismatch({ ...reading, shown: "" }, expected)).toBe(
    "the directory at /home/example/project was not the tree shown there",
  );
  expect(placementMismatch(reading, { ...expected, marker: "other\n" })).toBe(
    "a file under the temp root did not read as written",
  );
});

// The host's tree after the control, by how the plan shows it: a bound tree took the writes; a layered lower took
// none. A tree the control never reached (planted, untouched) is the lower's good reading and the bound tree's
// mismatch; one that took the writes is the reverse.
test("the host's tree reads as the plan says: the control's writes in a bound tree, none in a layered lower; each the other's mismatch", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-placement-test-"));
  const untouched = join(scratch.path, "untouched");
  const written = join(scratch.path, "written");
  mkdirSync(untouched);
  mkdirSync(written);
  planted(untouched);
  planted(written);
  readIn(written, join(untouched, TREE_FILES.shown));

  expect(treeMismatch(written, "bind")).toBeUndefined();
  expect(treeMismatch(untouched, "overlay")).toBeUndefined();
  expect(treeMismatch(untouched, "bind")).toBe(
    "a write at the claim did not land in the tree bound there",
  );
  expect(treeMismatch(written, "overlay")).toBe(
    "a write at the claim reached the lower on this host",
  );
  // A lower whose removed file lost bytes took a write too, whole or not.
  writeFileSync(join(untouched, TREE_FILES.removed), "");
  expect(treeMismatch(untouched, "overlay")).toBe(
    "a write at the claim reached the lower on this host",
  );
});

test("what is not a reading parses to nothing", () => {
  expect(parsePlacementReading({ cwd: "/x", shown: 1, marker: "m" })).toBeUndefined();
  expect(parsePlacementReading("text")).toBeUndefined();
  expect(parsePlacementReading({ cwd: "/x", marker: "m" })).toBeUndefined();
});
