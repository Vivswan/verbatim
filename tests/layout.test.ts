// Two drifts nothing else catches. The unit tier is rooted at tests/ (bunfig.toml), so a test written under src/
// would be skipped silently, never run, while tests/ stopped being the one place a module's tests live. And a folder
// added under src/ with no mirror under tests/ would ship untested without a check noticing.
import { expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SRC = join(REPO_ROOT, "src");
const TESTS = join(REPO_ROOT, "tests");
// Every name bun's test discovery treats as a test file.
const TEST_FILES = new Bun.Glob("**/*{.test,_test,.spec,_spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}");

function foldersUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

test("no file bun would run as a test sits under src/", () => {
  expect([...TEST_FILES.scanSync({ cwd: SRC })].sort()).toEqual([]);
});

test("every folder under src/ has a mirror folder under tests/", () => {
  const unmirrored = foldersUnder(SRC).filter(
    (folder) => statSync(join(TESTS, folder), { throwIfNoEntry: false })?.isDirectory() !== true,
  );

  expect(unmirrored).toEqual([]);
});
