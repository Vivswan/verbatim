// An external fact: how Claude Code 2.1.353 names its shell in the environment piece (GAPS `shell`). The cases
// are hand-authored and exercise each branch of the reading: the override where it is there and where it is not,
// the login shell, the default, the login-shell note, and each settings file's env block over the process's variable.

import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellLine } from "../../../../src/harnesses/claude-code/launch/shell.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { settingsPlacement, withScratch } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const INPUTS = {
  workspace: "/tmp/probe/work",
  userHome: "/tmp/probe",
  temp: "/tmp/example-temp",
  model: "probe-model",
  date: "2026-12-30",
};

// A bin directory under the placement's tree holding an executable bash, zsh and fish, a zsh without the executable
// bit under `plain/`, and a directory named zsh under `dir/`, so an override's presence is the test's own fact:
// `<bin>` in a case's value is that directory, and `<bin>` as PATH is the directory on PATH alone.
const BIN = "<bin>";

const CASES: readonly [name: string, env: Record<string, string>, line: string][] = [
  ["no variable set", {}, "zsh"],
  ["SHELL naming bash", { SHELL: "/bin/bash" }, "bash"],
  ["SHELL naming zsh", { SHELL: "/bin/zsh" }, "zsh"],
  ["SHELL naming fish", { SHELL: `${BIN}/fish` }, "zsh (login shell: fish)"],
  ["SHELL naming sh", { SHELL: "/bin/sh" }, "zsh (login shell: sh)"],
  ["SHELL naming a bash that is not there", { SHELL: "/nonexistent/bash" }, "bash"],
  ["SHELL a bare program name", { SHELL: "bash" }, "bash"],
  ["SHELL empty", { SHELL: "" }, "zsh"],
  ["the override naming a bash that is there", { CLAUDE_CODE_SHELL: `${BIN}/bash` }, "bash"],
  [
    "the override naming a bash that is there, over a zsh login shell",
    { SHELL: "/bin/zsh", CLAUDE_CODE_SHELL: `${BIN}/bash` },
    "bash (login shell: zsh)",
  ],
  [
    "the override naming a zsh that is not there, beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "/nonexistent/zsh" },
    "bash",
  ],
  [
    "the override naming a zsh that is not there, no login shell",
    { CLAUDE_CODE_SHELL: "/nonexistent/zsh" },
    "zsh",
  ],
  ["the override a program name on PATH", { PATH: BIN, CLAUDE_CODE_SHELL: "bash" }, "bash"],
  [
    "the override a program name off PATH, beside a zsh login shell",
    { PATH: "/nonexistent", SHELL: "/bin/zsh", CLAUDE_CODE_SHELL: "bash" },
    "zsh",
  ],
  [
    "the override a zsh without the executable bit, beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: `${BIN}/plain/zsh` },
    "bash",
  ],
  [
    "the override a directory named zsh, beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: `${BIN}/dir/zsh` },
    "bash",
  ],
  [
    "the override a relative path to the tree's executable zsh, beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "./bin/zsh" },
    "bash",
  ],
  [
    "the override a ~ path, beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "~/bin/zsh" },
    "bash",
  ],
  [
    "the override naming an executable fish, no login shell",
    { CLAUDE_CODE_SHELL: `${BIN}/fish` },
    "zsh",
  ],
  [
    "the override naming an executable fish beside a bash login shell",
    { SHELL: "/bin/bash", CLAUDE_CODE_SHELL: `${BIN}/fish` },
    "bash",
  ],
];

function binWith(tree: string, ...names: readonly string[]): string {
  const bin = join(tree, "bin");
  mkdirSync(join(bin, "plain"), { recursive: true });
  mkdirSync(join(bin, "dir", "zsh"), { recursive: true });
  for (const name of names) {
    writeFileSync(join(bin, name), "");
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(bin, "plain", "zsh"), "");

  return bin;
}

test.each(CASES)("%s", async (_name, env, line) => {
  await withScratch((scratch) => {
    const { placement } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "bash", "zsh", "fish");
    const placed = Object.fromEntries(
      Object.entries(env).map(([name, value]) => [name, value.replaceAll(BIN, bin)]),
    );

    expect(shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env: placed })).toBe(
      line,
    );
  });
});

test("a settings file's env block sets either variable over the process's, a later file over an earlier one with both present, each of the three files read", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "bash", "zsh");
    const bash = join(bin, "bash");
    const zsh = join(bin, "zsh");
    const line = (env: Record<string, string>): string =>
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env });

    set(files.user, { env: { CLAUDE_CODE_SHELL: bash } });
    expect(line({})).toBe("bash");
    expect(line({ CLAUDE_CODE_SHELL: zsh })).toBe("bash");
    expect(line({ SHELL: "/bin/zsh" })).toBe("bash (login shell: zsh)");
    set(files.user, { env: { SHELL: "/bin/bash" } });
    expect(line({})).toBe("bash");
    expect(line({ SHELL: "/bin/zsh" })).toBe("bash");
    set(files.user, undefined);
    set(files.project, { env: { CLAUDE_CODE_SHELL: bash } });
    expect(line({})).toBe("bash");
    set(files.project, { env: { SHELL: "/bin/bash" } });
    expect(line({})).toBe("bash");
    set(files.project, undefined);
    set(files.local, { env: { CLAUDE_CODE_SHELL: bash } });
    expect(line({})).toBe("bash");
    set(files.user, { env: { CLAUDE_CODE_SHELL: zsh } });
    set(files.project, { env: { CLAUDE_CODE_SHELL: bash } });
    set(files.local, undefined);
    expect(line({})).toBe("bash");
    set(files.local, { env: { CLAUDE_CODE_SHELL: zsh } });
    expect(line({ SHELL: "/bin/bash" })).toBe("zsh (login shell: bash)");
    set(files.project, { env: { CLAUDE_CODE_SHELL: zsh } });
    set(files.local, { env: { CLAUDE_CODE_SHELL: bash } });
    expect(line({})).toBe("bash");
  });
});

test("a bare override is found on a settings file's env.PATH before the process's PATH", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "zsh");
    const line = (env: Record<string, string>): string =>
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env });

    expect(line({ PATH: "/nonexistent", SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "zsh" })).toBe(
      "bash",
    );
    set(files.user, { env: { PATH: bin } });
    expect(line({ PATH: "/nonexistent", SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "zsh" })).toBe(
      "zsh (login shell: bash)",
    );
  });
});
