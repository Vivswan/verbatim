// A fence is trusted only on the control's word: a backend whose argv stopped isolating the network, a check
// script that stopped printing its reading, a decision that took an answered connect for isolation, or a pick that
// trusted a backend's presence over its control would each let a probe reach the real network while the profile
// said it did not. A backend skips here only when its own tool refuses to run, with that refusal in the test name,
// so a production wrapper that breaks on a host where the tool runs fails instead of skipping; none always runs.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import { CONTAINER_IMAGE, containers } from "../../../../src/sandbox/fence/backends/container.ts";
import { NONE_NOTICE, NONE_UNPLACED, none } from "../../../../src/sandbox/fence/backends/none.ts";
import { unshare } from "../../../../src/sandbox/fence/backends/unshare.ts";
import { firstWorking, pickFence, probeFence } from "../../../../src/sandbox/fence/select/pick.ts";
import type { FenceBackend, FencedProgram } from "../../../../src/sandbox/fence/select/records.ts";
import {
  firstLine,
  packageRoot,
  runCollected,
  SANDBOX_SCRIPTS,
  shippedScript,
} from "../../../../src/sandbox/process/util.ts";

// The tool's own smoke command, written apart from the production wrap so a broken wrapper fails the probe
// instead of skipping it: the smallest namespaces bwrap and unshare can make, and a container runtime's own
// inspection of the image the fence runs.
const SMOKE: ReadonlyMap<string, readonly string[]> = new Map([
  ["bwrap", ["bwrap", "--ro-bind", "/", "/", "--unshare-net", "/bin/sh", "-c", "exit 0"]],
  ["unshare", ["unshare", "--user", "--map-current-user", "--net", "/bin/sh", "-c", "exit 0"]],
  ["docker", ["docker", "image", "inspect", CONTAINER_IMAGE]],
  ["podman", ["podman", "image", "inspect", CONTAINER_IMAGE]],
]);

function toolRefusal(backend: FenceBackend): string | undefined {
  const absent = backend.absent();
  if (absent !== undefined) return absent;

  const [command, ...args] = SMOKE.get(backend.tool) ?? [];
  if (command === undefined) return undefined;

  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status === 0) return undefined;

  return `${command}: ${firstLine(result.stderr || result.stdout || String(result.error))}`;
}

const SKIPPABLE = [bwrap, unshare, ...containers].map(
  (backend) => [backend, toolRefusal(backend)] as const,
);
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
    mounts: () => ({ writable: [], readOnly: [] }),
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
      reason: "bwrap is not on PATH",
    });
  } finally {
    process.env.PATH = path;
  }
});

// The order auto tries, bwrap first and the container runtimes last: a probe out of order would pick a slower or a
// less complete fence over one that works.
const AUTO_ORDER: readonly [fence: string, tool: string][] = [
  ["bwrap", "bwrap"],
  ["unshare", "unshare"],
  ["container", "docker"],
  ["container", "podman"],
];

test("auto probes the backends in order, stops at the first whose control passes, and lists every failure before it", async () => {
  const notices: string[] = [];
  const picked = await pickFence("auto", (line) => notices.push(line));
  const firstWorking = picked.probes.findIndex((probe) => probe.works);
  const tried = firstWorking === -1 ? AUTO_ORDER : AUTO_ORDER.slice(0, firstWorking + 1);

  expect(picked.probes.map((probe) => [probe.fence, probe.tool])).toEqual(
    tried.map(([fence, tool]) => [fence, tool]),
  );
  for (const probe of picked.probes) {
    if (!probe.works) expect(probe.reason).not.toBe("");
  }
  expect(picked.probes.slice(0, -1).every((probe) => !probe.works)).toBe(true);
  const last = picked.probes.at(-1);
  if (firstWorking === -1) {
    expect(picked.backend.name).toBe("none");
    expect(last?.works).toBe(false);
  } else {
    expect(last).toEqual({ fence: picked.backend.name, tool: picked.backend.tool, works: true });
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
      `--isolate ${REFUSED_OUTRIGHT.name}`,
    );
  },
);

// A runtime whose daemon answers but whose store lacks the image: `info` succeeds, `image inspect` fails.
const STUB_RUNTIME =
  '#!/bin/sh\ncase "$1" in info) exit 0 ;; *) echo "stub: $*" >&2; exit 1 ;; esac\n';

