// The TMPDIR scope and the preload's reset under the incident they close. A test killed at bun's timeout while
// holding a scope once left two failures to the tests after it: TMPDIR at a folder since removed, and a scratch made
// inside the dead scope's folder before its late disposal. Held here in a bun process under the suite's preload
// where a test really times out, and under the interleaving replayed in this one.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { tmpdirScope } from "./env.ts";

const HELPER = resolve(import.meta.dir, "env.ts");
const PRELOAD = resolve(import.meta.dir, "preload.ts");

// The three tests the bun process runs: one that times out holding a scope, the next reading tmpdir() before its
// own scope, and one after both.
const PROBE = `import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmpdirScope } from ${JSON.stringify(HELPER)};

const base = process.env.TMPDIR;

test("times out while holding a scope", async () => {
  using held = tmpdirScope("probe-held-");
  await Bun.sleep(200);
}, 20);

test("the next test reads tmpdir() before its own scope and keeps what it made there", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "probe-scratch-"));
  writeFileSync(join(scratch.path, "file.txt"), "");
  using own = tmpdirScope("probe-own-");
  await Bun.sleep(300);
  expect(scratch.path.startsWith(join(base ?? "", "probe-scratch-"))).toBe(true);
  expect(existsSync(join(scratch.path, "file.txt"))).toBe(true);
  expect(process.env.TMPDIR).toBe(own.path);
});

test("the test after both has the run's TMPDIR", () => {
  expect(process.env.TMPDIR).toBe(base);
  expect(existsSync(base ?? "")).toBe(true);
});
`;

// The two orders the late disposal and the live scope's end can come in, and whose folder TMPDIR is after the first.
const ORDERS: readonly [
  name: string,
  first: "held" | "live",
  second: "held" | "live",
  afterFirst: "live" | "base",
][] = [
  ["the held scope disposes while the next lives", "held", "live", "live"],
  ["the next scope ends before the held one disposes", "live", "held", "base"],
];

test("a test that times out while holding a scope leaves the next test's TMPDIR valid, under the suite's preload", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-env-test-"));
  const base = join(scratch.path, "tmp");
  mkdirSync(base);
  writeFileSync(join(scratch.path, "probe.test.ts"), PROBE);

  const run = Bun.spawnSync([process.execPath, "test", "--preload", PRELOAD, "./probe.test.ts"], {
    cwd: scratch.path,
    env: { ...process.env, TMPDIR: base },
    stdout: "pipe",
    stderr: "pipe",
  });
  const report = Bun.stripANSI(run.stderr.toString());

  expect(report).toContain("this test timed out after 20ms");
  expect(report).toMatch(/\n 2 pass\n/);
  expect(report).toMatch(/\n 1 fail\n/);
  expect(run.exitCode).toBe(1);
});

test.each(ORDERS)(
  "%s: TMPDIR is the live scope's between, the run's own after both, and each folder was its own",
  (_name, first, second, afterFirst) => {
    // The stack disposes each scope again at the end, a no-op after its own disposal, so a failed assertion leaves nothing behind.
    using stack = new DisposableStack();
    const base = process.env.TMPDIR;
    const scopes = {
      held: stack.use(tmpdirScope("verbatim-env-test-held-")),
      live: stack.use(tmpdirScope("verbatim-env-test-live-")),
    };
    const between = { live: scopes.live.path, base };

    expect(scopes.live.path.startsWith(scopes.held.path)).toBe(false);
    scopes[first][Symbol.dispose]();
    expect(process.env.TMPDIR).toBe(between[afterFirst]);
    scopes[second][Symbol.dispose]();

    expect(process.env.TMPDIR).toBe(base);
    expect(existsSync(base ?? "")).toBe(true);
    expect(existsSync(scopes.held.path)).toBe(false);
    expect(existsSync(scopes.live.path)).toBe(false);
  },
);
