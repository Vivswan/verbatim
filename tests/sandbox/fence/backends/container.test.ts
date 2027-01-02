// The image fetch is the one network step a container-fenced run may take and the fence itself never does: a pull
// of an image the runtime's store already holds (a run's many processes each reaching the registry, one refused
// pull failing a process that needed nothing), a pull through the wrong runtime, a pull that did not run the pull
// command, a failed pull passed over, or a missing runtime reported vaguely would each fail a fenced run or reach
// the registry for nothing.
import { expect, onTestFinished, setDefaultTimeout, test, vi } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchForFence } from "../../../../src/profile/build/build.ts";
import {
  CONTAINER_IMAGE,
  containers,
  fetchImage,
} from "../../../../src/sandbox/fence/backends/container.ts";
import {
  type PlannedWorkspace,
  planFor,
  treesFor,
} from "../../../../src/sandbox/fence/select/plan.ts";
import type { FenceMounts, RootPlan } from "../../../../src/sandbox/fence/select/records.ts";
import { type Collected, runCollected } from "../../../../src/sandbox/process/util.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath } from "../../../helpers/host/env.ts";
import { HOLDING, INSPECTED, LACKING, PULLED, stubRuntime } from "../select/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

const SCRIPT = "/opt/verbatim/src/sandbox/process/inside.ts";
const ARGS = ["/tmp/s/runs/1/input.json", "/tmp/s/runs/1/result.json"];
const BUNDLE = { from: "/opt/verbatim", at: "/tmp/s/package" };
const MOUNTS: FenceMounts = {
  writable: ["/tmp/s"],
  readOnly: ["/opt/harness"],
  configured: [{ from: "/home/example/other", at: "/home/example/other" }],
  bundle: BUNDLE,
};
const CLAIM = "/home/example/project";
const TREE: PlannedWorkspace = { kind: "bind", tree: "/tmp/s/workspace" };
const DOCKER = containers.find((backend) => backend.tool === "docker");
const PODMAN = containers.find((backend) => backend.tool === "podman");
const USER =
  process.getuid === undefined || process.getgid === undefined
    ? []
    : ["--user", `${process.getuid()}:${process.getgid()}`];
// The fetch tests' PATH is the stub directory alone, so a real runtime on this machine is never the one found.
// A second process's fetch through the entry every fenced run takes, the module loaded in a child of its own, which
// prints nothing when the fetch went through.
const BUILD = join(import.meta.dir, "../../../../src/profile/build/build.ts");
const FETCH = `const { fetchForFence } = await import(${JSON.stringify(BUILD)}); await fetchForFence("container", () => {});`;
const QUIET: Collected = { code: 0, stdout: "", stderr: "" };

// The plan a run over `mounts` makes for the claim, as the sandbox makes it: its rebinds are the whole table an
// image binds, so the wrapper is handed what the run hands it, never a table of the test's own.
function planned(mounts: FenceMounts, workspace: PlannedWorkspace = TREE): RootPlan {
  const plan = planFor({ at: CLAIM, workspace, root: "/tmp/s", ...treesFor("container", mounts) });
  if ("refused" in plan) throw new Error(plan.refused);

  return plan;
}

// The fetch run by another process: the module loaded in a child whose PATH is the stub directory alone, as the
// in-process calls' is, so what a second process reads of the store lands in the same stub log.
function fetchedInChild(bin: string): Promise<Collected> {
  return runCollected([process.execPath, "-e", FETCH], {
    cwd: process.cwd(),
    env: { ...process.env, PATH: bin },
  });
}

const PLAN = planned(MOUNTS);
const OVERLAY = planned(MOUNTS, { kind: "overlay", lower: "/srv/checkouts/project" });

