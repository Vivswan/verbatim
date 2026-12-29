// The one thing the unit tier cannot pin: that the codex on this machine's PATH answers `--version` in the form
// the launcher parses. Skipped, with the reason, only where PATH has no codex at all; an installed codex that
// answers badly fails here, which is what the test exists to catch.
import { expect, test } from "bun:test";
import which from "which";
import { launch } from "../../../../src/harnesses/codex/launch/launch.ts";

const onPath = await which("codex", { nothrow: true });

test.skipIf(onPath === null)(
  "the installed codex reports a version in the x.y.z form (skipped: no codex on PATH)",
  async () => {
    const installed = await launch.binary();

    expect(onPath).not.toBeNull();
    expect(installed?.path).toBe(String(onPath));
    expect(installed?.version).toMatch(/^\d+\.\d+\.\d+$/);
  },
);
