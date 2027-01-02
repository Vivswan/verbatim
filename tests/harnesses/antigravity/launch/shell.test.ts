// An external fact: the shell agy names in the run_command tool's description (GAPS `shell`). On Linux the word is
// bash whatever SHELL names or none, so a build or a derive under a zsh login shell reads bash as agy prints it; off
// Linux the reading is the login shell's name, unmeasured. The cases are hand-authored over each SHELL the fenced
// measurement set.

import { expect, setDefaultTimeout, test } from "bun:test";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { shellWord } from "../../../../src/harnesses/antigravity/launch/shell.ts";
import { rulesOf, slotValues } from "../../../../src/profile/measure/slots.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const INPUTS = {
  workspace: "/tmp/probe/work",
  tree: "/tmp/probe/work",
  home: "/tmp/probe/home",
  userHome: "/tmp/probe",
  temp: "/tmp/probe/temp",
  model: "probe-model",
  date: "2026-12-30",
};

// Every SHELL the measurement set: bash and zsh each at a path that stands and one that does not, sh and fish, the
// empty string, and SHELL unset.
const LINUX_CASES: readonly [name: string, env: Record<string, string>][] = [
  ["SHELL naming bash", { SHELL: "/bin/bash" }],
  ["SHELL naming sh", { SHELL: "/bin/sh" }],
  ["SHELL naming a zsh that is not there", { SHELL: "/usr/local/bin/zsh" }],
  ["SHELL naming a zsh that is there", { SHELL: "/usr/bin/zsh" }],
  ["SHELL naming a bash that is not there", { SHELL: "/nonexistent/bash" }],
  ["SHELL naming fish", { SHELL: "/usr/bin/fish" }],
  ["SHELL unset", {}],
  ["SHELL empty", { SHELL: "" }],
];

test.each(LINUX_CASES)("on Linux the word is bash under %s", (_name, env) => {
  expect(shellWord({ ...INPUTS, env }, "linux")).toBe("bash");
});

test("off Linux the word is the login shell's name from SHELL, none where it is unset or empty", () => {
  expect(shellWord({ ...INPUTS, env: { SHELL: "/bin/zsh" } }, "darwin")).toBe("zsh");
  expect(shellWord({ ...INPUTS, env: { SHELL: "/bin/bash" } }, "darwin")).toBe("bash");
  expect(shellWord({ ...INPUTS, env: {} }, "darwin")).toBeUndefined();
  expect(shellWord({ ...INPUTS, env: { SHELL: "" } }, "darwin")).toBeUndefined();
  expect(shellWord({ ...INPUTS, env: { SHELL: "/bin/zsh" } }, "win32")).toBe("zsh");
});

// The plug-in's declared rule is the one the fenced reading and the derive apply through rulesOf, so a Linux host
// whose login shell is zsh values the slot as agy prints it; the shared rule, the control, reads zsh there.
test.skipIf(process.platform !== "linux")(
  "the plug-in's shell rule values the slot bash on a Linux host with a zsh login shell, where the shared rule reads zsh",
  () => {
    const inputs = { ...INPUTS, env: { SHELL: "/usr/local/bin/zsh" } };

    expect(slotValues(inputs, rulesOf(harness)).shell).toBe("bash");
    expect(slotValues(inputs).shell).toBe("zsh");
  },
);
