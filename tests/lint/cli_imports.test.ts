// The CLI is a caller of the library, held there by biome under src/cli/ (biome.local.jsonc): noRestrictedImports
// allowing exactly the spellings a command may import at the CLI's one depth and denying every other, and
// noCommonJs on require(), which the installed biome 2.6.11's patterns do not read, as its paths option does. A rule
// that stopped matching one form would let a command reach a plug-in as quietly as a clean tree passes, so every
// form is planted here at each of three depths, the ones biome allows beside the ones it names, and beside them the
// spellings that would slip past a denylist: a new top-level folder, an api module behind the entry, two
// dot-normalized paths, and the depths beside the CLI's own, one shallower and one deeper, from which the entry
// and the shared modules are out of reach.
import { expect, test } from "bun:test";
import { lintPlanted } from "./biome.ts";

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
  { module: "src/cli/commands/reach.ts", up: "../../", reaches: true },
  { module: "src/cli/commands/deeper/reach.ts", up: "../../../", reaches: false },
];

// One statement per line and the rule that names it, or none, spelled from one depth. Allowed at every depth:
// node's builtins and their subpaths, commander and its companion typings, and the spellings of a sibling and of the CLI's two folders, as a static
// import, a re-export, an export-star, a side-effect import, or a dynamic import; the rule matches spellings, so
// `../app/*` and `../commands/*` read as the CLI's own folders from its depth and as nothing that exists from
// another. Allowed from the CLI's depth and named from the others: the entry and a shared module. Named by
// noRestrictedImports at every depth: the same forms past the library, type-only imports and re-exports included,
// a package, a package subpath, a scoped package, and bun. Named by noCommonJs: require(), whatever it names, since
// the patterns above do not read it. Not imports at all: a commented-out import, a string spelling `from`, and an
// export list with no module.
function rows({ up, reaches }: Depth): readonly [line: string, named: string | undefined][] {
  const library = reaches ? undefined : RESTRICTED;

  return [
    ['import { parseArgs } from "node:util";', undefined],
    ['import { readFile } from "node:fs/promises";', undefined],
    ['import { Command } from "commander";', undefined],
    ['export * from "@commander-js/extra-typings";', undefined],
    [`import { to } from "${up}api/index.ts";`, library],
    [`import type { JsonObject } from "${up}shared/json.ts";`, library],
    ['import { EXIT_OK } from "./records.ts";', undefined],
    ['import { profileShowCommand } from "../commands/profile-show.ts";', undefined],
    ['import { EXIT_USAGE as ABOVE } from "../app/records.ts";', undefined],
    ['export { EXIT_USAGE } from "./records.ts";', undefined],
    ['export * from "./records.ts";', undefined],
    [`import "${up}api/index.ts";`, library],
    [`const lazy = await import("${up}api/index.ts");`, library],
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
    [`import { settle } from "${up}api/harnesses.ts";`, RESTRICTED],
    [`import { dotted } from "./${up}harnesses/records.ts";`, RESTRICTED],
    [`import { detoured } from "./app/../${up}harnesses/records.ts";`, RESTRICTED],
    [`/* import { x } from "${up}atif/records.ts"; */`, undefined],
    [`// import { y } from "${up}atif/read.ts";`, undefined],
    ['const USAGE = "usage: verbatim from <harness> --home <dir>";', undefined],
    [
      "console.log(parseArgs, readFile, Command, to, EXIT_OK, profileShowCommand, ABOVE, lazy, parseHarnessRef, run, Ajv, Ajv2020, paths, test, required, builtin, future, settle, dotted, detoured, USAGE);",
      undefined,
    ],
    ["export type { JsonObject, Harness, Profile };", undefined],
  ];
}

function byLine(a: string, b: string): number {
  const [pathA = "", lineA = "0"] = a.split("@");
  const [pathB = "", lineB = "0"] = b.split("@");

  return pathA.localeCompare(pathB) || Number(lineA) - Number(lineB);
}

function planted(depth: Depth): string {
  return `${rows(depth)
    .map(([line]) => line)
    .join("\n")}\n`;
}

function expected(depth: Depth): string[] {
  return rows(depth).flatMap(([, rule], index) =>
    rule === undefined ? [] : [`${depth.module}:${rule}@${index + 1}`],
  );
}

test("biome names every import past the library in a CLI module at each of three depths, and require(), and none of the forms it allows", () => {
  const files = Object.fromEntries(DEPTHS.map((depth) => [depth.module, planted(depth)]));

  const named = lintPlanted(files, "verbatim-cli-imports-")
    .filter((diagnostic) => diagnostic.category === RESTRICTED || diagnostic.category === COMMONJS)
    .map(
      (diagnostic) =>
        `${diagnostic.location.path}:${diagnostic.category}@${diagnostic.location.start.line}`,
    )
    .sort(byLine);

  expect(named).toEqual(DEPTHS.flatMap(expected).sort(byLine));
});
