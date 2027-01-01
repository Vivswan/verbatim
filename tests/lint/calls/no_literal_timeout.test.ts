// A bare number in a registration's timeout slot holds its figure under VERBATIM_TEST_CAP_SCALE, which reaches a cap
// only through `scaled`: biome/no_literal_timeout.ts refuses it under tests/. The rule runs on biome's JavaScript
// plugin runtime, a developer preview whose API may move in a patch release, and a plugin that stopped firing passes
// `biome ci` as quietly as the ban it guards, so each form is planted here and linted through the installed biome.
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

// Every plugin reports under `plugin`; the message names the suppression, which tells this plugin's diagnostics apart.
const PLUGIN = "plugin";
const LITERAL = "plugin/noLiteralTimeout";
const POINTER = "lint/plugin/noLiteralTimeout";
const REPAIR = "scaled";
const BUN_TEST =
  'import { afterAll, aroundAll, aroundEach, beforeEach, describe, expect, it, setDefaultTimeout, test } from "bun:test";';
const BUN_TEST_NAMESPACE = 'import * as bt from "bun:test";';
const CAPS = 'import { scaled, STORE_CAP } from "../helpers/host/constants.ts";';
// biome-ignore lint/suspicious/noTemplateCurlyInString: a tagged table's row, planted as text
const TABLE_ROW = "  ${1} | ${2}";

// The reds, and the three names the model clears: a shadow declared to a cap, a parameter, and a destructured name.
const LITERAL_ROWS: readonly PlantedRow[] = [
  [BUN_TEST, undefined],
  [BUN_TEST_NAMESPACE, undefined],
  ['import { STORE_CAP } from "../helpers/host/constants.ts";', undefined],
  ["const CAP = 30_000;", undefined],
  ["const timeout = 7;", undefined],
  ["const SECOND = 1000;", undefined],
  ["const HALF_MINUTE = 30 * SECOND;", undefined],
  ["function cleanup(): void {}", undefined],
  ["setDefaultTimeout(60_000);", LITERAL],
  ["bt.setDefaultTimeout(60_000);", LITERAL],
  ['test("a literal", () => {}, 30_000);', LITERAL],
  ['test("arithmetic of literals", () => {}, 30 * 60 * 1000);', LITERAL],
  ['it.only("parenthesized", () => {}, (20));', LITERAL],
  ['test("the options before the callback", 4, () => {});', LITERAL],
  ['test("a named callback", cleanup, 30_000);', LITERAL],
  ['test("the options before a named callback", 30_000, cleanup);', LITERAL],
  ['test.each([1])("behind each", () => {}, 10);', LITERAL],
  ["test.each`", undefined],
  ["  a | b", undefined],
  [TABLE_ROW, undefined],
  ['`("behind a template table", () => {}, 3000);', LITERAL],
  ["test.for`", undefined],
  ["  a | b", undefined],
  [TABLE_ROW, undefined],
  ['`("behind a for table, with the context\'s hooks", (row, context) => {', undefined],
  ["  context.onTestFinished(() => {}, 7);", LITERAL],
  ["  context.onTestFailed(() => {}, 7);", LITERAL],
  ["}, 3_000);", LITERAL],
  ['test.skipIf(1 > 2)("behind skipIf, the comparison no number", () => {}, 3);', LITERAL],
  ['test.extend({})("behind the fixtures, the test extend returns", () => {}, 3);', LITERAL],
  ['test("an options object", () => {}, { timeout: 2_000 });', LITERAL],
  ['test("a quoted member", () => {}, { "timeout": 2_000 });', LITERAL],
  ['test("a shorthand member", () => {}, { timeout });', LITERAL],
  ['test("a name declared to a literal", () => {}, CAP);', LITERAL],
  ['test("a name declared through another", () => {}, HALF_MINUTE);', LITERAL],
  ["afterAll(() => {}, 60_000);", LITERAL],
  ["afterAll(cleanup, { timeout: 30_000 });", LITERAL],
  ["bt.afterEach(cleanup, 1_000);", LITERAL],
  ["beforeEach(() => {}, { timeout: 1_000 });", LITERAL],
  ["aroundEach((run) => run(), 1_000);", LITERAL],
  ["aroundAll((run) => run(), 1_000);", LITERAL],
  ["test(", undefined],
  ['  "the number on its own line",', undefined],
  ["  () => {},", undefined],
  ["  40_000,", LITERAL],
  [");", undefined],
  ['describe("a block declaring the name", () => {', undefined],
  ["  const CAP = 5;", undefined],
  ['  test("the nearest binding", () => {}, CAP);', LITERAL],
  ["});", undefined],
  ['describe("a block shadowing the name with a cap", () => {', undefined],
  ["  const CAP = STORE_CAP;", undefined],
  ['  test("the nearest binding", () => {}, CAP);', undefined],
  ["});", undefined],
  ['describe("a block destructuring the name", () => {', undefined],
  ["  const { CAP } = { CAP: 9 };", undefined],
  ['  test("a destructured shadow", () => {}, CAP);', undefined],
  ["});", undefined],
  ["function install(CAP: number): void {", undefined],
  ['  test("a parameter shadowing the name", () => {}, CAP);', undefined],
  ["}", undefined],
  ["install(STORE_CAP);", undefined],
];

