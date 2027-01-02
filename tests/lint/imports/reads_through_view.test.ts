// The owner's rule that a derive and its launch read the placement through one view: a plug-in's request, discovery,
// listings, config and launch folders read this host through the view module alone (src/harnesses/contract/placement/
// view.ts, the one mount table a derive and a launch read, which records what a read reached for the launch to
// declare), held there by biome (biome.local.jsonc): noRestrictedImports naming node's file system and
// src/shared/fs.ts, which reads this host by path, in every form, fs-extra besides: whole in the four reading
// folders, every name but its two writers in a launch folder (which lays the run's files through them), with the
// src/** bans repeated, since an override's
// patterns replace the outer list, and noCommonJs on require(). A rule that stopped matching one form would let a
// stray read pass as quietly as a clean tree does, so every form is planted here in each of the five folders, beside
// what must pass: the pure path module, the view, the laid view, and the three modules named out (the example's
// hook script, codex's zone reader, antigravity's release fetch), and the folders the ban never reaches (a plug-in's
// harness folder, the contract, the sandbox's own view).
import { expect, setDefaultTimeout, test } from "bun:test";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import {
  byLine,
  expectedNamed,
  lintPlanted,
  namedErrors,
  type PlantedRow,
  plantedSource,
} from "../../helpers/lint/biome.ts";

setDefaultTimeout(CHILD_CAP);

const RESTRICTED = "lint/style/noRestrictedImports";
const COMMONJS = "lint/style/noCommonJs";

// The five folders of one plug-in the rule covers, each three levels under src/: the four reading folders and the
// launch folder.
const FOLDERS = ["request", "discovery", "listings", "config", "launch"] as const;

// One statement per line and the rule that names it, or none, in a folder that keeps fs-extra's `writers` (a launch
// folder) or not (a reading folder). Named by noRestrictedImports: node's file system with and without its prefix,
// its promises subpath, a type-only import, a re-export, a dynamic import, the host helpers of src/shared/fs.ts (a
// value, a type, a dot-normalized path), fs-extra's reader from its root in either folder and its writer from its
// ESM entry in a reading folder, and the repeated bans, bun and node's readline. Named by noCommonJs: require(),
// whatever it names. Named by neither: the pure path module, the view module, the sandbox's laid view, fs-extra's
// writer in a launch folder, node's path module, and a package.
const rowsOf = (writers: boolean): readonly PlantedRow[] => [
  ['import { readFileSync } from "node:fs";', RESTRICTED],
  ['import { statSync } from "fs";', RESTRICTED],
  ['import { readFile } from "node:fs/promises";', RESTRICTED],
  ['import { stat } from "fs/promises";', RESTRICTED],
  ['import type { Stats } from "node:fs";', RESTRICTED],
  ['export { existsSync } from "node:fs";', RESTRICTED],
  ['const lazy = await import("node:fs");', RESTRICTED],
  ['import { isPresent } from "../../../shared/fs.ts";', RESTRICTED],
  ['import type { MadeDirectory } from "../../../shared/fs.ts";', RESTRICTED],
  ['import { detoured } from "./../../../shared/fs.ts";', RESTRICTED],
  ['import { test } from "bun:test";', RESTRICTED],
  ['import { createInterface } from "node:readline";', RESTRICTED],
  ['const required = require("../../../shared/fs.ts");', COMMONJS],
  ['import { within } from "../../../shared/paths.ts";', undefined],
  ['import { readTextAt, type View } from "../../contract/placement/view.ts";', undefined],
  ['import { viewOf as laidViewOf } from "../../../sandbox/view/view.ts";', undefined],
  ['import { outputFile } from "fs-extra/esm";', writers ? undefined : RESTRICTED],
  ['import { pathExists } from "fs-extra";', RESTRICTED],
  ['import { join } from "node:path";', undefined],
  ['import { uniqBy } from "es-toolkit";', undefined],
  // Reaching node's file system with no diagnostic from biome's rule, which reads a string literal alone for a
  // dynamic import and never queries an inline import type: the rows hold that gap.
  ["const templated = await import(`node:fs`);", undefined],
  ['type Inline = import("node:fs").Stats;', undefined],
  [
    "console.log(readFileSync, statSync, readFile, stat, lazy, isPresent, detoured, test, createInterface, required, within, readTextAt, laidViewOf, outputFile, pathExists, join, uniqBy, templated);",
    undefined,
  ],
  ["export type { Stats, MadeDirectory, View, Inline };", undefined],
];

// The one read the named-out modules and the other folders plant: what the ban names in a reading folder and passes
// everywhere else.
const PROBE = 'import { readFileSync } from "node:fs";\nconsole.log(readFileSync);\n';

// Where every row must be named: each folder of a plug-in, under the example and under another plug-in alike (the
// codex config folder, where its settings and trust readers live), a deeper module included; a launch folder keeps
// fs-extra's writers.
const HELD = [
  ...FOLDERS.map((folder) => `src/harnesses/example/${folder}/reach.ts`),
  "src/harnesses/codex/config/reach.ts",
  "src/harnesses/codex/launch/reach.ts",
  "src/harnesses/opencode/discovery/deeper/reach.ts",
];
const rowsIn = (module: string): readonly PlantedRow[] => rowsOf(module.includes("/launch/"));

// Where the probe must pass: the modules named out of the ban, and the folders it never covers.
const OPEN = [
  "src/harnesses/example/launch/script.ts",
  "src/harnesses/codex/launch/zone.ts",
  "src/harnesses/antigravity/launch/release.ts",
  "src/harnesses/example/harness/reach.ts",
  "src/harnesses/example/session/reach.ts",
  "src/harnesses/contract/placement/reach.ts",
  "src/sandbox/view/reach.ts",
];

test("biome names node's fs, src/shared/fs.ts and fs-extra's readers in a plug-in's five folders, fs-extra's writers outside a launch folder, and the repeated bans, less the two unreported forms; nothing elsewhere", () => {
  const files = {
    ...Object.fromEntries(OPEN.map((module) => [module, PROBE])),
    ...Object.fromEntries(HELD.map((module) => [module, plantedSource(rowsIn(module))])),
  };

  const named = namedErrors(lintPlanted(files, "verbatim-reads-through-view-"), [
    RESTRICTED,
    COMMONJS,
  ]);

  expect(named).toEqual(
    HELD.flatMap((module) => expectedNamed(module, rowsIn(module))).sort(byLine),
  );
});
