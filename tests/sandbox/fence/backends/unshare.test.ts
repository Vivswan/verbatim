// The unshare argv is the fence. Without a plan it is the user and network namespaces alone; with one it opens the
// mount namespace too and hands the prelude the entry, the tree, the claim, the scratch, and the counted rebinds
// before the program, in the order the prelude reads them.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PLACE_THEN_EXEC, unshare } from "../../../../src/sandbox/fence/backends/unshare.ts";
import type { RootPlan } from "../../../../src/sandbox/fence/select/records.ts";

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
const NO_MOUNTS = () => ({ writable: [], readOnly: [] });
const PLAN: RootPlan = {
  tree: "/tmp/s/workspace",
  entry: "/home",
  rebind: [
    { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim" },
    { from: "/opt/node/bin", at: "/home/user/bin" },
  ],
  scratch: "/tmp/s/stage",
};

test("unshare opens the user and network namespaces, raises loopback, and starts the program", () => {
  expect(
    unshare.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: NO_MOUNTS }),
  ).toEqual([
    "unshare",
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "sh",
    "-c",
    'ip link set lo up && exec "$0" "$@"',
    process.execPath,
    SCRIPT,
    ...ARGS,
  ]);
});

test("with a plan: the mount namespace too, the prelude given the entry, the tree, the claim, the scratch, and the counted rebinds as source and path pairs before the program", () => {
  const argv = unshare.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/home/example/project",
    plan: PLAN,
    mounts: NO_MOUNTS,
  });

  expect(argv).toEqual([
    "unshare",
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "--mount",
    "--propagation",
    "unchanged",
    "sh",
    "-c",
    PLACE_THEN_EXEC,
    process.execPath,
    "/home",
    "/tmp/s/workspace",
    "/home/example/project",
    "/tmp/s/stage",
    "2",
    "/home/user/.cache/verbatim",
    "/home/user/.cache/verbatim",
    "/opt/node/bin",
    "/home/user/bin",
    SCRIPT,
    ...ARGS,
  ]);
});

// The prelude itself, run by the host's sh with the mount tools stubbed to log their name, the directory they ran
// in, and their arguments: what the shell does with the counted rebind pairs (the tenth and later are the ones a
// `$10` would misread), the order of the mounts, the two moves of the cwd (into the stage, then onto the claim),
// and what becomes of the stage are facts of the script, not of the argv. The stubs mount nothing, so the run pins
// the order and the branch the kernel needs, not their effect: a stage still a mount point once the cwd is on the
// claim is detached and removed, and one that will not detach stops the run; a stage no longer a mount point (a
// claim under the temp root's own entry covered it, and the rebound root holds an empty copy) is left as it is,
// since no path inside reaches the mount and an `rmdir` of that copy would fail as busy, which the stubs cannot
// show. mountpoint exits 32 for a directory that is no mount point and 0 for one that is.
interface Prelude {
  readonly status: number | null;
  readonly log: string[];
  readonly root: string;
  readonly entry: string;
  readonly tree: string;
  readonly at: string;
  readonly stage: string;
  readonly rebinds: readonly { readonly from: string; readonly at: string }[];
  /** Whether the stage directory still stood when the prelude ended; the scratch goes with the run. */
  readonly stageLeft: boolean;
}

function runPrelude(mountpointExit: number, umountExit: number, count: number): Prelude {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prelude-test-"));
  const root = scratch.path;
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  const stub = (tool: string, exit = 0): void => {
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\necho "${tool} @$PWD $*" >> "$PRELUDE_LOG"\nexit ${exit}\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  };
  stub("mount");
  stub("ip");
  stub("unshare");
  stub("mountpoint", mountpointExit);
  stub("umount", umountExit);
  const entry = join(root, "entry");
  const tree = join(root, "tree");
  const at = join(entry, "example", "project");
  const stage = join(root, "stage");
  mkdirSync(entry);
  mkdirSync(tree);
  const rebinds = Array.from({ length: count }, (_, i) => ({
    from: join(root, "real", `r${i + 1}`),
    at: join(entry, `r${i + 1}`),
  }));
  const argv = [
    "-c",
    PLACE_THEN_EXEC,
    "/opt/node",
    entry,
    tree,
    at,
    stage,
    String(count),
    ...rebinds.flatMap((rebind) => [rebind.from, rebind.at]),
    "/opt/verbatim/inside.ts",
    "in.json",
  ];
  const result = spawnSync("sh", argv, {
    cwd: root,
    env: { PATH: [bin, "/usr/bin", "/bin"].join(delimiter), PRELUDE_LOG: log },
    encoding: "utf8",
  });
  const lines = existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
  const stageLeft = existsSync(stage);

  return { status: result.status, log: lines, root, entry, tree, at, stage, rebinds, stageLeft };
}

const PRELUDE_RUN =
  "the prelude stages the root, covers the entry from inside the stage, binds every counted pair through the stage in order, the eleventh included, " +
  "binds the tree at the claim, moves onto the claim, detaches and removes a stage still a mount point, raises loopback, and execs the program there";

test(PRELUDE_RUN, () => {
  const run = runPrelude(0, 0, 11);
  const { root, entry, tree, at, stage } = run;

  expect(run.status).toBe(0);
  expect(run.log).toEqual([
    `mount @${root} --rbind / ${stage}`,
    `mount @${stage} -t tmpfs tmpfs ${entry}`,
    ...run.rebinds.map((rebind) => `mount @${stage} --rbind .${rebind.from} ${rebind.at}`),
    `mount @${stage} --rbind .${tree} ${at}`,
    `mountpoint @${at} -q ${stage}`,
    `umount @${at} -l ${stage}`,
    `ip @${at} link set lo up`,
    `unshare @${at} --user --map-current-user /opt/node /opt/verbatim/inside.ts in.json`,
  ]);
  expect(run.stageLeft).toBe(false);
});

test("a stage no longer a mount point is left as it is; one that will not detach stops the run before loopback and the program", () => {
  const covered = runPrelude(32, 0, 1);
  expect(covered.status).toBe(0);
  expect(covered.log.slice(-3)).toEqual([
    `mountpoint @${covered.at} -q ${covered.stage}`,
    `ip @${covered.at} link set lo up`,
    `unshare @${covered.at} --user --map-current-user /opt/node /opt/verbatim/inside.ts in.json`,
  ]);
  expect(covered.stageLeft).toBe(true);

  const stuck = runPrelude(0, 1, 1);
  expect(stuck.status).toBe(1);
  expect(stuck.log.at(-1)).toBe(`umount @${stuck.at} -l ${stuck.stage}`);
});
