// The installed typescript's API server is a child over stdio pipes, and a reply lost between them leaves the test
// waiting and the server alive past it: the shape that hung the CLI once. A test reads a module's syntax in this
// process (tests/helpers/lint/syntax.ts), and biome.local.jsonc refuses the server's entries under tests/ in both
// tiers, the unawaited-return reading excepted from the asynchronous one by its path since it asks the checker.
// Every form the rule reads is planted here at a unit path, at a path of the release tier, and at the exempt path,
// beside what must pass, the two spellings the rule does not read, and the unit tier's bans the exempt path's
// override repeats.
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

// A planted module: where it lies, the climb from it to tests/, and whether the asynchronous entry is exempt there.
interface Site {
  readonly module: string;
  readonly up: string;
  readonly exempt: boolean;
}

const SITES: readonly Site[] = [
  { module: "tests/lint/calls/reach.ts", up: "../../", exempt: false },
  { module: "tests/e2e/helpers/reach.ts", up: "../../", exempt: false },
  { module: "tests/lint/repository/using_returns.test.ts", up: "../../", exempt: true },
];

// The unit tier's bans the exempt path's override repeats, which a dropped repeat or a dropped name would let pass:
// an import from tests/e2e/ and each of the three string temp makers.
function repeatedRows(up: string): readonly PlantedRow[] {
  return [
    [`import { onPath } from "${up}e2e/helpers/binary.ts";`, RESTRICTED],
    ['import { mkdtempSync } from "node:fs";', RESTRICTED],
    ['import { mkdtemp as callback } from "node:fs";', RESTRICTED],
    ['import { mkdtemp } from "node:fs/promises";', RESTRICTED],
    ["console.log(onPath, mkdtempSync, callback, mkdtemp);", undefined],
  ];
}

// One statement per line and the rule that names it, or none: every form of the asynchronous entry the rule reads
// (a static import, a type-only import, a bare import, a re-export, a dynamic import of a string literal, a
// require()), named outside the exempt path; the synchronous entry, named everywhere; what passes everywhere: the
// package's ast entries, rolldown's parser, and the syntax helper; and the two spellings the rule does not read.
function rows({ up, exempt }: Site): readonly PlantedRow[] {
  const named = exempt ? undefined : RESTRICTED;
  const planted: PlantedRow[] = [
    ['import { API } from "typescript/async";', named],
    ['import type { Checker } from "typescript/async";', named],
    ['import "typescript/async";', named],
    ['export { API as Server } from "typescript/async";', named],
    ['const lazy = await import("typescript/async");', named],
    ['const required = require("typescript/async");', named],
    ['import * as server from "typescript/sync";', RESTRICTED],
    ['import { SyntaxKind } from "typescript/ast";', undefined],
    ['import { isIdentifier } from "typescript/ast/is";', undefined],
    ['import { parseSync } from "rolldown/utils";', undefined],
    [`import { syntaxOf } from "${up}helpers/lint/syntax.ts";`, undefined],
    // Reaching a server entry with no diagnostic from biome 2.6.12's rule, which reads a string literal alone for a
    // dynamic import and never queries an inline import type: the rows hold that gap.
    ["const templated = await import(`typescript/sync`);", undefined],
    ['type Inline = import("typescript/sync").API;', undefined],
    [
      "console.log(API, server, lazy, required, SyntaxKind, isIdentifier, parseSync, syntaxOf, templated);",
      undefined,
    ],
    ["export type { Checker, Inline };", undefined],
  ];
  if (exempt) planted.push(...repeatedRows(up));

  return planted;
}

test("biome names the asynchronous entry's static, type-only, bare, re-exported, dynamic and required imports at both tiers, the synchronous entry everywhere, and the exempt path's repeated bans; its two gaps and the ast entries pass", () => {
  const files = Object.fromEntries(SITES.map((site) => [site.module, plantedSource(rows(site))]));

  const named = namedErrors(lintPlanted(files, "verbatim-typescript-imports-"), [RESTRICTED]);

  expect(named).toEqual(
    SITES.flatMap((site) => expectedNamed(site.module, rows(site))).sort(byLine),
  );
});