// What the scale reaches, and the numbers that are no test timeout.
const SCALED_ROWS: readonly PlantedRow[] = [
  [BUN_TEST, undefined],
  [CAPS, undefined],
  ["const NAMED = scaled(30_000);", undefined],
  ["setDefaultTimeout(STORE_CAP);", undefined],
  ['test("a scaled call", () => {}, scaled(30_000));', undefined],
  ['test("a cap", () => {}, STORE_CAP);', undefined],
  ['test("a multiple of a cap", () => {}, 3 * STORE_CAP);', undefined],
  ['test("a name declared to a scaled call", () => {}, NAMED);', undefined],
  ['test("options with a cap", () => {}, { timeout: STORE_CAP, retry: 2 });', undefined],
  ['test("options without a timeout", () => {}, { retry: 2 });', undefined],
  ['test.each([[1, 2]])("a table of numbers", () => {}, STORE_CAP);', undefined],
  ['test.extend("attempts", 3);', undefined],
  ["test.extend({}).override({ attempts: 3 });", undefined],
  ["test.describe(23, () => {});", undefined],
  ["afterAll(() => {}, STORE_CAP);", undefined],
  ['test("numbers that are no timeout", async () => {', undefined],
  ["  setInterval(() => {}, 1);", undefined],
  ['  Bun.spawn(["sh"], { timeout: 200 });', undefined],
  ["  await expect.poll(() => 1, { timeout: 500 }).toBe(1);", undefined],
  ["});", undefined],
];

// The exemption biome reads, and the two it does not: an empty reason, and a comment above the call.
const EXEMPTED_ROWS: readonly PlantedRow[] = [
  [BUN_TEST, undefined],
  ['test("exempted with its reason", () => {', undefined],
  [
    "  // biome-ignore lint/plugin/noLiteralTimeout: the test must time out, the number is the stimulus",
    undefined,
  ],
  ["}, 20);", undefined],
  ['test("an empty reason", () => {', undefined],
  ["  // biome-ignore lint/plugin/noLiteralTimeout:", undefined],
  ["}, 20);", LITERAL],
  ["// biome-ignore lint/plugin/noLiteralTimeout: above the call, not the number", undefined],
  ['test("the comment above the call", () => {', undefined],
  ["  return;", undefined],
  ["}, 20);", LITERAL],
];

// A file whose default is a cap, with a literal per-test argument that beats it.
const DEFAULTED_ROWS: readonly PlantedRow[] = [
  [BUN_TEST, undefined],
  [CAPS, undefined],
  ["setDefaultTimeout(STORE_CAP);", undefined],
  ['test("under the default", () => {});', undefined],
  ['test("a literal beats the default", () => {}, 30_000);', LITERAL],
];

// The same spellings outside tests/, where the rule does not reach.
const OUTSIDE_ROWS: readonly PlantedRow[] = [
  ["const CAP = 30_000;", undefined],
  ["setDefaultTimeout(60_000);", undefined],
  ['test("a literal outside tests", () => {}, 30_000);', undefined],
  ['test("a name outside tests", () => {}, CAP);', undefined],
];

const MODULES: Readonly<Record<string, readonly PlantedRow[]>> = {
  "tests/literal.test.ts": LITERAL_ROWS,
  "tests/scaled.test.ts": SCALED_ROWS,
  "tests/exempted.test.ts": EXEMPTED_ROWS,
  "tests/defaulted.test.ts": DEFAULTED_ROWS,
  "src/outside.ts": OUTSIDE_ROWS,
};

/** The diagnostic with this plugin's category spelled by its message, the other categories as they are. */
function byPlugin(entry: BiomeDiagnostic): BiomeDiagnostic {
  if (entry.category !== PLUGIN || !entry.message.includes(POINTER)) return entry;
  // The message is read by whoever hits the rule: it must name the repair beside the exemption.
  expect(entry.message).toContain(REPAIR);

  return { ...entry, category: LITERAL };
}

test("biome refuses a bare number in a registration's timeout slot under tests/, reads the exemption with its reason alone, and names nothing else", () => {
  const files = mapValues(MODULES, (rows) => plantedSource(rows));
  const expected = Object.entries(MODULES)
    .flatMap(([module, rows]) => expectedNamed(module, rows))
    .sort(byLine);

  const diagnostics = lintPlanted(files, "verbatim-literal-timeout-guard-").map(byPlugin);
  // A plugin that errored reports under `plugin` with no pointer in its message; none may remain, or a control passes vacuously.
  expect(diagnostics.filter((entry) => entry.category === PLUGIN)).toEqual([]);
  expect(namedErrors(diagnostics, [LITERAL])).toEqual(expected);
});
