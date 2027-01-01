// biome.local.jsonc refuses an import of mkdtemp or mkdtempSync under tests/ and biome/no_mkdtemp.grit the member
// call, which no import shows. A rule that stopped firing passes `biome ci` on a clean tree as quietly as the ban it
// guards, so each form is planted here where the ban reaches (tests/, tests/e2e/) and where it does not (src/).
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

// Every plugin reports under `plugin`; this one's message names the disposable makers, which tells it apart.
const PLUGIN = "plugin";
const MKDTEMP = "plugin/no_mkdtemp";
const MKDTEMP_POINTER = "mkdtempDisposableSync or mkdtempDisposable";

// The planted modules and whether the ban reaches them.
const MODULES: Readonly<Record<string, boolean>> = {
  "tests/maker/forms.ts": true,
  "tests/e2e/maker/forms.ts": true,
  "src/maker/forms.ts": false,
};

// One statement per line and the rule that names it where the ban reaches, or none.
function rows(named: boolean): readonly PlantedRow[] {
  const restricted = named ? RESTRICTED : undefined;
  const plugin = named ? MKDTEMP : undefined;

  return [
    ['import * as fs from "node:fs";', undefined],
    ['import { mkdtempSync } from "node:fs";', restricted],
    ['import { mkdtemp as callback } from "node:fs";', restricted],
    ['import { mkdtemp } from "node:fs/promises";', restricted],
    ['import { mkdtempDisposableSync } from "node:fs";', undefined],
    ['import { mkdtempDisposable } from "node:fs/promises";', undefined],
    ['import { tmpdir } from "node:os";', undefined],
    ['import { join } from "node:path";', undefined],
    ['const prefix = join(tmpdir(), "x-");', undefined],
    ["const a = mkdtempSync(prefix);", undefined],
    ["const b = await mkdtemp(prefix);", undefined],
    ["callback(prefix, () => {});", undefined],
    ["const c = fs.mkdtempSync(prefix);", plugin],
    ["const d = await fs.promises.mkdtemp(prefix);", plugin],
    ["const e = (fs.mkdtempSync)(prefix);", plugin],
    ["const f = fs.mkdtempSync!(prefix);", plugin],
    ["const g = fs?.mkdtempSync(prefix);", plugin],
    ["fs.mkdtemp(prefix, () => {});", plugin],
    [
      "function kept(): string { using h = mkdtempDisposableSync(prefix); return h.path; }",
      undefined,
    ],
    [
      "async function later(): Promise<string> { await using i = await mkdtempDisposable(prefix); return i.path; }",
      undefined,
    ],
    [
      "function spelledOut(): string { using j = fs.mkdtempDisposableSync(prefix); return j.path; }",
      undefined,
    ],
    ["// fs.mkdtempSync(prefix) and mkdtemp(prefix) in a comment", undefined],
    ['const spelled = "fs.mkdtempSync(";', undefined],
    ["const reference = fs.mkdtempSync;", undefined],
    ['const ownNamed = { mkdtemp: (): string => "" }.mkdtemp();', plugin],
    [
      "// biome-ignore lint/plugin/no_mkdtemp: a maker of our own, which removes what it made",
      undefined,
    ],
    ['const own = { mkdtemp: (): string => "" }.mkdtemp();', undefined],
    [
      "console.log(a, b, c, d, e, f, g, kept(), later(), spelledOut(), spelled, reference, ownNamed, own);",
      undefined,
    ],
  ];
}

/** The diagnostic with this plugin's category spelled by its message, the other categories as they are. */
function byPlugin(entry: BiomeDiagnostic): BiomeDiagnostic {
  if (entry.category !== PLUGIN || !entry.message.includes(MKDTEMP_POINTER)) return entry;

  return { ...entry, category: MKDTEMP };
}

test("biome refuses the string makers under tests/ and tests/e2e/, the import and the member call, and not under src", () => {
  const files = mapValues(MODULES, (named) => plantedSource(rows(named)));
  const expected = Object.entries(MODULES)
    .flatMap(([module, named]) => expectedNamed(module, rows(named)))
    .sort(byLine);

  const diagnostics = lintPlanted(files, "verbatim-mkdtemp-guard-").map(byPlugin);
  // A plugin that errored reports under `plugin` with no pointer in its message; none may remain, or a control passes vacuously.
  expect(diagnostics.filter((entry) => entry.category === PLUGIN)).toEqual([]);
  expect(namedErrors(diagnostics, [RESTRICTED, MKDTEMP])).toEqual(expected);
});
