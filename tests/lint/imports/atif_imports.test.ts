// The document layer is what every plug-in depends on, held there by biome under src/atif/ (biome.local.jsonc):
// noRestrictedImports naming every import that reaches src/harnesses/, with the src/** bans repeated, since an
// override's patterns replace the outer list rather than extend it, and noCommonJs on require(). A rule that
// stopped matching one form would let the document layer reach a plug-in as quietly as a clean tree passes, and a
// repeated ban that fell out would let bun back in under src/atif/ alone, so every form is planted here at three
// depths, beside what must pass and the contract's own import of the document, which the rule leaves alone.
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

// A planted module under src/atif/: where it lies and the climb from it to the root of src/.
interface Depth {
  readonly module: string;
  readonly up: string;
}

const DEPTHS: readonly Depth[] = [
  { module: "src/atif/reach.ts", up: "../" },
  { module: "src/atif/document/reach.ts", up: "../../" },
  { module: "src/atif/v1/deeper/reach.ts", up: "../../../" },
];

// One statement per line and the rule that names it, or none, spelled from one depth. Named by noRestrictedImports:
// every form that reaches src/harnesses/ (a static import, a type-only import, a re-export, an export-star, a
// side-effect import, a dynamic import, a dot-normalized path, a detour through a child folder), and the repeated
// bans, bun and node's readline. Named by noCommonJs: require(), whatever it names. Named by neither: a shared
// module, a node builtin, a package, and a sibling whose name only contains the word.
function rows({ up }: Depth): readonly PlantedRow[] {
  return [
    [`import { withoutFields } from "${up}harnesses/contract/walk/paths.ts";`, RESTRICTED],
    [`import type { Harness } from "${up}harnesses/contract/harness/harness.ts";`, RESTRICTED],
    [`export { refuseField } from "${up}harnesses/contract/walk/walk.ts";`, RESTRICTED],
    [`export * from "${up}harnesses/contract/records/records.ts";`, RESTRICTED],
    [`import "${up}harnesses/example/walk/walk.ts";`, RESTRICTED],
    [`const lazy = await import("${up}harnesses/contract/walk/paths.ts");`, RESTRICTED],
    [`import { detoured } from "./${up}harnesses/contract/walk/paths.ts";`, RESTRICTED],
    [`import { roundabout } from "./reach/../${up}harnesses/contract/walk/walk.ts";`, RESTRICTED],
    ['import { test } from "bun:test";', RESTRICTED],
    ['import { createInterface } from "node:readline";', RESTRICTED],
    [`const required = require("${up}harnesses/contract/walk/paths.ts");`, COMMONJS],
    [`import { isJsonObject } from "${up}shared/json.ts";`, undefined],
    ['import { readFileSync } from "node:fs";', undefined],
    ['import stripBom from "strip-bom";', undefined],
    ['import { alike } from "./harnesses_alike.ts";', undefined],
    // Reaching src/harnesses/ with no diagnostic from biome's rule, which reads a string literal alone for a
    // dynamic import and never queries an inline import type: the rows hold that gap.
    [`const templated = await import(\`${up}harnesses/contract/walk/paths.ts\`);`, undefined],
    [`type Inline = import("${up}harnesses/contract/walk/paths.ts").Removed;`, undefined],
    [`let shaped: typeof import("${up}harnesses/contract/walk/paths.ts");`, undefined],
    [
      "console.log(withoutFields, lazy, detoured, roundabout, test, createInterface, required, isJsonObject, readFileSync, stripBom, alike, templated, shaped);",
      undefined,
    ],
    ["export type { Harness, Inline };", undefined],
  ];
}

// The other way round stays open: the contract reads the document's records and model.
const OTHER_WAY: Readonly<Record<string, string>> = {
  "src/harnesses/contract/walk/reach.ts": [
    'import { rootTrajectory } from "../../../atif/document/model.ts";',
    'import type { AtifTrajectory } from "../../../atif/document/records.ts";',
    "console.log(rootTrajectory);",
    "export type { AtifTrajectory };",
    "",
  ].join("\n"),
};

test("biome names each import and require() reaching src/harnesses/ from src/atif/, the repeated bun and readline bans too, less the two forms it does not report, and none of the layer's own or the contract's import of the document", () => {
  const files = {
    ...Object.fromEntries(DEPTHS.map((depth) => [depth.module, plantedSource(rows(depth))])),
    ...OTHER_WAY,
  };

  const named = namedErrors(lintPlanted(files, "verbatim-atif-imports-"), [RESTRICTED, COMMONJS]);

  expect(named).toEqual(
    DEPTHS.flatMap((depth) => expectedNamed(depth.module, rows(depth))).sort(byLine),
  );
});
