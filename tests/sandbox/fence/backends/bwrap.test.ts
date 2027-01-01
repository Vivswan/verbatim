// The bwrap argv is the fence. A tmpfs missing or after the binds, a needed tree left under a fresh entry, the
// host's /tmp left through (a harness spelling it itself would write on the host), the bundle bound anywhere but
// where the program is started from, the tree bound anywhere but the claim, or the program started outside it
// would run the harness in the wrong tree while the network control still passed.
import { expect, setDefaultTimeout, test } from "bun:test";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import type { RootPlan } from "../../../../src/sandbox/fence/select/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { onPath } from "../../../helpers/host/env.ts";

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
// A PATH with nothing under /tmp, so a no-plan table holds the mounts a test names alone.
const PLAIN_PATH = "/usr/bin";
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
const COVERED = ["--tmpfs", "/tmp"];
const PLAN: RootPlan = {
  tree: "/tmp/s/workspace",
  entry: "/home",
  rebind: [
    { from: "/tmp/s", at: "/tmp/s", readOnly: false },
    { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim", readOnly: false },
    { from: "/opt/node/bin", at: "/home/user/bin", readOnly: true },
    { from: "/home/example/other", at: "/home/example/other", readOnly: true },
  ],
  scratch: "/tmp/s/stage",
};
const PLACED = [
  "--bind",
  "/tmp/s",
  "/tmp/s",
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
];
const STARTED = ["--", process.execPath, "/tmp/s/package/src/sandbox/process/inside.ts", ...ARGS];

test("bwrap binds the host's tree through, covers /tmp, drops every capability, and starts the program in its cwd", async () => {
  const argv = await onPath(PLAIN_PATH, async () =>
    bwrap.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  );

  expect(argv).toEqual([
    ...THROUGH,
    ...COVERED,
    "--chdir",
    "/tmp/s/workspace",
    "--",
    process.execPath,
    SCRIPT,
    ...ARGS,
  ]);
});

// `--dev /dev` and the cover over /tmp are fresh, so a tree the run needs or a configured path under either
// vanishes in a run with no plan unless bound; one elsewhere stands in the host's tree bound through.
test("with no plan, the temp root under /tmp is bound back written and a configured path under the fresh /dev read-only at its spelling; one elsewhere is left to the host's tree", async () => {
  const configured = [
    { from: "/dev/shm/example/compact.md", at: "/dev/shm/example/compact.md" },
    { from: "/home/example/other", at: "/home/example/other" },
  ];
  const argv = await onPath(PLAIN_PATH, async () =>
    bwrap.wrap({
      script: SCRIPT,
      args: ARGS,
      cwd: "/tmp/s/workspace",
      mounts: { ...MOUNTS, writable: ["/tmp/s"], configured },
    }),
  );

  expect(argv).toEqual([
    ...THROUGH,
    ...COVERED,
    "--bind",
    "/tmp/s",
    "/tmp/s",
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

test("with a plan: the entry a fresh tmpfs, then /tmp, the trees bound back under both by mode, a PATH link from its target, a configured path at its spelling, the bundle read-only, the tree at the cwd, the program started there from the bundle", () => {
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
    ...COVERED,
    ...PLACED,
    "/home/example/project",
    "--chdir",
    "/home/example/project",
    ...STARTED,
  ]);
});

// A claim under /tmp is the temp cover itself, so one tmpfs covers it rather than two.
test("with a plan whose entry is /tmp, one tmpfs covers it", () => {
  const argv = bwrap.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/tmp/example/project",
    plan: { ...PLAN, entry: "/tmp" },
    mounts: MOUNTS,
  });

  expect(argv).toEqual([
    ...THROUGH,
    ...COVERED,
    ...PLACED,
    "/tmp/example/project",
    "--chdir",
    "/tmp/example/project",
    ...STARTED,
  ]);
});
