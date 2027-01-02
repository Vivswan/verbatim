// A fence is trusted only on the control's word: a backend whose argv stopped isolating the network, a check
// script that stopped printing its reading, a decision that took an answered connect for isolation, or a pick that
// trusted a backend's presence over its control would each let a probe reach the real network while the profile
// said it did not. A backend skips here only when its own tool refuses to run, with that refusal in the test name,
// so a production wrapper that breaks on a host where the tool runs fails instead of skipping; none always runs.
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import which from "which";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import { CONTAINER_IMAGE, containers } from "../../../../src/sandbox/fence/backends/container.ts";
import { NONE_UNPLACED, none } from "../../../../src/sandbox/fence/backends/none.ts";
import { unshare } from "../../../../src/sandbox/fence/backends/unshare.ts";
import { firstWorking, pickFence, probeFence } from "../../../../src/sandbox/fence/select/pick.ts";
import { CROSSES_CLAIM, onOneLine, shownTree } from "../../../../src/sandbox/fence/select/plan.ts";
import {
  type FenceBackend,
  type FencedProgram,
  type FenceProbe,
  NoFenceError,
  type PickedFence,
  type RootPlan,
} from "../../../../src/sandbox/fence/select/records.ts";
import {
  lastLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "../../../../src/sandbox/process/util.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { within } from "../../../../src/shared/paths.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { onPath, tmpdirScope } from "../../../helpers/host/env.ts";
import { scripted, stubRuntime } from "./fixtures.ts";

setDefaultTimeout(CHILD_CAP);

import type { Rebind } from "../../../../src/harnesses/contract/records/records.ts";
import { CLAIMABLE, OUTSIDE_ENTRY } from "../../process/fixtures.ts";

// The tool's own smoke command, written apart from the production wrap so a broken wrapper fails the probe
// instead of skipping it: the smallest namespaces bwrap and unshare can make, and a container runtime's own
// inspection of the image the fence runs.
const SMOKE: ReadonlyMap<string, readonly string[]> = new Map([
  ["bwrap", ["bwrap", "--ro-bind", "/", "/", "--unshare-net", "/bin/sh", "-c", "exit 0"]],
  ["unshare", ["unshare", "--user", "--map-current-user", "--net", "/bin/sh", "-c", "exit 0"]],
  ["docker", ["docker", "image", "inspect", CONTAINER_IMAGE]],
  ["podman", ["podman", "image", "inspect", CONTAINER_IMAGE]],
]);

// Why a smoke command does not run here, with the tool's own last word so the skip names the cause, or nothing when
// it does.
function smokeRefusal(smoke: readonly string[]): string | undefined {
  const [command, ...args] = smoke;
  if (command === undefined) return undefined;

  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status === 0) return undefined;

  return `${command}: ${lastLine(result.stderr || result.stdout || String(result.error))}`;
}

// The smoke's word first, since the backend's own reason states an exit code alone.
function toolRefusal(backend: FenceBackend): string | undefined {
  return smokeRefusal(SMOKE.get(backend.tool) ?? []) ?? backend.absent();
}

const BACKENDS: readonly FenceBackend[] = [bwrap, unshare, ...containers];
const SKIPPABLE = BACKENDS.map((backend) => [backend, toolRefusal(backend)] as const);
const REFUSED_OUTRIGHT = SKIPPABLE.find(([backend, refusal]) => {
  const siblings = SKIPPABLE.filter(([other]) => other.name === backend.name);

  return refusal !== undefined && siblings.every(([, each]) => each !== undefined);
})?.[0];

test("the check script prints its reading on this host, loopback answering", async () => {
  const root = packageRoot();
  const argv = none.wrap({
    script: shippedScript(SANDBOX_SCRIPTS.check),
    args: [],
    cwd: root,
    mounts: { writable: [], readOnly: [], configured: [], bundle: { from: root, at: root } },
  });
  const result = await runCollected(argv, { cwd: root, env: process.env });

  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ loopback: true });
});

