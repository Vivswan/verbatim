// The drifts nothing else catches. The unit tier is rooted at tests/ (bunfig.toml), so a test written under src/
// would be skipped silently, never run, while tests/ stopped being the one place a module's tests live. A folder
// added under src/ with no mirror under tests/ would ship untested, and a tests folder with no source behind it
// tests nothing a reader can find from the source. A folder holding both files and folders, or listing more than
// eight names, stops reading in one look. Every rule takes its roots, so the control at the end plants each drift
// in a scratch tree and sees it named.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  type Dirent,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TEST_FILES } from "../../../scripts/run_tests.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// Three levels up: this file sits in tests/lint/repository/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The tree the mirror is read from.
const SRC = join(REPO_ROOT, "src");

// The tree that mirrors it, and holds this file.
const TESTS = join(REPO_ROOT, "tests");

// The most names a folder lists before a reader stops taking it in at one look.
const CAP = 8;

// The folders of tests/ that mirror no source by design: helpers, fixtures, the lint and script tests, the release
// tier's e2e folder, and the record-shape census the plug-ins' store tests share, which sits beside the plug-ins
// it serves.
const OWN_TEST_FOLDERS = ["e2e", "fixtures", "harnesses/census", "helpers", "lint", "scripts"];

// A fixture tree lays out a harness's own home, so its shape is the harness's, not this file's.
const FIXTURES = ["fixtures"];

function under(folder: string, roots: readonly string[]): boolean {
  return roots.some((root) => folder === root || folder.startsWith(`${root}/`));
}

/** The name an entry adds to its folder's listing: `x.test.ts` counts as `x.ts`; any other entry is its own. */
function nameOf(entry: Dirent): string {
  return entry.isDirectory() ? entry.name : entry.name.replace(/\.test\.ts$/, ".ts");
}

function testFilesUnder(root: string): string[] {
  return [...TEST_FILES.scanSync({ cwd: root })].sort();
}

/** Folders under `from`, outside `skip`, with no folder at the same path under `to`. */
function unmirrored(from: string, to: string, skip: readonly string[]): string[] {
  return pathsUnder(from, (entry) => entry.isDirectory())
    .filter((folder) => !under(folder, skip))
    .filter(
      (folder) => statSync(join(to, folder), { throwIfNoEntry: false })?.isDirectory() !== true,
    );
}

/** Every folder under `root` outside `skip` with its listing, the root itself as "". */
function listings(root: string, skip: readonly string[]): [folder: string, entries: Dirent[]][] {
  return ["", ...pathsUnder(root, (entry) => entry.isDirectory())]
    .filter((folder) => !under(folder, skip))
    .map((folder) => [folder, readdirSync(join(root, folder), { withFileTypes: true })]);
}

/** Folders holding both a file and a folder. */
function mixed(root: string, skip: readonly string[]): string[] {
  return listings(root, skip)
    .filter(
      ([, entries]) => entries.some((e) => e.isDirectory()) && entries.some((e) => e.isFile()),
    )
    .map(([folder]) => folder);
}

/** Folders listing more than CAP names; the root is the first level the mirror fixes, so it is not counted. */
function wide(root: string, skip: readonly string[]): string[] {
  return listings(root, skip)
    .filter(([folder, entries]) => folder !== "" && new Set(entries.map(nameOf)).size > CAP)
    .map(([folder]) => folder);
}

function labelled(label: string, folders: readonly string[]): string[] {
  return folders.map((folder) => `${label}/${folder}`);
}

test("no file bun would run as a test sits under src/", () => {
  expect(testFilesUnder(SRC)).toEqual([]);
});

test("every folder under src/ has a mirror folder under tests/", () => {
  expect(unmirrored(SRC, TESTS, [])).toEqual([]);
});

test(`every folder under tests/ outside its own ${OWN_TEST_FOLDERS.length} mirrors a folder under src/`, () => {
  expect(unmirrored(TESTS, SRC, OWN_TEST_FOLDERS)).toEqual([]);
});

test("no folder under src/ or tests/ holds both files and folders", () => {
  expect([
    ...labelled("src", mixed(SRC, [])),
    ...labelled("tests", mixed(TESTS, FIXTURES)),
  ]).toEqual([]);
});

test(`no folder under src/ or tests/ lists more than ${CAP} names`, () => {
  expect([...labelled("src", wide(SRC, [])), ...labelled("tests", wide(TESTS, FIXTURES))]).toEqual(
    [],
  );
});

// One drift each: a test under src/, a source folder with no mirror, a tests folder with no source, a folder of
// files and folders, a ninth name (a data file sharing a module's stem). Beside them what the exemptions pass: nine
// mirrored folders under each root, a mirror of eight modules with their eight tests, a helper folder, and a fixture
// tree of files, folders, and a nine-entry folder.
function plant(root: string): void {
  const files = [
    "src/mixed/a.ts",
    "src/mixed/inner/b.ts",
    "src/mixed/stray.test.ts",
    "src/alone/a.ts",
    ...Array.from({ length: CAP }, (_, i) => `src/wide/n${i}.ts`),
    "src/wide/n0.json",
    ...Array.from({ length: CAP + 1 }, (_, i) => `src/root${i}/a.ts`),
    "tests/mixed/a.test.ts",
    "tests/mixed/inner/b.test.ts",
    ...Array.from({ length: CAP }, (_, i) => `tests/wide/n${i}.ts`),
    ...Array.from({ length: CAP }, (_, i) => `tests/wide/n${i}.test.ts`),
    ...Array.from({ length: CAP + 1 }, (_, i) => `tests/root${i}/a.test.ts`),
    "tests/orphan/a.test.ts",
    "tests/helpers/h.ts",
    "tests/fixtures/f.json",
    "tests/fixtures/deep/g.json",
    ...Array.from({ length: CAP + 1 }, (_, i) => `tests/fixtures/many/f${i}.json`),
  ];
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
}

test("the controls: each rule names the drift planted for it and nothing beside it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-layout-test-"));
  plant(scratch.path);
  const src = join(scratch.path, "src");
  const tests = join(scratch.path, "tests");

  expect(testFilesUnder(src)).toEqual(["mixed/stray.test.ts"]);
  expect(unmirrored(src, tests, [])).toEqual(["alone"]);
  expect(unmirrored(tests, src, OWN_TEST_FOLDERS)).toEqual(["orphan"]);
  expect(mixed(src, [])).toEqual(["mixed"]);
  expect(mixed(tests, FIXTURES)).toEqual(["mixed"]);
  expect(mixed(tests, [])).toEqual(["fixtures", "mixed"]);
  expect(wide(src, [])).toEqual(["wide"]);
  expect(wide(tests, FIXTURES)).toEqual([]);
  expect(wide(tests, [])).toEqual(["fixtures/many"]);
});
