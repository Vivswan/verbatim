// The inner program is what the outer process reads a result file from: a failure that escaped as a throw instead
// of a result would leave the outer with "no result" and no reason, which is the fence's own failure mode.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInside } from "../../../src/sandbox/process/inside.ts";
import { MODEL } from "../../harnesses/example/harness/fixtures.ts";

test("an unknown harness comes back as a failure result with its reason, never a throw", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-inside-test-"));
  const home = join(scratch.path, "home");

  const result = await runInside({
    harness: "no-such-harness",
    binary: { path: "/nowhere", version: "0" },
    model: MODEL,
    fence: "none",
    paths: {
      root: scratch.path,
      osHome: home,
      home,
      configDir: join(home, ".config"),
      workspace: join(scratch.path, "workspace"),
    },
    logDirectory: join(scratch.path, "recorder"),
    env: {},
    run: { turn: { type: "user", text: "hi" }, sessionId: "s", turns: [] },
  });

  expect(result).toEqual({
    outcome: "refused",
    os: result.os,
    failure: "no harness named no-such-harness",
  });
  expect(result.os).not.toBe("");
});
