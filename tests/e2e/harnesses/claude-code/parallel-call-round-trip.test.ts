// The writer's links for a parallel call's results are proven by a file the real binary wrote: the probe's two-call
// turn run inside the fence, the session read with the plug-in's reader and written back with its writer, every
// file of it byte for byte the harness's (GAPS store-fields). The binary is the pin's, resolved as the release tier
// resolves it: tests/e2e/helpers/tier.ts settles the subject, the pin's binary and the fence before the proof
// registers, so the probe never runs outside a fence (the npm launcher's `claude --version` runs on the host), and
// a binary the tier cannot have skips or fails by its rule.
import { expect, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { runProbe } from "../../../../src/profile/probe/runner/run.ts";
import { PROBE_MODEL } from "../../../../src/profile/store/records.ts";
import { pickFence } from "../../../../src/sandbox/fence/select/pick.ts";
import {
  profile,
  withScratch,
  writeUnder,
} from "../../../harnesses/claude-code/harness/fixtures.ts";
import { CHILD_CAP, scaled } from "../../../helpers/host/constants.ts";
import { openingSuite } from "../../helpers/cross.ts";
import { tierProof } from "../../helpers/tier.ts";

setDefaultTimeout(CHILD_CAP);

const TIMEOUT_MS = scaled(10 * 60 * 1000);

const NAME =
  "to(from(s)) on the session the pinned Claude Code binary writes for the probe's two-call turn gives every file back byte for byte";
await tierProof(harness, NAME, TIMEOUT_MS, async ({ fence, binary }) => {
  const suite = openingSuite(harness, PROBE_MODEL);
  // The proof is of a parallel call: the segment scripts a reply of two calls, else the probe moved under it.
  expect(suite.steps.some((step) => step.type === "model" && step.tool_calls.length > 1)).toBe(
    true,
  );

  await using sandboxes = new AsyncDisposableStack();
  const capture = await runProbe(suite, {
    plugin: harness,
    binary,
    model: PROBE_MODEL,
    fence: await pickFence(fence, () => {}),
    sandboxes,
  });
  const read = await readSession(capture.files.paths[0] ?? "");

  await withScratch(async (home) => {
    const written = await writeUnder(read, profile(), {
      home,
      userHome: home,
      workspace: capture.workspace,
      tree: capture.workspace,
    });
    const files = capture.files.paths.map((path) => relative(capture.home, path));
    expect(written.paths.map((path) => relative(home, path))).toEqual(files);
    for (const file of files) {
      expect(readFileSync(join(home, file), "utf8").split("\n")).toEqual(
        readFileSync(join(capture.home, file), "utf8").split("\n"),
      );
    }
  });
});
