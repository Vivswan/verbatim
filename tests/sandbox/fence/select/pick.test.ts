// A fence is trusted only on the control's word: a backend whose argv stopped isolating the network, a check
// script that stopped printing its reading, a decision that took an answered connect for isolation, or a pick that
// trusted a backend's presence over its control would each let a probe reach the real network while the profile
// said it did not. A backend skips here only when its own tool refuses to run, with that refusal in the test name,
// so a production wrapper that breaks on a host where the tool runs fails instead of skipping; none always runs.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { bwrap } from "../../../../src/sandbox/fence/backends/bwrap.ts";
import { CONTAINER_IMAGE, containers } from "../../../../src/sandbox/fence/backends/container.ts";
import { none } from "../../../../src/sandbox/fence/backends/none.ts";
import { unshare } from "../../../../src/sandbox/fence/backends/unshare.ts";
import { pickFence, probeFence } from "../../../../src/sandbox/fence/select/pick.ts";
import type { FenceBackend } from "../../../../src/sandbox/fence/select/records.ts";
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
