// Refuses a run that skipped scripts/run_tests.ts, since a bare `bun test` keeps the caller's own HOME; starts
// every test from the run's own TMPDIR and cache, whatever the test before it left them at; and names on stderr a
// child still there as its case's cap nears.
import { afterEach, aroundEach } from "bun:test";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import { nameChildrenAtCap, underCase } from "./child.ts";
import { launcherFoldersBack } from "./env.ts";
// The cap module reads VERBATIM_TEST_CAP_SCALE at load, so an invalid value refuses the whole run here, before any
// file's tests, the files that set no cap included.
import "./constants.ts";

if (process.env.VERBATIM_TEST_LAUNCHER !== "1") {
  throw new Error(
    "tests run only through `bun run test` (scripts/run_tests.ts), never bare `bun test`",
  );
}

const home = realpathSync(process.env.HOME ?? "");
const temp = realpathSync(tmpdir());
if (!temp.startsWith(home + sep)) {
  throw new Error(
    `the test launcher must point the temp directory inside HOME ${home}; it is ${temp}`,
  );
}

// A test killed at its timeout while holding a folder scope leaves its variable at that folder until its late disposal.
afterEach(() => {
  launcherFoldersBack();
});

// Every spawn of the run, held to the cap of the case under way: bun's own line at the cap names no child.
nameChildrenAtCap();
aroundEach((runTest, context) => underCase(context.task, runTest));

const tier = process.env.VERBATIM_TEST_TIER;
if (tier !== "unit" && tier !== "release") {
  throw new Error(
    `the test launcher must name the tier as unit or release; it is ${JSON.stringify(tier)}`,
  );
}

if (tier === "unit") {
  const { HARNESSES } = await import("../../../src/harnesses/contract/harness/registry.ts");
  for (const plugin of HARNESSES) {
    if (plugin.name === "example") continue;
    const reached = await plugin.launch
      .binary()
      .then((found) => found?.path)
      .catch((error: unknown) => `a binary whose version line failed to parse (${String(error)})`);
    if (reached !== undefined) {
      throw new Error(
        `the unit tier can reach ${plugin.name}: ${reached}; a unit test must never run a harness, ` +
          "so the launcher's PATH is wrong (scripts/run_tests.ts, UNIT_TOOLS) or the run skipped it",
      );
    }
  }
}
