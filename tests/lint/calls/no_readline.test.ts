// node's readline is refused under src/ by two rules in biome.local.jsonc: noRestrictedImports on the module, which
// owns its functions, and biome/no_readline.grit on the readLines member call, since FileHandle.readLines shows in
// no import. A rule that stopped firing passes `biome ci` on a clean tree as quietly as the ban it guards, so each
// form is planted here under src/, under src/cli/ (whose allowlist names node's builtins back in), and under tests/,
// where readline stays allowed; beside them the spellings that are no use of it (a comment, a string, a local
// function named readLines, the method taken as a reference) and the escape a reader of our own takes.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mapValues } from "es-toolkit";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import {
  type BiomeDiagnostic,
  byLine,
  expectedNamed,
  lintPlanted,
  namedErrors,
  type PlantedRow,
  plantedSource,
} from "../../helpers/lint/biome.ts";

setDefaultTimeout(CHILD_CAP);

const RESTRICTED = "lint/style/noRestrictedImports";
// Every plugin reports under `plugin`; each message names its own repair, which tells the two apart, so a suppressed
// readLines call still shows the merge plugin's diagnostic on its line.
const PLUGIN = "plugin";
const READLINE = "plugin/no_readline";
const READLINE_POINTER = "src/shared/lines.ts";
const MERGE = "plugin/no_assignment_merge";
const MERGE_POINTER = "Object.fromEntries";

// The planted modules and whether the ban reaches them.
const MODULES: Readonly<Record<string, boolean>> = {
  "src/readline/forms.ts": true,
  "src/cli/app/forms.ts": true,
  "tests/readline/forms.ts": false,
};

// One statement per line and the rule that names it where the ban reaches, or none. The module in every import
// form, a type-only import, the bare specifier, and a deeper subpath included; the member call on a handle, a
// comment inside the call, parentheses, a non-null assertion, and an optional chain included; the module's functions
// called bare and through a namespace, which only their import names; and under the suppression, a line the merge
// plugin names too, so the suppression is seen reaching this plugin alone.
function rows(named: boolean): readonly PlantedRow[] {
  const restricted = named ? RESTRICTED : undefined;
  const plugin = named ? READLINE : undefined;
  const merge = named ? MERGE : undefined;

  return [
    ['import { open } from "node:fs/promises";', undefined],
    ['import { Readable } from "node:stream";', undefined],
    ['import { createInterface } from "node:readline";', restricted],
    ['import { createInterface as promised } from "node:readline/promises";', restricted],
    ['import * as readline from "node:readline";', restricted],
    ['import type { Interface } from "node:readline";', restricted],
    ['import { createInterface as bare } from "readline";', restricted],
    ['import { createInterface as deeper } from "node:readline/promises/deeper";', restricted],
    ['import { createInterface as nested } from "readline/a/b";', restricted],
    ['import "node:readline";', restricted],
    ['const lazy = await import("node:readline");', restricted],
    ['const handle = await open("session.jsonl");', undefined],
    ["const input = Readable.from([]);", undefined],
    ["for await (const line of handle.readLines()) console.log(line);", plugin],
    [
      'for await (const line of handle.readLines({ encoding: "utf8", highWaterMark: 7 })) console.log(line);',
      plugin,
    ],
    ["for await (const line of handle.readLines /* a comment */ ()) console.log(line);", plugin],
    ["for await (const line of (handle.readLines)()) console.log(line);", plugin],
    ["for await (const line of handle.readLines!()) console.log(line);", plugin],
    ["for await (const line of handle?.readLines()) console.log(line);", plugin],
    ["for await (const line of createInterface({ input })) console.log(line);", undefined],
    ["for await (const line of readline.createInterface({ input })) console.log(line);", undefined],
    [
      "for await (const line of readline.promises.createInterface({ input })) console.log(line);",
      undefined,
    ],
    ["// handle.readLines() and createInterface({ input }) in a comment", undefined],
    ['const spelled = "handle.readLines() and createInterface(";', undefined],
    ["const readLines = (): string[] => [];", undefined],
    ["const own = readLines();", undefined],
    ["const reference = handle.readLines;", undefined],
    [
      "// biome-ignore lint/plugin/no_readline: a reader of our own, which splits on the newline alone",
      undefined,
    ],
    ["const merged = Object.assign({}, { lines: handle.readLines() });", merge],
    [
      "console.log(spelled, own, reference, lazy, promised, bare, deeper, nested, merged);",
      undefined,
    ],
    ["export type Kept = Interface;", undefined],
  ];
}

/** The diagnostic with a plugin's category spelled by its message, the other categories as they are. */
function byPlugin(entry: BiomeDiagnostic): BiomeDiagnostic {
  if (entry.category !== PLUGIN) return entry;
  if (entry.message.includes(READLINE_POINTER)) return { ...entry, category: READLINE };
  if (entry.message.includes(MERGE_POINTER)) return { ...entry, category: MERGE };

  return entry;
}

test("biome refuses node's readline under src, the module's import and the readLines member call, and nowhere else", () => {
  const files = mapValues(MODULES, (named) => plantedSource(rows(named)));
  const expected = Object.entries(MODULES)
    .flatMap(([module, named]) => expectedNamed(module, rows(named)))
    .sort(byLine);

  const diagnostics = lintPlanted(files, "verbatim-readline-guard-").map(byPlugin);
  // A plugin that errored reports under `plugin` with no pointer in its message; none may remain, or a control passes vacuously.
  expect(diagnostics.filter((entry) => entry.category === PLUGIN)).toEqual([]);
  expect(namedErrors(diagnostics, [RESTRICTED, READLINE, MERGE])).toEqual(expected);
});
