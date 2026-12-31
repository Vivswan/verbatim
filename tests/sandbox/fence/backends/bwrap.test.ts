// The bwrap argv is the fence. A tmpfs missing or after the binds, a needed tree left under the fresh entry, the
// bundle bound anywhere but where the program is started from, the tree bound anywhere but the claim, or the
// program started outside it would run the harness in the wrong tree while the network control still passed.
import { expect, setDefaultTimeout, test } from "bun:test";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import type { RootPlan } from "../../../../src/sandbox/fence/select/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
// The bundle every table carries, where the program is started from under a plan.
const MOUNTS = {
  writable: [],
  readOnly: [],
  configured: [],
  bundle: { from: "/opt/verbatim", at: "/tmp/s/package" },
};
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
    { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim", readOnly: false },
    { from: "/opt/node/bin", at: "/home/user/bin", readOnly: true },
    { from: "/home/example/other", at: "/home/example/other", readOnly: true },
  ],
  scratch: "/tmp/s/stage",
};

test("bwrap binds the host's tree through, drops every capability, and starts the program in its cwd", () => {
  expect(
    bwrap.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  ).toEqual([...THROUGH, "--chdir", "/tmp/s/workspace", "--", process.execPath, SCRIPT, ...ARGS]);
});

// `--dev /dev` is a fresh tmpfs, so a configured path under it vanishes in a run with no plan unless bound; one
// elsewhere stands in the host's tree bound through.
test("with no plan, a configured path under the fresh /dev is bound read-only at its spelling, one elsewhere is left to the host's tree", () => {
  const configured = [
    { from: "/dev/shm/example/compact.md", at: "/dev/shm/example/compact.md" },
    { from: "/home/example/other", at: "/home/example/other" },
  ];

  expect(
    bwrap.wrap({
      script: SCRIPT,
      args: ARGS,
      cwd: "/tmp/s/workspace",
      mounts: { ...MOUNTS, configured },
    }),
  ).toEqual([
    ...THROUGH,
    "--ro-bind",
    "/dev/shm/example/compact.md",
    "/dev/shm/example/compact.md",
    "--chdir",
    "/tmp/s/workspace",
    "--",
    process.execPath,
    SCRIPT,
    ...ARGS,
  ]);
});

test("with a plan: the entry a fresh tmpfs, the trees bound back under it by mode, a PATH link from its target, a configured path at its spelling, the bundle read-only, the tree at the cwd, the program started there from the bundle", () => {
  const argv = bwrap.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/home/example/project",
    plan: PLAN,
    mounts: MOUNTS,
  });

  expect(argv).toEqual([
    ...THROUGH,
    "--tmpfs",
    "/home",
    "--bind",
    "/home/user/.cache/verbatim",
    "/home/user/.cache/verbatim",
    "--ro-bind",
    "/opt/node/bin",
    "/home/user/bin",
    "--ro-bind",
    "/home/example/other",
    "/home/example/other",
    "--ro-bind",
    "/opt/verbatim",
    "/tmp/s/package",
    "--bind",
    "/tmp/s/workspace",
    "/home/example/project",
    "--chdir",
    "/home/example/project",
    "--",
    process.execPath,
    "/tmp/s/package/src/sandbox/process/inside.ts",
    ...ARGS,
  ]);
});
