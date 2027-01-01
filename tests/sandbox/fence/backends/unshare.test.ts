// The unshare argv is the fence. Without a plan it is the user and network namespaces alone; with one it opens the
// mount namespace too and hands the prelude the entry, the tree, the claim, the scratch, the temp directory to
// cover (none where the entry is it), and the counted rebinds, each with its mode, the bundle the last of them
// read-only, before the program, started from the bundle, in the order the prelude reads them.
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import which from "which";
import { PLACE_THEN_EXEC, unshare } from "../../../../src/sandbox/fence/backends/unshare.ts";
import { TEMP_ENTRY } from "../../../../src/sandbox/fence/select/plan.ts";
import { CONTROL_FAILED, type RootPlan } from "../../../../src/sandbox/fence/select/records.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
// The bundle every table carries, where the program is started from under a plan.
const MOUNTS = {
  writable: [],
  readOnly: [],
  configured: [],
  bundle: { from: "/opt/verbatim", at: "/tmp/s/package" },
};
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

test("unshare opens the user and network namespaces, raises loopback, and starts the program", () => {
  expect(
    unshare.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  ).toEqual([
    "unshare",
    "--user",
    "--map-current-user",
    "--keep-caps",
    "--net",
    "sh",
    "-c",
    `ip link set lo up || exit ${CONTROL_FAILED}; exec "$0" "$@"`,
    process.execPath,
    SCRIPT,
    ...ARGS,
  ]);
});

test("with a plan: the mount namespace too, the prelude given the entry, the tree, the claim, the scratch, the temp cover, and the counted rebinds as source, path and mode triples, the bundle last, read-only; a claim under /tmp gets no second one", () => {
  const program = { script: SCRIPT, args: ARGS, cwd: "/home/example/project", mounts: MOUNTS };
  const argv = unshare.wrap({ ...program, plan: PLAN });
  const underTemp = unshare.wrap({
    ...program,
    cwd: "/tmp/example/project",
    plan: { ...PLAN, entry: "/tmp" },
  });

  expect(underTemp.slice(12, 17)).toEqual([
    "/tmp",
    "/tmp/s/workspace",
    "/tmp/example/project",
    "/tmp/s/stage",
    "",
  ]);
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
    "/tmp",
    "4",
    "/home/user/.cache/verbatim",
    "/home/user/.cache/verbatim",
    "rw",
    "/opt/node/bin",
    "/home/user/bin",
    "ro",
    "/home/example/other",
    "/home/example/other",
    "ro",
    "/opt/verbatim",
    "/tmp/s/package",
    "ro",
    "/tmp/s/package/src/sandbox/process/inside.ts",
    ...ARGS,
  ]);
});

// The prelude itself, run by the host's sh with the mount tools stubbed to log their name, the directory they ran
// in, and their arguments: what the shell does with the counted rebind triples (the tenth and later are the ones a
// `$10` would misread), a read-only one's mount option, the order of the mounts (the temp cover after the entry's,
// or none where the entry is it), the two moves of the cwd (into the stage, then onto the claim), a file already
// standing at a mount point left as it is (a configured file under a tree bound before it would be truncated
// through that tree), and what becomes of the stage are facts of the script, not of the argv. The stubs mount
// nothing, so the run pins the order and the branch the kernel needs: a stage still a mount point once the cwd is
// on the claim is detached and removed, one that will not detach stops the run, and one no longer a mount point (a
// tmpfs covered the temp root's own entry) is left as it is, since no path inside reaches the mount. mountpoint
// exits 32 for a directory that is no mount point, 0 for one that is, 1 when it could not look.
//
// The stubs' bin is PATH's one directory, and a copy of it stands where the stage would show it, as the bound root
// shows the host's; the mount stub hides the bin at the temp cover and brings it back at the bin's own rebind, as
// the tmpfs and the rebind do to a PATH directory under /tmp, so a prelude finding its programs through PATH in
// between fails at the next mkdir, exit 70.
interface Prelude {
  readonly status: number | null;
  readonly stderr: string;
  readonly log: string[];
  readonly root: string;
  readonly entry: string;
  readonly tree: string;
  readonly at: string;
  readonly stage: string;
  readonly rebinds: readonly {
    readonly from: string;
    readonly at: string;
    readonly readOnly: boolean;
  }[];
  /** Whether the stage directory still stood when the prelude ended; the scratch goes with the run. */
  readonly stageLeft: boolean;
  /** What the first rebind's mount point held when the prelude ended, where the run wrote a file there before it. */
  readonly standing: string | undefined;
  /** Whether the last counted rebind's mount point, a file, stood when the prelude ended. */
  readonly lastMade: boolean;
}

// What the mount stub hides and restores the bin with: the runtime running this test, by its own path, since the
// bin is hidden while the cover stands and the unit tier's PATH holds no mv or rm.
const RENAME = `"${process.execPath}" -e "require('node:fs').renameSync(...process.argv.slice(-2))"`;
const REMOVE = `"${process.execPath}" -e "require('node:fs').rmSync(process.argv.at(-1), { recursive: true })"`;

