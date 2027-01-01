// The unit tier is rooted at tests/ less tests/e2e/ (bunfig.toml), so a unit test importing from tests/e2e/ runs a
// module of a tier it never runs. biome.local.jsonc names such an import, and a require() beside it; every form is
// planted here at three depths, beside what must pass and the tier's own files on both sides of the exclusion.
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

// A planted module outside the tier: where it lies and the climb from it to tests/.
interface Depth {
  readonly module: string;
  readonly up: string;
}

const DEPTHS: readonly Depth[] = [
  { module: "tests/shared/reach.ts", up: "../" },
  { module: "tests/cli/app/reach.ts", up: "../../" },
  { module: "tests/harnesses/codex/launch/reach.ts", up: "../../../" },
];

// One statement per line and the rule that names it, or none, spelled from one depth. Named by noRestrictedImports:
// every form that reaches tests/e2e/ (a static import, a type-only import, a re-export, an export-star, a
// side-effect import, a dynamic import, a dot-normalized path, a detour through a child folder). Named by noCommonJs:
// require(), whatever it names. Named by neither: a helper both tiers read, a source module, a sibling whose name
// only contains e2e, and a package.
function rows({ up }: Depth): readonly PlantedRow[] {
  return [
    [`import { onPath } from "${up}e2e/helpers/binary.ts";`, RESTRICTED],
    [`import type { Verdict } from "${up}e2e/helpers/report.ts";`, RESTRICTED],
    [`export { neutralRequest } from "${up}e2e/helpers/request.ts";`, RESTRICTED],
    [`export * from "${up}e2e/helpers/cross.ts";`, RESTRICTED],
    [`import "${up}e2e/release/pins.json" with { type: "json" };`, RESTRICTED],
    [`const lazy = await import("${up}e2e/helpers/binary.ts");`, RESTRICTED],
    [`import { detoured } from "./${up}e2e/helpers/cross.ts";`, RESTRICTED],
    [`import { roundabout } from "./reach/../${up}e2e/helpers/request.ts";`, RESTRICTED],
    [`const required = require("${up}e2e/helpers/report.ts");`, COMMONJS],
    [`import { withVariable } from "${up}helpers/host/env.ts";`, undefined],
    [`import { to } from "${up}../src/api/entry/index.ts";`, undefined],
    ['import { alike } from "./e2e_alike.ts";', undefined],
    ['import { test } from "bun:test";', undefined],
    // Reaching tests/e2e/ with no diagnostic from biome 2.6.11's rule, which reads a string literal alone for a
    // dynamic import and never queries an inline import type: the rows hold that gap.
    [`const templated = await import(\`${up}e2e/helpers/binary.ts\`);`, undefined],
    [`type Inline = import("${up}e2e/helpers/report.ts").Verdict;`, undefined],
    [`let shaped: typeof import("${up}e2e/helpers/cross.ts");`, undefined],
    [
      "console.log(onPath, lazy, detoured, roundabout, required, withVariable, to, alike, test, templated, shaped);",
      undefined,
    ],
    ["export type { Verdict, Inline };", undefined],
  ];
}

// The tier's own files import their helpers freely: by a sibling path, and by one that spells the e2e segment
// itself, which shows the exclusion apart from the pattern.
const INSIDE: Readonly<Record<string, string>> = {
  "tests/e2e/release/reach.ts": [
    'import { resolveBinary } from "../helpers/binary.ts";',
    'import { openingSuite } from "../../e2e/helpers/cross.ts";',
    'import { pinsOf } from "../../helpers/repo/pins.ts";',
    "console.log(resolveBinary, openingSuite, pinsOf);",
    "",
  ].join("\n"),
  "tests/e2e/helpers/reach.ts": [
    'import { LATEST } from "./binary.ts";',
    'import { withVariable } from "../../helpers/host/env.ts";',
    "console.log(LATEST, withVariable);",
    "",
  ].join("\n"),
};

test("biome names as an error every import and require() that reaches tests/e2e/ from a test outside it, at each of three depths, less a template specifier and an inline import type it does not report, and none of the tier's own", () => {
  const files = {
    ...Object.fromEntries(DEPTHS.map((depth) => [depth.module, plantedSource(rows(depth))])),
    ...INSIDE,
  };

  const named = namedErrors(lintPlanted(files, "verbatim-e2e-imports-"), [RESTRICTED, COMMONJS]);

  expect(named).toEqual(
    DEPTHS.flatMap((depth) => expectedNamed(depth.module, rows(depth))).sort(byLine),
  );
});