for (const [backend, refusal] of SKIPPABLE) {
  const skipped = refusal === undefined ? "" : ` (skipped: ${refusal})`;
  test.skipIf(refusal !== undefined)(
    `${backend.name} under ${backend.tool} fences the network: inside it loopback answers and the outbound connection has no route${skipped}`,
    async () => {
      expect(await probeFence(backend)).toEqual({
        fence: backend.name,
        tool: backend.tool,
        works: true,
      });
    },
  );
}

test("a backend whose tool is off PATH fails its probe by that reason, without running anything", async () => {
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    expect(await probeFence(bwrap)).toEqual({
      fence: "bwrap",
      tool: "bwrap",
      works: false,
      kind: "absent",
      reason: "bwrap is not on PATH",
    });
  } finally {
    process.env.PATH = path;
  }
});

// The runtimes auto must try are the smoke table's, named apart from the picker's own list: each probed at most
// once, all of them when none works, and a probe's fence is the backend of its tool.
const TOOLS = new Set(SMOKE.keys());
const FENCE_OF = new Map(BACKENDS.map((backend) => [backend.tool, backend.name] as const));

function expectBackendProbes(probes: readonly FenceProbe[]): void {
  for (const probe of probes) {
    expect(FENCE_OF.get(probe.tool)).toBe(probe.fence);
    if (!probe.works) expect(probe.reason.length).toBeGreaterThan(0);
  }
}

test("auto stops at the first backend whose control passes, every probe before it failed with a reason and none follows it; with no working backend every tool was probed and none is taken", async () => {
  const notices: string[] = [];
  const picked = await pickFence("auto", (line) => notices.push(line));
  const last = picked.probes.at(-1);
  const tools = picked.probes.map((probe) => probe.tool);

  expect(new Set(tools).size).toBe(tools.length);
  expectBackendProbes(picked.probes);
  expect(picked.probes.slice(0, -1).every((probe) => !probe.works)).toBe(true);
  if (last?.works) {
    expect(last).toEqual({ fence: picked.backend.name, tool: picked.backend.tool, works: true });
  } else {
    expect(picked.backend.name).toBe("none");
    expect(new Set(tools)).toEqual(TOOLS);
  }
  expect(notices).toHaveLength(1);
});

test("none probes nothing and still says so once", async () => {
  const notices: string[] = [];
  const picked = await pickFence("none", (line) => notices.push(line));

  expect(picked.probes).toEqual([]);
  expect(notices).toHaveLength(1);
});

test.skipIf(REFUSED_OUTRIGHT === undefined)(
  `a backend named outright that fails its control here is refused, never fallen back from${REFUSED_OUTRIGHT === undefined ? " (skipped: every backend's tool runs here)" : ""}`,
  async () => {
    if (REFUSED_OUTRIGHT === undefined) throw new Error("unreachable");

    await expect(pickFence(REFUSED_OUTRIGHT.name, () => {})).rejects.toThrow(
      `--fence ${REFUSED_OUTRIGHT.name}`,
    );
  },
);

// A runtime is present when its `info` succeeds: a docker client with no daemon exits 1 there, and a probe that
// trusted its presence on PATH would stop at it; one whose `info` succeeds but whose store lacks the image fails
// `image inspect` alone.
const STUB_CASES: readonly [name: string, info: number, reason: string][] = [
  ["a client whose info fails", 1, "docker info exited 1"],
  [
    "a runtime whose info succeeds but lacks the image",
    0,
    `image ${CONTAINER_IMAGE} not inspectable under docker (exit 1)`,
  ],
];

test.each(STUB_CASES)(
  "%s fails its probe as absent by that reason, so auto moves on",
  async (_name, info, reason) => {
    using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
    const docker = containers.find((backend) => backend.tool === "docker");
    if (docker === undefined) throw new Error("no docker backend to probe");

    stubRuntime(bin.path, "docker", { info });
    await onPath([bin.path, "/bin", "/usr/bin"].join(delimiter), async () => {
      expect(await probeFence(docker)).toEqual({
        fence: "container",
        tool: "docker",
        works: false,
        kind: "absent",
        reason,
      });
    });
  },
);

