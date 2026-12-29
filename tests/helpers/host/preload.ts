// Refuses a run that skipped scripts/run_tests.ts, since a bare `bun test` keeps the developer's real HOME.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";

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

const tier = process.env.VERBATIM_TEST_TIER;
if (tier !== "unit" && tier !== "e2e") {
  throw new Error(
    `the test launcher must name the tier as unit or e2e; it is ${JSON.stringify(tier)}`,
  );
}

if (tier === "unit") {
  const { HARNESSES } = await import("../../../src/harnesses/contract/registry.ts");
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
