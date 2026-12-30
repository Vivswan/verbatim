// The folder scopes and the preload's reset under the incidents they close: a test killed at bun's timeout while
// holding a scope left the next test TMPDIR at a folder since removed, and later the run's profile cache planted.
// Held in a bun process under the suite's preload where a test really times out, and under the interleaving
// replayed in this one.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type FolderVariable, folderScope } from "./env.ts";

const HELPER = resolve(import.meta.dir, "env.ts");
const PRELOAD = resolve(import.meta.dir, "preload.ts");
const VARIABLES: readonly FolderVariable[] = ["TMPDIR", "XDG_CACHE_HOME"];

// The three tests the bun process runs: one that times out holding a scope of each variable, the next reading
// tmpdir() and the cache variable before its own scope and before the held scope's late disposal, and one after both.
const PROBE = `import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderScope, tmpdirScope } from ${JSON.stringify(HELPER)};

const base = process.env.TMPDIR;
const cache = process.env.XDG_CACHE_HOME;

test("times out while holding a scope of each variable", async () => {
  using held = tmpdirScope("probe-held-");
  using planted = folderScope("XDG_CACHE_HOME", "probe-planted-");
  await Bun.sleep(200);
}, 20);

test("the next test reads tmpdir() and the cache variable before its own scope, and keeps what it made there", async () => {
  const seen = process.env.XDG_CACHE_HOME;
  using scratch = mkdtempDisposableSync(join(tmpdir(), "probe-scratch-"));
  writeFileSync(join(scratch.path, "file.txt"), "");
  using own = tmpdirScope("probe-own-");
  await Bun.sleep(300);
  expect(scratch.path.startsWith(join(base ?? "", "probe-scratch-"))).toBe(true);
  expect(existsSync(join(scratch.path, "file.txt"))).toBe(true);
  expect(process.env.TMPDIR).toBe(own.path);
  expect(seen).toBe(cache);
});

test("the test after both has the run's TMPDIR and cache", () => {
  expect(process.env.TMPDIR).toBe(base);
  expect(existsSync(base ?? "")).toBe(true);
  expect(process.env.XDG_CACHE_HOME).toBe(cache);
});
`;

// The two orders the late disposal and the live scope's end can come in, and whose value the variable holds after the first.
const ORDERS: readonly [
  name: string,
  first: "held" | "live",
  second: "held" | "live",
  afterFirst: "the live scope's" | "the run's own",
][] = [
  ["the held scope disposes while the next lives", "held", "live", "the live scope's"],
  ["the next scope ends before the held one disposes", "live", "held", "the run's own"],
];
const CASES = VARIABLES.flatMap((variable) =>
  ORDERS.map(
    ([name, first, second, afterFirst]) => [variable, name, afterFirst, first, second] as const,
  ),
);

test("a test that times out while holding a scope leaves the next test's TMPDIR valid and its cache the run's, under the suite's preload", () => {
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

test.each(CASES)(
  "%s, %s: the variable is %s between, the run's own after both, and only the scopes' folders went",
  (variable, _name, afterFirst, first, second) => {
    // The stack disposes each scope again at the end, a no-op after its own disposal, so a failed assertion leaves nothing behind.
    using stack = new DisposableStack();
    const base = process.env[variable];
    const baseStood = existsSync(base ?? "");
    const scopes = {
      held: stack.use(folderScope(variable, "verbatim-env-test-held-")),
      live: stack.use(folderScope(variable, "verbatim-env-test-live-")),
    };
    const between = { "the live scope's": scopes.live.path, "the run's own": base };

    expect(scopes.live.path.startsWith(scopes.held.path)).toBe(false);
    scopes[first][Symbol.dispose]();
    expect(process.env[variable]).toBe(between[afterFirst]);
    scopes[second][Symbol.dispose]();

    expect(process.env[variable]).toBe(base);
    expect(existsSync(base ?? "")).toBe(baseStood);
    expect(existsSync(scopes.held.path)).toBe(false);
    expect(existsSync(scopes.live.path)).toBe(false);
  },
);