// A run that claims a path asks a second control of each backend. The answer is measured, never assumed: a backend
// passing both controls is taken with the claim in its notice; with none, the pick refuses naming every backend's
// reason, never taking one that passed the network control alone; none refuses a claim outright, since it shows no
// tree anywhere but the host's own.
const CLAIM = "/home/example/project";
const CLAIMING = {
  at: CLAIM,
  workspace: { kind: "bind" } as const,
  mounts: (root: string) => ({
    writable: [root],
    readOnly: [],
    configured: [],
    bundle: { from: packageRoot(), at: join(root, "package") },
  }),
};
// The same claim over a caller's directory layered under an upper.
const LAYERED = { ...CLAIMING, workspace: { kind: "overlay", lower: "/srv/checkout" } as const };

test("none asked for a claim refuses it by name, with no notice", async () => {
  const notices: string[] = [];

  await expect(
    pickFence("none", (line) => notices.push(line), { placing: CLAIMING }),
  ).rejects.toThrow(`--fence none: ${NONE_UNPLACED}, so it shows no tree at ${CLAIM}`);
  expect(notices).toEqual([]);
});

test("auto asked for a claim: a backend passing both controls is taken with the claim in its notice, else the pick refuses naming every backend's reason, the refusal carrying each backend's failure by kind", async () => {
  const notices: string[] = [];
  let picked: PickedFence | undefined;
  let refusal: unknown;
  try {
    picked = await pickFence("auto", (line) => notices.push(line), { placing: CLAIMING });
  } catch (error) {
    refusal = error;
  }

  if (picked !== undefined) {
    const { backend, probes } = picked;
    expect(notices).toEqual([
      `fence: ${backend.name} (${backend.tool}), the workspace at ${CLAIM}`,
    ]);
    expect(probes.at(-1)).toEqual({ fence: backend.name, tool: backend.tool, works: true });
    expectBackendProbes(probes);
    expect(probes.slice(0, -1).every((probe) => !probe.works)).toBe(true);
    return;
  }

  expect(notices).toEqual([]);
  if (!(refusal instanceof NoFenceError))
    throw new Error(`not the pick's refusal: ${messageOf(refusal)}`);

  expect(refusal.at).toBe(CLAIM);
  expect(refusal.message.startsWith(`no fence shows the workspace at ${CLAIM}: `)).toBe(true);
  expect(/[\r\n]/.test(refusal.message)).toBe(false);
  expect(new Set(refusal.probes.map((probe) => probe.tool))).toEqual(TOOLS);
  expect(refusal.probes).toHaveLength(TOOLS.size);
  expectBackendProbes(refusal.probes);
  for (const probe of refusal.probes) {
    expect(refusal.message).toContain(onOneLine(`${probe.fence} (${probe.tool}): ${probe.reason}`));
  }
});

// The first of `programs` not on PATH, as the reason a case that links them cannot run here; nothing when all are.
function unlinked(programs: readonly string[]): string | undefined {
  const missing = programs.find((program) => which.sync(program, { nothrow: true }) === null);

  return missing === undefined ? undefined : `${missing} is not on PATH`;
}

// A PATH holding `programs` alone, for the span of `run`: the links stand in a scratch bin, so the host's own
// programs run, and only the lookup is narrowed. The case is gated on `unlinked` first, so every link resolves.
async function withOnly(programs: readonly string[], run: () => Promise<void>): Promise<void> {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-only-"));
  for (const program of programs) {
    const found = which.sync(program, { nothrow: true });
    if (found === null) throw new Error(`${program} is not on PATH`);

    symlinkSync(found, join(bin.path, program));
  }
  await onPath(bin.path, run);
}

const UNSHARE_REFUSAL = SKIPPABLE.find(([backend]) => backend === unshare)?.[1];
const NO_SH_PROGRAMS = ["unshare", "ip"];
const NO_SH_REFUSAL = UNSHARE_REFUSAL ?? unlinked(NO_SH_PROGRAMS);
const NO_SH_SKIPPED = NO_SH_REFUSAL === undefined ? "" : ` (skipped: ${NO_SH_REFUSAL})`;
// The prelude case needs the mount namespace too, which a host may refuse apart from the user and network ones.
const PLACING_SMOKE = [
  "unshare",
  "--user",
  "--map-current-user",
  "--keep-caps",
  "--net",
  "--mount",
  "--propagation",
  "unchanged",
  "/bin/sh",
  "-c",
  "exit 0",
];
const NO_MOUNT_PROGRAMS = ["sh", "unshare", "ip", "mkdir", "dirname", "rmdir"];
const NO_MOUNT_REFUSAL =
  UNSHARE_REFUSAL ?? smokeRefusal(PLACING_SMOKE) ?? unlinked(NO_MOUNT_PROGRAMS);
