// Every test file under tests/ sets its default cap at its top level through setDefaultTimeout, before its first
// registration, so no test runs under bun's 5 s default: a store-only case beside build cases in one file timed out
// at it on a loaded runner while its neighbours ran under their caps. Presence is the rule, not a list of the files
// doing slow work, since a list of the helpers that lay, spawn, or serve misses the next one; the argument is
// biome's (no_literal_timeout).
//
// bun binds the default to each test and hook as it is registered, and a describe block registers its tests as it
// runs, so a call after the first registration caps nothing before it. Measured on bun 1.5.0: a test registered
// before the call ran under the 5 s default, one registered after under the value. bun's reference says only that
// the call sets the default for all tests in the current file (https://bun.com/reference/bun/test/setDefaultTimeout).
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import {
  isCallExpression,
  isExpressionStatement,
  isIdentifier,
  isPropertyAccessExpression,
  isTaggedTemplateExpression,
} from "typescript/ast/is";
import { API } from "typescript/async";
import { TEST_FILES } from "../../../scripts/run_tests.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

// The parser is the installed typescript's own process, which reads every test file; the control lays a tree.
setDefaultTimeout(CHILD_CAP);

// Three levels up: this file sits in tests/lint/repository/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The folder under a root that holds both tiers' test files.
const TESTS = "tests";

// The call that sets a file's default cap, bare or as a member of the bun:test namespace.
const DECLARATION = "setDefaultTimeout";

// bun-types 1.5.0's registrations of what runs, each taking its cap as it is made.
const REGISTRATIONS: ReadonlySet<string> = new Set([
  "test",
  "it",
  "describe",
  "beforeAll",
  "beforeEach",
  "afterAll",
  "afterEach",
  "aroundAll",
  "aroundEach",
]);

// The names a statement is read by: the registrations and the setter.
const KNOWN = new Set([DECLARATION, ...REGISTRATIONS]);

// Fixture members registering nothing at their own call, as biome/no_literal_timeout.ts reads them.
const FIXTURES = new Set(["extend", "override", "scoped"]);

/** Every test file under `root`'s tests folder as bun discovers it, relative to `root`, both tiers. */
function testFiles(root: string): string[] {
  return [...TEST_FILES.scanSync({ cwd: join(root, TESTS) })]
    .map((file) => `${TESTS}/${file}`)
    .sort();
}

/** The known name a call's callee spells: bare, as a member (`bt.test`), or behind a modifier's call or a template tag (`test.each(rows)(...)`, `test.each\`...\`(...)`, `test.extend({})(...)`); nothing for a fixture call itself. */
function knownName(callee: Node, atCall: boolean): string | undefined {
  if (isIdentifier(callee)) return KNOWN.has(callee.text) ? callee.text : undefined;
  if (isCallExpression(callee)) return knownName(callee.expression, false);
  if (isTaggedTemplateExpression(callee)) return knownName(callee.tag, false);
  if (!isPropertyAccessExpression(callee) || !isIdentifier(callee.name)) return undefined;

  const member = callee.name.text;
  if (KNOWN.has(member)) return member;
  if (atCall && FIXTURES.has(member)) return undefined;

  return knownName(callee.expression, false);
}

/** Whether the top level of `sourceFile` calls setDefaultTimeout before it registers a test, a describe block, or a hook. */
function declaresDefault(sourceFile: SourceFile): boolean {
  for (const statement of sourceFile.statements) {
    if (!isExpressionStatement(statement) || !isCallExpression(statement.expression)) continue;

    const name = knownName(statement.expression.expression, true);
    if (name === DECLARATION) return true;
    if (name !== undefined) return false;
  }

  return false;
}

/** The files of `files` under `root` whose top level sets no default cap before its first registration. */
async function undeclared(root: string, files: readonly string[]): Promise<string[]> {
  await using api = new API({ cwd: root });
  const found: string[] = [];
  for (const file of files) {
    await using retained = await api.createSourceFileFromFile(join(root, file));
    if (!declaresDefault(retained.sourceFile)) found.push(file);
  }

  return found;
}

test("every test file under tests/ sets its default cap at its top level, before its first registration", async () => {
  expect(await undeclared(REPO_ROOT, testFiles(REPO_ROOT))).toEqual([]);
});

// Each passing and each named form under a scratch root, the release tier among the named.
test("the control: a planted file is named when its top level sets no default before its first registration, in either tier", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-test-caps-"));
  const here = "tests/lint/repository";
  layUnder(scratch.path, {
    [`${here}/bare.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      "setDefaultTimeout(STORE_CAP);",
      'test("capped", () => {});',
    ].join("\n"),
    [`${here}/member.test.ts`]: [
      'import * as bt from "bun:test";',
      'import { CHILD_CAP } from "../../helpers/host/constants.ts";',
      "bt.setDefaultTimeout(CHILD_CAP);",
      'bt.test("capped", () => {});',
    ].join("\n"),
    [`${here}/fixture.test.ts`]: [
      'import { setDefaultTimeout, test as base } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      "const test = base.extend({ attempts: 1 });",
      "test.override({ attempts: 3 });",
      "setDefaultTimeout(STORE_CAP);",
      'test("capped behind the fixture", () => {});',
    ].join("\n"),
    [`${here}/none.test.ts`]: [
      'import { test } from "bun:test";',
      'test("uncapped", () => {});',
    ].join("\n"),
    [`${here}/late.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'test("capped too late", () => {',
      "  setDefaultTimeout(STORE_CAP);",
      "});",
    ].join("\n"),
    [`${here}/after.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'test("registered under the default", () => {});',
      "setDefaultTimeout(STORE_CAP);",
      'test("capped", () => {});',
    ].join("\n"),
    [`${here}/after-each.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'test.each([[1]])("registered under the default %d", () => {});',
      "setDefaultTimeout(STORE_CAP);",
    ].join("\n"),
    [`${here}/after-table.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      `test.each\`\n  a    | b\n  \${1} | \${2}\n\`("registered under the default $a", () => {});`,
      "setDefaultTimeout(STORE_CAP);",
    ].join("\n"),
    "tests/e2e/helpers/release.test.ts": [
      'import { test } from "bun:test";',
      'test("uncapped in the release tier", () => {});',
    ].join("\n"),
  });

  expect(await undeclared(scratch.path, testFiles(scratch.path))).toEqual([
    "tests/e2e/helpers/release.test.ts",
    `${here}/after-each.test.ts`,
    `${here}/after-table.test.ts`,
    `${here}/after.test.ts`,
    `${here}/late.test.ts`,
    `${here}/none.test.ts`,
  ]);
});
