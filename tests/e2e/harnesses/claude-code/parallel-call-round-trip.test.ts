// The writer's links for a parallel call's results are proven by a file the real binary wrote: the probe's two-call
// turn run inside the fence, the session read with the plug-in's reader and written back with its writer, every
// file of it byte for byte the harness's (GAPS store-fields). The binary is the pin's, resolved as the release tier
// resolves it (tests/e2e/helpers/tier.ts reads the tier's variables once for every file: the job's subject, the
// fetched binaries' folder, the fence, and CI for how a binary the tier cannot have is judged).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { printHarnessRef } from "../../../../src/harnesses/contract/records.ts";
import { fetchForFence } from "../../../../src/profile/build/build.ts";
import { runProbe } from "../../../../src/profile/probe/runner/run.ts";
import { PROBE_MODEL } from "../../../../src/profile/store/records.ts";
import { pickFence } from "../../../../src/sandbox/fence/select/pick.ts";
import {
  profile,
  withScratch,
  writeUnder,
} from "../../../harnesses/claude-code/harness/fixtures.ts";
import { scaled } from "../../../helpers/host/constants.ts";
import { disposition, resolveBinary, unfetchedTest } from "../../helpers/binary.ts";
import { openingSuite } from "../../helpers/cross.ts";
import { BINARIES, CI, FENCE_CHOICE, PINS, SUBJECT } from "../../helpers/tier.ts";

const TIMEOUT_MS = scaled(10 * 60 * 1000);

const PIN = PINS.find((pin) => pin.plugin.name === harness.name);
if (PIN === undefined) throw new Error(`tests/e2e/release/pins.json does not pin ${harness.name}`);

const TITLE = printHarnessRef({ name: PIN.plugin.name, version: PIN.version });
// Another harness's job (the variable names it) resolves no binary here and runs nothing.
const RESOLVED =
  SUBJECT === undefined || SUBJECT === harness.name
    ? await resolveBinary(PIN.plugin, PIN.version, join(BINARIES, TITLE))
    : undefined;

if (RESOLVED === undefined) {
  test.skip(`${TITLE}: skipped, the run's subject is ${SUBJECT}`, () => {});
} else if ("cause" in RESOLVED) {
  unfetchedTest(TITLE, TITLE, disposition(RESOLVED, CI));
} else {
  test(
    `${TITLE}: to(from(s)) on the session the binary writes for the probe's two-call turn gives every file back byte for byte`,
    async () => {
      const suite = openingSuite(harness, PROBE_MODEL);
      // The proof is of a parallel call: the segment scripts a reply of two calls, else the probe moved under it.
      expect(suite.steps.some((step) => step.type === "model" && step.tool_calls.length > 1)).toBe(
        true,
      );

      await fetchForFence(FENCE_CHOICE, () => {});
      await using sandboxes = new AsyncDisposableStack();
      const capture = await runProbe(suite, {
        plugin: harness,
        binary: RESOLVED.binary,
        model: PROBE_MODEL,
        fence: await pickFence(FENCE_CHOICE, () => {}),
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
    },
    TIMEOUT_MS,
  );
}
