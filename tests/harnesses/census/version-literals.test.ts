// A harness version written outside a `range:` of a behavior file or harness/lines.ts is a rule the line guards
// cannot see, refused under src/harnesses/ by biome/version_literal.grit; the census of where every plug-in's
// literals sit lives here beside the plug-ins' other cross-file censuses. A plugin that stopped firing passes
// `biome ci` on a clean tree as quietly as the ban it guards, so each form is planted here: a string, a template
// chunk, an object key, a string literal type, and a template literal type holding a version, the `range:` member whose own string or template value is allowed (a literal under it inside an object, a concatenation, or a call is not),
// a comment, an address, a date, a member named almost `range`, and the same literals in harness/lines.ts, outside
// src/harnesses/, and under tests/, where the plugin does not reach. The allow entries in biome.local.jsonc are the
// plug-ins' literals from before their behavior files; one whose file holds none is stale, so each file is linted
// again at a path the entry does not cover, and a planted emptied file shows the check can fail.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parse } from "jsonc-parser";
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

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const PLUGIN = "plugin";
const VERSION_LITERAL = "plugin/version_literal";
const POINTER = "harness/lines.ts";
const PLUGIN_PATH = "./biome/version_literal.grit";

// The planted modules and whether the plugin reaches them: a behavior file under a plug-in, its harness/lines.ts,
// a module outside the plug-ins, and a test.
const MODULES: Readonly<Record<string, boolean>> = {
  "src/harnesses/planted/store/result-row.ts": true,
  "src/harnesses/planted/harness/lines.ts": false,
  "src/profile/planted.ts": false,
  "tests/harnesses/planted/store/result-row.test.ts": false,
};

interface PluginEntry {
  readonly path: string;
  readonly includes?: readonly string[];
}

interface LocalConfig {
  readonly plugins?: readonly (string | PluginEntry)[];
}

// One statement per line and whether the plugin names it where it reaches.
function rows(named: boolean): readonly PlantedRow[] {
  const plugin = named ? VERSION_LITERAL : undefined;

  return [
    ["// measured on 1.6.5, which a comment may say", undefined],
    ['const bare = "0.179.0";', plugin],
    ["const inText = `written by 2.1.353 in a template`;", plugin],
    ['const keyed = { "1.2.3": true };', plugin],
    ['const ranged = { range: ">=0.172.0 <0.179.0", rule: 1 };', undefined],
    ['const nested = { outer: { range: "1.0.0" } };', undefined],
    ["const spanned = { range: `>=1.0.0 <2.0.0` };", undefined],
    ['const suffix = "";', undefined],
    ["const id = (text: string): string => text;", undefined],
    ['const nestedUnder = { range: { inner: "1.0.0" } };', plugin],
    ['const joined = { range: "1.0.0" + suffix };', plugin],
    ['const called = { range: id("1.0.0") };', plugin],
    ['const almost = { ranges: "1.0.0" };', plugin],
    ['const address = "127.0.0.1";', undefined],
    ['const day = "2023-06-01";', undefined],
    ['const two = "v1.2";', undefined],
    ['const tagged = "1.6.5-beta";', plugin],
    ['type Stored = "0.179.0";', plugin],
    ["type Spelled = `v2.1.353`;", plugin],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a planted source line, whose chunk after the substitution is the case
    ["const after = `${bare} and 3.4.5`;", plugin],
    [
      "export { bare, inText, keyed, ranged, nested, spanned, nestedUnder, joined, called, almost, address, day, two, tagged, after };",
      undefined,
    ],
    ["export type { Stored, Spelled };", undefined],
  ];
}

/** The diagnostic with this plugin's category spelled by its message, the other categories as they are. */
function byPlugin(entry: BiomeDiagnostic): BiomeDiagnostic {
  if (entry.category === PLUGIN && entry.message.includes(POINTER)) {
    return { ...entry, category: VERSION_LITERAL };
  }

  return entry;
}

/** The files biome.local.jsonc exempts from the plugin by name, as paths from the repository root; a glob entry is the lines.ts rule, not a file. */
function allowedFiles(): string[] {
  const config = parse(
    readFileSync(resolve(REPO_ROOT, "biome.local.jsonc"), "utf8"),
  ) as LocalConfig;
  const entry = (config.plugins ?? []).find(
    (plugin): plugin is PluginEntry => typeof plugin !== "string" && plugin.path === PLUGIN_PATH,
  );
  if (entry === undefined) throw new Error(`biome.local.jsonc lists no plugin at ${PLUGIN_PATH}`);

  return (entry.includes ?? [])
    .filter((pattern) => pattern.startsWith("!") && !pattern.includes("*"))
    .map((pattern) => pattern.slice(1));
}

test("biome refuses a version literal under src/harnesses/ outside a range member and harness/lines.ts, and nowhere else", () => {
  const files = Object.fromEntries(
    Object.entries(MODULES).map(([module, named]) => [module, plantedSource(rows(named))]),
  );
  const expected = Object.entries(MODULES)
    .flatMap(([module, named]) => expectedNamed(module, rows(named)))
    .sort(byLine);

  const diagnostics = lintPlanted(files, "verbatim-version-literal-guard-").map(byPlugin);
  expect(namedErrors(diagnostics, [VERSION_LITERAL])).toEqual(expected);
});

/** The exempted files, each given with its text, whose copy planted under a plug-in draws nothing from the plugin: entries nothing earns any more. */
function staleEntries(contents: ReadonlyMap<string, string>): string[] {
  const files = [...contents.keys()];
  if (files.length === 0) return [];

  const plantedPath = (index: number): string => `src/harnesses/planted/${index}-`;
  const planted = Object.fromEntries(
    files.map((file, index) => [
      `${plantedPath(index)}${basename(file)}`,
      contents.get(file) ?? "",
    ]),
  );
  const named = namedErrors(lintPlanted(planted, "verbatim-version-literal-allow-").map(byPlugin), [
    VERSION_LITERAL,
  ]).map((entry) => entry.split(":")[0] ?? "");

  return files.filter((_file, index) => !named.some((path) => path.startsWith(plantedPath(index))));
}

test("every file biome.local.jsonc exempts from the plugin still holds a version literal it would name, so an emptied file's entry goes with its migration; an emptied list is clean", () => {
  const contents = new Map(
    allowedFiles().map((file) => [file, readFileSync(resolve(REPO_ROOT, file), "utf8")]),
  );

  expect(staleEntries(contents)).toEqual([]);
  expect(staleEntries(new Map())).toEqual([]);
});

test("the control: an exempted file whose literals went is named stale beside one that keeps a literal", () => {
  const contents = new Map([
    ["src/harnesses/planted/emptied.ts", "export const emptied = 1;\n"],
    ["src/harnesses/planted/kept.ts", 'export const kept = "1.2.3";\n'],
  ]);

  expect(staleEntries(contents)).toEqual(["src/harnesses/planted/emptied.ts"]);
});
