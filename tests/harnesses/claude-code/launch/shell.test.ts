// An external fact: how Claude Code names its shell in the environment piece (GAPS `shell`). The cases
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

// The default zsh is the fixture's executable one, through the seam, so the cases read the same on a machine
// without /bin/zsh.
test.each(CASES)("%s", async (_name, env, line) => {
  await withScratch((scratch) => {
    const { placement } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "bash", "zsh", "fish");
    const placed = Object.fromEntries(
      Object.entries(env).map(([name, value]) => [name, value.replaceAll(BIN, bin)]),
    );
    const inputs = { ...INPUTS, home: placement.home, tree: placement.tree, env: placed };

    expect(shellLine(inputs, join(bin, "zsh"))).toBe(line);
  });
});

test("a settings file's env block sets either variable over the process's, a later file over an earlier one with both present, each of the three files read", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "bash", "zsh");
    const bash = join(bin, "bash");
    const zsh = join(bin, "zsh");
    const line = (env: Record<string, string>): string =>
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env }, zsh);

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
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env }, join(bin, "zsh"));

    expect(line({ PATH: "/nonexistent", SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "zsh" })).toBe(
      "bash",
    );
    set(files.user, { env: { PATH: bin } });
    expect(line({ PATH: "/nonexistent", SHELL: "/bin/bash", CLAUDE_CODE_SHELL: "zsh" })).toBe(
      "zsh (login shell: bash)",
    );
  });
});

// An empty PATH entry is not the harness's working directory: a bare override on a PATH of one empty entry beside
// a bash at the tree's root fell back to zsh, where a relative entry naming the tree's `bin` found it (two fenced
// checks at 2.1.358 under bwrap, GAPS `shell`).
test("a bare override finds nothing through an empty PATH entry, and the tree's bash through a relative one", async () => {
  await withScratch((scratch) => {
    const { placement } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "bash", "zsh");
    writeFileSync(join(placement.tree, "bash"), "");
    chmodSync(join(placement.tree, "bash"), 0o755);
    const line = (env: Record<string, string>): string =>
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env }, join(bin, "zsh"));

    expect(line({ PATH: ":/nonexistent", SHELL: "/usr/bin/fish", CLAUDE_CODE_SHELL: "bash" })).toBe(
      "zsh (login shell: fish)",
    );
    expect(line({ PATH: "bin", SHELL: "/usr/bin/fish", CLAUDE_CODE_SHELL: "bash" })).toBe(
      "bash (login shell: fish)",
    );
  });
});

// The shell with no zsh: the container fence's image, which has none, drew bash with SHELL unset, `bash (login
// shell: zsh)` under SHELL=/usr/bin/zsh, and `bash (login shell: fish)` under a fish login shell at 2.1.358, a zsh
// on the settings file's env.PATH changing nothing. The test names a zsh path that is not there, since the
// machine's own /bin/zsh cannot be removed.
test("where no zsh stands at the harness's path the line reads bash, a zsh or fish login shell noted after it, and zsh where one does", async () => {
  await withScratch((scratch) => {
    const { placement, files, set } = settingsPlacement(scratch);
    const bin = binWith(placement.tree, "zsh");
    const line = (env: Record<string, string>, zshAt: string): string =>
      shellLine({ ...INPUTS, home: placement.home, tree: placement.tree, env }, zshAt);

    expect(line({}, join(bin, "zsh"))).toBe("zsh");
    expect(line({}, join(bin, "nonexistent", "zsh"))).toBe("bash");
    expect(line({ SHELL: "/usr/bin/fish" }, join(bin, "nonexistent", "zsh"))).toBe(
      "bash (login shell: fish)",
    );
    expect(line({ SHELL: "/usr/bin/zsh" }, join(bin, "nonexistent", "zsh"))).toBe(
      "bash (login shell: zsh)",
    );
    set(files.user, { env: { PATH: bin } });
    expect(line({ SHELL: "/usr/bin/fish" }, join(bin, "nonexistent", "zsh"))).toBe(
      "bash (login shell: fish)",
    );
  });
});