const NO_MOUNT_SKIPPED = NO_MOUNT_REFUSAL === undefined ? "" : ` (skipped: ${NO_MOUNT_REFUSAL})`;

// What the wrapper and the prelude exit with is the kind: a program they cannot find is 127, read as absent, never
// as the kernel's refusal, on a PATH without sh as on one without mount.
test.skipIf(NO_SH_REFUSAL !== undefined)(
  `unshare on a PATH without sh: the network control's program is not found, exit 127, and the probe is absent, not refused${NO_SH_SKIPPED}`,
  async () => {
    await withOnly(NO_SH_PROGRAMS, async () => {
      const probe = await probeFence(unshare);

      expect(probe).toMatchObject({
        fence: "unshare",
        works: false,
        kind: "absent",
        reason: expect.stringMatching(/^the control under unshare exited 127: /),
      });
    });
  },
);

test.skipIf(NO_MOUNT_REFUSAL !== undefined)(
  `unshare on a PATH without mount: the prelude names the missing program and exits 127 before any mount, and the probe is absent, not refused${NO_MOUNT_SKIPPED}`,
  async () => {
    await withOnly(NO_MOUNT_PROGRAMS, async () => {
      const probe = await probeFence(unshare, { placing: CLAIMING });

      expect(probe).toEqual({
        fence: "unshare",
        tool: "unshare",
        works: false,
        kind: "absent",
        reason: `the unshare fence could not show a tree at ${CLAIM} (exit 127): mount: not found`,
      });
    });
  },
);

// A backend's prepare and release are the probe's to judge: a prepare that throws is a broken probe by its reason,
// before any control runs; a release that throws is named beside what the control read, so a daemon that could not
// clear its upper never hides the control's own reading.
test("a backend whose prepare throws fails its probe as broken by the reason; one whose release throws names the release beside the control's reading", async () => {
  const log: string[] = [];

  const unprepared = await probeFence(
    scripted("unprepared", log, { places: true, unprepared: "no upper here" }),
    { placing: LAYERED },
  );
  expect(unprepared).toEqual({
    fence: "container",
    tool: "unprepared",
    works: false,
    kind: "broken",
    reason: "under unprepared, no upper here",
  });
  expect(log).toEqual(["unprepared:network"]);

  const unreleased = await probeFence(
    scripted("unreleased", log, { places: false, unreleased: "the daemon is down" }),
    { placing: LAYERED },
  );
  expect(unreleased).toEqual({
    fence: "container",
    tool: "unreleased",
    works: false,
    kind: "broken",
    reason: `under unreleased, the program stood at /elsewhere, not at ${CLAIM}; under unreleased, the daemon is down`,
  });

  // A release that throws after a passing control is the probe's one failure, named alone.
  const alone = await probeFence(
    scripted("alone", log, { places: true, unreleased: "the daemon is down" }),
    { placing: CLAIMING },
  );
  expect(alone).toEqual({
    fence: "container",
    tool: "alone",
    works: false,
    kind: "broken",
    reason: "under alone, the daemon is down",
  });
});

// The placement control's scratch root goes on every path: a claim the planner refuses returns before the control
// runs, and a prepare that throws returns before it too; each once left the scratch and its registration alive
// until the process ended.
test("a refused plan and a throwing prepare leave no placement scratch behind", async () => {
  using tmp = tmpdirScope("verbatim-pick-test-");
  const log: string[] = [];

  const refused = await probeFence(scripted("refusing", log, { places: true }), {
    placing: { ...CLAIMING, at: "/usr/local/project" },
  });
  expect(refused).toMatchObject({ works: false, kind: "no-plan" });
  await probeFence(scripted("unprepared", log, { places: true, unprepared: "no upper here" }), {
    placing: LAYERED,
  });

  expect(tmp.leftovers()).toEqual([]);
});

