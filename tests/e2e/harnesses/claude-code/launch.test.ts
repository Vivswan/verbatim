// The installed binary itself: where a `claude` is on PATH, the plug-in finds it and reads the version it reports.
// Nothing in the unit tier runs a real harness, so this is the one place a wrong search or a changed version line
// would show.
import { expect, test } from "bun:test";
import { binary } from "../../../../src/harnesses/claude-code/launch/launch.ts";

const onPath = Bun.which("claude");

test.skipIf(onPath === null)(
  "binary() reports the installed claude and its version (skipped: no claude on PATH)",
  async () => {
    const installed = await binary();
    expect(installed?.path).toBe(onPath ?? "");
    expect(installed?.version).toMatch(/^\d+\.\d+\.\d+/);
  },
);
