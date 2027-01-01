// Every test file under tests/ sets its default cap at its top level through setDefaultTimeout, so no test runs under
// bun's 5 s default: a store-only case beside build cases in one file timed out at it on a loaded runner while its
// neighbours ran under their caps. Presence is the rule, not a list of the files doing slow work, since a list of
// the helpers that lay, spawn, or serve misses the next one; the argument is biome's (no_literal_timeout).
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

/** Every test file under `root`'s tests folder as bun discovers it, relative to `root`, both tiers. */
function testFiles(root: string): string[] {
  return [...TEST_FILES.scanSync({ cwd: join(root, TESTS) })]
    .map((file) => `${TESTS}/${file}`)
    .sort();
}

/** The name a call's callee spells: a bare identifier, or the member of any object. */
function calleeName(callee: Node): string | undefined {
  if (isIdentifier(callee)) return callee.text;
  if (isPropertyAccessExpression(callee) && isIdentifier(callee.name)) return callee.name.text;

  return undefined;
}

/** Whether a top-level statement of `sourceFile` calls setDefaultTimeout. */
function declaresDefault(sourceFile: SourceFile): boolean {
  return sourceFile.statements.some(
    (statement) =>
      isExpressionStatement(statement) &&
      isCallExpression(statement.expression) &&
      calleeName(statement.expression.expression) === DECLARATION,
  );
}

/** The files of `files` under `root` whose top level sets no default cap. */
async function undeclared(root: string, files: readonly string[]): Promise<string[]> {
  await using api = new API({ cwd: root });
  const found: string[] = [];
  for (const file of files) {
    await using retained = await api.createSourceFileFromFile(join(root, file));
    if (!declaresDefault(retained.sourceFile)) found.push(file);
  }

  return found;
}

test("every test file under tests/ sets its default cap at its top level", async () => {
  expect(await undeclared(REPO_ROOT, testFiles(REPO_ROOT))).toEqual([]);
});

// Each form under a scratch root: the call bare and through the bun:test namespace, which pass; no call; a call
// inside a test body, which runs after the file's tests are collected and so sets no default of the file; and a
// file of the release tier, which the rule reaches like the unit tier's.
test("the control: a planted file is named when its top level sets no default, in either tier", async () => {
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
    "tests/e2e/helpers/release.test.ts": [
      'import { test } from "bun:test";',
      'test("uncapped in the release tier", () => {});',
    ].join("\n"),
  });

  expect(await undeclared(scratch.path, testFiles(scratch.path))).toEqual([
    "tests/e2e/helpers/release.test.ts",
    `${here}/late.test.ts`,
    `${here}/none.test.ts`,
  ]);
});