// A network reading that fails (an outbound route answered) is the isolation control's own failure, read as broken,
// never as the fence tool's refusal: the kernel refused nothing, the fence let a connection through.
test("a backend whose network control reads an outbound route fails its probe as broken, with the reading in the reason", async () => {
  const log: string[] = [];

  const probe = await probeFence(scripted("leaky", log, { places: true, holds: false }));

  expect(probe).toMatchObject({
    fence: "container",
    tool: "leaky",
    works: false,
    kind: "broken",
    reason: "under leaky, loopback answered; an outbound connection was reachable (connected)",
  });
  expect(log).toEqual(["leaky:network"]);
});

// A backend's own wrap may refuse a configured path the plan passed (a tree its image holds already): the refusal
// is the probe's, in the wrap's own words, and `auto` passes on to the next backend rather than throwing it at the
// run; a claimed run's placement control reads the same refusal.
test("a backend whose program refuses the configured paths fails its probe with the plan's reason as no-plan, and the next is taken, with and without a claim", async () => {
  const log: string[] = [];
  const shown = "/usr";
  const refusing = (tool: string): FenceBackend => {
    const inner = scripted(tool, log, { places: true });
    return {
      ...inner,
      wrap: (program) => {
        if (program.mounts.configured.length > 0)
          throw new Error(`${shown} is a tree the image holds already`);
        return inner.wrap(program);
      },
    };
  };
  const second = scripted("second", log, { places: true });
  const configured = [{ from: shown, at: shown }];
  const mounts = (root: string) => ({
    writable: [root],
    readOnly: [],
    configured,
    bundle: { from: packageRoot(), at: join(root, "package") },
  });
  // The claimless control's program carries the run's own mounts, the writable scratch root among them, so a
  // backend judging the configured paths against the run's trees reads them as the run would, and starts in the
  // bundle's mount point, which stands in the control's scratch where a runtime checks the workdir.
  const seeing = {
    ...scripted("seeing", log, { places: true }),
    wrap: (program: FencedProgram) => {
      if (program.mounts.writable.length === 0)
        throw new Error("no trees in the control's program");
      // The program starts in the bundle's mount point, which the control lays and both bindings carry.
      if (program.cwd !== program.mounts.bundle.at) throw new Error(`started in ${program.cwd}`);
      return scripted("seeing", log, { places: true }).wrap(program);
    },
  };
  const seen = await firstWorking([seeing], {
    mounts: (root) => ({ ...mounts(root), configured: [] }),
  });
  expect(seen.working).toBe(seeing);

  const unclaimed = await firstWorking([refusing("first"), second], { mounts });
  expect(unclaimed.working).toBe(second);
  expect(unclaimed.probes[0]).toEqual({
    fence: "container",
    tool: "first",
    works: false,
    kind: "no-plan",
    reason: `${shown} is a tree the image holds already`,
  });

  const claimed = await firstWorking([refusing("third"), second], {
    placing: { ...CLAIMING, mounts: (root: string) => ({ ...CLAIMING.mounts(root), configured }) },
  });
  expect(claimed.working).toBe(second);
  expect(claimed.probes[0]).toMatchObject({ tool: "third", works: false, kind: "no-plan" });
  // Without a claim the controls stop at the network one; with one, the refusing backend's network control passes
  // and its placement control throws before any command runs.
  expect(log).toEqual([
    "seeing:network",
    "second:network",
    "third:network",
    "second:network",
    "second:placement",
  ]);
});