interface PreludeRun {
  readonly mountpointExit?: number;
  readonly umountExit?: number;
  readonly mountExit?: number;
  readonly ipExit?: number;
  readonly count?: number;
  /** The temp directory the prelude covers after the entry; empty where the entry is it. */
  readonly temp?: string;
  /** A program left out of the stubs' bin, so the prelude cannot find it. */
  readonly without?: string;
  /** A file written at the first rebind's mount point before the prelude runs. */
  readonly standing?: string;
}

function runPrelude(run: PreludeRun): Prelude {
  const {
    mountpointExit = 0,
    umountExit = 0,
    mountExit = 0,
    ipExit = 0,
    count = 1,
    temp = TEMP_ENTRY,
    without,
    standing,
  } = run;
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prelude-test-"));
  const root = scratch.path;
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  // The mount stub hides the bin at the temp cover and restores it at the bin's rebind, the read-only one, where
  // a cover hid it; the umount stub takes the bin's copy out of the stage, as detaching the bound root empties the
  // stage directory.
  const acting: Record<string, string> = {
    mount: [
      'case "$*" in',
      `  "-t tmpfs tmpfs $PRELUDE_COVER") [ -z "$PRELUDE_COVER" ] || ${RENAME} "$PRELUDE_BIN" "$PRELUDE_BIN.hidden" ;;`,
      `  "--rbind -o ro=recursive .$PRELUDE_BIN $PRELUDE_BIN") [ ! -d "$PRELUDE_BIN.hidden" ] || { ${REMOVE} "$PRELUDE_BIN" && ${RENAME} "$PRELUDE_BIN.hidden" "$PRELUDE_BIN"; } ;;`,
      "esac",
      "",
    ].join("\n"),
    umount: `[ "$*" = "-l $PRELUDE_STAGE" ] && ${REMOVE} "$PRELUDE_STAGE/$PRELUDE_TOP"\n`,
  };
  const stub = (tool: string, exit = 0): void => {
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\necho "${tool} @$PWD $*" >> "$PRELUDE_LOG"\n${acting[tool] ?? ""}exit ${exit}\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  };
  const stubs: [tool: string, exit: number][] = [
    ["mount", mountExit],
    ["ip", ipExit],
    ["unshare", 0],
    ["mountpoint", mountpointExit],
    ["umount", umountExit],
  ];
  for (const [tool, exit] of stubs) {
    if (tool !== without) stub(tool, exit);
  }
  // The host's own mkdir, dirname, and rmdir beside the stubs, so the bin is the whole PATH and a program left
  // out is not found; the host's mount tools never run here.
  for (const program of ["mkdir", "dirname", "rmdir"]) {
    const found = which.sync(program, { nothrow: true });
    if (found === null) throw new Error(`${program} is not on PATH, so the prelude cannot be run`);

    symlinkSync(found, join(bin, program));
  }
  const entry = join(root, "entry");
  const tree = join(root, "tree");
  const at = join(entry, "example", "project");
  const stage = join(root, "stage");
  mkdirSync(entry);
  mkdirSync(tree);
  // The bin as the stage shows it: a copy at the bin's own path under the stage, which the rebound root would hold.
  cpSync(bin, join(stage, bin), { recursive: true });
  // The counted rebinds are writable but the last, a file each since every source is missing; the bin's own
  // rebind follows them, read-only, as a searched PATH directory under /tmp is.
  const counted = Array.from({ length: count }, (_, i) => ({
    from: join(root, "real", `r${i + 1}`),
    at: join(entry, `r${i + 1}`),
    readOnly: i === count - 1,
  }));
  const rebinds = [...counted, { from: bin, at: bin, readOnly: true }];
  if (standing !== undefined) writeFileSync(join(entry, "r1"), standing);
  const argv = [
    "-c",
    PLACE_THEN_EXEC,
    "/opt/node",
    entry,
    tree,
    at,
    stage,
    temp,
    String(rebinds.length),
    ...rebinds.flatMap((rebind) => [rebind.from, rebind.at, rebind.readOnly ? "ro" : "rw"]),
    "/opt/verbatim/inside.ts",
    "in.json",
  ];
  const sh = which.sync("sh", { nothrow: true });
  if (sh === null) throw new Error("sh is not on PATH, so the prelude cannot be run");

  const result = spawnSync(sh, argv, {
    cwd: root,
    env: {
      PATH: bin,
      PRELUDE_LOG: log,
      PRELUDE_BIN: bin,
      PRELUDE_COVER: temp,
      PRELUDE_STAGE: stage,
      PRELUDE_TOP: bin.split(sep)[1] ?? "",
    },
    encoding: "utf8",
  });
  const lines = existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
  const stageLeft = existsSync(stage);
  const first = join(entry, "r1");
  const lastMade = existsSync(join(entry, `r${count}`));

  return {
    status: result.status,
    stderr: result.stderr,
    log: lines,
    root,
    entry,
    tree,
    at,
    stage,
    rebinds,
    stageLeft,
    standing: existsSync(first) ? readFileSync(first, "utf8") : undefined,
    lastMade,
  };
}

