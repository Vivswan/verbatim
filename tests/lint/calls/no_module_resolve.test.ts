// biome/no_module_resolve.grit refuses a call of import.meta.resolve or require.resolve in every file, since knip takes
// the module it names for an entry file and reports none of its exports. A rule that stopped firing passes `biome ci`
// on a clean tree as quietly as the ban it guards, so each form is planted here under tests/ and under src/, beside
// spellings that are no use of it.
import { expect, setDefaultTimeout, test } from "bun:test";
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

// Every plugin reports under `plugin`; this one's message names knip's entry files, which tells it apart.
const PLUGIN = "plugin";
const RESOLVE = "plugin/no_module_resolve";
const RESOLVE_POINTER = "entry file to knip";

// The planted modules; the ban reaches every file of the project.
const MODULES: readonly string[] = ["tests/resolve/forms.ts", "src/resolve/forms.ts"];

// One statement per line and the rule that names it, or none.
const ROWS: readonly PlantedRow[] = [
  ['import { join } from "node:path";', undefined],
  ['import { pathToFileURL } from "node:url";', undefined],
  ['const a = import.meta.resolve("./a.ts");', RESOLVE],
  ['const b = import.meta.resolve("./b.ts", import.meta.url);', RESOLVE],
  ['const c = (import.meta.resolve)("./c.ts");', RESOLVE],
  ['const d = import.meta.resolve!("./d.ts");', RESOLVE],
  ['const e = import.meta.resolve /* a comment */ ("./e.ts");', RESOLVE],
  ['const f = require.resolve("./f.ts");', RESOLVE],
  ['const g = require.resolve("./g.ts", { paths: ["."] });', RESOLVE],
  ['const h = pathToFileURL(join(import.meta.dir, "h.ts")).href;', undefined],
  ['// import.meta.resolve("./x.ts") and require.resolve("./y.ts") in a comment', undefined],
  ['const spelled = "import.meta.resolve(";', undefined],
  ["const reference = import.meta.resolve;", undefined],
  ["const url = import.meta.url;", undefined],
  ['const own = { resolve: (s: string): string => s }.resolve("./own.ts");', undefined],
  ["// biome-ignore lint/plugin/no_module_resolve: a planted escape", undefined],
  ['const ignored = import.meta.resolve("./ignored.ts");', undefined],
  ["console.log(a, b, c, d, e, f, g, h, spelled, reference, url, own, ignored);", undefined],
];

/** The diagnostic with this plugin's category spelled by its message, the other categories as they are. */
function byPlugin(entry: BiomeDiagnostic): BiomeDiagnostic {
  if (entry.category !== PLUGIN || !entry.message.includes(RESOLVE_POINTER)) return entry;

  return { ...entry, category: RESOLVE };
}

test("biome refuses a call of import.meta.resolve or require.resolve under tests/ and src/ alike, and nothing spelled like one", () => {
  const files = Object.fromEntries(MODULES.map((module) => [module, plantedSource(ROWS)]));
  const expected = MODULES.flatMap((module) => expectedNamed(module, ROWS)).sort(byLine);

  const diagnostics = lintPlanted(files, "verbatim-module-resolve-guard-").map(byPlugin);
  // A plugin that errored reports under `plugin` with no pointer in its message; none may remain, or a control passes vacuously.
  expect(diagnostics.filter((entry) => entry.category === PLUGIN)).toEqual([]);
  expect(namedErrors(diagnostics, [RESOLVE])).toEqual(expected);
});
