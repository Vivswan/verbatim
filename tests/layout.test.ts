// Two drifts nothing else catches. The unit tier is rooted at tests/ (bunfig.toml), so a test written under src/
// would be skipped silently, never run, while tests/ stopped being the one place a module's tests live. And a folder
// added under src/ with no mirror under tests/ would ship untested without a check noticing.
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { TEST_FILES } from "../scripts/run_tests.ts";
import { pathsUnder } from "./shared/paths_under.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SRC = join(REPO_ROOT, "src");
const TESTS = join(REPO_ROOT, "tests");

test("no file bun would run as a test sits under src/", () => {
  expect([...TEST_FILES.scanSync({ cwd: SRC })].sort()).toEqual([]);
});

test("every folder under src/ has a mirror folder under tests/", () => {
  const unmirrored = pathsUnder(SRC, (entry) => entry.isDirectory()).filter(
    (folder) => statSync(join(TESTS, folder), { throwIfNoEntry: false })?.isDirectory() !== true,
  );

  expect(unmirrored).toEqual([]);
});