const PRELUDE_RUN =
  "the prelude stages the root, covers the entry from inside the stage and the temp directory after it, binds every counted triple through the stage in order, " +
  "the eleventh included and a read-only one recursively then remounted read-only plain, finds its programs through the stage while PATH's directory is hidden, " +
  "leaves a file already standing at a mount point as it is, binds the tree at the claim, moves onto the claim, detaches and removes a stage still a mount point, raises loopback, and execs the program there";

test(PRELUDE_RUN, () => {
  const run = runPrelude({ count: 11, standing: "kept\n" });
  const { root, entry, tree, at, stage } = run;

  expect(run.status).toBe(0);
  expect(run.log).toEqual([
    `mount @${root} --rbind / ${stage}`,
    `mount @${stage} -t tmpfs tmpfs ${entry}`,
    `mount @${stage} -t tmpfs tmpfs ${TEMP_ENTRY}`,
    ...run.rebinds.flatMap((rebind) =>
      rebind.readOnly
        ? [
            `mount @${stage} --rbind -o ro=recursive .${rebind.from} ${rebind.at}`,
            `mount @${stage} -o remount,bind,ro ${rebind.at}`,
          ]
        : [`mount @${stage} --rbind .${rebind.from} ${rebind.at}`],
    ),
    `mount @${stage} --rbind .${tree} ${at}`,
    `mountpoint @${at} -q ${stage}`,
    `umount @${at} -l ${stage}`,
    `ip @${at} link set lo up`,
    `unshare @${at} --user --map-current-user /opt/node /opt/verbatim/inside.ts in.json`,
  ]);
  expect(run.standing).toBe("kept\n");
  expect(run.lastMade).toBe(true);
  expect(run.stageLeft).toBe(false);
});

test("a claim under /tmp covers the entry once; a stage no longer a mount point is left as it is, and one that will not detach, or one mountpoint cannot look at, stops the run before loopback and the program", () => {
  const covered = runPrelude({ mountpointExit: 32, temp: "" });
  expect(covered.status).toBe(0);
  expect(covered.log.filter((line) => line.includes("-t tmpfs"))).toEqual([
    `mount @${covered.stage} -t tmpfs tmpfs ${covered.entry}`,
  ]);
  expect(covered.log.slice(-3)).toEqual([
    `mountpoint @${covered.at} -q ${covered.stage}`,
    `ip @${covered.at} link set lo up`,
    `unshare @${covered.at} --user --map-current-user /opt/node /opt/verbatim/inside.ts in.json`,
  ]);
  expect(covered.stageLeft).toBe(true);

  const stuck = runPrelude({ umountExit: 1 });
  expect(stuck.status).toBe(CONTROL_FAILED);
  expect(stuck.log.at(-1)).toBe(`umount @${stuck.at} -l ${stuck.stage}`);

  const unlooked = runPrelude({ mountpointExit: 1 });
  expect(unlooked.status).toBe(CONTROL_FAILED);
  expect(unlooked.log.at(-1)).toBe(`mountpoint @${unlooked.at} -q ${unlooked.stage}`);
});

// What the prelude exits with is what the pick reads: a mount the kernel refused keeps mount's 32, any other
// failure of mount is the prelude's own, and a program it cannot find is 127 named on stderr before any step runs.
test("the prelude's exit names the failing step, and the backend reads it: mount's 32 passes through as refused, mount's other failures and ip's are the prelude's own, broken, and a missing program is 127 by name before any mount, absent", () => {
  const refused = runPrelude({ mountExit: 32 });
  expect(refused.status).toBe(32);
  expect(refused.log).toEqual([`mount @${refused.root} --rbind / ${refused.stage}`]);
  expect(unshare.exited(32)).toBe("refused");

  const odd = runPrelude({ mountExit: 1 });
  expect(odd.status).toBe(CONTROL_FAILED);
  expect(odd.log).toEqual([`mount @${odd.root} --rbind / ${odd.stage}`]);

  const loopbackDown = runPrelude({ ipExit: 2 });
  expect(loopbackDown.status).toBe(CONTROL_FAILED);
  expect(loopbackDown.log.at(-1)).toBe(`ip @${loopbackDown.at} link set lo up`);
  expect(unshare.exited(CONTROL_FAILED)).toBe("broken");

  const missing = runPrelude({ without: "mount" });
  expect(missing.status).toBe(127);
  expect(missing.stderr).toBe("mount: not found\n");
  expect(missing.log).toEqual([]);
  expect(unshare.exited(127)).toBe("absent");
});
