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
import type { ESTree } from "rolldown/utils";
import { TEST_FILES } from "../../../scripts/run_tests.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";
import { syntaxOf } from "../../helpers/lint/syntax.ts";

// The parser runs in this process over every test file; the control lays a tree.
setDefaultTimeout(STORE_CAP);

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

// Fixture members registering nothing at their own call, as biome/no_literal_timeout.ts reads them. Each returns
// the test (extend a new one, override and scoped the same one: bun-types' test.d.ts), which a top-level const may
// bind under a name of its own (https://bun.com/docs/test/writing-tests, under Fixtures).
const FIXTURES = new Set(["extend", "override", "scoped"]);

/** The names a file's top level binds to a fixture's returned test, each to the registration it extends. */
type Bound = ReadonlyMap<string, string>;

/** Every test file under `root`'s tests folder as bun discovers it, relative to `root`, both tiers. */
function testFiles(root: string): string[] {
  return [...TEST_FILES.scanSync({ cwd: join(root, TESTS) })]
    .map((file) => `${TESTS}/${file}`)
    .sort();
}

/** The known name a call's callee spells: bare, a name of `bound`, as a member (`bt.test`), or behind a modifier's call or a template tag (`test.each(rows)(...)`, `test.each\`...\`(...)`, `test.extend({})(...)`); nothing for a fixture call itself. */
function knownName(callee: ESTree.Expression, atCall: boolean, bound: Bound): string | undefined {
  if (callee.type === "Identifier") {
    return bound.get(callee.name) ?? (KNOWN.has(callee.name) ? callee.name : undefined);
  }
  if (callee.type === "CallExpression") return knownName(callee.callee, false, bound);
  if (callee.type === "TaggedTemplateExpression") return knownName(callee.tag, false, bound);
  if (callee.type !== "MemberExpression" || callee.computed) return undefined;
  if (callee.property.type !== "Identifier") return undefined;

  const member = callee.property.name;
  if (KNOWN.has(member)) return member;
  if (atCall && FIXTURES.has(member)) return undefined;

  return knownName(callee.object, false, bound);
}

/** Binds into `bound` each name `statement` declares, exported or not, to a fixture member's returned test (`test.extend(...)`, a bound name's `.override(...)`), with the registration it extends; a later declarator reads an earlier one. */
function bindFixtures(
  statement: ESTree.Statement | ESTree.Directive,
  bound: Map<string, string>,
): void {
  const declaration =
    statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
  if (declaration?.type !== "VariableDeclaration") return;

  for (const { id, init } of declaration.declarations) {
    if (id.type !== "Identifier" || init?.type !== "CallExpression") continue;

    const callee = init.callee;
    if (callee.type !== "MemberExpression" || callee.computed) continue;
    if (callee.property.type !== "Identifier" || !FIXTURES.has(callee.property.name)) continue;

    const registration = knownName(callee.object, false, bound);
    if (registration !== undefined && REGISTRATIONS.has(registration)) {
      bound.set(id.name, registration);
    }
  }
}

/** Whether the top level of `program` calls setDefaultTimeout before it registers a test, a describe block, or a hook, through a name bound to a fixture's returned test too. */
function declaresDefault(program: ESTree.Program): boolean {
  const bound = new Map<string, string>();
  for (const statement of program.body) {
    bindFixtures(statement, bound);
    if (statement.type !== "ExpressionStatement") continue;
    if (statement.expression.type !== "CallExpression") continue;

    const name = knownName(statement.expression.callee, true, bound);
    if (name === DECLARATION) return true;
    if (name !== undefined) return false;
  }

  return false;
}

/** The files of `files` under `root` whose top level sets no default cap before its first registration. */
function undeclared(root: string, files: readonly string[]): string[] {
  return files.filter((file) => !declaresDefault(syntaxOf(join(root, file)).program));
}

test("every test file under tests/ sets its default cap at its top level, before its first registration", () => {
  expect(undeclared(REPO_ROOT, testFiles(REPO_ROOT))).toEqual([]);
});

// Each passing and each named form under a scratch root, the release tier among the named, and a fixture's
// returned test under a name of its own on both sides, a chained second declarator and an exported binding among
// the named.
test("the control: a planted file is named when its top level sets no default before its first registration, in either tier", () => {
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
    [`${here}/bound.test.ts`]: [
      'import { it, setDefaultTimeout } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'const withUser = it.extend({ user: "sample" });',
      'withUser.override({ user: "other" });',
      "setDefaultTimeout(STORE_CAP);",
      'withUser("capped through the bound fixture", ({ user }) => console.log(user));',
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
    [`${here}/after-bound.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'const withUser = test.extend({ user: "sample" });',
      'withUser("registered under the default", ({ user }) => console.log(user));',
      "setDefaultTimeout(STORE_CAP);",
    ].join("\n"),
    [`${here}/after-chained.test.ts`]: [
      'import { it, setDefaultTimeout } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'const withUser = it.extend({ user: "sample" }), withOther = withUser.override({ user: "other" });',
      'withOther("registered under the default", ({ user }) => console.log(user));',
      "setDefaultTimeout(STORE_CAP);",
    ].join("\n"),
    [`${here}/after-exported.test.ts`]: [
      'import { setDefaultTimeout, test } from "bun:test";',
      'import { STORE_CAP } from "../../helpers/host/constants.ts";',
      'export const withUser = test.extend({ user: "sample" });',
      'withUser("registered under the default", ({ user }) => console.log(user));',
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

  expect(undeclared(scratch.path, testFiles(scratch.path))).toEqual([
    "tests/e2e/helpers/release.test.ts",
    `${here}/after-bound.test.ts`,
    `${here}/after-chained.test.ts`,
    `${here}/after-each.test.ts`,
    `${here}/after-exported.test.ts`,
    `${here}/after-table.test.ts`,
    `${here}/after.test.ts`,
    `${here}/late.test.ts`,
    `${here}/none.test.ts`,
  ]);
});
