// Refuses a run that skipped scripts/run_tests.ts: a bare `bun test` inherits the developer's real HOME, and a test
// that writes a harness home would land in it. The second check is the launcher's own proof that HOME moved.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";

if (process.env.VERBATIM_TEST_LAUNCHER !== "1") {
  throw new Error(
    "tests run only through `bun run test` (scripts/run_tests.ts), never bare `bun test`",
  );
}

const home = realpathSync(process.env.HOME ?? "");
const scratchRoot = realpathSync(tmpdir());
if (!home.startsWith(scratchRoot + sep)) {
  throw new Error(`the test launcher must point HOME under ${scratchRoot}; it is ${home}`);
}