test("a runtime that answers but lacks the image fails its probe by the image, so auto moves on", async () => {
  using bin = mkdtempDisposableSync(join(tmpdir(), "verbatim-stub-runtime-"));
  const docker = containers.find((backend) => backend.tool === "docker");
  if (docker === undefined) throw new Error("no docker backend to probe");

  writeFileSync(join(bin.path, "docker"), STUB_RUNTIME);
  chmodSync(join(bin.path, "docker"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = [bin.path, "/bin", "/usr/bin"].join(delimiter);
  try {
    const probe = await probeFence(docker);

    expect(probe.works).toBe(false);
    if (!probe.works) {
      expect(probe.reason).toBe(`image ${CONTAINER_IMAGE} not inspectable under docker (exit 1)`);
    }
  } finally {
    process.env.PATH = path;
  }
});

// A run that claims a path asks a second control of each backend. The answer is measured, never assumed: a backend
// passing both controls is taken with the claim in its notice; else the first passing the network control alone,
// the reason beside it; none says at once that it shows no tree anywhere but the host's own.
const CLAIM = "/home/example/project";
const CLAIMING = {
  at: CLAIM,
  mounts: (root: string) => ({ writable: [root], readOnly: [packageRoot()] }),
};

test("none asked for a claim says it shows no tree there, in the outcome and the notice", async () => {
  const notices: string[] = [];
  const picked = await pickFence("none", (line) => notices.push(line), CLAIMING);

  expect(picked.placing).toEqual({ at: CLAIM, placed: false, reason: NONE_UNPLACED });
  expect(notices).toEqual([
    `${NONE_NOTICE}; the workspace stays in the sandbox's own tree, not at ${CLAIM}: ${NONE_UNPLACED}`,
  ]);
});

test("auto asked for a claim answers it: a backend passing both controls is taken with the claim in its notice, else the first passing the network control with the reason", async () => {
  const notices: string[] = [];
  const picked = await pickFence("auto", (line) => notices.push(line), CLAIMING);
  const { placing, backend } = picked;
  if (placing === undefined) throw new Error("no answer to the claim");

  expect(placing.at).toBe(CLAIM);
  expect(notices.every((line) => !/[\r\n]/.test(line))).toBe(true);
  const working = picked.probes.filter((probe) => probe.works);
  if (placing.placed) {
    expect(notices).toEqual([
      `isolate: ${backend.name} (${backend.tool}), the workspace at ${CLAIM}`,
    ]);
    expect(working.slice(0, -1).every((probe) => probe.works && probe.unplaced !== undefined)).toBe(
      true,
    );
    expect(working.at(-1)).toEqual({ fence: backend.name, tool: backend.tool, works: true });
  } else if (backend.name === "none") {
    expect(placing.reason).toBe(NONE_UNPLACED);
    expect(working).toEqual([]);
  } else {
    expect(notices).toEqual([
      `isolate: ${backend.name} (${backend.tool}); the workspace stays in the sandbox's own tree, not at ${CLAIM}: ${placing.reason}`,
    ]);
    expect(working[0]).toMatchObject({ fence: backend.name, unplaced: placing.reason });
    expect(working.every((probe) => probe.works && probe.unplaced !== undefined)).toBe(true);
  }
});

const PASSING_CHECK = { loopback: true, outbound: { reading: "unreachable", code: "ENETUNREACH" } };

// A container backend whose controls answer as scripted, so the pick's preference is observed apart from what this
// host can mount: the network control passes; the placement control reads the tree bound at the claim and the
// marker when `places`, else a directory elsewhere; every command it is asked to run is logged by kind.
function scripted(tool: string, places: boolean, log: string[]): FenceBackend {
  return {
    name: "container",
    tool,
    absent: () => undefined,
    wrap: (program: FencedProgram) => {
      log.push(`${tool}:${program.plan === undefined ? "network" : "placement"}`);
      let reading: unknown = PASSING_CHECK;
      if (program.plan !== undefined) {
        const { dev, ino } = statSync(program.plan.tree, { bigint: true });
        const marker = readFileSync(program.args[0] ?? "", "utf8");
        reading = places
          ? { cwd: program.cwd, dev: String(dev), ino: String(ino), marker }
          : { cwd: "/elsewhere", dev: "0", ino: "0", marker };
      }
      const line = `${JSON.stringify(reading)}\n`;

      return [process.execPath, "-e", `process.stdout.write(${JSON.stringify(line)})`];
    },
  };
}

test("a later backend passing both controls outranks an earlier one passing the network control alone, every placement control having run", async () => {
  const log: string[] = [];
  const first = scripted("first", false, log);
  const second = scripted("second", true, log);

  const { working, probes } = await firstWorking([first, second], CLAIMING);

  expect(working?.backend).toBe(second);
  expect(probes).toEqual([
    {
      fence: "container",
      tool: "first",
      works: true,
      unplaced: `under first, the program stood at /elsewhere, not at ${CLAIM}`,
    },
    { fence: "container", tool: "second", works: true },
  ]);
  expect(log).toEqual(["first:network", "first:placement", "second:network", "second:placement"]);
});

test("with no backend passing the placement control, the first passing the network control is the fallback, the later ones having been tried", async () => {
  const log: string[] = [];
  const first = scripted("first", false, log);
  const second = scripted("second", false, log);

  const { working, probes } = await firstWorking([first, second], CLAIMING);

  expect(working?.backend).toBe(first);
  expect(probes.map((probe) => probe.tool)).toEqual(["first", "second"]);
  expect(probes.every((probe) => probe.works && probe.unplaced !== undefined)).toBe(true);
  expect(log).toEqual(["first:network", "first:placement", "second:network", "second:placement"]);
});

test("a claim no plan holds launches no placement control: the backend passing the network control is the fallback, with the plan's reason", async () => {
  const log: string[] = [];
  const only = scripted("only", true, log);

  const { working, probes } = await firstWorking([only], { ...CLAIMING, at: "/usr/local/project" });

  expect(working?.backend).toBe(only);
  expect(probes).toEqual([
    {
      fence: "container",
      tool: "only",
      works: true,
      unplaced: "its top-level entry /usr is one the host's root provides",
    },
  ]);
  expect(log).toEqual(["only:network"]);
});

// A placement control that cannot start, or exits non-zero, is that backend's refusal with the reason, never the
// pick's failure: a working network-only backend before it stays the fallback.
test("a placement control that cannot start, or exits non-zero, leaves the backend unplaced with the reason, and the pick goes on", async () => {
  const log: string[] = [];
  const unstartable: FenceBackend = {
    ...scripted("unstartable", true, log),
    wrap: (program: FencedProgram) =>
      program.plan === undefined
        ? scripted("unstartable", true, log).wrap(program)
        : ["/nonexistent/verbatim-placement-tool"],
  };
  const failing: FenceBackend = {
    ...scripted("failing", true, log),
    wrap: (program: FencedProgram) =>
      program.plan === undefined
        ? scripted("failing", true, log).wrap(program)
        : [process.execPath, "-e", 'process.stderr.write("no mount here\\n"); process.exit(7)'],
  };

  const { working, probes } = await firstWorking([unstartable, failing], CLAIMING);

  expect(working?.backend).toBe(unstartable);
  expect(probes[0]).toMatchObject({
    tool: "unstartable",
    works: true,
    unplaced: expect.stringMatching(
      /^the container fence could not start its placement control: [^\n]*$/,
    ),
  });
  expect(probes[1]).toMatchObject({
    tool: "failing",
    works: true,
    unplaced: `the container fence could not show a tree at ${CLAIM} (exit 7): no mount here`,
  });
});

// A later backend whose network control cannot start is that backend's failure with its reason on one line, never
// the pick's: a working backend before it is kept.
test("a later backend whose network control cannot start fails its probe with the reason, and the backend before it stays picked", async () => {
  const log: string[] = [];
  const first = scripted("first", false, log);
  const broken: FenceBackend = {
    ...scripted("broken", true, log),
    wrap: () => ["/nonexistent/verbatim-network-tool"],
  };

  const { working, probes } = await firstWorking([first, broken], CLAIMING);

  expect(working?.backend).toBe(first);
  expect(probes[1]).toMatchObject({
    tool: "broken",
    works: false,
    reason: expect.stringMatching(/^the control under broken could not start: [^\n]*$/),
  });
});

test("a claim holding a control character is spelled on one line in the notice", async () => {
  const notices: string[] = [];
  const picked = await pickFence("none", (line) => notices.push(line), {
    ...CLAIMING,
    at: "/home/example/project\u0085x",
  });

  expect(picked.placing).toMatchObject({ at: "/home/example/project\u0085x", placed: false });
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("not at /home/example/project\\u0085x:");
  expect(notices[0]).not.toContain("\u0085");
});

// The pick never hands none a plan, so a plan reaching it is a defect of the caller, refused loudly rather than run
// in the wrong directory.
test("none handed a plan refuses it", () => {
  const plan = { tree: "/tmp/s/workspace", entry: "/home", rebind: [], scratch: "/tmp/s/stage" };
  const program = {
    script: "/opt/verbatim/inside.ts",
    args: [],
    cwd: "/home/example/project",
    plan,
    mounts: () => ({ writable: [], readOnly: [] }),
  };

  expect(() => none.wrap(program)).toThrow("the none fence places nothing");
});