// The image is the container's root, so a plan's rebinds are its whole table, bound as the mounts alone would be:
// the workspace at the claim and the program started in it are what the plan adds. A configured path is bound at
// its spelling, read-only, claim or none, since nothing of the host shows in the image but what is bound (one
// spelled through a link no bound tree carries is the planner's refusal, pinned in plan.test.ts); the bundle stands
// at its own path with or without a plan, and the program is started from it. The caller's SHELL reaches the
// harness as under every fence, that variable alone: the image keeps its own PATH and temp directory.
test("docker runs the program in the image with every mount at its own path, each configured path and the bundle read-only, the caller's SHELL passed, the program started from the bundle; with a plan, the tree is bound at the cwd too", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  vi.stubEnv("SHELL", "/bin/example-shell");
  onTestFinished(() => vi.unstubAllEnvs());
  const run = [
    "docker",
    "run",
    "--rm",
    "--pull=never",
    "--network",
    "none",
    ...USER,
    "--env",
    "SHELL=/bin/example-shell",
  ];
  const mounts = [
    "--mount",
    "type=bind,source=/tmp/s,target=/tmp/s",
    "--mount",
    "type=bind,source=/opt/harness,target=/opt/harness,readonly",
    "--mount",
    "type=bind,source=/home/example/other,target=/home/example/other,readonly",
    "--mount",
    "type=bind,source=/opt/verbatim,target=/tmp/s/package,readonly",
  ];
  const program = ["node", "/tmp/s/package/src/sandbox/process/inside.ts", ...ARGS];

  expect(
    DOCKER.wrap({ script: SCRIPT, args: ARGS, cwd: "/tmp/s/workspace", mounts: MOUNTS }),
  ).toEqual([...run, "--workdir", "/tmp/s/workspace", ...mounts, CONTAINER_IMAGE, ...program]);
  expect(
    DOCKER.wrap({
      script: SCRIPT,
      args: ARGS,
      cwd: "/home/example/project",
      plan: PLAN,
      mounts: MOUNTS,
    }),
  ).toEqual([
    ...run,
    "--workdir",
    "/home/example/project",
    ...mounts,
    "--mount",
    "type=bind,source=/tmp/s/workspace,target=/home/example/project",
    CONTAINER_IMAGE,
    ...program,
  ]);

  // Without a SHELL no variable is passed at all: the image's own stand.
  delete process.env.SHELL;
  const unshelled = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/tmp/s/workspace",
    mounts: MOUNTS,
  });
  expect(unshelled).not.toContain("--env");
});

// The runtimes refuse two binds at one target and would overlay the laid tree with the host's under the claim, so
// the container's binds are the plan's table: a configured path that is the claim or under it is left out, and one
// equal to a mount at its own place is that mount, read-only.
test("the container binds the plan's table: a configured path at the claim or under it is left out, one equal to a mount at its own place is one read-only bind", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const mounts: FenceMounts = {
    writable: ["/tmp/s"],
    readOnly: ["/opt/harness"],
    configured: [
      { from: "/home/example/project", at: "/home/example/project" },
      { from: "/srv/sub", at: "/home/example/project/sub" },
      { from: "/opt/harness", at: "/opt/harness" },
      { from: "/home/example/other", at: "/home/example/other" },
    ],
    bundle: BUNDLE,
  };
  const argv = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: CLAIM,
    plan: planned(mounts),
    mounts,
  });

  expect(argv.filter((_value, index) => argv[index - 1] === "--mount")).toEqual([
    "type=bind,source=/tmp/s,target=/tmp/s",
    "type=bind,source=/opt/harness,target=/opt/harness,readonly",
    "type=bind,source=/home/example/other,target=/home/example/other,readonly",
    "type=bind,source=/opt/verbatim,target=/tmp/s/package,readonly",
    "type=bind,source=/tmp/s/workspace,target=/home/example/project",
  ]);
});

// A caller's directory is shown through an overlay the daemon mounts as an anonymous local volume, since the
// runtime's seccomp and capability set refuse every mount inside the container: the lower, the written files and
// the kernel's work directory under the plan's upper on this host, the index off (its directory would be root's
// too), nothing of the image copied in above the lower, the whole option string one CSV field. In the kernel's
// option grammar a colon separates lower directories and a comma the options, and a backslash escapes either, so a
// path holding one of the three is escaped.
const VOLUME_RENDERED =
  "docker shows a caller's directory as the daemon's overlay volume at the cwd, the upper and the work directory " +
  "under the plan's upper, a colon, a comma, or a backslash in a path escaped; podman renders the same volume with " +
  "its driver's copy option";