// The plan reads this host as the fence's kernel would, the claim's own ancestors fresh directories it never
// enters; a configured link whose walk meets a directory this user cannot open elsewhere throws EACCES there, and
// the placement control reads that as the probe's no-plan, so the pick goes on to the next backend rather than
// aborting the run.
test.skipIf(!CLAIMABLE)(
  "a placement control whose plan cannot read this host fails its probe as no-plan with the reason, and no backend is taken while every plan refuses",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pick-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "project");
    const link = join(real, "into.md");
    mkdirSync(claim);
    mkdirSync(join(real, "closed", "deep"), { recursive: true });
    symlinkSync(join(real, "closed", "deep", "prompt.md"), link);
    const log: string[] = [];
    const first = scripted("first", log, { places: true });
    const second = scripted("second", log, { places: true });
    const placing = {
      at: claim,
      workspace: { kind: "bind" } as const,
      mounts: (root: string) => ({
        writable: [root],
        readOnly: [],
        configured: [{ from: join(root, "tree", "prompt.md"), at: link }],
        bundle: { from: packageRoot(), at: join(root, "package") },
      }),
    };
    try {
      chmodSync(join(real, "closed"), 0o000);
      let denied = false;
      try {
        statSync(link);
      } catch (error) {
        denied = (error as NodeJS.ErrnoException).code === "EACCES";
      }
      if (!denied) {
        console.log("skip: this process reads through a mode-000 directory, so no walk is denied");
        return;
      }
      const { working, probes } = await firstWorking([first, second], { placing });
      expect(working).toBeUndefined();
      expect(probes.map((probe) => (probe.works ? "works" : probe.kind))).toEqual([
        "no-plan",
        "no-plan",
      ]);
      expect(probes[0]).toMatchObject({
        reason: expect.stringContaining("the plan could not read this host: EACCES"),
      });
    } finally {
      chmodSync(join(real, "closed"), 0o700);
    }
  },
);

// A configured link crossing the fresh entry into the claim through a link nothing carries: the plan refuses it,
// and the placement control of a fence over the host's tree reads that as the probe's no-plan before any program
// runs, so no backend is asked to bind a source the control's scratch tree lacks.
test.skipIf(!CLAIMABLE || OUTSIDE_ENTRY === undefined)(
  "a configured link crossing the fresh entry into the claim fails a host fence's probe as no-plan with the plan's words, its network control run and its placement control never started",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pick-test-"));
    using outside = mkdtempDisposableSync(join(OUTSIDE_ENTRY ?? "/", "verbatim-pick-test-"));
    const real = realpathSync(scratch.path);
    const claim = join(real, "project");
    const middle = join(real, "links", "current.md");
    const first = join(realpathSync(outside.path), "current.md");
    mkdirSync(join(claim, "docs"), { recursive: true });
    mkdirSync(join(real, "links"), { recursive: true });
    symlinkSync(join(claim, "docs", "prompt.md"), middle);
    symlinkSync(middle, first);
    const log: string[] = [];
    const hostFence: FenceBackend = {
      ...scripted("over-host", log, { places: true }),
      name: "unshare",
    };
    const placing = {
      at: claim,
      workspace: { kind: "bind" } as const,
      mounts: (root: string) => ({
        writable: [root],
        readOnly: [],
        configured: [{ from: join(root, "tree", "docs", "prompt.md"), at: first }],
        bundle: { from: packageRoot(), at: join(root, "package") },
      }),
    };

    const probe = await probeFence(hostFence, { placing });
    expect(probe).toMatchObject({
      works: false,
      kind: "no-plan",
      reason: `${middle} ${CROSSES_CLAIM}`,
    });
    expect(log).toEqual(["over-host:network"]);
  },
);

test("a backend failing the placement control fails its probe with the reason and its kind, and the next passing both controls is taken, every control having run", async () => {
  const log: string[] = [];
  const first = scripted("first", log, { places: false });
  const second = scripted("second", log, { places: true });

  const { working, probes } = await firstWorking([first, second], { placing: CLAIMING });

  expect(working).toBe(second);
  expect(probes).toEqual([
    {
      fence: "container",
      tool: "first",
      works: false,
      kind: "broken",
      reason: `under first, the program stood at /elsewhere, not at ${CLAIM}`,
    },
    { fence: "container", tool: "second", works: true },
  ]);
  expect(log).toEqual(["first:network", "first:placement", "second:network", "second:placement"]);
});

test("with no backend passing the placement control none works, each probe carrying its kind and reason, the later ones having been tried", async () => {
  const log: string[] = [];
  const first = scripted("first", log, { places: false });
  const second = scripted("second", log, { places: false });

  const { working, probes } = await firstWorking([first, second], { placing: CLAIMING });

  expect(working).toBeUndefined();
  expect(probes).toEqual(
    ["first", "second"].map((tool) => ({
      fence: "container",
      tool,
      works: false,
      kind: "broken",
      reason: `under ${tool}, the program stood at /elsewhere, not at ${CLAIM}`,
    })),
  );
  expect(log).toEqual(["first:network", "first:placement", "second:network", "second:placement"]);
});

