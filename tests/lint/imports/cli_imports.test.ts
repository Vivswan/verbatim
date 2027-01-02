// The CLI is a caller of the library, held there by biome under src/cli/ (biome.local.jsonc): noRestrictedImports
// allowing exactly the spellings a command may import at the CLI's one depth and denying every other, and
// noCommonJs on require(), for the reason the src/** override's message gives. A rule
// that stopped matching one form would let a command reach a plug-in as quietly as a clean tree passes, so every
// form is planted here at four paths across three depths, the ones biome allows beside the ones it names, and beside them the
// spellings that would slip past a denylist: a new top-level folder, an api module behind the entry, two
// dot-normalized paths, and the depths beside the CLI's own, one shallower and one deeper, from which the entry
// and the shared modules are out of reach. The version reader, src/cli/app/version.ts, has a list of its own
// (node's builtins and package-directory, its package root finder), planted at its path beside them.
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

// A planted module: where it lies, the climb from it to the root of src/, and whether the allowlist lets a module
// there reach the entry and the shared modules (the CLI's depth) or not (one shallower or one deeper).
interface Depth {
  readonly module: string;
  readonly up: string;
  readonly reaches: boolean;
}

const DEPTHS: readonly Depth[] = [
  { module: "src/cli/reach.ts", up: "../", reaches: false },
  { module: "src/cli/app/reach.ts", up: "../../", reaches: true },
  { module: "src/cli/session/reach.ts", up: "../../", reaches: true },
  { module: "src/cli/session/deeper/reach.ts", up: "../../../", reaches: false },
];

// The version reader's own list, planted at its path: node's builtins and package-directory pass, as a static or
// a dynamic import; node:readline, bun, commander, the entry, a shared module, and a sibling are named.
const VERSION_MODULE = "src/cli/app/version.ts";
const VERSION_ROWS: readonly PlantedRow[] = [
  ['import { readFileSync } from "node:fs";', undefined],
  ['import { packageDirectorySync } from "package-directory";', undefined],
  ['const lazy = await import("package-directory");', undefined],
  ['import { createInterface } from "node:readline";', RESTRICTED],
  ['import { test } from "bun:test";', RESTRICTED],
  ['import { Command } from "commander";', RESTRICTED],
  ['import { to } from "../../api/entry/index.ts";', RESTRICTED],
  ['import { readText } from "../../shared/fs.ts";', RESTRICTED],
  ['import { EXIT_OK } from "./records.ts";', RESTRICTED],
  [
    "console.log(readFileSync, packageDirectorySync, lazy, createInterface, test, Command, to, readText, EXIT_OK);",
    undefined,
  ],
];

// One statement per line and the rule that names it, or none, spelled from one depth. Allowed at every depth:
// node's builtins and their subpaths, commander and its companion typings, and the spellings of a sibling, of src/cli/app/, and of a command module by name, as a static
// import, a re-export, an export-star, a side-effect import, or a dynamic import; the rule matches spellings, so
// `../app/*` and `../session/to.ts` read as the CLI's own modules from its depth and as nothing that exists from
// another. From the shallow depth `../profile/records.ts` spells the top-level src/profile/ and stays refused.
// Allowed from the CLI's depth and named from the others: the entry and a shared module. Named by
// noRestrictedImports at every depth: the same forms past the library, type-only imports and re-exports included,
// a shared module the list does not name, a package, a package subpath, a scoped package, package-directory (the
// version reader's alone), and bun. Named by noCommonJs: require(), whatever it names, since
// the src/** message says why. Not imports at all: a commented-out import, a string spelling `from`, and an
// export list with no module.
function rows({ up, reaches }: Depth): readonly PlantedRow[] {
  const library = reaches ? undefined : RESTRICTED;

  return [
    ['import { parseArgs } from "node:util";', undefined],
    ['import { readFile } from "node:fs/promises";', undefined],
    ['import { Command } from "commander";', undefined],
    ['export * from "@commander-js/extra-typings";', undefined],
    ['import { packageDirectorySync } from "package-directory";', RESTRICTED],
    [`import { to } from "${up}api/entry/index.ts";`, library],
    [`import type { JsonObject } from "${up}shared/json.ts";`, library],
    [`import { errorCode } from "${up}shared/paths.ts";`, library],
    [`import { VERSION } from "${up}shared/version.ts";`, RESTRICTED],
    ['import { EXIT_OK } from "./records.ts";', undefined],
    ['import { toCommand } from "../session/to.ts";', undefined],
    ['import { EXIT_USAGE as ABOVE } from "../app/records.ts";', undefined],
    ['export { EXIT_USAGE } from "./records.ts";', undefined],
    ['export * from "./records.ts";', undefined],
    [`import "${up}api/entry/index.ts";`, library],
    [`const lazy = await import("${up}api/entry/index.ts");`, library],
    [`import { type Harness, parseHarnessRef } from "${up}harnesses/records.ts";`, RESTRICTED],
    [`import type { Profile } from "${up}profile/records.ts";`, RESTRICTED],
    [`export { serve } from "${up}recorder/server.ts";`, RESTRICTED],
    [`export type { Gap } from "${up}profile/records.ts";`, RESTRICTED],
    [`export * from "${up}request/records.ts";`, RESTRICTED],
    [`import "${up}sandbox/run.ts";`, RESTRICTED],
    [`const run = await import("${up}sandbox/run.ts");`, RESTRICTED],
    ['import Ajv from "ajv";', RESTRICTED],
    ['import Ajv2020 from "ajv/dist/2020.js";', RESTRICTED],
    ['import paths from "@thi.ng/paths";', RESTRICTED],
    ['import { test } from "bun:test";', RESTRICTED],
    [`const required = require("${up}atif/records.ts");`, COMMONJS],
    ['const builtin = require("node:path");', COMMONJS],
    [`import { future } from "${up}future/records.ts";`, RESTRICTED],
    [`import { settle } from "${up}api/profile/harnesses.ts";`, RESTRICTED],
    [`import { dotted } from "./${up}harnesses/records.ts";`, RESTRICTED],
    [`import { detoured } from "./app/../${up}harnesses/records.ts";`, RESTRICTED],
    [`/* import { x } from "${up}atif/records.ts"; */`, undefined],
    [`// import { y } from "${up}atif/read.ts";`, undefined],
    ['const USAGE = "usage: verbatim from <harness> --home <dir>";', undefined],
    [
      "console.log(parseArgs, readFile, Command, to, EXIT_OK, toCommand, ABOVE, lazy, parseHarnessRef, run, Ajv, Ajv2020, paths, packageDirectorySync, VERSION, errorCode, test, required, builtin, future, settle, dotted, detoured, USAGE);",
      undefined,
    ],
    ["export type { JsonObject, Harness, Profile };", undefined],
  ];
}

test("biome names every import past the library in a CLI module at four planted paths across three depths, and require(), and none of the forms it allows; package-directory passes in the version reader alone", () => {
  const files = {
    ...Object.fromEntries(DEPTHS.map((depth) => [depth.module, plantedSource(rows(depth))])),
    [VERSION_MODULE]: plantedSource(VERSION_ROWS),
  };

  const named = namedErrors(lintPlanted(files, "verbatim-cli-imports-"), [RESTRICTED, COMMONJS]);

  expect(named).toEqual(
    [
      ...DEPTHS.flatMap((depth) => expectedNamed(depth.module, rows(depth))),
      ...expectedNamed(VERSION_MODULE, VERSION_ROWS),
    ].sort(byLine),
  );
});