test(VOLUME_RENDERED, () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const overlay = (plan: RootPlan, backend = DOCKER) =>
    backend.wrap({
      script: SCRIPT,
      args: ARGS,
      cwd: "/home/example/project",
      plan,
      mounts: MOUNTS,
    });

  expect(overlay(OVERLAY)).toContain(
    'type=volume,target=/home/example/project,volume-driver=local,volume-nocopy,volume-opt=type=overlay,volume-opt=device=overlay,"volume-opt=o=lowerdir=/srv/checkouts/project,upperdir=/tmp/s/overlay/upper,workdir=/tmp/s/overlay/work,index=off"',
  );
  const spelled = {
    ...OVERLAY,
    workspace: { ...OVERLAY.workspace, lower: "/srv/co:lon,com ma/back\\slash" },
  } as const;
  expect(overlay(spelled)).toContain(
    "type=volume,target=/home/example/project,volume-driver=local,volume-nocopy,volume-opt=type=overlay," +
      'volume-opt=device=overlay,"volume-opt=o=lowerdir=/srv/co\\:lon\\,com ma/back\\\\slash,' +
      'upperdir=/tmp/s/overlay/upper,workdir=/tmp/s/overlay/work,index=off"',
  );
  // A comma in a path is escaped for the kernel whatever follows it, and a quote is doubled inside the quoted CSV
  // field the runtime reads.
  const lowerAt = (lower: string) => ({ ...OVERLAY, workspace: { ...OVERLAY.workspace, lower } });
  expect(overlay(lowerAt("/srv/project,ro,archive")).join(" ")).toContain(
    "lowerdir=/srv/project\\,ro\\,archive,",
  );
  expect(overlay(lowerAt('/srv/pro"ject')).join(" ")).toContain('lowerdir=/srv/pro""ject,');
  if (PODMAN === undefined) throw new Error("no podman backend");
  expect(overlay(OVERLAY, PODMAN)).toContain(
    'type=volume,target=/home/example/project,volume-driver=local,volume-opt=nocopy=true,volume-opt=type=overlay,volume-opt=device=overlay,"volume-opt=o=lowerdir=/srv/checkouts/project,upperdir=/tmp/s/overlay/upper,workdir=/tmp/s/overlay/work,index=off"',
  );
});

// The daemon mounts the overlay from the upper and work directories, so both must stand before the run; the kernel
// makes the work directory root's, so the release removes both as root inside the image, bound at their own path,
// and a failed release names the runtime's words. A bound plan needs and leaves nothing, read after the prepare and
// again after the release: a directory the prepare made and the release removed passes the later reading alone.
test("the container prepares the overlay's two directories under the plan's upper, releases them through a root container, names a failed release by the runtime's stderr, and does neither for a bound plan", async () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const docker = DOCKER;
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-release-test-"));
  const upper = join(root.path, "overlay");
  const tree = join(root.path, "bound");
  const plan: RootPlan = {
    ...OVERLAY,
    workspace: { kind: "overlay", lower: "/srv/checkouts/project", upper },
  };

  // The bound plan's tree and scratch under the same root, so a directory made for it would show there.
  const bound: RootPlan = {
    ...PLAN,
    workspace: { kind: "bind", tree },
    scratch: join(root.path, "stage"),
  };

  mkdirSync(tree);
  stubRuntime(bin.path, "docker", { run: 0 });

  await onPath(bin.path, async () => {
    docker.prepare(plan);
    expect(readdirSync(upper).sort()).toEqual(["upper", "work"]);
    docker.release(plan);
    expect(readFileSync(join(bin.path, "docker.log"), "utf8")).toBe(
      `run --rm --pull=never --network none --mount type=bind,source=${upper},target=${upper} ${CONTAINER_IMAGE} rm -rf ${upper}/upper ${upper}/work\n`,
    );

    const logged = readFileSync(join(bin.path, "docker.log"), "utf8");
    docker.prepare(bound);
    expect(readdirSync(root.path).sort()).toEqual(["bound", "overlay"]);
    expect(readdirSync(tree)).toEqual([]);
    docker.release(bound);
    expect(readdirSync(root.path).sort()).toEqual(["bound", "overlay"]);
    expect(readdirSync(tree)).toEqual([]);
    expect(readFileSync(join(bin.path, "docker.log"), "utf8")).toBe(logged);

    writeFileSync(
      join(bin.path, "docker"),
      `#!/bin/sh\necho "rm: cannot remove: Permission denied" >&2\nexit 1\n`,
    );
    expect(() => docker.release(plan)).toThrow(
      `docker could not remove the overlay's upper under ${upper} (exit 1): rm: cannot remove: Permission denied`,
    );
  });

  // A runtime that cannot start has no exit and no stderr: the spawn's own failure is named.
  await onPath(join(bin.path, "nowhere"), async () => {
    expect(() => docker.release(plan)).toThrow(
      new RegExp(`^docker could not remove the overlay's upper under ${upper}: .*ENOENT`),
    );
  });
});

// A --mount value is one CSV record to the runtimes, so a claim spelled with a comma or a quote is one field only
// when quoted; unquoted, the runtime reads the rest as another option and refuses the mount.
test("a mount field holding a comma or a quote is quoted as one CSV field, its quotes doubled", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const argv = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: '/home/example/project,archive "a"',
    plan: PLAN,
    mounts: { writable: [], readOnly: [], configured: [], bundle: BUNDLE },
  });

  expect(argv).toContain(
    'type=bind,source=/tmp/s/workspace,"target=/home/example/project,archive ""a"""',
  );
  // A host mount path may hold a line break (a temp directory's), which the plan never sees: quoted as well.
  const broken = DOCKER.wrap({
    script: SCRIPT,
    args: ARGS,
    cwd: "/tmp/s\nspace/workspace",
    mounts: { writable: ["/tmp/s\nspace"], readOnly: [], configured: [], bundle: BUNDLE },
  });
  expect(broken).toContain('type=bind,"source=/tmp/s\nspace","target=/tmp/s\nspace"');
});

