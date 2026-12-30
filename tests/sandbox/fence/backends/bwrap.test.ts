// The bwrap argv is the fence. A tmpfs missing or after the binds, a needed tree left under the fresh entry, the tree
// bound anywhere but the claim, or the program started outside it would run the harness in the wrong tree while
// the network control still passed.
import { expect, test } from "bun:test";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import type { RootPlan } from "../../../../src/sandbox/fence/select/records.ts";

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
const NO_MOUNTS = () => ({ writable: [], readOnly: [] });
const THROUGH = [
  "bwrap",
  "--unshare-net",
  "--die-with-parent",
  "--cap-drop",
  "ALL",
  "--bind",
  "/",
  "/",
  "--dev",
  "/dev",
  "--proc",
  "/proc",
];
const PLAN: RootPlan = {
  tree: "/tmp/s/workspace",
  entry: "/home",
  rebind: [
    { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim" },
    { from: "/opt/node/bin", at: "/home/user/bin" },
  ],
  scratch: "/tmp/s/stage",
};

test("bwrap binds the host's tree through, drops every capability, and starts the program in its cwd", () => {
  expect(
    bwrap.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: NO_MOUNTS }),
  ).toEqual([...THROUGH, "--chdir", "/tmp/s/workspace", "--", process.execPath, SCRIPT, ...ARGS]);
});

test("with a plan: the entry a fresh tmpfs, the needed trees under it bound back, a PATH link from its target at the link's path, the tree bound at the cwd, the program started there", () => {
  const argv = bwrap.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/home/example/project",
    plan: PLAN,
    mounts: NO_MOUNTS,
  });

  expect(argv).toEqual([
    ...THROUGH,
    "--tmpfs",
    "/home",
    "--bind",
    "/home/user/.cache/verbatim",
    "/home/user/.cache/verbatim",
    "--bind",
    "/opt/node/bin",
    "/home/user/bin",
    "--bind",
    "/tmp/s/workspace",
    "/home/example/project",
    "--chdir",
    "/home/example/project",
    "--",
    process.execPath,
    SCRIPT,
    ...ARGS,
  ]);
});