// A session recorded in the checkout verbatim runs from claims the package root or a path under it; the bundle
// stands at its own path under the scratch, made before the control runs, so the plan holds the claim and the
// control is launched over it. The placing's bundle is paths alone, so the package root stands in by name.
test("a claim at the package root, or under it, launches the placement control over a plan whose bundle stands under the scratch, that directory made", async () => {
  const log: string[] = [];
  const seen: { plan: RootPlan; bundle: Rebind; bundleMade: boolean }[] = [];
  const places = scripted("places", log, { places: true });
  const watching: FenceBackend = {
    ...places,
    wrap: (program: FencedProgram) => {
      const { plan, mounts } = program;
      if (plan !== undefined) {
        seen.push({ plan, bundle: mounts.bundle, bundleMade: existsSync(mounts.bundle.at) });
      }

      return places.wrap(program);
    },
  };
  const packaged = "/home/example/verbatim";
  const placing = {
    workspace: { kind: "bind" } as const,
    mounts: (root: string) => ({
      writable: [root],
      readOnly: [],
      configured: [],
      bundle: { from: packaged, at: join(root, "package") },
    }),
  };

  for (const at of [packaged, `${packaged}/.worktrees/t1`]) {
    const { working, probes } = await firstWorking([watching], { placing: { ...placing, at } });

    expect(working).toBe(watching);
    expect(probes).toEqual([{ fence: "container", tool: "places", works: true }]);
  }
  expect(seen).toHaveLength(2);
  for (const { plan, bundle, bundleMade } of seen) {
    // A scratch root under the claim's entry (a temp directory under /home) is rebound by the plan as any needed
    // tree; the package root itself is rebound nowhere.
    expect(plan.entry).toBe("/home");
    expect(plan.rebind.some((r) => within(packaged, r.at) || within(r.at, packaged))).toBe(false);
    expect(bundle).toEqual({
      from: packaged,
      at: join(dirname(shownTree(plan.workspace)), "package"),
    });
    expect(bundleMade).toBe(true);
  }
  expect(log).toEqual(["places:network", "places:placement", "places:network", "places:placement"]);
});

test("a claim no plan holds launches no placement control: the backend fails its probe with the plan's reason", async () => {
  const log: string[] = [];
  const only = scripted("only", log, { places: true });

  const { working, probes } = await firstWorking([only], {
    placing: { ...CLAIMING, at: "/usr/local/project" },
  });

  expect(working).toBeUndefined();
  expect(probes).toEqual([
    {
      fence: "container",
      tool: "only",
      works: false,
      kind: "no-plan",
      reason: "its top-level entry /usr is one the host's root provides",
    },
  ]);
  expect(log).toEqual(["only:network"]);
});

// A placement control that cannot start, or exits non-zero, is that backend's failure with the reason, never the
// pick's throw: the pick goes on to the next backend.
test("a placement control that cannot start, or exits non-zero, fails the backend's probe with the reason, and the pick goes on", async () => {
  const log: string[] = [];
  const unstartable: FenceBackend = {
    ...scripted("unstartable", log, { places: true }),
    wrap: (program: FencedProgram) =>
      program.plan === undefined
        ? scripted("unstartable", log, { places: true }).wrap(program)
        : ["/nonexistent/verbatim-placement-tool"],
  };
  const failing: FenceBackend = {
    ...scripted("failing", log, { places: true }),
    wrap: (program: FencedProgram) =>
      program.plan === undefined
        ? scripted("failing", log, { places: true }).wrap(program)
        : [process.execPath, "-e", 'process.stderr.write("no mount here\\n"); process.exit(7)'],
  };
  const places = scripted("places", log, { places: true });

  const { working, probes } = await firstWorking([unstartable, failing, places], {
    placing: CLAIMING,
  });

  expect(working).toBe(places);
  expect(probes[0]).toMatchObject({
    tool: "unstartable",
    works: false,
    kind: "broken",
    reason: expect.stringMatching(
      /^the container fence could not start its placement control: [^\n]*$/,
    ),
  });
  expect(probes[1]).toMatchObject({
    tool: "failing",
    works: false,
    kind: "broken",
    reason: `the container fence could not show a tree at ${CLAIM} (exit 7): no mount here`,
  });
  expect(probes[2]).toEqual({ fence: "container", tool: "places", works: true });
});