// A run is many processes (a build, each check of a catalog cell); one pull per process reached the registry once
// each, and one refused pull failed a process whose store held the image all along. The in-process fetches go
// through fetchForFence, the entry every fenced run takes, where a memo put back would skip the third fetch and
// the pull its emptier store needs.
test("an image the first present runtime's store holds is used as it stands, no pull across two fetches in one process nor across two processes; one its store lacks is pulled once, docker before podman, and said so", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(bin.path, "docker", HOLDING);
  stubRuntime(bin.path, "podman", HOLDING);
  const notices: string[] = [];

  await onPath(bin.path, () => fetchForFence("container", (line) => notices.push(line)));
  await onPath(bin.path, () => fetchForFence("container", (line) => notices.push(line)));
  const children = [await fetchedInChild(bin.path), await fetchedInChild(bin.path)];

  expect(children).toEqual([QUIET, QUIET]);
  expect(readFileSync(join(bin.path, "docker.log"), "utf8")).toBe(INSPECTED.repeat(4));
  expect(() => readFileSync(join(bin.path, "podman.log"))).toThrow();
  expect(notices).toEqual([]);

  using lacking = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(lacking.path, "docker", LACKING);
  stubRuntime(lacking.path, "podman", LACKING);

  await onPath(lacking.path, () => fetchForFence("container", (line) => notices.push(line)));

  expect(readFileSync(join(lacking.path, "docker.log"), "utf8")).toBe(PULLED);
  expect(() => readFileSync(join(lacking.path, "podman.log"))).toThrow();
  expect(notices).toEqual([`pulling ${CONTAINER_IMAGE} with docker`]);
});

// A docker client stands on PATH without its daemon on many hosts, and its `info` exits 1 there: the fetch passes it
// over for a podman whose `info` succeeds, as the probe does.
test("podman pulls when docker is not on PATH, or when docker's info fails", async () => {
  using absent = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(absent.path, "podman", LACKING);

  await onPath(absent.path, () => fetchImage(() => {}));

  expect(readFileSync(join(absent.path, "podman.log"), "utf8")).toBe(PULLED);

  using failing = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(failing.path, "docker", { info: 1, pull: 1 });
  stubRuntime(failing.path, "podman", LACKING);
  const notices: string[] = [];

  await onPath(failing.path, () => fetchImage((line) => notices.push(line)));

  expect(readFileSync(join(failing.path, "docker.log"), "utf8")).toBe("info\n");
  expect(readFileSync(join(failing.path, "podman.log"), "utf8")).toBe(PULLED);
  expect(notices).toEqual([`pulling ${CONTAINER_IMAGE} with podman`]);
});

test("a pull that exits non-zero is refused with the tool and the exit code", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(bin.path, "docker", { info: 0, image: 1, pull: 3 });

  await expect(onPath(bin.path, () => fetchImage(() => {}))).rejects.toThrow(
    `docker pull ${CONTAINER_IMAGE} exited 3`,
  );
});

test("no runtime present is refused naming each runtime's reason", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  stubRuntime(bin.path, "podman", { info: 1 });

  await expect(onPath(bin.path, () => fetchImage(() => {}))).rejects.toThrow(
    `no container runtime to fetch ${CONTAINER_IMAGE} with: docker is not on PATH; podman info exited 1`,
  );
});

// The image's table is the plan's own: a layered lower's read-only bind over its own path, which the plan adds
// where a writable mount of the table holds it, reaches the runtime as a mount, where a table made from the
// mounts alone would leave the lower writable through that mount.
test("with a plan, docker binds the plan's rebinds and nothing the mounts alone would give: the lower's read-only bind over its own path included", () => {
  if (DOCKER === undefined) throw new Error("no docker backend");
  const lower = "/tmp/s/cache/verbatim/app";
  const plan = planned(MOUNTS, { kind: "overlay", lower });

  const argv = DOCKER.wrap({ script: SCRIPT, args: ARGS, cwd: CLAIM, plan, mounts: MOUNTS });

  expect(argv.filter((arg) => arg.startsWith("type=bind"))).toEqual([
    "type=bind,source=/tmp/s,target=/tmp/s",
    "type=bind,source=/opt/harness,target=/opt/harness,readonly",
    "type=bind,source=/home/example/other,target=/home/example/other,readonly",
    `type=bind,source=${lower},target=${lower},readonly`,
    `type=bind,source=${BUNDLE.from},target=${BUNDLE.at},readonly`,
  ]);
});
