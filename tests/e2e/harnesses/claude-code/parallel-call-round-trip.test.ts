// The writer's links for a parallel call's results are proven by a file the real binary wrote: the probe's two-call
// turn run inside the fence, the session read with the plug-in's reader and written back with its writer, every
// file of it byte for byte the harness's (GAPS store-fields). The binary is the pin's, resolved as the release tier
// resolves it (tests/e2e/release/harness.test.ts reads the same four variables: VERBATIM_E2E_HARNESS for the job's
// subject, VERBATIM_E2E_BINARIES for the fetched binaries, VERBATIM_E2E_ISOLATE for the fence, CI for how a binary
// the tier cannot have is judged).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createCommand } from "commander";
import { isolateOption } from "../../../../src/cli/app/util.ts";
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
import { pinsOf } from "../../../helpers/repo/pins.ts";
import { disposition, resolveBinary, unfetchedTest } from "../../helpers/binary.ts";
import { openingSuite } from "../../helpers/cross.ts";

const PINS_FILE = resolve(import.meta.dir, "..", "..", "release", "pins.json");
const CI = process.env.CI === "true";
const SUBJECT = process.env.VERBATIM_E2E_HARNESS;
const ISOLATE = createCommand()
  .exitOverride()
  .addOption(isolateOption("the run").env("VERBATIM_E2E_ISOLATE"))
  .parse([], { from: "user" })
  .opts().isolate;
const BINARIES =
  process.env.VERBATIM_E2E_BINARIES || join(process.env.HOME ?? "", "e2e", "binaries");
const TIMEOUT_MS = scaled(10 * 60 * 1000);

const PIN = pinsOf(readFileSync(PINS_FILE, "utf8")).find((pin) => pin.plugin.name === harness.name);
if (PIN === undefined) throw new Error(`${PINS_FILE} does not pin ${harness.name}`);

const TITLE = printHarnessRef({ name: PIN.plugin.name, version: PIN.version });
// Another harness's job (the variable names it) resolves no binary here and runs nothing.
const RESOLVED =
  SUBJECT === undefined || SUBJECT === "" || SUBJECT === harness.name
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

      await fetchForFence(ISOLATE, () => {});
      await using sandboxes = new AsyncDisposableStack();
      const capture = await runProbe(suite, {
        plugin: harness,
        binary: RESOLVED.binary,
        model: PROBE_MODEL,
        fence: await pickFence(ISOLATE, () => {}),
        sandboxes,
      });
      const read = await readSession(capture.files.paths[0] ?? "");

      await withScratch(async (home) => {
        const written = await writeUnder(read, profile(), {
          home,
          osHome: home,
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