// A backend whose network control cannot start is that backend's failure with its reason on one line, never the
// pick's: the pick goes on to the next.
test("a backend whose network control cannot start fails its probe with the reason, and the next passing both controls is taken", async () => {
  const log: string[] = [];
  const broken: FenceBackend = {
    ...scripted("broken", log, { places: true }),
    wrap: () => ["/nonexistent/verbatim-network-tool"],
  };
  const second = scripted("second", log, { places: true });

  const { working, probes } = await firstWorking([broken, second], { placing: CLAIMING });

  expect(working).toBe(second);
  expect(probes[0]).toMatchObject({
    tool: "broken",
    works: false,
    kind: "broken",
    reason: expect.stringMatching(/^the control under broken could not start: [^\n]*$/),
  });
  expect(log).toEqual(["second:network", "second:placement"]);
});

test("a claim holding a control character is spelled on one line in the refusal", async () => {
  let refusal = "";
  try {
    await pickFence("none", () => {}, {
      placing: { ...CLAIMING, at: "/home/example/project\u0085x" },
    });
  } catch (error) {
    refusal = messageOf(error);
  }

  expect(refusal).toContain("so it shows no tree at /home/example/project\\u0085x");
  expect(refusal).not.toContain("\u0085");
});

// The pick never hands none a plan, so a plan reaching it is a defect of the caller, refused loudly rather than run
// in the wrong directory.
test("none handed a plan refuses it", () => {
  const plan = {
    workspace: { kind: "bind", tree: "/tmp/s/workspace" },
    entry: "/home",
    rebind: [],
    scratch: "/tmp/s/stage",
  } as const;
  const program = {
    script: "/opt/verbatim/inside.ts",
    args: [],
    cwd: "/home/example/project",
    plan,
    mounts: {
      writable: [],
      readOnly: [],
      configured: [],
      bundle: { from: "/opt/verbatim", at: "/tmp/s/package" },
    },
  };

  expect(() => none.wrap(program)).toThrow("the none fence places nothing");
});

// A configured path inside the caller's directory that reaches its place through a link (a prompt file named by a
// link beside it) is carried by that directory's own read-only bind in the run's plan, and a link there into a
// directory outside carries a configured link under that directory in turn; the scratch tree the control runs over
// carries none of it, so the scratch plan is made with no configured path, and the probe runs its control instead
// of refusing a plan the run never makes.
test("configured links inside the layered lower, one carrying another outside it, refuse nothing: the real plan carries them and the scratch plan has none", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-pick-lower-"));
  const lower = join(realpathSync(dir.path), "lower");
  const outside = join(realpathSync(dir.path), "outside");
  mkdirSync(lower);
  mkdirSync(outside);
  writeFileSync(join(lower, "compact.md"), "compact");
  symlinkSync("compact.md", join(lower, "active.md"));
  writeFileSync(join(outside, "prompt.md"), "prompt");
  symlinkSync("prompt.md", join(outside, "target"));
  symlinkSync(outside, join(lower, "link"));
  const log: string[] = [];
  const placing = {
    ...LAYERED,
    workspace: { kind: "overlay", lower } as const,
    mounts: (root: string) => ({
      ...CLAIMING.mounts(root),
      configured: [
        { from: join(lower, "compact.md"), at: join(lower, "active.md") },
        { from: outside, at: join(lower, "link") },
        { from: join(outside, "prompt.md"), at: join(outside, "target") },
      ],
    }),
  };

  const probe = await probeFence(scripted("carrying", log, { places: true }), { placing });

  expect(probe).toEqual({ fence: "container", tool: "carrying", works: true });
  expect(log).toEqual(["carrying:network", "carrying:placement"]);
});
